-- 0239 — Módulos Clínica, Fase 3c: vencimento, expiração e avisos do pacote.
--
-- Spec §6.4 e R-PAC-05/06/08. O pacote já CALCULAVA "vencendo"/"vencido"
-- (`lib/clinica/pacotes`); nada acontecia sozinho. Esta migration dá ao módulo:
--
--   1 · EXPIRAÇÃO (R-PAC-08): `fn_clinica_pacotes_expirar` lança, para cada pacote
--       ativo vencido, um movimento `expiracao` com as sessões que sobraram em
--       cada serviço. Saldo zera POR MOVIMENTO (livro-razão; nada é editado) e o
--       que foi vendido e não usado fica registrado para o financeiro (Fase 5).
--       Congelado NÃO expira (o congelamento estende a validade ao descongelar).
--       Idempotente pelo próprio estado: depois de expirar, o saldo é zero.
--
--   2 · PRORROGAR DEVOLVE O QUE EXPIROU: `fn_clinica_pacote_prorrogar` agora
--       lança um `ajuste` que reverte cada expiração ainda não revertida
--       (`reverte_movimento_id`, único). Sem isso a gerência prorrogaria um
--       pacote "válido" com saldo zero.
--
--   3 · AVISOS AO CLIENTE (§6.4): "N dias antes de vencer" e "saldo parado sem
--       agendamento". `fn_clinica_pacotes_para_avisar` devolve QUEM avisar
--       (conjunto, calculado — DIRC); o envio é do app (canal, modelo da Meta,
--       horário). `clinica_pacote_avisos` registra cada aviso com UNIQUE
--       (pacote, tipo, referência): o mesmo aviso nunca sai duas vezes, nem com
--       o cron rodando em dobro. DESLIGADO por padrão (`avisos_cliente_ativos`):
--       mensagem automática a cliente real só depois de alguém ligar.
--
-- Só ACRESCENTA (ADR-0003: nada muda para quem não contratou): colunas novas
-- com default, tabela nova, funções novas; `fn_clinica_pacote_prorrogar` é
-- redefinida com a mesma assinatura.

-- ---------------------------------------------------------------------------
-- Regras da clínica
-- ---------------------------------------------------------------------------
alter table public.clinica_configuracoes
  add column if not exists avisos_cliente_ativos boolean not null default false,
  add column if not exists avisos_canal_id uuid references public.channel_sessions(id) on delete set null,
  add column if not exists aviso_vencimento_dias integer[] not null default '{30,7}',
  add column if not exists saldo_parado_dias integer not null default 30;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'clinica_configuracoes_aviso_vencimento_dias_check') then
    alter table public.clinica_configuracoes
      add constraint clinica_configuracoes_aviso_vencimento_dias_check
      check (cardinality(aviso_vencimento_dias) <= 3
             and (cardinality(aviso_vencimento_dias) = 0
                  or (1 <= all (aviso_vencimento_dias) and 180 >= all (aviso_vencimento_dias))));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'clinica_configuracoes_saldo_parado_dias_check') then
    alter table public.clinica_configuracoes
      add constraint clinica_configuracoes_saldo_parado_dias_check
      check (saldo_parado_dias between 7 and 365);
  end if;
end
$$;

comment on column public.clinica_configuracoes.avisos_cliente_ativos is
  'Avisos automáticos ao cliente (vencendo / saldo parado). Desligado por padrão. Migration 0239.';
comment on column public.clinica_configuracoes.avisos_canal_id is
  'Número da clínica por onde os avisos saem. Sem ele, nenhum aviso sai. Migration 0239.';

-- ---------------------------------------------------------------------------
-- Livro-razão: um movimento pode reverter outro (prorrogação desfaz expiração)
-- ---------------------------------------------------------------------------
alter table public.clinica_pacote_movimentos
  add column if not exists reverte_movimento_id uuid references public.clinica_pacote_movimentos(id);

create unique index if not exists uq_clinica_pacote_movimentos_reverte
  on public.clinica_pacote_movimentos (reverte_movimento_id)
  where reverte_movimento_id is not null;

-- ---------------------------------------------------------------------------
-- Avisos enviados ao cliente
-- ---------------------------------------------------------------------------
create table if not exists public.clinica_pacote_avisos (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  pacote_id uuid not null references public.clinica_pacotes_cliente(id),
  tipo text not null check (tipo in ('vencendo', 'saldo_parado')),
  -- O que torna o aviso ÚNICO: para "vencendo", a janela e a validade
  -- ('7d:2027-03-01' — prorrogou, a validade muda e o aviso volta a valer);
  -- para "saldo parado", o início do período parado ('desde:2026-11-02').
  referencia text not null,
  status text not null default 'enviando' check (status in ('enviando', 'enviado', 'falhou', 'pulado')),
  motivo text,
  canal_id uuid references public.channel_sessions(id) on delete set null,
  conversation_id uuid references public.conversations(id) on delete set null,
  mensagem_id uuid references public.messages(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint clinica_pacote_avisos_um_por_referencia unique (pacote_id, tipo, referencia)
);

comment on table public.clinica_pacote_avisos is
  'Avisos automáticos ao cliente sobre o pacote (vencendo, saldo parado). Um por (pacote, tipo, referência). Escrita só do servidor. Migration 0239.';

create index if not exists idx_clinica_pacote_avisos_pacote on public.clinica_pacote_avisos (pacote_id, created_at desc);

alter table public.clinica_pacote_avisos enable row level security;

drop policy if exists clinica_pacote_avisos_select on public.clinica_pacote_avisos;
create policy clinica_pacote_avisos_select on public.clinica_pacote_avisos for select
  using (organization_id in (select public.fn_orgs_com_modulo('clinica_pacotes')));

revoke all on public.clinica_pacote_avisos from anon;
revoke insert, update, delete on public.clinica_pacote_avisos from authenticated;
grant all on public.clinica_pacote_avisos to service_role;

-- ---------------------------------------------------------------------------
-- 1 · Expiração (R-PAC-08)
-- ---------------------------------------------------------------------------
create or replace function public.fn_clinica_pacotes_expirar(p_org uuid, p_agora timestamptz default now())
returns integer
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  p record;
  v_linhas integer;
  v_pacotes integer := 0;
begin
  -- Módulo contratado, conferido na tabela: `fn_org_has_module` exige um
  -- USUÁRIO membro da org, e o cron roda como serviço (sem usuário).
  if not exists (select 1 from public.organization_modules om
                  where om.organization_id = p_org and om.module = 'clinica_pacotes' and om.status = 'active') then
    return 0;
  end if;

  for p in
    select id
      from public.clinica_pacotes_cliente
     where organization_id = p_org
       and status = 'ativo'            -- congelado não expira; cancelado já saiu
       and expira_em <= p_agora
     order by expira_em
     for update skip locked            -- duas passadas ao mesmo tempo não brigam
  loop
    insert into public.clinica_pacote_movimentos (organization_id, pacote_id, saldo_id, tipo, quantidade, motivo)
    select p_org, s.pacote_id, s.saldo_id, 'expiracao', -s.saldo,
           'Pacote vencido: sessões não usadas expiraram'
      from public.clinica_pacote_saldos_atuais s
     where s.pacote_id = p.id
       and s.saldo > 0;
    get diagnostics v_linhas = row_count;
    if v_linhas > 0 then
      v_pacotes := v_pacotes + 1;
    end if;
  end loop;

  return v_pacotes;
end;
$$;

revoke execute on function public.fn_clinica_pacotes_expirar(uuid, timestamptz) from public, anon, authenticated;
grant execute on function public.fn_clinica_pacotes_expirar(uuid, timestamptz) to service_role;

-- ---------------------------------------------------------------------------
-- 2 · Prorrogar devolve as sessões que expiraram (R-PAC-05)
-- ---------------------------------------------------------------------------
create or replace function public.fn_clinica_pacote_prorrogar(p_org uuid, p_pacote uuid, p_dias integer, p_motivo text)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v record;
  v_nova timestamptz;
  v_devolvidas integer := 0;
begin
  perform public.fn_clinica_exigir_acesso(p_org, 'manager');
  perform public.fn_clinica_pacote_exigir_motivo(p_motivo);
  if p_dias is null or p_dias < 1 or p_dias > 3650 then
    raise exception 'clinica_pacote_dias_invalidos' using errcode = '23514';
  end if;
  select * into v from public.clinica_pacotes_cliente where id = p_pacote and organization_id = p_org for update;
  if not found then
    raise exception 'clinica_pacote_nao_encontrado' using errcode = 'P0002';
  end if;
  if v.status = 'cancelado' then
    raise exception 'clinica_pacote_estado_invalido' using errcode = '55000';
  end if;

  -- Vencido: conta a partir de hoje (prorrogar um pacote vencido há meses não
  -- pode devolver uma validade que já passou).
  v_nova := greatest(v.expira_em, now()) + make_interval(days => p_dias);
  update public.clinica_pacotes_cliente set expira_em = v_nova, updated_at = now() where id = p_pacote;

  -- 0239: a expiração já tinha zerado o saldo? Cada expiração ainda não
  -- revertida ganha o ajuste que a desfaz — ligado a ela, uma vez só.
  with devolvidas as (
    insert into public.clinica_pacote_movimentos
      (organization_id, pacote_id, saldo_id, tipo, quantidade, motivo, criado_por, reverte_movimento_id)
    select p_org, m.pacote_id, m.saldo_id, 'ajuste', -m.quantidade,
           'Prorrogação devolve as sessões que tinham expirado', auth.uid(), m.id
      from public.clinica_pacote_movimentos m
     where m.pacote_id = p_pacote
       and m.organization_id = p_org
       and m.tipo = 'expiracao'
       and not exists (select 1 from public.clinica_pacote_movimentos r where r.reverte_movimento_id = m.id)
    returning quantidade
  )
  select coalesce(sum(quantidade), 0)::integer into v_devolvidas from devolvidas;

  insert into public.clinica_pacote_eventos (organization_id, pacote_id, tipo, motivo, payload, ator_user_id)
  values (p_org, p_pacote, 'prorrogado', btrim(p_motivo),
          jsonb_build_object('dias', p_dias, 'expira_antes', v.expira_em, 'expira_depois', v_nova,
                             'sessoes_devolvidas', v_devolvidas),
          auth.uid());
  return jsonb_build_object('id', p_pacote, 'expira_em', v_nova, 'sessoes_devolvidas', v_devolvidas);
end;
$$;

revoke execute on function public.fn_clinica_pacote_prorrogar(uuid, uuid, integer, text) from public, anon;
grant execute on function public.fn_clinica_pacote_prorrogar(uuid, uuid, integer, text) to authenticated;

-- ---------------------------------------------------------------------------
-- 3 · Quem avisar (§6.4). Só CALCULA — o envio é do app.
-- ---------------------------------------------------------------------------
-- "vencendo": pacote ativo, com saldo, vence dentro da MENOR janela configurada
--   em que já entrou (30 e 7 dias → aos 30 avisa uma vez; aos 7, de novo).
-- "saldo_parado": pacote ativo, com saldo, fora de qualquer janela de
--   vencimento, sem sessão há `saldo_parado_dias` e SEM agendamento futuro do
--   cliente — quem já marcou não precisa de convite.
-- Fica de fora: contato bloqueado (opt-out), anonimizado, fundido ou sem
-- telefone; e o que já tem aviso registrado com a mesma referência.
create or replace function public.fn_clinica_pacotes_para_avisar(p_org uuid, p_agora timestamptz default now())
returns table (
  pacote_id uuid,
  contact_id uuid,
  tipo text,
  referencia text,
  pacote_nome text,
  expira_em timestamptz,
  dias_para_vencer integer,
  saldo_total integer,
  servicos text
)
language sql
stable
security definer
set search_path to 'public'
as $$
  with cfg as (
    select coalesce((select c.aviso_vencimento_dias from public.clinica_configuracoes c where c.organization_id = p_org),
                    '{30,7}'::integer[]) as dias,
           coalesce((select c.saldo_parado_dias from public.clinica_configuracoes c where c.organization_id = p_org),
                    30) as parado
  ),
  pacotes as (
    select pc.id, pc.contact_id, pc.nome, pc.expira_em, pc.ativado_em,
           sum(s.saldo) filter (where s.saldo > 0)::integer as saldo_total,
           string_agg(s.servico_nome || ' (' || s.saldo || ')', ', ' order by s.posicao) filter (where s.saldo > 0) as servicos
      from public.clinica_pacotes_cliente pc
      join public.clinica_pacote_saldos_atuais s on s.pacote_id = pc.id
      join public.contacts ct on ct.id = pc.contact_id
     where pc.organization_id = p_org
       and pc.status = 'ativo'
       and pc.expira_em > p_agora
       and exists (select 1 from public.organization_modules om
                    where om.organization_id = p_org and om.module = 'clinica_pacotes' and om.status = 'active')
       and ct.phone_number is not null
       and coalesce(ct.is_blocked, false) = false
       and coalesce(ct.is_anonymized, false) = false
       and ct.is_merged_into is null
     group by pc.id
    having coalesce(sum(s.saldo) filter (where s.saldo > 0), 0) > 0
  ),
  janela as (
    select p.*,
           (select min(d) from unnest((select dias from cfg)) d
             where p.expira_em <= p_agora + make_interval(days => d)) as dias_janela
      from pacotes p
  ),
  vencendo as (
    select j.id, j.contact_id, 'vencendo'::text as tipo,
           j.dias_janela || 'd:' || to_char(j.expira_em at time zone 'UTC', 'YYYY-MM-DD') as referencia,
           j.nome, j.expira_em, j.saldo_total, j.servicos
      from janela j
     where j.dias_janela is not null
  ),
  parado as (
    select j.id, j.contact_id, 'saldo_parado'::text as tipo,
           'desde:' || to_char(u.ultima at time zone 'UTC', 'YYYY-MM-DD') as referencia,
           j.nome, j.expira_em, j.saldo_total, j.servicos
      from janela j
      cross join lateral (
        select greatest(j.ativado_em,
                        coalesce((select max(se.realizada_em) from public.clinica_sessoes se
                                   where se.pacote_id = j.id and se.status <> 'estornada'), j.ativado_em)) as ultima
      ) u
     where j.dias_janela is null
       and u.ultima <= p_agora - make_interval(days => (select parado from cfg))
       and not exists (
         select 1 from public.calendar_appointments a
          where a.organization_id = p_org
            and a.contact_id = j.contact_id
            and a.starts_at > p_agora
            and a.status in ('pending', 'confirmed')
       )
  ),
  todos as (
    select * from vencendo
    union all
    select * from parado
  )
  select t.id, t.contact_id, t.tipo, t.referencia, t.nome, t.expira_em,
         greatest(0, ceil(extract(epoch from (t.expira_em - p_agora)) / 86400))::integer,
         t.saldo_total, t.servicos
    from todos t
   where not exists (
     select 1 from public.clinica_pacote_avisos av
      where av.pacote_id = t.id and av.tipo = t.tipo and av.referencia = t.referencia
   )
   order by t.expira_em;
$$;

revoke execute on function public.fn_clinica_pacotes_para_avisar(uuid, timestamptz) from public, anon, authenticated;
grant execute on function public.fn_clinica_pacotes_para_avisar(uuid, timestamptz) to service_role;
