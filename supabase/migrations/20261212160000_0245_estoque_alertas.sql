-- 0245 — Módulos Clínica, Fase 4d: alertas de estoque (mínimo e validade do lote).
--
-- Spec: R-EST-10 (item abaixo do mínimo avisa UMA vez por cruzamento do limite,
-- sem spam), R-EST-05 (lote avisa 30 dias antes de vencer), §6.3 (o alerta traz
-- a quantidade sugerida de compra). ADR-0005: tabelas `estoque_*` em `public`,
-- FKs só para organizations, auth.users, clinica_produtos e outras estoque_*.
--
--   estoque_niveis   mínimo (e máximo opcional) por depósito e produto. Sem
--                    linha, ou mínimo 0, o produto não tem alerta de mínimo —
--                    nada dispara para quem não configurou.
--   estoque_alertas  ESTADO do alerta: aberto enquanto a condição vale, fechado
--                    quando deixa de valer. "Uma vez por cruzamento" sai daqui:
--                    só pode haver UM alerta aberto por (depósito, produto, tipo)
--                    ou (depósito, lote, tipo) — índice único parcial. Saldo
--                    voltou ao mínimo → fecha; caiu de novo → abre outro.
--
-- QUEM abre e fecha: `fn_estoque_reconciliar_alertas`, chamada pelo cron
-- (`/api/v1/cron/estoque-alertas`, de 10 em 10 min) e ao salvar um mínimo. É
-- uma RECONCILIAÇÃO (compara o que vale agora com o que está aberto), não um
-- gatilho no movimento: não pesa no caminho quente da venda/sessão, cobre
-- também o que muda sem movimento (mínimo editado, o tempo passando para a
-- validade) e é idempotente — rodar duas vezes não abre nada a mais.
--
-- O aviso para a equipe é um item da Central (`agent_inbox_items`, kinds novos
-- `estoque_abaixo_minimo` e `estoque_lote_validade`), criado NA MESMA TRANSAÇÃO
-- do alerta e resolvido junto com ele: não há janela em que o alerta exista e o
-- aviso não, nem aviso aberto de condição que já passou.
--
-- Só ACRESCENTA (ADR-0003). A única mudança em objeto existente é a lista de
-- kinds da Central, reconstruída INTEIRA (doutrina #159).

-- ---------------------------------------------------------------------------
-- Central: dois kinds novos (lista inteira — tests/unit/kind-check-migration-x-baseline)
-- ---------------------------------------------------------------------------
alter table public.agent_inbox_items
  drop constraint if exists agent_inbox_items_kind_check;

alter table public.agent_inbox_items
  add constraint agent_inbox_items_kind_check check (kind in (
    'qr_rescan',
    'job_dead',
    'event_dead',
    'budget_exceeded',
    'handoff',
    'promotion_review',
    'judge_unaligned',
    'followup_dead',
    'snooze_expired',
    'next_action_ambiguous',
    'risk_backlog_seeded',
    'reactivation_expired',
    'capabilities_missing',
    'message_send_stuck',
    'midia_nao_lida',
    'channel_template_review',
    'channel_number_alert',
    'promise_unfulfilled',
    'contact_proposal_expired',
    'ia_sem_resposta',
    'meta_capi_send_exhausted',
    'automation_rule_failed',
    'appointment_declined',
    'estoque_abaixo_minimo',
    'estoque_lote_validade',
    'other'
  ));

-- ---------------------------------------------------------------------------
-- Níveis (mínimo / máximo) por depósito e produto
-- ---------------------------------------------------------------------------
create table if not exists public.estoque_niveis (
  deposito_id uuid not null references public.estoque_depositos(id) on delete cascade,
  produto_id uuid not null references public.clinica_produtos(id),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  minimo numeric(14,3) not null default 0 check (minimo >= 0 and minimo <= 1000000),
  -- Até quanto repor. Sem máximo, a sugestão de compra repõe até 2× o mínimo.
  maximo numeric(14,3) check (maximo is null or (maximo > 0 and maximo <= 1000000)),
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users(id) on delete set null,
  primary key (deposito_id, produto_id),
  constraint estoque_niveis_maximo_acima check (maximo is null or maximo > minimo)
);

comment on table public.estoque_niveis is
  'Estoque mínimo (e máximo opcional) por depósito e produto. Mínimo 0 = sem alerta. Escrita só por fn_estoque_nivel_salvar. Migration 0245.';

create index if not exists idx_estoque_niveis_org on public.estoque_niveis (organization_id) where minimo > 0;

-- ---------------------------------------------------------------------------
-- Estado dos alertas
-- ---------------------------------------------------------------------------
create table if not exists public.estoque_alertas (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  deposito_id uuid not null references public.estoque_depositos(id) on delete cascade,
  produto_id uuid not null references public.clinica_produtos(id),
  lote_id uuid references public.estoque_lotes(id),
  tipo text not null check (tipo in ('abaixo_minimo', 'lote_vencendo', 'lote_vencido')),
  -- Retrato do momento em que abriu (o texto do aviso; a tela lê o saldo atual).
  quantidade numeric(14,3) not null,
  minimo numeric(14,3),
  validade date,
  -- Item da Central criado junto. Sem FK (ADR-0005: estoque_* não aponta para
  -- tabelas do CRM); a função cria e resolve os dois na mesma transação.
  inbox_item_id uuid,
  aberto_em timestamptz not null default now(),
  resolvido_em timestamptz,
  constraint estoque_alertas_lote_coerente
    check ((tipo = 'abaixo_minimo') = (lote_id is null)),
  constraint estoque_alertas_validade_coerente
    check ((tipo = 'abaixo_minimo') = (validade is null))
);

comment on table public.estoque_alertas is
  'Alertas de estoque (abaixo do mínimo, lote vencendo/vencido): um ABERTO por condição; fecha quando a condição passa (R-EST-10). Escrita só por fn_estoque_reconciliar_alertas. Migration 0245.';

-- "Uma vez por cruzamento": no máximo um aberto por condição.
create unique index if not exists uq_estoque_alertas_aberto_produto
  on public.estoque_alertas (deposito_id, produto_id, tipo)
  where resolvido_em is null and lote_id is null;
create unique index if not exists uq_estoque_alertas_aberto_lote
  on public.estoque_alertas (deposito_id, lote_id, tipo)
  where resolvido_em is null and lote_id is not null;
create index if not exists idx_estoque_alertas_org_abertos
  on public.estoque_alertas (organization_id, aberto_em desc) where resolvido_em is null;
create index if not exists idx_estoque_alertas_produto
  on public.estoque_alertas (organization_id, produto_id, aberto_em desc);

-- ---------------------------------------------------------------------------
-- RLS / grants: leitura pela org com o módulo; escrita só pelas funções
-- ---------------------------------------------------------------------------
alter table public.estoque_niveis enable row level security;
alter table public.estoque_alertas enable row level security;

drop policy if exists estoque_niveis_select on public.estoque_niveis;
create policy estoque_niveis_select on public.estoque_niveis for select
  using (organization_id in (select public.fn_orgs_com_modulo('clinica_estoque')));

drop policy if exists estoque_alertas_select on public.estoque_alertas;
create policy estoque_alertas_select on public.estoque_alertas for select
  using (organization_id in (select public.fn_orgs_com_modulo('clinica_estoque')));

revoke all on public.estoque_niveis from anon;
revoke all on public.estoque_alertas from anon;
revoke insert, update, delete on public.estoque_niveis from authenticated;
revoke insert, update, delete on public.estoque_alertas from authenticated;
grant all on public.estoque_niveis to service_role;
grant all on public.estoque_alertas to service_role;

-- ---------------------------------------------------------------------------
-- Quanto comprar: até o máximo; sem máximo, até 2× o mínimo (§6.3).
-- Espelho em TypeScript: `sugestaoDeCompra` (lib/clinica/estoque) — teste cobra os dois.
-- ---------------------------------------------------------------------------
create or replace function public.fn_estoque_sugestao_compra(p_saldo numeric, p_minimo numeric, p_maximo numeric)
returns numeric
language sql
immutable
set search_path to 'public'
as $$
  select greatest(0, ceil(coalesce(p_maximo, 2 * p_minimo) - p_saldo));
$$;

revoke execute on function public.fn_estoque_sugestao_compra(numeric, numeric, numeric) from public, anon;
grant execute on function public.fn_estoque_sugestao_compra(numeric, numeric, numeric) to authenticated, service_role;

-- Quantidade em pt-BR para o texto do aviso: 12 · 12,5 · 0,125
create or replace function public.fn_estoque_qtd_texto(p numeric)
returns text
language sql
immutable
set search_path to 'public'
as $$
  select replace(trim_scale(p)::text, '.', ',');
$$;

revoke execute on function public.fn_estoque_qtd_texto(numeric) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- O que vale AGORA: produto abaixo do mínimo; lote com saldo vencendo em até
-- 30 dias (R-EST-05) ou já vencido. Só CALCULA (stable, sem escrita).
-- ---------------------------------------------------------------------------
create or replace function public.fn_estoque_condicoes_alerta(p_org uuid, p_hoje date)
returns table (
  deposito_id uuid, produto_id uuid, lote_id uuid, tipo text,
  quantidade numeric, minimo numeric, maximo numeric, validade date,
  produto_nome text, unidade text, deposito_nome text, lote_codigo text
)
language sql
stable
set search_path to 'public'
as $$
  select n.deposito_id, n.produto_id, null::uuid, 'abaixo_minimo'::text,
         coalesce(p.quantidade, 0)::numeric, n.minimo::numeric, n.maximo::numeric, null::date,
         pr.nome, pr.unidade, d.nome, null::text
    from public.estoque_niveis n
    join public.clinica_produtos pr on pr.id = n.produto_id and pr.arquivado_em is null
    join public.estoque_depositos d on d.id = n.deposito_id and d.ativo
    left join public.estoque_posicoes p on p.deposito_id = n.deposito_id and p.produto_id = n.produto_id
   where n.organization_id = p_org
     and n.minimo > 0
     and coalesce(p.quantidade, 0) < n.minimo
  union all
  select s.deposito_id, s.produto_id, s.lote_id,
         case when s.validade < p_hoje then 'lote_vencido' else 'lote_vencendo' end,
         s.quantidade::numeric, null::numeric, null::numeric, s.validade,
         pr.nome, pr.unidade, d.nome, s.codigo
    from public.estoque_lote_saldos s
    join public.clinica_produtos pr on pr.id = s.produto_id and pr.arquivado_em is null
    join public.estoque_depositos d on d.id = s.deposito_id and d.ativo
   where s.organization_id = p_org
     and s.quantidade > 0
     and s.validade is not null
     and s.validade <= p_hoje + 30;
$$;

revoke execute on function public.fn_estoque_condicoes_alerta(uuid, date) from public, anon, authenticated;
grant execute on function public.fn_estoque_condicoes_alerta(uuid, date) to service_role;

-- ---------------------------------------------------------------------------
-- Reconciliação: abre o que passou a valer, fecha o que deixou de valer
-- ---------------------------------------------------------------------------
create or replace function public.fn_estoque_reconciliar_alertas(p_org uuid, p_agora timestamptz default now())
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_fuso text;
  v_hoje date;
  v_abertos integer := 0;
  v_resolvidos integer := 0;
  c record;
  v_alerta uuid;
  v_inbox uuid;
  v_titulo text;
  v_corpo text;
  v_kind text;
  v_severidade text;
  v_sugestao numeric;
begin
  -- Módulo conferido na tabela (o cron roda como serviço, sem usuário).
  if not exists (select 1 from public.organization_modules om
                  where om.organization_id = p_org and om.module = 'clinica_estoque' and om.status = 'active') then
    return jsonb_build_object('abertos', 0, 'resolvidos', 0, 'pulado', 'modulo_inativo');
  end if;

  -- Duas passadas da mesma org ao mesmo tempo (cron + alguém salvando um
  -- mínimo): a segunda não espera nem duplica — a próxima passada acerta.
  if not pg_try_advisory_xact_lock(hashtextextended('estoque_alertas:' || p_org::text, 0)) then
    return jsonb_build_object('abertos', 0, 'resolvidos', 0, 'pulado', 'em_andamento');
  end if;

  -- "Hoje" no fuso da clínica: o lote vence no dia de lá, não no UTC.
  select coalesce((select z.name from pg_timezone_names z where z.name = o.timezone limit 1), 'America/Sao_Paulo')
    into v_fuso
    from public.organizations o
   where o.id = p_org;
  v_hoje := (p_agora at time zone coalesce(v_fuso, 'America/Sao_Paulo'))::date;

  -- 1 · Fecha o que deixou de valer (e o aviso da Central junto).
  with fechados as (
    update public.estoque_alertas a
       set resolvido_em = p_agora
     where a.organization_id = p_org
       and a.resolvido_em is null
       and not exists (
         select 1 from public.fn_estoque_condicoes_alerta(p_org, v_hoje) k
          where k.deposito_id = a.deposito_id
            and k.produto_id = a.produto_id
            and k.tipo = a.tipo
            and k.lote_id is not distinct from a.lote_id
       )
    returning a.inbox_item_id
  ), central as (
    update public.agent_inbox_items i
       set status = 'resolved'
      from fechados f
     where i.id = f.inbox_item_id
       and i.organization_id = p_org
       and i.status <> 'resolved'
    returning i.id
  )
  select count(*) into v_resolvidos from fechados;

  -- 2 · Abre o que passou a valer (um por condição — índice único parcial).
  for c in
    select * from public.fn_estoque_condicoes_alerta(p_org, v_hoje) x
     where not exists (
       select 1 from public.estoque_alertas a
        where a.deposito_id = x.deposito_id
          and a.produto_id = x.produto_id
          and a.tipo = x.tipo
          and a.lote_id is not distinct from x.lote_id
          and a.resolvido_em is null
     )
     order by x.produto_nome, x.validade nulls first
  loop
    if c.tipo = 'abaixo_minimo' then
      v_sugestao := public.fn_estoque_sugestao_compra(c.quantidade, c.minimo, c.maximo);
      v_kind := 'estoque_abaixo_minimo';
      v_severidade := case when c.quantidade <= 0 then 'critical' else 'warn' end;
      v_titulo := left(case when c.quantidade <= 0 then 'Acabou o estoque: ' else 'Estoque baixo: ' end || c.produto_nome, 200);
      v_corpo := format(
        'Restam %s %s em "%s" e o mínimo é %s. Sugestão de compra: %s %s. '
        || 'Veja em Clínica → Estoque, aba Repor. Este aviso se fecha sozinho quando o saldo voltar ao mínimo.',
        public.fn_estoque_qtd_texto(c.quantidade), c.unidade, c.deposito_nome,
        public.fn_estoque_qtd_texto(c.minimo), public.fn_estoque_qtd_texto(v_sugestao), c.unidade);
    elsif c.tipo = 'lote_vencendo' then
      v_kind := 'estoque_lote_validade';
      v_severidade := 'warn';
      v_titulo := left(format('Lote %s de %s vence em %s', c.lote_codigo, c.produto_nome, to_char(c.validade, 'DD/MM/YYYY')), 200);
      v_corpo := format(
        'Ainda há %s %s deste lote em "%s". As saídas usam primeiro o lote que vence antes. '
        || 'Se não for usado até lá, registre a perda em Clínica → Estoque. '
        || 'Este aviso se fecha sozinho quando o lote zerar.',
        public.fn_estoque_qtd_texto(c.quantidade), c.unidade, c.deposito_nome);
    else
      v_kind := 'estoque_lote_validade';
      v_severidade := 'critical';
      v_titulo := left(format('Lote %s de %s venceu em %s', c.lote_codigo, c.produto_nome, to_char(c.validade, 'DD/MM/YYYY')), 200);
      v_corpo := format(
        'Há %s %s vencidos deste lote em "%s". Produto vencido não sai em venda nem em sessão: '
        || 'registre a perda em Clínica → Estoque para o saldo ficar certo. '
        || 'Este aviso se fecha sozinho quando o lote zerar.',
        public.fn_estoque_qtd_texto(c.quantidade), c.unidade, c.deposito_nome);
    end if;

    insert into public.estoque_alertas
      (organization_id, deposito_id, produto_id, lote_id, tipo, quantidade, minimo, validade, aberto_em)
    values (p_org, c.deposito_id, c.produto_id, c.lote_id, c.tipo, c.quantidade, c.minimo, c.validade, p_agora)
    on conflict do nothing
    returning id into v_alerta;

    if v_alerta is not null then
      insert into public.agent_inbox_items (organization_id, kind, severity, title, body, ref_kind, ref_id)
      values (p_org, v_kind, v_severidade, v_titulo, v_corpo, 'estoque_alerta', v_alerta)
      returning id into v_inbox;
      update public.estoque_alertas set inbox_item_id = v_inbox where id = v_alerta;
      v_abertos := v_abertos + 1;
    end if;
    v_alerta := null;
  end loop;

  return jsonb_build_object('abertos', v_abertos, 'resolvidos', v_resolvidos);
end;
$$;

revoke execute on function public.fn_estoque_reconciliar_alertas(uuid, timestamptz) from public, anon, authenticated;
grant execute on function public.fn_estoque_reconciliar_alertas(uuid, timestamptz) to service_role;

-- ---------------------------------------------------------------------------
-- Salvar o nível de um produto (gerente+). Reconcilia na hora: quem define o
-- mínimo vê o alerta (ou o fim dele) sem esperar o cron.
-- ---------------------------------------------------------------------------
create or replace function public.fn_estoque_nivel_salvar(p_org uuid, p_produto uuid, p_minimo numeric, p_maximo numeric)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_deposito uuid;
begin
  perform public.fn_estoque_exigir_acesso(p_org, 'manager');
  if not exists (select 1 from public.clinica_produtos
                  where id = p_produto and organization_id = p_org and arquivado_em is null) then
    raise exception 'estoque_produto_nao_encontrado' using errcode = 'P0002';
  end if;
  if p_minimo is null or p_minimo < 0 or p_minimo > 1000000
     or (p_maximo is not null and (p_maximo <= p_minimo or p_maximo > 1000000)) then
    raise exception 'estoque_nivel_invalido' using errcode = '23514';
  end if;

  v_deposito := public.fn_estoque_deposito_padrao(p_org);

  insert into public.estoque_niveis (deposito_id, produto_id, organization_id, minimo, maximo, updated_by)
  values (v_deposito, p_produto, p_org, p_minimo, p_maximo, auth.uid())
  on conflict (deposito_id, produto_id) do update
     set minimo = excluded.minimo,
         maximo = excluded.maximo,
         updated_at = now(),
         updated_by = excluded.updated_by;

  perform public.fn_estoque_reconciliar_alertas(p_org, now());

  return jsonb_build_object('produto_id', p_produto, 'minimo', p_minimo, 'maximo', p_maximo);
end;
$$;

revoke execute on function public.fn_estoque_nivel_salvar(uuid, uuid, numeric, numeric) from public, anon;
grant execute on function public.fn_estoque_nivel_salvar(uuid, uuid, numeric, numeric) to authenticated;

notify pgrst, 'reload schema';
