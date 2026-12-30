-- 0274 (era 0267; renumerada em 2026-12-30 por colisão com 0267_resgate_envio — já rodada, conteúdo intocado) — Módulo Financeiro, Fase 1: tabelas-base + função de acesso.
--
-- Spec: Claude Doc "Spec Técnica F1 — Módulo Financeiro" §1, §2.
-- Briefing v0.3 aprovado 2026-12-29.
--
-- Tabelas criadas:
--   fin_plano_contas       plano de contas hierárquico (pai→filho)
--   fin_contas_bancarias   contas, caixas, carteiras
--   fin_recorrencias       despesas/receitas recorrentes
--   fin_orcamento          orçamento mensal por categoria
--
-- Função:
--   fn_fin_exigir_acesso   clone de fn_clinica_exigir_acesso p/ módulo 'financeiro'
--
-- ⚠️ ESCRITA SÓ POR FUNÇÃO. Nenhuma tabela tem INSERT/UPDATE/DELETE para
-- `authenticated`: tudo passa por SECURITY DEFINER (fn_fin_*).
-- Aditiva: só CREATE TABLE IF NOT EXISTS, CREATE INDEX IF NOT EXISTS,
-- CREATE OR REPLACE FUNCTION. Nenhum DROP (exceto DROP CONSTRAINT do CHECK).

-- ---------------------------------------------------------------------------
-- 0. Adicionar 'financeiro' ao CHECK de organization_modules.module
-- ---------------------------------------------------------------------------
alter table public.organization_modules
  drop constraint if exists organization_modules_module_check;
alter table public.organization_modules
  add constraint organization_modules_module_check
    check (module in ('clinica_pacotes', 'clinica_estoque', 'financeiro'));

-- ---------------------------------------------------------------------------
-- 1. fin_plano_contas
-- ---------------------------------------------------------------------------
create table if not exists public.fin_plano_contas (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  parent_id       uuid references public.fin_plano_contas(id),
  codigo          text not null,
  nome            text not null check (char_length(btrim(nome)) between 2 and 120),
  tipo            text not null check (tipo in ('despesa','receita')),
  natureza        text not null check (natureza in ('fixa','variavel')),
  ativa           boolean not null default true,
  posicao         integer not null default 0,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);

comment on table public.fin_plano_contas is
  'Plano de contas hierárquico (pai→filho). Escrita só por fn_fin_*. Migration 0267.';

create unique index if not exists uq_fin_plano_contas_codigo
  on public.fin_plano_contas (organization_id, lower(btrim(codigo)))
  where ativa = true;
create index if not exists idx_fin_plano_contas_pai
  on public.fin_plano_contas (organization_id, parent_id);

alter table public.fin_plano_contas enable row level security;

drop policy if exists fin_plano_contas_select on public.fin_plano_contas;
create policy fin_plano_contas_select on public.fin_plano_contas for select
  using (organization_id in (select public.fn_user_org_ids()));

revoke all on table public.fin_plano_contas from anon;

-- ---------------------------------------------------------------------------
-- 2. fin_contas_bancarias
-- ---------------------------------------------------------------------------
create table if not exists public.fin_contas_bancarias (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  nome            text not null check (char_length(btrim(nome)) between 2 and 120),
  tipo            text not null
    check (tipo in ('corrente','poupanca','caixa','cartao_credito','carteira_digital')),
  banco           text,
  agencia         text,
  numero_conta    text,
  saldo_inicial_cents bigint not null default 0,
  currency        text not null default 'BRL' check (currency ~ '^[A-Z]{3}$'),
  ativa           boolean not null default true,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);

comment on table public.fin_contas_bancarias is
  'Contas bancárias, caixas e carteiras. Escrita só por fn_fin_*. Migration 0267.';

create unique index if not exists uq_fin_contas_bancarias_nome
  on public.fin_contas_bancarias (organization_id, lower(btrim(nome)))
  where ativa = true;
create index if not exists idx_fin_contas_bancarias_org
  on public.fin_contas_bancarias (organization_id) where ativa = true;

alter table public.fin_contas_bancarias enable row level security;

drop policy if exists fin_contas_bancarias_select on public.fin_contas_bancarias;
create policy fin_contas_bancarias_select on public.fin_contas_bancarias for select
  using (organization_id in (select public.fn_user_org_ids()));

revoke all on table public.fin_contas_bancarias from anon;

-- ---------------------------------------------------------------------------
-- 3. fin_recorrencias
-- ---------------------------------------------------------------------------
create table if not exists public.fin_recorrencias (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  conta_id        uuid not null references public.fin_contas_bancarias(id),
  categoria_id    uuid references public.fin_plano_contas(id),
  tipo            text not null check (tipo in ('receita','despesa')),
  descricao       text not null check (char_length(btrim(descricao)) between 3 and 200),
  valor_cents     bigint not null check (valor_cents > 0),
  currency        text not null default 'BRL' check (currency ~ '^[A-Z]{3}$'),
  dia_vencimento  integer not null check (dia_vencimento between 1 and 31),
  inicio          date not null,
  fim             date,
  ativa           boolean not null default true,
  beneficiario    text,
  observacoes     text,
  created_by      uuid references auth.users(id) on delete set null,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  constraint fin_recorrencias_periodo check (fim is null or fim >= inicio)
);

comment on table public.fin_recorrencias is
  'Despesas/receitas recorrentes. Cron gera lançamentos pendentes. Escrita só por fn_fin_*. Migration 0267.';

create index if not exists idx_fin_recorrencias_org
  on public.fin_recorrencias (organization_id) where ativa = true;

alter table public.fin_recorrencias enable row level security;

drop policy if exists fin_recorrencias_select on public.fin_recorrencias;
create policy fin_recorrencias_select on public.fin_recorrencias for select
  using (organization_id in (select public.fn_user_org_ids()));

revoke all on table public.fin_recorrencias from anon;

-- ---------------------------------------------------------------------------
-- 4. fin_orcamento
-- ---------------------------------------------------------------------------
create table if not exists public.fin_orcamento (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  categoria_id    uuid not null references public.fin_plano_contas(id),
  ano             integer not null check (ano between 2020 and 2099),
  mes             integer not null check (mes between 1 and 12),
  previsto_cents  bigint not null default 0 check (previsto_cents >= 0),
  currency        text not null default 'BRL' check (currency ~ '^[A-Z]{3}$'),
  observacoes     text,
  created_by      uuid references auth.users(id) on delete set null,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);

comment on table public.fin_orcamento is
  'Orçamento mensal por categoria (previsão). Realizado = sum dos lançamentos. Migration 0267.';

create unique index if not exists uq_fin_orcamento_mes
  on public.fin_orcamento (organization_id, categoria_id, ano, mes);

alter table public.fin_orcamento enable row level security;

drop policy if exists fin_orcamento_select on public.fin_orcamento;
create policy fin_orcamento_select on public.fin_orcamento for select
  using (organization_id in (select public.fn_user_org_ids()));

revoke all on table public.fin_orcamento from anon;

-- ---------------------------------------------------------------------------
-- 5. fn_fin_exigir_acesso — porta de entrada (clone de fn_clinica_exigir_acesso)
-- ---------------------------------------------------------------------------
create or replace function public.fn_fin_exigir_acesso(p_org uuid, p_min text)
returns text
language plpgsql
stable
security definer
set search_path to 'public'
as $$
declare
  v_papel text;
  v_nivel int;
  v_min int;
begin
  if auth.uid() is null then
    raise exception 'fin_sem_sessao' using errcode = '42501';
  end if;
  if not exists (
    select 1 from public.organization_modules
     where organization_id = p_org and module = 'financeiro' and status = 'active'
  ) then
    raise exception 'fin_modulo_inativo' using errcode = 'P0002';
  end if;

  if public.fn_is_platform_admin() then
    v_papel := 'admin';
  else
    v_papel := public.fn_user_role_in_org(p_org);
  end if;

  v_nivel := case v_papel when 'agent' then 2 when 'manager' then 3 when 'admin' then 4 else 0 end;
  v_min := case p_min when 'agent' then 2 when 'manager' then 3 when 'admin' then 4 else 99 end;
  if v_nivel < v_min then
    raise exception 'fin_sem_permissao' using errcode = '42501';
  end if;
  return v_papel;
end;
$$;

revoke execute on function public.fn_fin_exigir_acesso(uuid, text) from public, anon, authenticated;
