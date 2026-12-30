-- 0275 (era 0268; renumerada em 2026-12-30 por colisão com 0268_resgate_categoria — já rodada, conteúdo intocado) — Módulo Financeiro, Fase 1: lançamentos (ledger append-only) + anexos.
--
-- Spec: Claude Doc "Spec Técnica F1" §1.3, §1.4.
--
-- Tabelas:
--   fin_lancamentos          ledger append-only (sem UPDATE de valor/conta/categoria)
--   fin_lancamento_anexos    comprovantes (storage bucket fin-anexos)
--
-- Trigger:
--   trg_fin_lancamento_pago  emite 'fin_lancamento.pago' no event_log
--
-- Aditiva. Nenhum DROP.

-- ---------------------------------------------------------------------------
-- 1. fin_lancamentos
-- ---------------------------------------------------------------------------
create table if not exists public.fin_lancamentos (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  conta_id        uuid not null references public.fin_contas_bancarias(id),
  categoria_id    uuid references public.fin_plano_contas(id),
  tipo            text not null
    check (tipo in ('receita','despesa','transferencia','estorno')),
  descricao       text not null check (char_length(btrim(descricao)) between 3 and 500),
  valor_cents     bigint not null check (valor_cents > 0),
  currency        text not null default 'BRL' check (currency ~ '^[A-Z]{3}$'),
  data_competencia date not null,
  data_vencimento  date,
  data_pagamento   date,
  status          text not null default 'pendente'
    check (status in ('pendente','pago','cancelado')),
  forma_pagamento text
    check (forma_pagamento is null or forma_pagamento in
      ('pix','cartao_credito','cartao_debito','dinheiro',
       'boleto','transferencia','link','outro')),
  beneficiario    text,
  recorrencia_id  uuid references public.fin_recorrencias(id),
  estorno_de      uuid references public.fin_lancamentos(id),
  origem_tipo     text
    check (origem_tipo is null or origem_tipo in
      ('venda','sangria','caixa','manual','csv','agente_ia')),
  origem_id       uuid,
  observacoes     text,
  idempotency_key uuid not null,
  created_by      uuid references auth.users(id) on delete set null,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  constraint fin_lancamentos_estorno_ref
    check ((tipo = 'estorno') = (estorno_de is not null)),
  constraint fin_lancamentos_pago_tem_data
    check (status <> 'pago' or data_pagamento is not null)
);

comment on table public.fin_lancamentos is
  'Lançamentos financeiros — ledger append-only. UPDATE só em observacoes. Escrita só por fn_fin_*. Migration 0268.';

create unique index if not exists uq_fin_lancamentos_idempotency
  on public.fin_lancamentos (organization_id, idempotency_key);
create index if not exists idx_fin_lancamentos_org_competencia
  on public.fin_lancamentos (organization_id, data_competencia desc);
create index if not exists idx_fin_lancamentos_conta
  on public.fin_lancamentos (conta_id, data_competencia desc);
create index if not exists idx_fin_lancamentos_categoria
  on public.fin_lancamentos (categoria_id) where categoria_id is not null;
create index if not exists idx_fin_lancamentos_vencimento_pendente
  on public.fin_lancamentos (organization_id, data_vencimento)
  where status = 'pendente' and data_vencimento is not null;
create index if not exists idx_fin_lancamentos_estorno
  on public.fin_lancamentos (estorno_de) where estorno_de is not null;
create index if not exists idx_fin_lancamentos_origem
  on public.fin_lancamentos (organization_id, origem_tipo, origem_id)
  where origem_tipo is not null;

alter table public.fin_lancamentos enable row level security;

drop policy if exists fin_lancamentos_select on public.fin_lancamentos;
create policy fin_lancamentos_select on public.fin_lancamentos for select
  using (organization_id in (select public.fn_user_org_ids()));

revoke all on table public.fin_lancamentos from anon;

-- ---------------------------------------------------------------------------
-- 2. fin_lancamento_anexos
-- ---------------------------------------------------------------------------
create table if not exists public.fin_lancamento_anexos (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  lancamento_id   uuid not null references public.fin_lancamentos(id) on delete cascade,
  storage_path    text not null,
  nome_original   text not null,
  mime_type       text not null,
  tamanho_bytes   bigint not null check (tamanho_bytes > 0),
  created_by      uuid references auth.users(id) on delete set null,
  created_at      timestamptz not null default now()
);

comment on table public.fin_lancamento_anexos is
  'Anexos de comprovantes (foto/PDF). Bucket fin-anexos. Migration 0268.';

create index if not exists idx_fin_lancamento_anexos
  on public.fin_lancamento_anexos (lancamento_id);

alter table public.fin_lancamento_anexos enable row level security;

drop policy if exists fin_lancamento_anexos_select on public.fin_lancamento_anexos;
create policy fin_lancamento_anexos_select on public.fin_lancamento_anexos for select
  using (organization_id in (select public.fn_user_org_ids()));

revoke all on table public.fin_lancamento_anexos from anon;

-- ---------------------------------------------------------------------------
-- 3. Trigger: lançamento pago → event_log
-- ---------------------------------------------------------------------------
create or replace function public.fn_fin_lancamento_emite_pago()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $$
begin
  if new.status = 'pago' and (old.status is null or old.status <> 'pago') then
    insert into public.event_log (event_type, payload)
    values ('fin_lancamento.pago', jsonb_build_object(
      'lancamento_id', new.id,
      'organization_id', new.organization_id,
      'valor_cents', new.valor_cents,
      'tipo', new.tipo,
      'conta_id', new.conta_id
    ));
  end if;
  return new;
end;
$$;

drop trigger if exists trg_fin_lancamento_pago on public.fin_lancamentos;
create trigger trg_fin_lancamento_pago
  after insert or update of status on public.fin_lancamentos
  for each row execute function public.fn_fin_lancamento_emite_pago();

-- ---------------------------------------------------------------------------
-- 4. Storage bucket para anexos
-- ---------------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit)
values ('fin-anexos', 'fin-anexos', false, 5242880)
on conflict (id) do nothing;
