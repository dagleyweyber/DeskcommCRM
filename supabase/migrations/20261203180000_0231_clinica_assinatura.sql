-- 0231 — Módulos Clínica, Fase 2d: envio do contrato pelo WhatsApp e assinatura.
--
-- Spec: docs/specs/clinica/SPEC-modulo-clinica-estetica.md §8; ADR-0006 (com a
-- emenda de 2026-12-03 sobre a prova de autoria). Só ACRESCENTA, mais o CHECK de
-- `clinica_contrato_eventos.tipo` (tabela do próprio módulo, 0230) que ganha tipos.
--
-- PROVA DE AUTORIA — por que NÃO é código enviado pela clínica:
--   o código sairia do WhatsApp DA CLÍNICA e ficaria no celular dela e no inbox;
--   a equipe o leria e, sabendo CPF e nascimento (foram ela que digitou), poderia
--   assinar pelo cliente. Aqui é o contrário: a página mostra um código e o
--   CLIENTE o manda do próprio WhatsApp para a conversa da clínica. Ninguém da
--   clínica consegue mandar mensagem a partir do número do cliente — a mensagem
--   recebida (direction = 'inbound') prova que quem assina tem o celular dele.
--   O banco procura essa mensagem sozinho (fn_clinica_assinatura_checar_confirmacao):
--   nada que o navegador mande é aceito como prova.
--
--   clinica_contrato_assinaturas          o pedido de assinatura (um por envio do link):
--                                         número usado, prazo, etapas e EVIDÊNCIAS.
--                                         Evidência gravada não muda (trigger).
--   clinica_contrato_assinatura_segredos  hash do token do link e o código de
--                                         confirmação. RLS sem policy: ninguém da
--                                         clínica lê; só o servidor (service role).
--
-- Funções:
--   fn_clinica_contrato_enviar            atendente+ (sessão): registra o envio.
--   fn_clinica_contrato_envio_resultado   atendente+: guarda o id da mensagem / erro.
--   fn_clinica_assinatura_*               SÓ service role: a página pública (sem
--                                         login) chama pelo servidor, com o hash do token.

-- ---------------------------------------------------------------------------
-- Eventos do contrato: tipos novos
-- ---------------------------------------------------------------------------
alter table public.clinica_contrato_eventos drop constraint if exists clinica_contrato_eventos_tipo_check;
alter table public.clinica_contrato_eventos add constraint clinica_contrato_eventos_tipo_check
  check (tipo in (
    'gerado', 'cancelado', 'enviado', 'envio_falhou', 'visualizado', 'codigo_enviado',
    'documento_conferido', 'confirmacao_solicitada', 'telefone_confirmado',
    'assinado', 'copia_enviada', 'expirado'
  ));

-- ---------------------------------------------------------------------------
-- Pedidos de assinatura
-- ---------------------------------------------------------------------------
create table if not exists public.clinica_contrato_assinaturas (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  contrato_id uuid not null references public.clinica_contratos(id),
  contact_id uuid not null references public.contacts(id),
  channel_session_id uuid not null references public.channel_sessions(id),
  conversation_id uuid not null references public.conversations(id),
  -- Provider do canal usado, copiado de channel_sessions (vocabulário aberto: a doutrina de canal
  -- proíbe o módulo de nomear providers; quem decide o que o canal permite é capabilitiesOf).
  canal_provider text not null,
  status text not null default 'ativo' check (status in ('ativo', 'assinado', 'substituido', 'cancelado')),
  expira_em timestamptz not null,
  envio_mensagem_id uuid,
  envio_erro text,
  visualizado_em timestamptz,
  documento_tentativas integer not null default 0 check (documento_tentativas >= 0),
  documento_conferido_em timestamptz,
  confirmacao_solicitada_em timestamptz,
  telefone_confirmado_em timestamptz,
  confirmacao_mensagem_id uuid,
  assinado_em timestamptz,
  aceite_texto text,
  ip text,
  user_agent text,
  documento_sha256_no_aceite text check (documento_sha256_no_aceite is null or documento_sha256_no_aceite ~ '^[0-9a-f]{64}$'),
  pdf_assinado_path text,
  pdf_assinado_sha256 text check (pdf_assinado_sha256 is null or pdf_assinado_sha256 ~ '^[0-9a-f]{64}$'),
  codigo_verificacao text check (codigo_verificacao is null or codigo_verificacao ~ '^[0-9A-F]{12}$'),
  enviado_por uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint clinica_contrato_assinaturas_assinado_completo check (
    status <> 'assinado' or (
      assinado_em is not null and aceite_texto is not null and documento_sha256_no_aceite is not null
      and documento_conferido_em is not null and telefone_confirmado_em is not null
      and confirmacao_mensagem_id is not null
    )
  )
);

comment on table public.clinica_contrato_assinaturas is
  'Pedido de assinatura do contrato (um por envio do link) com as evidências. Escrita só por função; evidência gravada não muda. Migration 0231.';

create unique index if not exists uq_clinica_assinaturas_ativa_por_contrato
  on public.clinica_contrato_assinaturas (contrato_id) where status = 'ativo';
create unique index if not exists uq_clinica_assinaturas_codigo_verificacao
  on public.clinica_contrato_assinaturas (codigo_verificacao) where codigo_verificacao is not null;
create index if not exists idx_clinica_assinaturas_contrato
  on public.clinica_contrato_assinaturas (contrato_id, created_at desc);

create table if not exists public.clinica_contrato_assinatura_segredos (
  assinatura_id uuid primary key references public.clinica_contrato_assinaturas(id) on delete cascade,
  organization_id uuid not null references public.organizations(id) on delete cascade,
  token_hash text not null check (token_hash ~ '^[0-9a-f]{64}$'),
  codigo_confirmacao text check (codigo_confirmacao is null or codigo_confirmacao ~ '^[0-9]{6}$'),
  created_at timestamptz not null default now()
);

comment on table public.clinica_contrato_assinatura_segredos is
  'Hash do token do link e código de confirmação. RLS SEM policy: ninguém da clínica lê (só service role). Migration 0231.';

create unique index if not exists uq_clinica_assinatura_segredos_token
  on public.clinica_contrato_assinatura_segredos (token_hash);

-- Identidade imutável; evidência gravada uma vez; estado só pela máquina.
create or replace function public.fn_clinica_assinatura_guarda()
returns trigger
language plpgsql
set search_path to 'public'
as $$
begin
  if new.organization_id is distinct from old.organization_id
     or new.contrato_id is distinct from old.contrato_id
     or new.contact_id is distinct from old.contact_id
     or new.channel_session_id is distinct from old.channel_session_id
     or new.conversation_id is distinct from old.conversation_id
     or new.canal_provider is distinct from old.canal_provider
     or new.expira_em is distinct from old.expira_em
     or new.created_at is distinct from old.created_at then
    raise exception 'clinica_assinatura_imutavel' using errcode = '55000';
  end if;

  if (old.envio_mensagem_id is not null and new.envio_mensagem_id is distinct from old.envio_mensagem_id)
     or (old.visualizado_em is not null and new.visualizado_em is distinct from old.visualizado_em)
     or (old.documento_conferido_em is not null and new.documento_conferido_em is distinct from old.documento_conferido_em)
     or (old.confirmacao_solicitada_em is not null and new.confirmacao_solicitada_em is distinct from old.confirmacao_solicitada_em)
     or (old.telefone_confirmado_em is not null and new.telefone_confirmado_em is distinct from old.telefone_confirmado_em)
     or (old.confirmacao_mensagem_id is not null and new.confirmacao_mensagem_id is distinct from old.confirmacao_mensagem_id)
     or (old.assinado_em is not null and new.assinado_em is distinct from old.assinado_em)
     or (old.aceite_texto is not null and new.aceite_texto is distinct from old.aceite_texto)
     or (old.ip is not null and new.ip is distinct from old.ip)
     or (old.user_agent is not null and new.user_agent is distinct from old.user_agent)
     or (old.documento_sha256_no_aceite is not null and new.documento_sha256_no_aceite is distinct from old.documento_sha256_no_aceite)
     or (old.pdf_assinado_path is not null and new.pdf_assinado_path is distinct from old.pdf_assinado_path)
     or (old.pdf_assinado_sha256 is not null and new.pdf_assinado_sha256 is distinct from old.pdf_assinado_sha256)
     or (old.codigo_verificacao is not null and new.codigo_verificacao is distinct from old.codigo_verificacao)
     or (old.documento_tentativas > new.documento_tentativas) then
    raise exception 'clinica_assinatura_evidencia_imutavel' using errcode = '55000';
  end if;

  if new.status is distinct from old.status
     and not (old.status = 'ativo' and new.status in ('assinado', 'substituido', 'cancelado')) then
    raise exception 'clinica_assinatura_transicao_invalida' using errcode = '55000';
  end if;
  return new;
end;
$$;

revoke execute on function public.fn_clinica_assinatura_guarda() from public, anon;

drop trigger if exists trg_clinica_assinatura_guarda on public.clinica_contrato_assinaturas;
create trigger trg_clinica_assinatura_guarda
  before update on public.clinica_contrato_assinaturas
  for each row execute function public.fn_clinica_assinatura_guarda();

alter table public.clinica_contrato_assinaturas enable row level security;
alter table public.clinica_contrato_assinatura_segredos enable row level security;

drop policy if exists clinica_contrato_assinaturas_select on public.clinica_contrato_assinaturas;
create policy clinica_contrato_assinaturas_select on public.clinica_contrato_assinaturas for select
  using (organization_id in (select public.fn_orgs_com_modulo('clinica_pacotes')));

-- Segredos: sem policy nenhuma — e sem grant, para não depender só da RLS.
revoke all on public.clinica_contrato_assinaturas from anon;
revoke insert, update, delete on public.clinica_contrato_assinaturas from authenticated;
revoke all on public.clinica_contrato_assinatura_segredos from anon, authenticated;

-- ---------------------------------------------------------------------------
-- Enviar o contrato (atendente+, sessão do usuário)
-- ---------------------------------------------------------------------------
-- O servidor gerou o token (256 bits) e manda só o hash. Confere: contrato vivo
-- da venda aguardando contrato; número da org, conectado e não arquivado;
-- conversa da org, do MESMO contato e número. Pedido anterior ativo vira
-- 'substituido' (o link antigo para de valer). Devolve { assinatura_id, expira_em }.
create or replace function public.fn_clinica_contrato_enviar(
  p_org uuid,
  p_contrato uuid,
  p_canal uuid,
  p_conversa uuid,
  p_token_hash text
)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_contrato record;
  v_canal record;
  v_horas integer;
  v_expira timestamptz;
  v_id uuid;
begin
  perform public.fn_clinica_exigir_acesso(p_org, 'agent');

  if p_token_hash is null or p_token_hash !~ '^[0-9a-f]{64}$' then
    raise exception 'clinica_assinatura_token_invalido' using errcode = '22023';
  end if;

  select c.id, c.status, c.contact_id, c.venda_id, v.status as venda_status
    into v_contrato
    from public.clinica_contratos c
    join public.clinica_vendas v on v.id = c.venda_id
   where c.id = p_contrato and c.organization_id = p_org
   for update of c;
  if not found then
    raise exception 'clinica_contrato_nao_encontrado' using errcode = 'P0002';
  end if;
  if v_contrato.status not in ('gerado', 'enviado', 'visualizado') or v_contrato.venda_status <> 'aguardando_contrato' then
    raise exception 'clinica_contrato_estado_invalido' using errcode = '55000';
  end if;

  select id, provider, status, archived_at into v_canal
    from public.channel_sessions
   where id = p_canal and organization_id = p_org;
  if not found or v_canal.archived_at is not null then
    raise exception 'clinica_canal_invalido' using errcode = '23514';
  end if;
  if v_canal.status <> 'WORKING' then
    raise exception 'clinica_canal_desconectado' using errcode = '55000';
  end if;

  if not exists (
    select 1 from public.conversations
     where id = p_conversa and organization_id = p_org
       and contact_id = v_contrato.contact_id and channel_session_id = p_canal and not is_group
  ) then
    raise exception 'clinica_conversa_invalida' using errcode = '23514';
  end if;

  select coalesce(
    (select contrato_link_validade_horas from public.clinica_configuracoes where organization_id = p_org), 72)
    into v_horas;
  v_expira := now() + make_interval(hours => v_horas);

  update public.clinica_contrato_assinaturas
     set status = 'substituido', updated_at = now()
   where contrato_id = p_contrato and organization_id = p_org and status = 'ativo';

  insert into public.clinica_contrato_assinaturas (
    organization_id, contrato_id, contact_id, channel_session_id, conversation_id,
    canal_provider, expira_em, enviado_por
  ) values (
    p_org, p_contrato, v_contrato.contact_id, p_canal, p_conversa, v_canal.provider, v_expira, auth.uid()
  )
  returning id into v_id;

  insert into public.clinica_contrato_assinatura_segredos (assinatura_id, organization_id, token_hash)
  values (v_id, p_org, p_token_hash);

  if v_contrato.status = 'gerado' then
    update public.clinica_contratos set status = 'enviado', updated_at = now() where id = p_contrato;
  end if;

  insert into public.clinica_contrato_eventos (organization_id, contrato_id, tipo, payload, ator_user_id)
  values (p_org, p_contrato, 'enviado',
          jsonb_build_object('assinatura_id', v_id, 'canal_id', p_canal, 'provider', v_canal.provider, 'expira_em', v_expira),
          auth.uid());

  return jsonb_build_object('assinatura_id', v_id, 'expira_em', v_expira);
end;
$$;

revoke execute on function public.fn_clinica_contrato_enviar(uuid, uuid, uuid, uuid, text) from public, anon;
grant execute on function public.fn_clinica_contrato_enviar(uuid, uuid, uuid, uuid, text) to authenticated;

-- Resultado do envio da mensagem (id da mensagem ou erro).
create or replace function public.fn_clinica_contrato_envio_resultado(
  p_org uuid,
  p_assinatura uuid,
  p_mensagem uuid,
  p_erro text
)
returns void
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_contrato uuid;
begin
  perform public.fn_clinica_exigir_acesso(p_org, 'agent');
  update public.clinica_contrato_assinaturas
     set envio_mensagem_id = coalesce(envio_mensagem_id, p_mensagem),
         envio_erro = case when p_mensagem is null then left(coalesce(p_erro, 'falha no envio'), 500) else null end,
         updated_at = now()
   where id = p_assinatura and organization_id = p_org
  returning contrato_id into v_contrato;
  if v_contrato is null then
    raise exception 'clinica_assinatura_nao_encontrada' using errcode = 'P0002';
  end if;
  if p_mensagem is null then
    insert into public.clinica_contrato_eventos (organization_id, contrato_id, tipo, payload, ator_user_id)
    values (p_org, v_contrato, 'envio_falhou', jsonb_build_object('assinatura_id', p_assinatura, 'erro', left(coalesce(p_erro, ''), 500)), auth.uid());
  end if;
end;
$$;

revoke execute on function public.fn_clinica_contrato_envio_resultado(uuid, uuid, uuid, text) from public, anon;
grant execute on function public.fn_clinica_contrato_envio_resultado(uuid, uuid, uuid, text) to authenticated;

-- ---------------------------------------------------------------------------
-- Página pública (SÓ service role; o servidor chama com o hash do token)
-- ---------------------------------------------------------------------------

-- Abre o pedido: devolve o estado e marca a 1ª visualização.
create or replace function public.fn_clinica_assinatura_abrir(p_token_hash text)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v record;
  v_estado text;
begin
  select a.*, c.status as contrato_status, c.pdf_sha256, c.venda_id
    into v
    from public.clinica_contrato_assinatura_segredos s
    join public.clinica_contrato_assinaturas a on a.id = s.assinatura_id
    join public.organization_modules om on om.organization_id = a.organization_id and om.module = 'clinica_pacotes' and om.status = 'active'
    join public.clinica_contratos c on c.id = a.contrato_id
   where s.token_hash = p_token_hash
   for update of a;
  if not found then
    return jsonb_build_object('estado', 'invalido');
  end if;

  v_estado := case
    when v.status = 'assinado' then 'assinado'
    when v.status <> 'ativo' or v.contrato_status = 'cancelado' then 'substituido'
    when v.expira_em <= now() then 'expirado'
    else 'ativo'
  end;

  if v_estado = 'ativo' and v.visualizado_em is null then
    update public.clinica_contrato_assinaturas set visualizado_em = now(), updated_at = now() where id = v.id;
    if v.contrato_status = 'enviado' then
      update public.clinica_contratos set status = 'visualizado', updated_at = now() where id = v.contrato_id;
    end if;
    insert into public.clinica_contrato_eventos (organization_id, contrato_id, tipo, payload)
    values (v.organization_id, v.contrato_id, 'visualizado', jsonb_build_object('assinatura_id', v.id));
  end if;

  return jsonb_build_object(
    'estado', v_estado,
    'assinatura_id', v.id,
    'organization_id', v.organization_id,
    'contrato_id', v.contrato_id,
    'venda_id', v.venda_id,
    'contact_id', v.contact_id,
    'channel_session_id', v.channel_session_id,
    'conversation_id', v.conversation_id,
    'expira_em', v.expira_em,
    'documento_conferido', v.documento_conferido_em is not null,
    'documento_tentativas', v.documento_tentativas,
    'confirmacao_solicitada', v.confirmacao_solicitada_em is not null,
    'telefone_confirmado', v.telefone_confirmado_em is not null,
    'assinado_em', v.assinado_em,
    'pdf_sha256', v.pdf_sha256,
    'pdf_assinado_path', v.pdf_assinado_path,
    'codigo_verificacao', v.codigo_verificacao
  );
end;
$$;

revoke execute on function public.fn_clinica_assinatura_abrir(text) from public, anon, authenticated;
grant execute on function public.fn_clinica_assinatura_abrir(text) to service_role;

-- Confere CPF (hash HMAC, calculado no servidor) e nascimento com o cadastro.
-- Máximo 5 tentativas: depois disso o link trava (a clínica reenvia).
-- Erro do cliente NÃO é exceção (a exceção desfaria a contagem): volta { ok, restantes }.
create or replace function public.fn_clinica_assinatura_conferir_documento(
  p_token_hash text,
  p_cpf_hash text,
  p_nascimento date
)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v record;
  v_ok boolean;
begin
  select a.id, a.organization_id, a.contrato_id, a.status, a.expira_em, a.documento_tentativas,
         a.documento_conferido_em, ct.cpf_hash, ct.birthdate
    into v
    from public.clinica_contrato_assinatura_segredos s
    join public.clinica_contrato_assinaturas a on a.id = s.assinatura_id
    join public.organization_modules om on om.organization_id = a.organization_id and om.module = 'clinica_pacotes' and om.status = 'active'
    join public.contacts ct on ct.id = a.contact_id
   where s.token_hash = p_token_hash
   for update of a;
  if not found or v.status <> 'ativo' or v.expira_em <= now() then
    return jsonb_build_object('ok', false, 'motivo', 'link_invalido');
  end if;
  if v.documento_conferido_em is not null then
    return jsonb_build_object('ok', true);
  end if;
  if v.documento_tentativas >= 5 then
    return jsonb_build_object('ok', false, 'motivo', 'bloqueado', 'restantes', 0);
  end if;

  v_ok := v.cpf_hash is not null and v.birthdate is not null
          and v.cpf_hash = p_cpf_hash and v.birthdate = p_nascimento;

  update public.clinica_contrato_assinaturas
     set documento_tentativas = documento_tentativas + 1,
         documento_conferido_em = case when v_ok then now() else documento_conferido_em end,
         updated_at = now()
   where id = v.id;

  if v_ok then
    insert into public.clinica_contrato_eventos (organization_id, contrato_id, tipo, payload)
    values (v.organization_id, v.contrato_id, 'documento_conferido', jsonb_build_object('assinatura_id', v.id));
    return jsonb_build_object('ok', true);
  end if;
  return jsonb_build_object('ok', false, 'motivo', 'nao_confere', 'restantes', greatest(0, 4 - v.documento_tentativas));
end;
$$;

revoke execute on function public.fn_clinica_assinatura_conferir_documento(text, text, date) from public, anon, authenticated;
grant execute on function public.fn_clinica_assinatura_conferir_documento(text, text, date) to service_role;

-- Gera (uma vez) o código de 6 dígitos que o CLIENTE vai mandar do WhatsApp dele.
-- Chamar de novo devolve o MESMO código (a página pode recarregar).
create or replace function public.fn_clinica_assinatura_pedir_confirmacao(p_token_hash text)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v record;
  v_codigo text;
begin
  select a.id, a.organization_id, a.contrato_id, a.status, a.expira_em, a.documento_conferido_em,
         s.codigo_confirmacao
    into v
    from public.clinica_contrato_assinatura_segredos s
    join public.clinica_contrato_assinaturas a on a.id = s.assinatura_id
    join public.organization_modules om on om.organization_id = a.organization_id and om.module = 'clinica_pacotes' and om.status = 'active'
   where s.token_hash = p_token_hash
   for update of a;
  if not found or v.status <> 'ativo' or v.expira_em <= now() then
    return jsonb_build_object('ok', false, 'motivo', 'link_invalido');
  end if;
  if v.documento_conferido_em is null then
    return jsonb_build_object('ok', false, 'motivo', 'documento_pendente');
  end if;
  if v.codigo_confirmacao is not null then
    return jsonb_build_object('ok', true, 'codigo', v.codigo_confirmacao);
  end if;

  v_codigo := lpad((abs((('x' || encode(extensions.gen_random_bytes(4), 'hex'))::bit(32)::bigint)) % 1000000)::text, 6, '0');

  update public.clinica_contrato_assinatura_segredos set codigo_confirmacao = v_codigo where assinatura_id = v.id;
  update public.clinica_contrato_assinaturas
     set confirmacao_solicitada_em = now(), updated_at = now()
   where id = v.id;
  insert into public.clinica_contrato_eventos (organization_id, contrato_id, tipo, payload)
  values (v.organization_id, v.contrato_id, 'confirmacao_solicitada', jsonb_build_object('assinatura_id', v.id));

  return jsonb_build_object('ok', true, 'codigo', v_codigo);
end;
$$;

revoke execute on function public.fn_clinica_assinatura_pedir_confirmacao(text) from public, anon, authenticated;
grant execute on function public.fn_clinica_assinatura_pedir_confirmacao(text) to service_role;

-- Procura, NO BANCO, a mensagem do cliente com o código: recebida (inbound), na
-- conversa do pedido, depois do pedido de confirmação. Achou → telefone confirmado.
create or replace function public.fn_clinica_assinatura_checar_confirmacao(p_token_hash text)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v record;
  v_msg uuid;
begin
  select a.id, a.organization_id, a.contrato_id, a.status, a.expira_em, a.conversation_id,
         a.confirmacao_solicitada_em, a.telefone_confirmado_em, s.codigo_confirmacao
    into v
    from public.clinica_contrato_assinatura_segredos s
    join public.clinica_contrato_assinaturas a on a.id = s.assinatura_id
    join public.organization_modules om on om.organization_id = a.organization_id and om.module = 'clinica_pacotes' and om.status = 'active'
   where s.token_hash = p_token_hash
   for update of a;
  if not found or v.status <> 'ativo' or v.expira_em <= now() then
    return jsonb_build_object('confirmado', false, 'motivo', 'link_invalido');
  end if;
  if v.telefone_confirmado_em is not null then
    return jsonb_build_object('confirmado', true);
  end if;
  if v.codigo_confirmacao is null then
    return jsonb_build_object('confirmado', false, 'motivo', 'sem_pedido');
  end if;

  select m.id into v_msg
    from public.messages m
   where m.conversation_id = v.conversation_id
     and m.organization_id = v.organization_id
     and m.direction = 'inbound'
     and m.sent_at >= v.confirmacao_solicitada_em - interval '1 minute'
     and m.body is not null
     and regexp_replace(m.body, '\D', '', 'g') like '%' || v.codigo_confirmacao || '%'
   order by m.sent_at asc
   limit 1;

  if v_msg is null then
    return jsonb_build_object('confirmado', false, 'motivo', 'aguardando');
  end if;

  update public.clinica_contrato_assinaturas
     set telefone_confirmado_em = now(), confirmacao_mensagem_id = v_msg, updated_at = now()
   where id = v.id;
  insert into public.clinica_contrato_eventos (organization_id, contrato_id, tipo, payload)
  values (v.organization_id, v.contrato_id, 'telefone_confirmado', jsonb_build_object('assinatura_id', v.id, 'mensagem_id', v_msg));
  return jsonb_build_object('confirmado', true);
end;
$$;

revoke execute on function public.fn_clinica_assinatura_checar_confirmacao(text) from public, anon, authenticated;
grant execute on function public.fn_clinica_assinatura_checar_confirmacao(text) to service_role;

-- Assina: confere etapas, cláusula EXATA da versão e o hash do PDF que o cliente
-- leu. Contrato → assinado; venda → confirmada (o trigger da 0229 emite o evento
-- que marca o lead como ganho). Devolve ids para o servidor montar o PDF final.
create or replace function public.fn_clinica_assinatura_assinar(
  p_token_hash text,
  p_aceite text,
  p_ip text,
  p_user_agent text,
  p_documento_sha256 text
)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v record;
  v_codigo text;
begin
  select a.*, c.pdf_sha256, c.venda_id, c.status as contrato_status, mv.clausula_aceite
    into v
    from public.clinica_contrato_assinatura_segredos s
    join public.clinica_contrato_assinaturas a on a.id = s.assinatura_id
    join public.organization_modules om on om.organization_id = a.organization_id and om.module = 'clinica_pacotes' and om.status = 'active'
    join public.clinica_contratos c on c.id = a.contrato_id
    join public.clinica_contrato_modelo_versoes mv on mv.id = c.modelo_versao_id
   where s.token_hash = p_token_hash
   for update of a, c;
  if not found then
    raise exception 'clinica_link_invalido' using errcode = 'P0002';
  end if;
  if v.status = 'assinado' then
    return jsonb_build_object('assinatura_id', v.id, 'contrato_id', v.contrato_id, 'venda_id', v.venda_id,
                              'organization_id', v.organization_id, 'codigo_verificacao', v.codigo_verificacao,
                              'ja_assinado', true);
  end if;
  if v.status <> 'ativo' or v.expira_em <= now() then
    raise exception 'clinica_link_invalido' using errcode = '55000';
  end if;
  if v.documento_conferido_em is null or v.telefone_confirmado_em is null then
    raise exception 'clinica_assinatura_etapa_pendente' using errcode = '55000';
  end if;
  if btrim(coalesce(p_aceite, '')) <> btrim(v.clausula_aceite) then
    raise exception 'clinica_assinatura_aceite_divergente' using errcode = '23514';
  end if;
  if p_documento_sha256 is distinct from v.pdf_sha256 then
    raise exception 'clinica_assinatura_documento_divergente' using errcode = '23514';
  end if;

  -- O código de verificação nasce aqui: ele vai impresso (com QR) no relatório
  -- de assinatura, que o servidor monta DEPOIS desta função.
  loop
    v_codigo := upper(encode(extensions.gen_random_bytes(6), 'hex'));
    exit when not exists (select 1 from public.clinica_contrato_assinaturas where codigo_verificacao = v_codigo);
  end loop;

  update public.clinica_contrato_assinaturas
     set status = 'assinado', assinado_em = now(), aceite_texto = btrim(v.clausula_aceite),
         ip = left(p_ip, 100), user_agent = left(p_user_agent, 500),
         documento_sha256_no_aceite = p_documento_sha256, codigo_verificacao = v_codigo, updated_at = now()
   where id = v.id;

  update public.clinica_contratos set status = 'assinado', updated_at = now() where id = v.contrato_id;

  update public.clinica_vendas
     set status = 'confirmada', confirmada_em = now(), updated_at = now()
   where id = v.venda_id and status = 'aguardando_contrato';

  insert into public.clinica_contrato_eventos (organization_id, contrato_id, tipo, payload)
  values (v.organization_id, v.contrato_id, 'assinado',
          jsonb_build_object('assinatura_id', v.id, 'ip', left(p_ip, 100), 'documento_sha256', p_documento_sha256));

  return jsonb_build_object('assinatura_id', v.id, 'contrato_id', v.contrato_id, 'venda_id', v.venda_id,
                            'organization_id', v.organization_id, 'codigo_verificacao', v_codigo, 'ja_assinado', false);
end;
$$;

revoke execute on function public.fn_clinica_assinatura_assinar(text, text, text, text, text) from public, anon, authenticated;
grant execute on function public.fn_clinica_assinatura_assinar(text, text, text, text, text) to service_role;

-- Registra o PDF final (original + relatório de assinatura), conferindo que o
-- objeto existe no bucket com o nome que o hash exige.
create or replace function public.fn_clinica_assinatura_registrar_pdf(p_assinatura uuid, p_sha256 text)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v record;
  v_path text;
begin
  select a.id, a.organization_id, a.status, a.pdf_assinado_path, a.codigo_verificacao, c.venda_id
    into v
    from public.clinica_contrato_assinaturas a
    join public.clinica_contratos c on c.id = a.contrato_id
   where a.id = p_assinatura
   for update of a;
  if not found or v.status <> 'assinado' then
    raise exception 'clinica_assinatura_nao_assinada' using errcode = '55000';
  end if;
  if v.pdf_assinado_path is not null then
    return jsonb_build_object('codigo_verificacao', v.codigo_verificacao, 'ja_registrado', true);
  end if;
  if p_sha256 is null or p_sha256 !~ '^[0-9a-f]{64}$' then
    raise exception 'clinica_contrato_hash_invalido' using errcode = '22023';
  end if;
  v_path := v.organization_id::text || '/' || v.venda_id::text || '/assinado-' || p_sha256 || '.pdf';
  if not exists (select 1 from storage.objects where bucket_id = 'contratos' and name = v_path) then
    raise exception 'clinica_contrato_pdf_ausente' using errcode = '23514';
  end if;

  update public.clinica_contrato_assinaturas
     set pdf_assinado_path = v_path, pdf_assinado_sha256 = p_sha256, updated_at = now()
   where id = v.id;
  return jsonb_build_object('codigo_verificacao', v.codigo_verificacao, 'ja_registrado', false);
end;
$$;

revoke execute on function public.fn_clinica_assinatura_registrar_pdf(uuid, text) from public, anon, authenticated;
grant execute on function public.fn_clinica_assinatura_registrar_pdf(uuid, text) to service_role;
