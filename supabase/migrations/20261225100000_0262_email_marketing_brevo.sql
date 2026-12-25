-- 0262 — E-mail marketing: conexão com a Brevo (lead da Brevo entra no CRM com tag).
--
-- Desenho (combinado com o dono do produto em 17/12 e 24/12):
--   * A Brevo é dona da comunicação: formulários, modelos, sequências e regras
--     automáticas ficam LÁ. O CRM não dispara e-mail em massa.
--   * Brevo → CRM: quem entra numa lista escolhida vira contato + lead no funil e
--     etapa escolhidos, com a TAG da lista. Duas vias que se completam:
--       - aviso em tempo real (webhook de marketing da Brevo, criado pelo CRM na
--         conexão) — ele só PEDE uma sincronização (`sync_pedido_em`); e
--       - consulta periódica (`GET /v3/contacts?modifiedSince=`, cron a cada minuto,
--         trabalha só quando há pedido ou a cada 10 min) — rede de segurança para
--         aviso perdido ou plano sem webhook.
--   * Descadastro, bounce e spam marcam o consentimento de marketing do contato
--     como revogado (`contacts.consent.marketing.revoked_at`).
--
-- O que nasce:
--   1. `email_marketing_conexoes`: uma por unidade e provedor. Chave cifrada
--      (`credential_encrypted`, mesmo cofre do webhook genérico), funil/etapa de
--      entrada, quais atributos da Brevo são nome e WhatsApp, cursor da consulta,
--      dados do webhook criado na Brevo (token guardado só como hash).
--   2. `email_marketing_listas`: as listas da conta, com a tag que cada uma dá e se
--      está ativa (só listas ativas trazem lead).
--   3. `email_marketing_contatos`: vínculo contato da Brevo ↔ contato/lead do CRM
--      (idempotência: o mesmo contato nunca vira dois leads).
--   4. Kind `email_marketing_falha` na Central: chave recusada ou sincronização
--      parada avisam o dono.
--
-- Acesso: nenhuma das três tabelas é lida ou escrita pelo navegador. As rotas
-- conferem o papel (`requireRole`) e usam o service role com filtro de org — a chave
-- cifrada nunca sai do servidor.

-- ---------------------------------------------------------------------------
-- 1. Kind novo na Central (lista inteira — doutrina #159)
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
    'estoque_transferencia',
    'clinica_conferencia',
    'email_marketing_falha',
    'other'
  ));

-- ---------------------------------------------------------------------------
-- 2. Tabelas
-- ---------------------------------------------------------------------------
create table if not exists public.email_marketing_conexoes (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  provider text not null check (provider in ('brevo')),
  credential_encrypted bytea not null,
  credential_last4 text,
  conta_email text,
  conta_nome text,
  status text not null default 'healthy' check (status in ('healthy', 'error', 'invalid')),
  last_error text,
  falhas_seguidas integer not null default 0 check (falhas_seguidas >= 0),
  pipeline_id uuid references public.crm_pipelines(id) on delete set null,
  stage_id uuid references public.crm_stages(id) on delete set null,
  campo_nome text check (campo_nome is null or char_length(campo_nome) between 1 and 100),
  campo_telefone text check (campo_telefone is null or char_length(campo_telefone) between 1 and 100),
  cursor_em timestamptz,
  cursor_offset integer not null default 0 check (cursor_offset >= 0),
  sync_pedido_em timestamptz,
  last_sync_at timestamptz,
  last_sync_stats jsonb not null default '{}'::jsonb,
  webhook_id text,
  webhook_path_token text unique,
  webhook_token_hash text,
  created_by_user_id uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, provider)
);

comment on table public.email_marketing_conexoes is
  'Conexão da unidade com a plataforma de e-mail marketing (Brevo). Chave cifrada; só o servidor lê. Migration 0262.';

create or replace trigger trg_email_marketing_conexoes_updated_at
  before update on public.email_marketing_conexoes
  for each row execute function public.fn_set_updated_at();

create table if not exists public.email_marketing_listas (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  conexao_id uuid not null references public.email_marketing_conexoes(id) on delete cascade,
  lista_externa_id bigint not null,
  nome text not null check (char_length(nome) between 1 and 200),
  tag text not null check (char_length(tag) between 1 and 60),
  ativa boolean not null default false,
  inscritos integer,
  atualizado_em timestamptz not null default now(),
  unique (conexao_id, lista_externa_id)
);

comment on table public.email_marketing_listas is
  'Listas da conta de e-mail marketing: a tag que cada uma dá ao lead e se traz lead (ativa). Migration 0262.';

create table if not exists public.email_marketing_contatos (
  conexao_id uuid not null references public.email_marketing_conexoes(id) on delete cascade,
  contato_externo_id bigint not null,
  organization_id uuid not null references public.organizations(id) on delete cascade,
  email text,
  contact_id uuid references public.contacts(id) on delete set null,
  lead_id uuid references public.crm_leads(id) on delete set null,
  listas bigint[] not null default '{}'::bigint[],
  modificado_em timestamptz,
  sincronizado_em timestamptz not null default now(),
  primary key (conexao_id, contato_externo_id)
);

comment on table public.email_marketing_contatos is
  'Vínculo contato da plataforma de e-mail ↔ contato/lead do CRM (o mesmo contato nunca vira dois leads). Migration 0262.';

create index if not exists idx_email_marketing_contatos_email
  on public.email_marketing_contatos (organization_id, lower(email));

create index if not exists idx_email_marketing_conexoes_fila
  on public.email_marketing_conexoes (last_sync_at nulls first)
  where status <> 'invalid';

alter table public.email_marketing_conexoes enable row level security;
alter table public.email_marketing_listas enable row level security;
alter table public.email_marketing_contatos enable row level security;

-- Só o service role (rotas com `requireRole` e o cron). Sem policy para
-- `authenticated`: o navegador não lê nem escreve, nem com a anon key.
revoke all on public.email_marketing_conexoes from anon, authenticated;
revoke all on public.email_marketing_listas from anon, authenticated;
revoke all on public.email_marketing_contatos from anon, authenticated;

notify pgrst, 'reload schema';
