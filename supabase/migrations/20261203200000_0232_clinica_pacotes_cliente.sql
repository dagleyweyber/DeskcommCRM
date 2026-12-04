-- 0232 — Módulos Clínica, Fase 3a: pacote do cliente e saldo de sessões (livro-razão).
--
-- Spec: docs/specs/clinica/SPEC-modulo-clinica-estetica.md §3.6, §5 (pacote), R-PAC-01,
-- 02, 05, 06, 09, 10. Só ACRESCENTA tabelas, funções, view e um trigger em
-- clinica_vendas (tabela do próprio módulo).
--
--   clinica_pacotes_cliente     um por item de pacote vendido. Estado GRAVADO só o
--                               que é decisão (ativo, congelado, cancelado); "vencido"
--                               e "concluído" são CALCULADOS (expira_em / saldo zero) —
--                               nada de rotina noturna que possa falhar e mentir.
--   clinica_pacote_saldos       um por serviço do pacote: quantidade contratada e
--                               valor unitário JÁ COM o desconto da venda (base do
--                               reembolso, R-CAN-01). O saldo NÃO é coluna.
--   clinica_pacote_movimentos   livro-razão: compra(+), consumo(-), estorno(+),
--                               ajuste(±), bônus(+), expiração(-), cancelamento(-).
--                               Saldo = soma. Movimento nunca muda nem some (grant +
--                               trigger); correção é movimento novo com motivo (R-PAC-09).
--   clinica_pacote_eventos      trilha de decisões (ativado, congelado, prorrogado…).
--   clinica_pacote_saldos_atuais  view (security_invoker) com o saldo de cada serviço.
--
-- ATIVAÇÃO (R-PAC-01): trigger em clinica_vendas — quando a venda vira 'confirmada'
-- (contrato assinado, fn_clinica_assinatura_assinar), os pacotes nascem NA MESMA
-- TRANSAÇÃO. Idempotente (unique por item). Vendas já confirmadas antes desta
-- migration são ativadas no fim dela.

-- ---------------------------------------------------------------------------
-- Tabelas
-- ---------------------------------------------------------------------------
create table if not exists public.clinica_pacotes_cliente (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  contact_id uuid not null references public.contacts(id),
  venda_id uuid not null references public.clinica_vendas(id),
  venda_item_id uuid not null references public.clinica_venda_itens(id),
  contrato_id uuid references public.clinica_contratos(id),
  nome text not null,
  status text not null default 'ativo' check (status in ('ativo', 'congelado', 'cancelado')),
  ativado_em timestamptz not null,
  expira_em timestamptz not null,
  congelavel boolean not null default false,
  max_congelamento_dias integer check (max_congelamento_dias is null or max_congelamento_dias between 1 and 365),
  congelado_desde timestamptz,
  dias_congelados integer not null default 0 check (dias_congelados >= 0),
  cancelado_em timestamptz,
  cancelado_motivo text,
  snapshot jsonb not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint clinica_pacotes_cliente_congelado_tem_data check ((status = 'congelado') = (congelado_desde is not null)),
  constraint clinica_pacotes_cliente_cancelado_tem_motivo
    check (status <> 'cancelado' or (cancelado_em is not null and cancelado_motivo is not null)),
  constraint clinica_pacotes_cliente_expira_depois check (expira_em > ativado_em)
);

comment on table public.clinica_pacotes_cliente is
  'Pacote do cliente (um por item de pacote vendido). Vencido/concluído são calculados. Escrita só por função/trigger. Migration 0232.';

create unique index if not exists uq_clinica_pacotes_cliente_item on public.clinica_pacotes_cliente (venda_item_id);
create index if not exists idx_clinica_pacotes_cliente_contato on public.clinica_pacotes_cliente (organization_id, contact_id);
create index if not exists idx_clinica_pacotes_cliente_expira on public.clinica_pacotes_cliente (organization_id, expira_em) where status <> 'cancelado';

create table if not exists public.clinica_pacote_saldos (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  pacote_id uuid not null references public.clinica_pacotes_cliente(id),
  event_type_id uuid references public.calendar_event_types(id) on delete set null,
  servico_nome text not null,
  quantidade_contratada integer not null check (quantidade_contratada > 0),
  valor_unitario_cents bigint not null check (valor_unitario_cents >= 0),
  posicao integer not null default 0,
  created_at timestamptz not null default now()
);

comment on table public.clinica_pacote_saldos is
  'Serviço de um pacote do cliente: quantidade contratada e valor unitário (com desconto). Saldo = soma dos movimentos. Imutável. Migration 0232.';

create unique index if not exists uq_clinica_pacote_saldos_servico
  on public.clinica_pacote_saldos (pacote_id, event_type_id) where event_type_id is not null;
create index if not exists idx_clinica_pacote_saldos_pacote on public.clinica_pacote_saldos (pacote_id, posicao);

create table if not exists public.clinica_pacote_movimentos (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  pacote_id uuid not null references public.clinica_pacotes_cliente(id),
  saldo_id uuid not null references public.clinica_pacote_saldos(id),
  tipo text not null check (tipo in ('compra', 'consumo', 'estorno', 'ajuste', 'bonus', 'expiracao', 'cancelamento')),
  quantidade integer not null check (quantidade <> 0),
  motivo text,
  sessao_id uuid,
  criado_por uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  constraint clinica_pacote_movimentos_sinal check (
    (tipo in ('compra', 'estorno', 'bonus') and quantidade > 0)
    or (tipo in ('consumo', 'expiracao', 'cancelamento') and quantidade < 0)
    or tipo = 'ajuste'
  ),
  constraint clinica_pacote_movimentos_ajuste_tem_motivo
    check (tipo not in ('ajuste', 'bonus', 'estorno') or char_length(btrim(coalesce(motivo, ''))) >= 5)
);

comment on table public.clinica_pacote_movimentos is
  'Livro-razão de sessões. Saldo = soma. Nunca muda nem some (grant + trigger). Migration 0232.';

create index if not exists idx_clinica_pacote_movimentos_saldo on public.clinica_pacote_movimentos (saldo_id, created_at);
create index if not exists idx_clinica_pacote_movimentos_pacote on public.clinica_pacote_movimentos (pacote_id, created_at);

create table if not exists public.clinica_pacote_eventos (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  pacote_id uuid not null references public.clinica_pacotes_cliente(id),
  tipo text not null check (tipo in ('ativado', 'congelado', 'descongelado', 'prorrogado', 'ajustado', 'cancelado')),
  motivo text,
  payload jsonb not null default '{}'::jsonb,
  ator_user_id uuid references auth.users(id) on delete set null,
  ocorrido_em timestamptz not null default now()
);

comment on table public.clinica_pacote_eventos is
  'Trilha das decisões sobre o pacote do cliente. Append-only. Migration 0232.';

create index if not exists idx_clinica_pacote_eventos_pacote on public.clinica_pacote_eventos (pacote_id, ocorrido_em);

-- Saldo atual de cada serviço (view com a RLS de quem consulta).
create or replace view public.clinica_pacote_saldos_atuais
with (security_invoker = true) as
select s.id as saldo_id,
       s.organization_id,
       s.pacote_id,
       s.event_type_id,
       s.servico_nome,
       s.quantidade_contratada,
       s.valor_unitario_cents,
       s.posicao,
       coalesce(sum(m.quantidade), 0)::integer as saldo,
       coalesce(-sum(m.quantidade) filter (where m.tipo = 'consumo'), 0)::integer
         - coalesce(sum(m.quantidade) filter (where m.tipo = 'estorno'), 0)::integer as usadas
  from public.clinica_pacote_saldos s
  left join public.clinica_pacote_movimentos m on m.saldo_id = s.id
 group by s.id;

comment on view public.clinica_pacote_saldos_atuais is
  'Saldo de cada serviço do pacote = soma dos movimentos (security_invoker: vale a RLS de quem lê). Migration 0232.';

-- ---------------------------------------------------------------------------
-- Imutabilidade
-- ---------------------------------------------------------------------------
-- Livro-razão, saldos e eventos: nunca mudam; somem só na cascata da org inteira.
create or replace function public.fn_clinica_pacote_append_only()
returns trigger
language plpgsql
set search_path to 'public'
as $$
begin
  if tg_op = 'DELETE'
     and not exists (select 1 from public.organizations o where o.id = old.organization_id) then
    return old;
  end if;
  raise exception 'clinica_pacote_registro_imutavel' using errcode = '55000';
end;
$$;

revoke execute on function public.fn_clinica_pacote_append_only() from public, anon;

drop trigger if exists trg_clinica_pacote_movimentos_imutavel on public.clinica_pacote_movimentos;
create trigger trg_clinica_pacote_movimentos_imutavel
  before update or delete on public.clinica_pacote_movimentos
  for each row execute function public.fn_clinica_pacote_append_only();

drop trigger if exists trg_clinica_pacote_saldos_imutavel on public.clinica_pacote_saldos;
create trigger trg_clinica_pacote_saldos_imutavel
  before update or delete on public.clinica_pacote_saldos
  for each row execute function public.fn_clinica_pacote_append_only();

drop trigger if exists trg_clinica_pacote_eventos_imutavel on public.clinica_pacote_eventos;
create trigger trg_clinica_pacote_eventos_imutavel
  before update or delete on public.clinica_pacote_eventos
  for each row execute function public.fn_clinica_pacote_append_only();

-- Pacote: identidade e cópia imutáveis; validade só AUMENTA; estado pela máquina.
create or replace function public.fn_clinica_pacote_guarda()
returns trigger
language plpgsql
set search_path to 'public'
as $$
begin
  if new.organization_id is distinct from old.organization_id
     or new.contact_id is distinct from old.contact_id
     or new.venda_id is distinct from old.venda_id
     or new.venda_item_id is distinct from old.venda_item_id
     or new.snapshot is distinct from old.snapshot
     or new.ativado_em is distinct from old.ativado_em
     or new.congelavel is distinct from old.congelavel
     or new.max_congelamento_dias is distinct from old.max_congelamento_dias
     or new.created_at is distinct from old.created_at
     or new.expira_em < old.expira_em
     or new.dias_congelados < old.dias_congelados then
    raise exception 'clinica_pacote_imutavel' using errcode = '55000';
  end if;
  if new.status is distinct from old.status and not (
       (old.status = 'ativo' and new.status in ('congelado', 'cancelado'))
    or (old.status = 'congelado' and new.status in ('ativo', 'cancelado'))
  ) then
    raise exception 'clinica_pacote_transicao_invalida' using errcode = '55000';
  end if;
  return new;
end;
$$;

revoke execute on function public.fn_clinica_pacote_guarda() from public, anon;

drop trigger if exists trg_clinica_pacote_guarda on public.clinica_pacotes_cliente;
create trigger trg_clinica_pacote_guarda
  before update on public.clinica_pacotes_cliente
  for each row execute function public.fn_clinica_pacote_guarda();

-- ---------------------------------------------------------------------------
-- RLS: só leitura para quem tem o módulo. Escrita = funções/trigger.
-- ---------------------------------------------------------------------------
alter table public.clinica_pacotes_cliente enable row level security;
alter table public.clinica_pacote_saldos enable row level security;
alter table public.clinica_pacote_movimentos enable row level security;
alter table public.clinica_pacote_eventos enable row level security;

drop policy if exists clinica_pacotes_cliente_select on public.clinica_pacotes_cliente;
create policy clinica_pacotes_cliente_select on public.clinica_pacotes_cliente for select
  using (organization_id in (select public.fn_orgs_com_modulo('clinica_pacotes')));

drop policy if exists clinica_pacote_saldos_select on public.clinica_pacote_saldos;
create policy clinica_pacote_saldos_select on public.clinica_pacote_saldos for select
  using (organization_id in (select public.fn_orgs_com_modulo('clinica_pacotes')));

drop policy if exists clinica_pacote_movimentos_select on public.clinica_pacote_movimentos;
create policy clinica_pacote_movimentos_select on public.clinica_pacote_movimentos for select
  using (organization_id in (select public.fn_orgs_com_modulo('clinica_pacotes')));

drop policy if exists clinica_pacote_eventos_select on public.clinica_pacote_eventos;
create policy clinica_pacote_eventos_select on public.clinica_pacote_eventos for select
  using (organization_id in (select public.fn_orgs_com_modulo('clinica_pacotes')));

revoke all on public.clinica_pacotes_cliente from anon;
revoke all on public.clinica_pacote_saldos from anon;
revoke all on public.clinica_pacote_movimentos from anon;
revoke all on public.clinica_pacote_eventos from anon;
revoke all on public.clinica_pacote_saldos_atuais from anon;
revoke insert, update, delete on public.clinica_pacotes_cliente from authenticated;
revoke insert, update, delete on public.clinica_pacote_saldos from authenticated;
revoke insert, update, delete on public.clinica_pacote_movimentos from authenticated;
revoke insert, update, delete on public.clinica_pacote_eventos from authenticated;

-- ---------------------------------------------------------------------------
-- Ativação (R-PAC-01)
-- ---------------------------------------------------------------------------
-- Cria os pacotes dos itens de pacote de uma venda CONFIRMADA. Idempotente:
-- item que já tem pacote é pulado (unique em venda_item_id). Valor unitário por
-- serviço = preço de tabela × (total do item ÷ subtotal do item): o desconto da
-- venda entra proporcionalmente em cada sessão. Devolve quantos pacotes criou.
create or replace function public.fn_clinica_ativar_pacotes_da_venda(p_venda uuid)
returns integer
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_venda record;
  v_item record;
  v_contrato uuid;
  v_pacote uuid;
  v_saldo uuid;
  v_serv jsonb;
  v_ord integer;
  v_qtd integer;
  v_valor bigint;
  v_validade integer;
  v_criados integer := 0;
begin
  select id, organization_id, contact_id, status, coalesce(confirmada_em, now()) as confirmada_em
    into v_venda
    from public.clinica_vendas where id = p_venda;
  if not found or v_venda.status <> 'confirmada' then
    return 0;
  end if;

  select id into v_contrato
    from public.clinica_contratos
   where venda_id = p_venda and status = 'assinado'
   order by created_at desc limit 1;

  for v_item in
    select i.* from public.clinica_venda_itens i
     where i.venda_id = p_venda and i.tipo = 'pacote'
       and not exists (select 1 from public.clinica_pacotes_cliente pc where pc.venda_item_id = i.id)
     order by i.posicao
  loop
    v_validade := greatest(1, coalesce((v_item.snapshot ->> 'validade_dias')::integer, 365));

    insert into public.clinica_pacotes_cliente (
      organization_id, contact_id, venda_id, venda_item_id, contrato_id, nome, status,
      ativado_em, expira_em, congelavel, max_congelamento_dias, snapshot
    ) values (
      v_venda.organization_id, v_venda.contact_id, p_venda, v_item.id, v_contrato,
      v_item.descricao, 'ativo',
      v_venda.confirmada_em, v_venda.confirmada_em + make_interval(days => v_validade),
      coalesce((v_item.snapshot ->> 'congelavel')::boolean, false),
      nullif(v_item.snapshot ->> 'max_congelamento_dias', '')::integer,
      v_item.snapshot
    )
    on conflict (venda_item_id) do nothing
    returning id into v_pacote;

    continue when v_pacote is null;
    v_criados := v_criados + 1;

    for v_serv, v_ord in
      select value, ordinality from jsonb_array_elements(coalesce(v_item.snapshot -> 'itens', '[]'::jsonb)) with ordinality
    loop
      v_qtd := (v_serv ->> 'quantidade')::integer * v_item.quantidade;
      continue when coalesce(v_qtd, 0) <= 0;
      v_valor := case when v_item.subtotal_cents > 0
                      then round((v_serv ->> 'preco_unitario_cents')::numeric * v_item.total_cents / v_item.subtotal_cents)::bigint
                      else 0 end;

      insert into public.clinica_pacote_saldos (
        organization_id, pacote_id, event_type_id, servico_nome, quantidade_contratada, valor_unitario_cents, posicao
      ) values (
        v_venda.organization_id, v_pacote,
        (select id from public.calendar_event_types
          where id = nullif(v_serv ->> 'event_type_id', '')::uuid and organization_id = v_venda.organization_id),
        coalesce(v_serv ->> 'servico', 'Serviço'), v_qtd, v_valor, (v_ord - 1)::integer
      )
      returning id into v_saldo;

      insert into public.clinica_pacote_movimentos (organization_id, pacote_id, saldo_id, tipo, quantidade)
      values (v_venda.organization_id, v_pacote, v_saldo, 'compra', v_qtd);
    end loop;

    insert into public.clinica_pacote_eventos (organization_id, pacote_id, tipo, payload)
    values (v_venda.organization_id, v_pacote, 'ativado',
            jsonb_build_object('venda_id', p_venda, 'contrato_id', v_contrato, 'validade_dias', v_validade));
  end loop;

  return v_criados;
end;
$$;

revoke execute on function public.fn_clinica_ativar_pacotes_da_venda(uuid) from public, anon, authenticated;

create or replace function public.fn_clinica_venda_ativa_pacotes()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $$
begin
  if new.status = 'confirmada' and (tg_op = 'INSERT' or old.status is distinct from 'confirmada') then
    perform public.fn_clinica_ativar_pacotes_da_venda(new.id);
  end if;
  return new;
end;
$$;

revoke execute on function public.fn_clinica_venda_ativa_pacotes() from public, anon, authenticated;

drop trigger if exists trg_clinica_venda_ativa_pacotes on public.clinica_vendas;
create trigger trg_clinica_venda_ativa_pacotes
  after insert or update of status on public.clinica_vendas
  for each row execute function public.fn_clinica_venda_ativa_pacotes();

-- ---------------------------------------------------------------------------
-- Ações do gerente (motivo obrigatório; audit na rota)
-- ---------------------------------------------------------------------------
create or replace function public.fn_clinica_pacote_exigir_motivo(p_motivo text)
returns void
language plpgsql
immutable
set search_path to 'public'
as $$
begin
  if char_length(btrim(coalesce(p_motivo, ''))) < 5 then
    raise exception 'clinica_motivo_obrigatorio' using errcode = '23514';
  end if;
end;
$$;

revoke execute on function public.fn_clinica_pacote_exigir_motivo(text) from public, anon, authenticated;

-- Congelar (R-PAC-06): só pacote congelável, ativo e dentro da validade.
create or replace function public.fn_clinica_pacote_congelar(p_org uuid, p_pacote uuid, p_motivo text)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v record;
begin
  perform public.fn_clinica_exigir_acesso(p_org, 'manager');
  perform public.fn_clinica_pacote_exigir_motivo(p_motivo);
  select * into v from public.clinica_pacotes_cliente where id = p_pacote and organization_id = p_org for update;
  if not found then
    raise exception 'clinica_pacote_nao_encontrado' using errcode = 'P0002';
  end if;
  if not v.congelavel then
    raise exception 'clinica_pacote_nao_congelavel' using errcode = '23514';
  end if;
  if v.status <> 'ativo' or v.expira_em <= now() then
    raise exception 'clinica_pacote_estado_invalido' using errcode = '55000';
  end if;
  if v.max_congelamento_dias is not null and v.dias_congelados >= v.max_congelamento_dias then
    raise exception 'clinica_pacote_congelamento_esgotado' using errcode = '23514';
  end if;

  update public.clinica_pacotes_cliente
     set status = 'congelado', congelado_desde = now(), updated_at = now()
   where id = p_pacote;
  insert into public.clinica_pacote_eventos (organization_id, pacote_id, tipo, motivo, ator_user_id)
  values (p_org, p_pacote, 'congelado', btrim(p_motivo), auth.uid());
  return jsonb_build_object('id', p_pacote, 'status', 'congelado');
end;
$$;

revoke execute on function public.fn_clinica_pacote_congelar(uuid, uuid, text) from public, anon;
grant execute on function public.fn_clinica_pacote_congelar(uuid, uuid, text) to authenticated;

-- Descongelar: a validade avança pelos dias congelados, até o máximo do pacote.
create or replace function public.fn_clinica_pacote_descongelar(p_org uuid, p_pacote uuid, p_motivo text)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v record;
  v_fuso text;
  v_dias integer;
  v_aplicados integer;
begin
  perform public.fn_clinica_exigir_acesso(p_org, 'manager');
  perform public.fn_clinica_pacote_exigir_motivo(p_motivo);
  select * into v from public.clinica_pacotes_cliente where id = p_pacote and organization_id = p_org for update;
  if not found then
    raise exception 'clinica_pacote_nao_encontrado' using errcode = 'P0002';
  end if;
  if v.status <> 'congelado' then
    raise exception 'clinica_pacote_estado_invalido' using errcode = '55000';
  end if;

  -- Dias de CALENDÁRIO no fuso da clínica: congelou segunda e descongelou terça = 1;
  -- no mesmo dia = 0 (arredondar horas para cima daria um dia a mais de graça).
  select coalesce(nullif(timezone, ''), 'America/Sao_Paulo') into v_fuso from public.organizations where id = p_org;
  v_dias := greatest(0, (now() at time zone v_fuso)::date - (v.congelado_desde at time zone v_fuso)::date);
  v_aplicados := case when v.max_congelamento_dias is null then v_dias
                      else least(v_dias, greatest(0, v.max_congelamento_dias - v.dias_congelados)) end;

  update public.clinica_pacotes_cliente
     set status = 'ativo', congelado_desde = null,
         dias_congelados = dias_congelados + v_aplicados,
         expira_em = expira_em + make_interval(days => v_aplicados),
         updated_at = now()
   where id = p_pacote;
  insert into public.clinica_pacote_eventos (organization_id, pacote_id, tipo, motivo, payload, ator_user_id)
  values (p_org, p_pacote, 'descongelado', btrim(p_motivo),
          jsonb_build_object('dias_congelado', v_dias, 'dias_somados_a_validade', v_aplicados), auth.uid());
  return jsonb_build_object('id', p_pacote, 'status', 'ativo', 'dias_somados', v_aplicados);
end;
$$;

revoke execute on function public.fn_clinica_pacote_descongelar(uuid, uuid, text) from public, anon;
grant execute on function public.fn_clinica_pacote_descongelar(uuid, uuid, text) to authenticated;

-- Prorrogar (R-PAC-05): estende a validade; vale também para pacote já vencido.
create or replace function public.fn_clinica_pacote_prorrogar(p_org uuid, p_pacote uuid, p_dias integer, p_motivo text)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v record;
  v_nova timestamptz;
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
  insert into public.clinica_pacote_eventos (organization_id, pacote_id, tipo, motivo, payload, ator_user_id)
  values (p_org, p_pacote, 'prorrogado', btrim(p_motivo),
          jsonb_build_object('dias', p_dias, 'expira_antes', v.expira_em, 'expira_depois', v_nova), auth.uid());
  return jsonb_build_object('id', p_pacote, 'expira_em', v_nova);
end;
$$;

revoke execute on function public.fn_clinica_pacote_prorrogar(uuid, uuid, integer, text) from public, anon;
grant execute on function public.fn_clinica_pacote_prorrogar(uuid, uuid, integer, text) to authenticated;

-- Ajustar saldo (R-PAC-09): movimento 'ajuste' com motivo; o saldo nunca fica negativo.
create or replace function public.fn_clinica_pacote_ajustar(p_org uuid, p_saldo uuid, p_quantidade integer, p_motivo text)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v record;
  v_atual integer;
begin
  perform public.fn_clinica_exigir_acesso(p_org, 'manager');
  perform public.fn_clinica_pacote_exigir_motivo(p_motivo);
  if p_quantidade is null or p_quantidade = 0 or abs(p_quantidade) > 1000 then
    raise exception 'clinica_pacote_quantidade_invalida' using errcode = '23514';
  end if;

  select s.id, s.pacote_id, p.status
    into v
    from public.clinica_pacote_saldos s
    join public.clinica_pacotes_cliente p on p.id = s.pacote_id
   where s.id = p_saldo and s.organization_id = p_org
   for update of p;
  if not found then
    raise exception 'clinica_pacote_nao_encontrado' using errcode = 'P0002';
  end if;
  if v.status = 'cancelado' then
    raise exception 'clinica_pacote_estado_invalido' using errcode = '55000';
  end if;

  select coalesce(sum(quantidade), 0) into v_atual from public.clinica_pacote_movimentos where saldo_id = p_saldo;
  if v_atual + p_quantidade < 0 then
    raise exception 'clinica_pacote_saldo_insuficiente' using errcode = '23514';
  end if;

  insert into public.clinica_pacote_movimentos (organization_id, pacote_id, saldo_id, tipo, quantidade, motivo, criado_por)
  values (p_org, v.pacote_id, p_saldo, 'ajuste', p_quantidade, btrim(p_motivo), auth.uid());
  insert into public.clinica_pacote_eventos (organization_id, pacote_id, tipo, motivo, payload, ator_user_id)
  values (p_org, v.pacote_id, 'ajustado', btrim(p_motivo),
          jsonb_build_object('saldo_id', p_saldo, 'quantidade', p_quantidade, 'saldo_antes', v_atual), auth.uid());
  return jsonb_build_object('saldo_id', p_saldo, 'saldo', v_atual + p_quantidade);
end;
$$;

revoke execute on function public.fn_clinica_pacote_ajustar(uuid, uuid, integer, text) from public, anon;
grant execute on function public.fn_clinica_pacote_ajustar(uuid, uuid, integer, text) to authenticated;

-- ---------------------------------------------------------------------------
-- Vendas já confirmadas antes desta migration: ativa agora (idempotente).
-- ---------------------------------------------------------------------------
do $$
declare
  v_id uuid;
begin
  for v_id in
    select v.id from public.clinica_vendas v
     where v.status = 'confirmada'
       and exists (select 1 from public.clinica_venda_itens i where i.venda_id = v.id and i.tipo = 'pacote')
  loop
    perform public.fn_clinica_ativar_pacotes_da_venda(v_id);
  end loop;
end;
$$;
