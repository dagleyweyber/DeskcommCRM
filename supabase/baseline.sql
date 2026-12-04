


SET statement_timeout = 0;
SET lock_timeout = 0;
SET idle_in_transaction_session_timeout = 0;
SET client_encoding = 'UTF8';
SET standard_conforming_strings = on;
SELECT pg_catalog.set_config('search_path', '', false);
SET check_function_bodies = false;
SET xmloption = content;
SET client_min_messages = warning;
SET row_security = off;


CREATE SCHEMA IF NOT EXISTS "public";


ALTER SCHEMA "public" OWNER TO "pg_database_owner";


COMMENT ON SCHEMA "public" IS 'DeskcommCRM v0.1 - Migration 0001 platform_base applied 2026-04-28';



CREATE OR REPLACE FUNCTION "public"."activate_kb_version"("p_agent_id" "uuid", "p_version_id" "uuid") RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $$
declare
  v_org uuid;
  v_version_org uuid;
begin
  select organization_id into v_org from public.ai_agents where id = p_agent_id;
  if v_org is null then
    raise exception 'agent_not_found' using errcode = 'P0002';
  end if;

  select organization_id into v_version_org
    from public.ai_knowledge_versions
   where id = p_version_id and agent_id = p_agent_id;
  if v_version_org is null or v_version_org <> v_org then
    raise exception 'kb_version_not_found_or_cross_tenant' using errcode = '42501';
  end if;

  update public.ai_knowledge_versions
     set is_active = false
   where agent_id = p_agent_id and id <> p_version_id and is_active = true;

  update public.ai_knowledge_versions
     set is_active = true,
         activated_at = coalesce(activated_at, now())
   where id = p_version_id;

  update public.ai_agents
     set active_kb_version_id = p_version_id,
         updated_at = now()
   where id = p_agent_id;
end$$;


ALTER FUNCTION "public"."activate_kb_version"("p_agent_id" "uuid", "p_version_id" "uuid") OWNER TO "postgres";


COMMENT ON FUNCTION "public"."activate_kb_version"("p_agent_id" "uuid", "p_version_id" "uuid") IS 'Atomically activate a knowledge_version for an agent. Validates tenant scope.';



CREATE OR REPLACE FUNCTION "public"."emit_event"("p_event_type" "text", "p_entity_kind" "text", "p_entity_id" "uuid", "p_payload" "jsonb" DEFAULT '{}'::"jsonb", "p_metadata" "jsonb" DEFAULT '{}'::"jsonb", "p_organization_id" "uuid" DEFAULT NULL::"uuid") RETURNS "uuid"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
declare
  v_org_id uuid;
  v_event_id uuid;
begin
  v_org_id := p_organization_id;
  if v_org_id is null then
    -- Try to resolve from caller's first org (best-effort; trigger callers MUST pass it)
    select organization_id into v_org_id
      from public.user_organizations
      where user_id = auth.uid() and revoked_at is null
      limit 1;
  end if;
  if v_org_id is null then
    raise exception 'emit_event: organization_id obrigatorio';
  end if;

  insert into public.event_log
    (organization_id, event_type, entity_kind, entity_id, payload, metadata)
  values
    (v_org_id, p_event_type, p_entity_kind, p_entity_id,
     coalesce(p_payload, '{}'::jsonb),
     coalesce(p_metadata, '{}'::jsonb)
       || jsonb_build_object('emitted_at', extract(epoch from now())))
  returning id into v_event_id;

  return v_event_id;
end $$;


ALTER FUNCTION "public"."emit_event"("p_event_type" "text", "p_entity_kind" "text", "p_entity_id" "uuid", "p_payload" "jsonb", "p_metadata" "jsonb", "p_organization_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."fn_audit_log_row"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
declare
  v_action text;
  v_org    uuid;
begin
  if tg_op = 'INSERT' then
    v_action := tg_table_name || '.created';
    v_org    := new.organization_id;
  elsif tg_op = 'UPDATE' then
    v_action := tg_table_name || '.updated';
    v_org    := new.organization_id;
  elsif tg_op = 'DELETE' then
    v_action := tg_table_name || '.deleted';
    v_org    := old.organization_id;
  end if;

  insert into public.api_audit_log (organization_id, actor_user_id, action, resource_type, resource_id, metadata)
  values (
    v_org,
    auth.uid(),
    v_action,
    tg_table_name,
    coalesce(new.id, old.id),
    case when tg_op = 'UPDATE'
      then jsonb_build_object('changed_fields', '[diff suppressed in v0.1]')
      else '{}'::jsonb
    end
  );

  return coalesce(new, old);
end$$;


ALTER FUNCTION "public"."fn_audit_log_row"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."fn_crm_lead_close_on_stage"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    SET "search_path" TO 'public', 'pg_temp'
    AS $$
declare
  v_is_won  boolean;
  v_is_lost boolean;
begin
  if tg_op = 'UPDATE'
     and new.stage_id is not distinct from old.stage_id
     and new.status   is not distinct from old.status then
    return new;
  end if;

  select is_won, is_lost into v_is_won, v_is_lost
    from public.crm_stages where id = new.stage_id;

  if v_is_won then
    new.status := 'won';
    new.closed_at := coalesce(new.closed_at, now());
  elsif v_is_lost then
    new.status := 'lost';
    new.closed_at := coalesce(new.closed_at, now());
  else
    if tg_op = 'UPDATE' and old.status in ('won','lost') then
      new.status := 'open';
      new.closed_at := null;
    end if;
  end if;
  return new;
end$$;


ALTER FUNCTION "public"."fn_crm_lead_close_on_stage"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."fn_decrypt_oauth"("ciphertext" "bytea") RETURNS "text"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $$
declare
  k text := current_setting('app.nuvemshop_oauth_key', true);
begin
  return pgp_sym_decrypt(ciphertext, k);
end$$;


ALTER FUNCTION "public"."fn_decrypt_oauth"("ciphertext" "bytea") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."fn_emit_channel_session_status_changed"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    SET "search_path" TO 'public', 'pg_temp'
    AS $$
begin
  perform public.fn_log_event(
    new.organization_id, 'channel_session.status_changed',
    jsonb_build_object(
      'channel_session_id', new.id, 'from_status', old.status, 'to_status', new.status,
      'status_reason', new.status_reason, 'phone_number', new.phone_number
    )
  );
  return new;
end$$;


ALTER FUNCTION "public"."fn_emit_channel_session_status_changed"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."fn_emit_event_on_lead_change"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    SET "search_path" TO 'public', 'pg_temp'
    AS $$
begin
  if tg_op = 'INSERT' then
    perform public.fn_log_event(
      new.organization_id, 'lead.created',
      jsonb_build_object('lead_id', new.id, 'pipeline_id', new.pipeline_id,
                         'stage_id', new.stage_id, 'contact_id', new.contact_id,
                         'source', new.source)
    );
    return new;
  end if;

  if new.stage_id is distinct from old.stage_id then
    perform public.fn_log_event(
      new.organization_id, 'lead.stage_changed',
      jsonb_build_object('lead_id', new.id, 'from_stage_id', old.stage_id, 'to_stage_id', new.stage_id)
    );
  end if;

  if new.status is distinct from old.status then
    if new.status = 'won' then
      perform public.fn_log_event(new.organization_id, 'lead.won',
        jsonb_build_object('lead_id', new.id, 'value_cents', new.value_cents));
    elsif new.status = 'lost' then
      perform public.fn_log_event(new.organization_id, 'lead.lost',
        jsonb_build_object('lead_id', new.id, 'lost_reason', new.lost_reason));
    elsif new.status = 'open' then
      perform public.fn_log_event(new.organization_id, 'lead.reopened',
        jsonb_build_object('lead_id', new.id));
    end if;
  end if;

  if new.owner_user_id is distinct from old.owner_user_id then
    perform public.fn_log_event(new.organization_id, 'lead.assigned',
      jsonb_build_object('lead_id', new.id, 'from_user_id', old.owner_user_id, 'to_user_id', new.owner_user_id));
  end if;

  return new;
end$$;


ALTER FUNCTION "public"."fn_emit_event_on_lead_change"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."fn_emit_message_event"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    SET "search_path" TO 'public', 'pg_temp'
    AS $$
declare
  v_event text;
begin
  if new.direction = 'inbound' then
    v_event := 'message.received';
  else
    v_event := case new.status
                 when 'sending' then 'message.sending'
                 when 'sent' then 'message.sent'
                 when 'failed' then 'message.failed'
                 else 'message.outbound'
               end;
  end if;

  perform public.fn_log_event(
    new.organization_id, v_event,
    jsonb_build_object(
      'message_id', new.id, 'conversation_id', new.conversation_id,
      'contact_id', new.contact_id, 'direction', new.direction,
      'type', new.type, 'status', new.status, 'external_id', new.external_id,
      'channel_session_id', new.channel_session_id,
      'body_preview', "left"(new.body, 280)
    )
  );
  return new;
end$$;


ALTER FUNCTION "public"."fn_emit_message_event"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."fn_encrypt_oauth"("plaintext" "text") RETURNS "bytea"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $$
declare
  k text := current_setting('app.nuvemshop_oauth_key', true);
begin
  if k is null or length(k) < 32 then
    raise exception 'NUVEMSHOP_OAUTH_ENCRYPTION_KEY ausente';
  end if;
  return pgp_sym_encrypt(plaintext, k, 'cipher-algo=aes256');
end$$;


ALTER FUNCTION "public"."fn_encrypt_oauth"("plaintext" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."fn_is_platform_admin"() RETURNS boolean
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
  select exists (
    select 1 from public.platform_admins
    where user_id = auth.uid() and revoked_at is null
  );
$$;


ALTER FUNCTION "public"."fn_is_platform_admin"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."fn_lgpd_cascade_redact_contact"("p_organization_id" "uuid", "p_contact_id" "uuid", "p_request_id" "uuid") RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
declare
  v_already bool;
  v_counts jsonb := '{}'::jsonb;
  v_media_paths text[] := '{}';
  v_anon_label text;
  v_count int;
begin
  select is_anonymized into v_already
    from contacts
    where id = p_contact_id and organization_id = p_organization_id;

  if not found then
    raise exception 'contact not found' using errcode = 'P0002';
  end if;

  if v_already then
    return jsonb_build_object('already_anonymized', true, 'counts', v_counts, 'media_paths', v_media_paths);
  end if;

  v_anon_label := 'Cliente Anonimizado #' || substring(p_contact_id::text from 1 for 8);

  -- Collect media storage paths (we only delete what we own — media_storage_path)
  select coalesce(array_agg(distinct media_storage_path) filter (where media_storage_path is not null), '{}')
    into v_media_paths
    from messages
    where organization_id = p_organization_id
      and conversation_id in (
        select id from conversations
          where contact_id = p_contact_id and organization_id = p_organization_id
      );

  -- 1. contacts (irreversible)
  update contacts set
    name = v_anon_label,
    display_name = v_anon_label,
    email = null,
    -- email_normalized NÃO entra: é GENERATED ALWAYS AS (lower(trim(email)))
    -- e o Postgres recusa escrita nela — a linha acima já a zera por derivação.
    -- Com a atribuição, o cascade INTEIRO abortava e nada era anonimizado.
    phone_number = null,
    cpf_encrypted = null,
    cpf_hash = null,
    birthdate = null,
    is_anonymized = true,
    anonymized_at = now(),
    consent = '{}'::jsonb,
    source_metadata = '{}'::jsonb,
    tags = '{}'::text[],
    updated_at = now()
  where id = p_contact_id and organization_id = p_organization_id;
  get diagnostics v_count = row_count;
  v_counts := v_counts || jsonb_build_object('contacts', v_count);

  -- 2. conversations metadata + preview strip
  update conversations set
    metadata = '{}'::jsonb,
    last_message_preview = null,
    updated_at = now()
  where contact_id = p_contact_id and organization_id = p_organization_id;
  get diagnostics v_count = row_count;
  v_counts := v_counts || jsonb_build_object('conversations', v_count);

  -- 3. messages: redact body + null media + strip metadata (preserve status/timestamps/conversation_id)
  update messages set
    body = '[mensagem anonimizada]',
    media_url = null,
    media_mime = null,
    media_size_bytes = null,
    media_storage_path = null,
    metadata = '{}'::jsonb,
    updated_at = now()
  where organization_id = p_organization_id
    and conversation_id in (
      select id from conversations
        where contact_id = p_contact_id and organization_id = p_organization_id
    );
  get diagnostics v_count = row_count;
  v_counts := v_counts || jsonb_build_object('messages', v_count);

  -- 4. crm_lead_activities — strip payload, metadata E reason (migration 0071).
  --    `reason` é texto livre escrito por LLM sobre a conversa do lead: supor que
  --    nunca conterá um nome é a suposição que falha. `evidence` NÃO é limpa —
  --    guarda só ids, e as linhas apontadas são redigidas por conta própria.
  update crm_lead_activities set
    payload = '{}'::jsonb,
    metadata = '{}'::jsonb,
    reason = null
  where organization_id = p_organization_id
    and (
      contact_id = p_contact_id
      or lead_id in (
        select lead_id from crm_lead_links
          where target_kind = 'contact'
            and target_id = p_contact_id
            and organization_id = p_organization_id
      )
      or lead_id in (
        select id from crm_leads
          where contact_id = p_contact_id and organization_id = p_organization_id
      )
    );
  get diagnostics v_count = row_count;
  v_counts := v_counts || jsonb_build_object('activities', v_count);

  -- 5. crm_leads — strip title/description/custom_fields/source_metadata/tags but PRESERVE pipeline/stage/value
  update crm_leads set
    title = v_anon_label,
    description = null,
    custom_fields = '{}'::jsonb,
    source_metadata = '{}'::jsonb,
    tags = '{}'::text[],
    updated_at = now()
  where organization_id = p_organization_id
    and (
      contact_id = p_contact_id
      or id in (
        select lead_id from crm_lead_links
          where target_kind = 'contact'
            and target_id = p_contact_id
            and organization_id = p_organization_id
      )
    );
  get diagnostics v_count = row_count;
  v_counts := v_counts || jsonb_build_object('leads', v_count);

  -- 6. orders — PRESERVE values + status + timestamps. Strip personal fields from payload jsonb
  --    and replace customer_external_id with null (FK-safe; soft de-link). Keep contact_id null.
  update orders set
    payload = (coalesce(payload, '{}'::jsonb))
      - 'customer'
      - 'customer_name'
      - 'customer_email'
      - 'customer_phone'
      - 'shipping_address'
      - 'billing_address'
      - 'contact_identification',
    customer_external_id = null,
    contact_id = null,
    is_anonymized = true,
    updated_at = now()
  where organization_id = p_organization_id
    and contact_id = p_contact_id;
  get diagnostics v_count = row_count;
  v_counts := v_counts || jsonb_build_object('orders', v_count);

  -- 7. enqueue media for async deletion (idempotent via unique (bucket, object_path))
  if array_length(v_media_paths, 1) > 0 then
    insert into storage_redaction_queue (organization_id, request_id, bucket, object_path)
    select p_organization_id, p_request_id, 'whatsapp-media', path
      from unnest(v_media_paths) as path
      where path is not null and length(path) > 0
    on conflict (bucket, object_path) do nothing;
  end if;

  -- 8. dense audit row
  insert into api_audit_log (organization_id, action, actor_user_id, resource_type, resource_id, metadata, bypassed_rls)
  values (
    p_organization_id,
    'lgpd.redact_executed',
    null,
    'contact',
    p_contact_id,
    jsonb_build_object(
      'cascaded_to', v_counts,
      'media_queued', coalesce(array_length(v_media_paths, 1), 0),
      'request_id', p_request_id
    ),
    true
  );

  return jsonb_build_object(
    'already_anonymized', false,
    'counts', v_counts,
    'media_paths', v_media_paths
  );
end;
$$;


ALTER FUNCTION "public"."fn_lgpd_cascade_redact_contact"("p_organization_id" "uuid", "p_contact_id" "uuid", "p_request_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."fn_log_event"("p_organization_id" "uuid", "p_event_type" "text", "p_payload" "jsonb" DEFAULT '{}'::"jsonb") RETURNS "uuid"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
declare
  v_entity_kind text;
  v_entity_id   uuid;
begin
  -- Derive entity_kind from event_type (e.g. 'lead.created' -> 'lead')
  v_entity_kind := split_part(p_event_type, '.', 1);
  v_entity_id   := (p_payload ->> 'lead_id')::uuid;
  if v_entity_id is null then
    v_entity_id := (p_payload ->> (v_entity_kind || '_id'))::uuid;
  end if;

  return public.emit_event(
    p_event_type,
    v_entity_kind,
    v_entity_id,
    p_payload,
    '{}'::jsonb,
    p_organization_id
  );
end $$;


ALTER FUNCTION "public"."fn_log_event"("p_organization_id" "uuid", "p_event_type" "text", "p_payload" "jsonb") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."fn_publish_ai_agent_version"("p_org_id" "uuid", "p_agent_id" "uuid", "p_version_id" "uuid") RETURNS TABLE("agent_id" "uuid", "version_id" "uuid", "previous_version_id" "uuid", "published_at" timestamp with time zone)
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
declare
  v_agent record;
  v_version record;
  v_credential record;
  v_session record;
  v_model_count integer;
  v_previous_version_id uuid;
  v_published_at timestamptz := now();
begin
  select a.id, a.organization_id, a.published_version_id, a.archived_at
    into v_agent
  from public.ai_agents a
  where a.id = p_agent_id
  for update;

  if not found then
    raise exception 'agent_not_found' using errcode = 'P0001';
  end if;
  if v_agent.organization_id <> p_org_id then
    raise exception 'agent_not_found' using errcode = 'P0001';
  end if;
  if v_agent.archived_at is not null then
    raise exception 'agent_archived' using errcode = 'P0001';
  end if;

  select v.id, v.organization_id, v.agent_id, v.status, v.provider, v.model,
         v.credential_id, v.channel_session_id
    into v_version
  from public.ai_agent_versions v
  where v.id = p_version_id
  for update;

  if not found then
    raise exception 'version_not_found' using errcode = 'P0001';
  end if;
  if v_version.agent_id <> p_agent_id or v_version.organization_id <> p_org_id then
    raise exception 'version_not_found' using errcode = 'P0001';
  end if;
  if v_version.status not in ('draft', 'superseded') then
    raise exception 'version_invalid_state' using errcode = 'P0001';
  end if;

  if v_version.credential_id is null then
    raise exception 'credential_missing' using errcode = 'P0001';
  end if;

  select c.id, c.organization_id, c.provider, c.is_active, c.validated_at
    into v_credential
  from public.ai_provider_credentials c
  where c.id = v_version.credential_id;

  if not found or v_credential.organization_id <> p_org_id then
    raise exception 'credential_not_found' using errcode = 'P0001';
  end if;
  if not v_credential.is_active then
    raise exception 'credential_inactive' using errcode = 'P0001';
  end if;
  if v_credential.validated_at is null then
    raise exception 'credential_not_validated' using errcode = 'P0001';
  end if;
  if v_credential.provider <> v_version.provider then
    raise exception 'credential_provider_mismatch' using errcode = 'P0001';
  end if;

  select s.id, s.organization_id, s.status
    into v_session
  from public.channel_sessions s
  where s.id = v_version.channel_session_id;

  if not found or v_session.organization_id <> p_org_id then
    raise exception 'channel_session_not_found' using errcode = 'P0001';
  end if;
  if v_session.status <> 'WORKING' then
    raise exception 'channel_session_offline' using errcode = 'P0001';
  end if;

  select count(*)
    into v_model_count
  from public.ai_models m
  where m.provider = v_version.provider
    and m.model_id = v_version.model
    and m.deprecated_at is null;

  if v_model_count = 0 then
    raise exception 'model_not_found' using errcode = 'P0001';
  end if;

  v_previous_version_id := v_agent.published_version_id;

  if v_previous_version_id is not null and v_previous_version_id <> p_version_id then
    update public.ai_agent_versions
       set status = 'superseded', superseded_at = v_published_at
     where id = v_previous_version_id;
  end if;

  update public.ai_agent_versions
     set status = 'published',
         published_at = v_published_at,
         superseded_at = null
   where id = p_version_id;

  update public.ai_agents
     set published_version_id = p_version_id,
         updated_at = v_published_at
   where id = p_agent_id;

  return query
    select p_agent_id, p_version_id, v_previous_version_id, v_published_at;
end;
$$;


ALTER FUNCTION "public"."fn_publish_ai_agent_version"("p_org_id" "uuid", "p_agent_id" "uuid", "p_version_id" "uuid") OWNER TO "postgres";


COMMENT ON FUNCTION "public"."fn_publish_ai_agent_version"("p_org_id" "uuid", "p_agent_id" "uuid", "p_version_id" "uuid") IS 'EPIC-13 S-13.06 (fixed in 0025): atomic Save/Publish flip. Column refs qualified to avoid ambiguity with RETURNS TABLE OUT params.';



CREATE OR REPLACE FUNCTION "public"."fn_role_at_least"("p_org" "uuid", "p_min" "text") RETURNS boolean
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
  with levels(role, lvl) as (
    values ('viewer',1),('agent',2),('manager',3),('admin',4)
  )
  select coalesce(
    (select user_lvl.lvl >= min_lvl.lvl
     from levels user_lvl
     join levels min_lvl on min_lvl.role = p_min
     where user_lvl.role = public.fn_user_role_in_org(p_org)),
    false
  );
$$;


ALTER FUNCTION "public"."fn_role_at_least"("p_org" "uuid", "p_min" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."fn_seed_default_pipeline_for_org"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    SET "search_path" TO 'public', 'pg_temp'
    AS $$
declare
  v_pipeline_id uuid;
  v_position numeric := 1000;
  r record;
begin
  insert into public.crm_pipelines (organization_id, name, slug, is_default, position)
  values (new.id, 'Pedidos', 'pedidos', true, 1000)
  returning id into v_pipeline_id;

  for r in
    select * from (values
      ('Carrinho abandonado',  'carrinho_abandonado',  false, false),
      ('Aguardando pagamento', 'aguardando_pagamento', false, false),
      ('Pago',                 'pago',                 true,  false),
      ('Em separação',        'em_separacao',         false, false),
      ('Enviado',              'enviado',              false, false),
      ('Entregue',             'entregue',             false, false),
      ('Pós-venda',           'pos_venda',            false, false),
      ('Cancelado',            'cancelado',            false, true)
    ) as t(stage_name, stage_slug, won, lost)
  loop
    insert into public.crm_stages (organization_id, pipeline_id, name, slug, position, is_won, is_lost)
    values (new.id, v_pipeline_id, r.stage_name, r.stage_slug, v_position, r.won, r.lost);
    v_position := v_position + 1000;
  end loop;

  return new;
end$$;


ALTER FUNCTION "public"."fn_seed_default_pipeline_for_org"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."fn_set_updated_at"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    SET "search_path" TO 'public', 'pg_temp'
    AS $$
begin
  new.updated_at := now();
  return new;
end $$;


ALTER FUNCTION "public"."fn_set_updated_at"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."fn_touch_updated_at"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    SET "search_path" TO 'public', 'pg_temp'
    AS $$
begin
  new.updated_at := now();
  return new;
end $$;


ALTER FUNCTION "public"."fn_touch_updated_at"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."fn_update_budget_consumption"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
begin
  insert into public.ai_budgets (organization_id, current_month_consumed_cents)
  values (NEW.organization_id, coalesce(NEW.cost_cents, 0))
  on conflict (organization_id) do update
  set current_month_consumed_cents =
        public.ai_budgets.current_month_consumed_cents
        + coalesce(NEW.cost_cents, 0),
      updated_at = now();
  return NEW;
end;
$$;


ALTER FUNCTION "public"."fn_update_budget_consumption"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."fn_update_last_activity_at"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    SET "search_path" TO 'public', 'pg_temp'
    AS $$
begin
  update public.crm_leads
     set last_activity_at = greatest(coalesce(last_activity_at, '-infinity'::timestamptz), new.performed_at)
   where id = new.lead_id;

  if new.contact_id is not null then
    update public.contacts
       set last_activity_at = greatest(coalesce(last_activity_at, '-infinity'::timestamptz), new.performed_at)
     where id = new.contact_id;
  end if;
  return new;
end$$;


ALTER FUNCTION "public"."fn_update_last_activity_at"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."fn_user_org_ids"() RETURNS SETOF "uuid"
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
  select organization_id from public.user_organizations
  where user_id = auth.uid() and revoked_at is null;
$$;


ALTER FUNCTION "public"."fn_user_org_ids"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."fn_user_role_in"("p_org" "uuid") RETURNS integer
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
  select case public.fn_user_role_in_org(p_org)
    when 'viewer'  then 1
    when 'agent'   then 2
    when 'manager' then 3
    when 'admin'   then 4
    else 0
  end;
$$;


ALTER FUNCTION "public"."fn_user_role_in"("p_org" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."fn_user_role_in_org"("p_org" "uuid") RETURNS "text"
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
  select role from public.user_organizations
  where user_id = auth.uid() and organization_id = p_org and revoked_at is null
  limit 1;
$$;


ALTER FUNCTION "public"."fn_user_role_in_org"("p_org" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."fn_validate_activity_lead_org"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    SET "search_path" TO 'public', 'pg_temp'
    AS $$
declare
  v_org uuid;
begin
  select organization_id into v_org from public.crm_leads where id = new.lead_id;
  if v_org is null then
    raise exception 'lead_not_found' using errcode = '23503';
  end if;
  if v_org <> new.organization_id then
    raise exception 'lead_org_mismatch' using errcode = '23514';
  end if;
  return new;
end$$;


ALTER FUNCTION "public"."fn_validate_activity_lead_org"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."fn_validate_lost_reason_required"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    SET "search_path" TO 'public', 'pg_temp'
    AS $$
declare
  v_canonical text[] := array['requested_by_customer','price','no_response','product_unavailable',
                              'cancelled_by_store','cancelled_by_customer','payment_failed','other'];
  v_pipeline_extra text[];
begin
  if new.status = 'lost' then
    if new.lost_reason is null or length(new.lost_reason) = 0 then
      raise exception 'lost_reason_required' using errcode = '22023';
    end if;

    select coalesce(
      array(select jsonb_array_elements_text(settings->'lost_reasons')), '{}'::text[]
    ) into v_pipeline_extra
    from public.crm_pipelines where id = new.pipeline_id;

    if not (new.lost_reason = any (v_canonical) or new.lost_reason = any (v_pipeline_extra)) then
      raise exception 'lost_reason_invalid: %', new.lost_reason using errcode = '22023';
    end if;
  end if;
  return new;
end$$;


ALTER FUNCTION "public"."fn_validate_lost_reason_required"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."midpoint"("p_prev" numeric, "p_next" numeric) RETURNS numeric
    LANGUAGE "sql" IMMUTABLE
    SET "search_path" TO 'public', 'pg_temp'
    AS $$
  select case
    when p_prev is null and p_next is null then 1000::numeric
    when p_prev is null then p_next - 1
    when p_next is null then p_prev + 1
    else (p_prev + p_next) / 2
  end
$$;


ALTER FUNCTION "public"."midpoint"("p_prev" numeric, "p_next" numeric) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."retrieve_top_k_chunks"("p_organization_id" "uuid", "p_kb_version_id" "uuid", "p_embedding" "public"."vector", "p_k" integer DEFAULT 5, "p_threshold" real DEFAULT 0.72) RETURNS TABLE("chunk_id" "uuid", "knowledge_source_id" "uuid", "content" "text", "similarity" real, "metadata" "jsonb")
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $$
  select
    c.id as chunk_id,
    c.knowledge_source_id,
    c.content,
    (1 - (c.embedding <=> p_embedding))::real as similarity,
    c.metadata
  from public.ai_chunks c
  where c.organization_id = p_organization_id
    and c.kb_version_id   = p_kb_version_id
    and (1 - (c.embedding <=> p_embedding)) >= p_threshold
  order by c.embedding <=> p_embedding asc
  limit greatest(p_k, 0);
$$;


ALTER FUNCTION "public"."retrieve_top_k_chunks"("p_organization_id" "uuid", "p_kb_version_id" "uuid", "p_embedding" "public"."vector", "p_k" integer, "p_threshold" real) OWNER TO "postgres";


COMMENT ON FUNCTION "public"."retrieve_top_k_chunks"("p_organization_id" "uuid", "p_kb_version_id" "uuid", "p_embedding" "public"."vector", "p_k" integer, "p_threshold" real) IS 'Top-K cosine similarity over ai_chunks. SECURITY DEFINER + programmatic org_id filter. Caller must validate p_organization_id matches authenticated tenant.';



CREATE OR REPLACE FUNCTION "public"."rls_auto_enable"() RETURNS "event_trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'pg_catalog'
    AS $$
DECLARE
  cmd record;
BEGIN
  FOR cmd IN
    SELECT *
    FROM pg_event_trigger_ddl_commands()
    WHERE command_tag IN ('CREATE TABLE', 'CREATE TABLE AS', 'SELECT INTO')
      AND object_type IN ('table','partitioned table')
  LOOP
     IF cmd.schema_name IS NOT NULL AND cmd.schema_name IN ('public') AND cmd.schema_name NOT IN ('pg_catalog','information_schema') AND cmd.schema_name NOT LIKE 'pg_toast%' AND cmd.schema_name NOT LIKE 'pg_temp%' THEN
      BEGIN
        EXECUTE format('alter table if exists %s enable row level security', cmd.object_identity);
        RAISE LOG 'rls_auto_enable: enabled RLS on %', cmd.object_identity;
      EXCEPTION
        WHEN OTHERS THEN
          RAISE LOG 'rls_auto_enable: failed to enable RLS on %', cmd.object_identity;
      END;
     ELSE
        RAISE LOG 'rls_auto_enable: skip % (either system schema or not in enforced list: %.)', cmd.object_identity, cmd.schema_name;
     END IF;
  END LOOP;
END;
$$;


ALTER FUNCTION "public"."rls_auto_enable"() OWNER TO "postgres";

SET default_tablespace = '';

SET default_table_access_method = "heap";


CREATE TABLE IF NOT EXISTS "public"."ai_agent_runs" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "organization_id" "uuid" NOT NULL,
    "agent_id" "uuid" NOT NULL,
    "agent_version_id" "uuid" NOT NULL,
    "conversation_id" "uuid",
    "contact_id" "uuid",
    "channel_session_id" "uuid",
    "inbound_message_id" "uuid",
    "outbound_message_id" "uuid",
    "status" "text" DEFAULT 'pending'::"text" NOT NULL,
    "abort_reason" "text",
    "error_code" "text",
    "error_message" "text",
    "tokens_in" integer DEFAULT 0 NOT NULL,
    "tokens_out" integer DEFAULT 0 NOT NULL,
    "cost_cents" numeric(10,4) DEFAULT 0 NOT NULL,
    "latency_ms" integer,
    "steps_count" integer DEFAULT 0 NOT NULL,
    "tool_calls" "jsonb" DEFAULT '[]'::"jsonb" NOT NULL,
    "is_dry_run" boolean DEFAULT false NOT NULL,
    "started_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "completed_at" timestamp with time zone,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "ai_agent_runs_status_check" CHECK (("status" = ANY (ARRAY['pending'::"text", 'running'::"text", 'completed'::"text", 'failed'::"text", 'aborted'::"text", 'handoff'::"text"])))
);


ALTER TABLE "public"."ai_agent_runs" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."ai_agent_versions" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "organization_id" "uuid" NOT NULL,
    "agent_id" "uuid" NOT NULL,
    "version_number" integer NOT NULL,
    "system_prompt" "text" NOT NULL,
    "provider" "text" NOT NULL,
    "model" "text" NOT NULL,
    "credential_id" "uuid",
    "tool_ids" "text"[] DEFAULT '{}'::"text"[] NOT NULL,
    "trigger_config" "jsonb" DEFAULT "jsonb_build_object"('events', "jsonb_build_array"('message'), 'filters', "jsonb_build_object"('ignore_groups', true, 'ignore_self', true, 'keyword_regex', NULL::"unknown", 'business_hours', NULL::"unknown"), 'concurrency', 'one_per_conversation') NOT NULL,
    "channel_session_id" "uuid" NOT NULL,
    "max_steps" integer DEFAULT 10 NOT NULL,
    "token_budget" integer DEFAULT 50000 NOT NULL,
    "cost_budget_cents" integer DEFAULT 50 NOT NULL,
    "history_message_window" integer DEFAULT 20 NOT NULL,
    "history_token_window" integer DEFAULT 8000 NOT NULL,
    "handoff_keywords" "text"[] DEFAULT ARRAY['falar com humano'::"text", 'atendente'::"text", 'pessoa real'::"text"] NOT NULL,
    "handoff_tool_enabled" boolean DEFAULT true NOT NULL,
    "status" "text" DEFAULT 'draft'::"text" NOT NULL,
    "published_at" timestamp with time zone,
    "superseded_at" timestamp with time zone,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "created_by" "uuid",
    CONSTRAINT "ai_agent_versions_cost_budget_cents_check" CHECK ((("cost_budget_cents" >= 1) AND ("cost_budget_cents" <= 10000))),
    CONSTRAINT "ai_agent_versions_max_steps_check" CHECK ((("max_steps" >= 1) AND ("max_steps" <= 25))),
    CONSTRAINT "ai_agent_versions_provider_check" CHECK (("provider" = ANY (ARRAY['anthropic'::"text", 'openai'::"text", 'google'::"text"]))),
    CONSTRAINT "ai_agent_versions_status_check" CHECK (("status" = ANY (ARRAY['draft'::"text", 'published'::"text", 'superseded'::"text", 'archived'::"text"]))),
    CONSTRAINT "ai_agent_versions_token_budget_check" CHECK ((("token_budget" >= 1000) AND ("token_budget" <= 500000)))
);


ALTER TABLE "public"."ai_agent_versions" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."ai_agents" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "organization_id" "uuid" NOT NULL,
    "name" "text" NOT NULL,
    "description" "text",
    "is_active" boolean DEFAULT true NOT NULL,
    "is_default" boolean DEFAULT false NOT NULL,
    "model" "text" DEFAULT 'anthropic/claude-sonnet-4-6'::"text" NOT NULL,
    "system_prompt" "text" NOT NULL,
    "config" "jsonb" DEFAULT "jsonb_build_object"('temperature', 0.3, 'max_tokens', 1024, 'rag_top_k', 5, 'rag_similarity_threshold', 0.72, 'context_message_window', 20, 'confidence_threshold', 0.55, 'sentiment_threshold', 0.3, 'zero_data_retention', false) NOT NULL,
    "guardrails" "jsonb" DEFAULT '[]'::"jsonb" NOT NULL,
    "active_kb_version_id" "uuid",
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "created_by" "uuid",
    "published_version_id" "uuid",
    "priority" integer DEFAULT 0 NOT NULL,
    "archived_at" timestamp with time zone,
    "kind" "text" DEFAULT 'rag_bot'::"text" NOT NULL,
    CONSTRAINT "ai_agents_kind_check" CHECK (("kind" = ANY (ARRAY['rag_bot'::"text", 'mcp_agent'::"text"])))
);


ALTER TABLE "public"."ai_agents" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."ai_budgets" (
    "organization_id" "uuid" NOT NULL,
    "monthly_limit_cents" integer DEFAULT 5000 NOT NULL,
    "action_at_100pct" "text" DEFAULT 'throttle'::"text" NOT NULL,
    "alarm_threshold_pct" integer DEFAULT 80 NOT NULL,
    "current_month_consumed_cents" numeric(12,4) DEFAULT 0 NOT NULL,
    "current_period_start" "date" DEFAULT ("date_trunc"('month'::"text", "now"()))::"date" NOT NULL,
    "last_alarm_sent_at" timestamp with time zone,
    "is_throttled" boolean DEFAULT false NOT NULL,
    "is_disabled" boolean DEFAULT false NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "ai_budgets_action_at_100pct_check" CHECK (("action_at_100pct" = ANY (ARRAY['throttle'::"text", 'disable'::"text"]))),
    CONSTRAINT "ai_budgets_alarm_threshold_pct_check" CHECK ((("alarm_threshold_pct" >= 50) AND ("alarm_threshold_pct" <= 99)))
);


ALTER TABLE "public"."ai_budgets" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."ai_chunks" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "organization_id" "uuid" NOT NULL,
    "knowledge_source_id" "uuid" NOT NULL,
    "kb_version_id" "uuid" NOT NULL,
    "position" integer NOT NULL,
    "content" "text" NOT NULL,
    "content_hash" "text" NOT NULL,
    "token_count" integer NOT NULL,
    "embedding" "public"."vector"(1536) NOT NULL,
    "metadata" "jsonb" DEFAULT '{}'::"jsonb" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL
);


ALTER TABLE "public"."ai_chunks" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."ai_faq_items" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "organization_id" "uuid" NOT NULL,
    "knowledge_source_id" "uuid" NOT NULL,
    "question" "text" NOT NULL,
    "answer" "text" NOT NULL,
    "tags" "text"[] DEFAULT '{}'::"text"[] NOT NULL,
    "locale" "text" DEFAULT 'pt-BR'::"text" NOT NULL,
    "position" integer DEFAULT 0 NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL
);


ALTER TABLE "public"."ai_faq_items" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."ai_invocations" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "organization_id" "uuid" NOT NULL,
    "agent_id" "uuid" NOT NULL,
    "conversation_id" "uuid",
    "message_id" "uuid",
    "invocation_kind" "text" NOT NULL,
    "model" "text" NOT NULL,
    "prompt_tokens" integer DEFAULT 0 NOT NULL,
    "completion_tokens" integer DEFAULT 0 NOT NULL,
    "total_tokens" integer GENERATED ALWAYS AS (("prompt_tokens" + "completion_tokens")) STORED,
    "latency_ms" integer NOT NULL,
    "cost_cents" numeric(10,4) DEFAULT 0 NOT NULL,
    "finish_reason" "text",
    "citations" "jsonb" DEFAULT '[]'::"jsonb" NOT NULL,
    "prompt_blob_path" "text",
    "response_blob_path" "text",
    "error_payload" "jsonb",
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "ai_invocations_invocation_kind_check" CHECK (("invocation_kind" = ANY (ARRAY['bot_respond'::"text", 'sentiment_classify'::"text", 'triage_classify'::"text", 'embedding_generate'::"text"])))
);


ALTER TABLE "public"."ai_invocations" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."ai_knowledge_sources" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "organization_id" "uuid" NOT NULL,
    "agent_id" "uuid" NOT NULL,
    "source_type" "text" NOT NULL,
    "source_metadata" "jsonb" DEFAULT '{}'::"jsonb" NOT NULL,
    "is_active" boolean DEFAULT true NOT NULL,
    "last_indexed_at" timestamp with time zone,
    "last_index_status" "text",
    "last_index_error" "text",
    "chunks_count" integer DEFAULT 0 NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "name" "text" DEFAULT ''::"text" NOT NULL,
    "status" "text" DEFAULT 'ready'::"text" NOT NULL,
    "ingested_at" timestamp with time zone,
    CONSTRAINT "ai_knowledge_sources_last_index_status_check" CHECK (("last_index_status" = ANY (ARRAY['success'::"text", 'partial'::"text", 'failed'::"text"]))),
    CONSTRAINT "ai_knowledge_sources_source_type_check" CHECK (("source_type" = ANY (ARRAY['faq'::"text", 'policy'::"text", 'catalog'::"text", 'conversations'::"text", 'conversation'::"text", 'nuvemshop_catalog'::"text"]))),
    CONSTRAINT "ai_knowledge_sources_status_check" CHECK (("status" = ANY (ARRAY['ready'::"text", 'archived'::"text", 'building'::"text", 'failed'::"text"])))
);


ALTER TABLE "public"."ai_knowledge_sources" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."ai_knowledge_versions" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "organization_id" "uuid" NOT NULL,
    "agent_id" "uuid" NOT NULL,
    "version_number" integer NOT NULL,
    "description" "text",
    "is_active" boolean DEFAULT false NOT NULL,
    "sources_snapshot" "jsonb" DEFAULT '[]'::"jsonb" NOT NULL,
    "total_chunks" integer DEFAULT 0 NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "activated_at" timestamp with time zone,
    "activated_by" "uuid",
    "status" "text" DEFAULT 'building'::"text",
    "error_message" "text",
    "indexed_at" timestamp with time zone,
    CONSTRAINT "ai_knowledge_versions_status_check" CHECK (("status" = ANY (ARRAY['building'::"text", 'ready'::"text", 'failed'::"text"])))
);


ALTER TABLE "public"."ai_knowledge_versions" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."ai_models" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "provider" "text" NOT NULL,
    "model_id" "text" NOT NULL,
    "display_name" "text" NOT NULL,
    "description" "text",
    "context_window" integer,
    "input_price_per_million_cents" integer,
    "output_price_per_million_cents" integer,
    "supports_tools" boolean DEFAULT true NOT NULL,
    "is_default_for_provider" boolean DEFAULT false NOT NULL,
    "deprecated_at" timestamp with time zone,
    "released_at" timestamp with time zone,
    "metadata" "jsonb" DEFAULT '{}'::"jsonb" NOT NULL,
    CONSTRAINT "ai_models_provider_check" CHECK (("provider" = ANY (ARRAY['anthropic'::"text", 'openai'::"text", 'google'::"text"])))
);


ALTER TABLE "public"."ai_models" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."ai_pricing" (
    "model" "text" NOT NULL,
    "prompt_cents_per_million_tokens" numeric(10,4),
    "completion_cents_per_million_tokens" numeric(10,4),
    "embedding_cents_per_million_tokens" numeric(10,4),
    "effective_from" timestamp with time zone DEFAULT "now"() NOT NULL,
    "superseded_at" timestamp with time zone,
    "notes" "text"
);


ALTER TABLE "public"."ai_pricing" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."ai_provider_credentials" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "organization_id" "uuid" NOT NULL,
    "provider" "text" NOT NULL,
    "label" "text" NOT NULL,
    "api_key_encrypted" "bytea" NOT NULL,
    "api_key_iv" "bytea" NOT NULL,
    "api_key_tag" "bytea" NOT NULL,
    "api_key_last4" "text" NOT NULL,
    "validated_at" timestamp with time zone,
    "validation_error" "text",
    "models_available" "text"[],
    "is_active" boolean DEFAULT true NOT NULL,
    "created_by" "uuid",
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "ai_provider_credentials_provider_check" CHECK (("provider" = ANY (ARRAY['anthropic'::"text", 'openai'::"text", 'google'::"text"])))
);


ALTER TABLE "public"."ai_provider_credentials" OWNER TO "postgres";


CREATE OR REPLACE VIEW "public"."ai_provider_credentials_safe" WITH ("security_invoker"='true') AS
 SELECT "id",
    "organization_id",
    "provider",
    "label",
    "api_key_last4",
    "validated_at",
    "validation_error",
    "models_available",
    "is_active",
    "created_by",
    "created_at",
    "updated_at"
   FROM "public"."ai_provider_credentials";


ALTER VIEW "public"."ai_provider_credentials_safe" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."api_audit_log" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "organization_id" "uuid",
    "actor_user_id" "uuid",
    "actor_api_token_id" "uuid",
    "acting_as_platform_admin" boolean DEFAULT false NOT NULL,
    "actor_ip" "inet",
    "actor_user_agent" "text",
    "action" "text" NOT NULL,
    "resource_type" "text",
    "resource_id" "uuid",
    "request_id" "text",
    "bypassed_rls" boolean DEFAULT false NOT NULL,
    "metadata" "jsonb" DEFAULT '{}'::"jsonb" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL
);


ALTER TABLE "public"."api_audit_log" OWNER TO "postgres";


COMMENT ON TABLE "public"."api_audit_log" IS 'L-10: Append-only. Retencao 5 anos.';



CREATE TABLE IF NOT EXISTS "public"."api_tokens" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "organization_id" "uuid" NOT NULL,
    "created_by" "uuid" NOT NULL,
    "name" "text" NOT NULL,
    "prefix" "text" NOT NULL,
    "token_hash" "bytea" NOT NULL,
    "scopes" "jsonb" DEFAULT '[]'::"jsonb" NOT NULL,
    "last_used_at" timestamp with time zone,
    "last_used_ip" "inet",
    "expires_at" timestamp with time zone,
    "revoked_at" timestamp with time zone,
    "revoked_by" "uuid",
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL
);


ALTER TABLE "public"."api_tokens" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."channel_session_warmup" (
    "id" "uuid" DEFAULT "extensions"."uuid_generate_v4"() NOT NULL,
    "channel_session_id" "uuid" NOT NULL,
    "organization_id" "uuid" NOT NULL,
    "day" "date" NOT NULL,
    "messages_sent" integer DEFAULT 0 NOT NULL,
    "messages_received" integer DEFAULT 0 NOT NULL,
    "unique_contacts" integer DEFAULT 0 NOT NULL
);


ALTER TABLE "public"."channel_session_warmup" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."channel_sessions" (
    "id" "uuid" DEFAULT "extensions"."uuid_generate_v4"() NOT NULL,
    "organization_id" "uuid" NOT NULL,
    "waha_session_name" "text" NOT NULL,
    "engine" "text" DEFAULT 'NOWEB'::"text" NOT NULL,
    "webhook_path_token" "text" DEFAULT "replace"(("extensions"."uuid_generate_v4"())::"text", '-'::"text", ''::"text") NOT NULL,
    "webhook_secret_encrypted" "bytea" NOT NULL,
    "status" "text" DEFAULT 'STARTING'::"text" NOT NULL,
    "status_reason" "text",
    "phone_number" "text",
    "display_name" "text",
    "last_health_check_at" timestamp with time zone,
    "last_status_change_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "consecutive_health_fails" integer DEFAULT 0 NOT NULL,
    "daily_message_limit" integer DEFAULT 300 NOT NULL,
    "warmup_started_at" timestamp with time zone,
    "warmup_completed_at" timestamp with time zone,
    "is_warmup_complete" boolean GENERATED ALWAYS AS (("warmup_completed_at" IS NOT NULL)) STORED,
    "metadata" "jsonb" DEFAULT '{}'::"jsonb" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "created_by" "uuid",
    CONSTRAINT "channel_sessions_engine_check" CHECK (("engine" = ANY (ARRAY['NOWEB'::"text", 'WEBJS'::"text"]))),
    CONSTRAINT "channel_sessions_status_check" CHECK (("status" = ANY (ARRAY['STARTING'::"text", 'SCAN_QR_CODE'::"text", 'WORKING'::"text", 'STOPPED'::"text", 'FAILED'::"text"])))
);


ALTER TABLE "public"."channel_sessions" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."contacts" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "organization_id" "uuid" NOT NULL,
    "name" "text",
    "display_name" "text",
    "email" "text",
    "email_normalized" "text" GENERATED ALWAYS AS ("lower"(TRIM(BOTH FROM "email"))) STORED,
    "phone_number" "text",
    "cpf_encrypted" "bytea",
    "cpf_hash" "text",
    "birthdate" "date",
    "is_blocked" boolean DEFAULT false NOT NULL,
    "blocked_reason" "text",
    "blocked_at" timestamp with time zone,
    "is_anonymized" boolean DEFAULT false NOT NULL,
    "anonymized_at" timestamp with time zone,
    "is_merged_into" "uuid",
    "merged_at" timestamp with time zone,
    "consent" "jsonb" DEFAULT "jsonb_build_object"('marketing', "jsonb_build_object"('granted_at', NULL::"unknown", 'source', NULL::"unknown", 'version', NULL::"unknown"), 'transactional', "jsonb_build_object"('granted_at', NULL::"unknown", 'source', NULL::"unknown", 'version', NULL::"unknown"), 'profiling', "jsonb_build_object"('granted_at', NULL::"unknown", 'source', NULL::"unknown", 'version', NULL::"unknown")) NOT NULL,
    "tags" "text"[] DEFAULT '{}'::"text"[] NOT NULL,
    "source" "text" DEFAULT 'manual'::"text" NOT NULL,
    "source_metadata" "jsonb" DEFAULT '{}'::"jsonb" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "created_by_user_id" "uuid",
    "last_activity_at" timestamp with time zone,
    "force_human" boolean DEFAULT false NOT NULL,
    CONSTRAINT "contacts_anonymized_locked" CHECK ((("is_anonymized" = false) OR (("is_anonymized" = true) AND ("anonymized_at" IS NOT NULL)))),
    CONSTRAINT "contacts_cpf_consistency" CHECK ((("cpf_encrypted" IS NULL) = ("cpf_hash" IS NULL))),
    CONSTRAINT "contacts_email_format" CHECK ((("email" IS NULL) OR ("email" ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$'::"text"))),
    CONSTRAINT "contacts_phone_e164_format" CHECK ((("phone_number" IS NULL) OR ("phone_number" ~ '^\+\d{8,15}$'::"text")))
);


ALTER TABLE "public"."contacts" OWNER TO "postgres";


COMMENT ON TABLE "public"."contacts" IS 'Pessoa fisica no escopo de um tenant. CPF criptografado at-rest. is_anonymized irreversivel (L-04).';



CREATE TABLE IF NOT EXISTS "public"."conversations" (
    "id" "uuid" DEFAULT "extensions"."uuid_generate_v4"() NOT NULL,
    "organization_id" "uuid" NOT NULL,
    "contact_id" "uuid" NOT NULL,
    "channel_session_id" "uuid" NOT NULL,
    "channel" "text" DEFAULT 'whatsapp'::"text" NOT NULL,
    "status" "text" DEFAULT 'open'::"text" NOT NULL,
    "status_changed_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "assigned_to_user_id" "uuid",
    "assigned_at" timestamp with time zone,
    "last_inbound_at" timestamp with time zone,
    "last_outbound_at" timestamp with time zone,
    "last_message_at" timestamp with time zone,
    "last_message_preview" "text",
    "unread_count_for_assignee" integer DEFAULT 0 NOT NULL,
    "is_group" boolean DEFAULT false NOT NULL,
    "group_chat_id" "text",
    "metadata" "jsonb" DEFAULT '{}'::"jsonb" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "bot_silenced_until" timestamp with time zone,
    "last_handoff_at" timestamp with time zone,
    "last_handoff_reason" "text",
    "usable_for_rag" boolean DEFAULT false NOT NULL,
    "usable_for_rag_marked_at" timestamp with time zone,
    "usable_for_rag_marked_by" "uuid",
    "rag_review_status" "text",
    CONSTRAINT "conversations_channel_check" CHECK (("channel" = 'whatsapp'::"text")),
    CONSTRAINT "conversations_rag_review_status_check" CHECK ((("rag_review_status" IS NULL) OR ("rag_review_status" = ANY (ARRAY['pending_review'::"text", 'ingested'::"text", 'skipped'::"text"])))),
    CONSTRAINT "conversations_status_check" CHECK (("status" = ANY (ARRAY['open'::"text", 'pending'::"text", 'resolved'::"text", 'claimed'::"text", 'ai_handling'::"text", 'closed'::"text", 'archived'::"text"])))
);


ALTER TABLE "public"."conversations" OWNER TO "postgres";


COMMENT ON CONSTRAINT "conversations_status_check" ON "public"."conversations" IS 'Accepts both legacy (open/pending/resolved) + EPIC-03 spec (claimed/ai_handling/closed/archived). UI/API normalizes; future migration may consolidate.';



CREATE TABLE IF NOT EXISTS "public"."crm_lead_activities" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "organization_id" "uuid" NOT NULL,
    "lead_id" "uuid" NOT NULL,
    "contact_id" "uuid",
    "source_module" "text" NOT NULL,
    "source_id" "uuid",
    "type" "text" NOT NULL,
    "payload" "jsonb" DEFAULT '{}'::"jsonb" NOT NULL,
    "metadata" "jsonb" DEFAULT '{}'::"jsonb" NOT NULL,
    "performed_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "performed_by_user_id" "uuid"
);


ALTER TABLE "public"."crm_lead_activities" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."crm_lead_links" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "organization_id" "uuid" NOT NULL,
    "lead_id" "uuid" NOT NULL,
    "target_kind" "text" NOT NULL,
    "target_id" "uuid" NOT NULL,
    "link_kind" "text" NOT NULL,
    "metadata" "jsonb" DEFAULT '{}'::"jsonb" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "created_by_user_id" "uuid",
    CONSTRAINT "crm_lead_links_target_kind_enum" CHECK (("target_kind" = ANY (ARRAY['order'::"text", 'conversation'::"text", 'message'::"text", 'appointment'::"text", 'contact'::"text", 'lead'::"text", 'external'::"text"])))
);


ALTER TABLE "public"."crm_lead_links" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."crm_leads" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "organization_id" "uuid" NOT NULL,
    "pipeline_id" "uuid" NOT NULL,
    "stage_id" "uuid" NOT NULL,
    "contact_id" "uuid",
    "title" "text" NOT NULL,
    "description" "text",
    "status" "text" DEFAULT 'open'::"text" NOT NULL,
    "lost_reason" "text",
    "position_in_stage" numeric DEFAULT 1000 NOT NULL,
    "value_cents" bigint,
    "currency" "text" DEFAULT 'BRL'::"text",
    "owner_user_id" "uuid",
    "assigned_at" timestamp with time zone,
    "last_activity_at" timestamp with time zone,
    "expected_close_date" "date",
    "closed_at" timestamp with time zone,
    "source" "text" DEFAULT 'manual'::"text" NOT NULL,
    "source_metadata" "jsonb" DEFAULT '{}'::"jsonb" NOT NULL,
    "external_id" "text",
    "custom_fields" "jsonb" DEFAULT '{}'::"jsonb" NOT NULL,
    "tags" "text"[] DEFAULT '{}'::"text"[] NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "created_by_user_id" "uuid",
    CONSTRAINT "crm_leads_closed_at_consistency" CHECK (((("status" = 'open'::"text") AND ("closed_at" IS NULL)) OR (("status" = ANY (ARRAY['won'::"text", 'lost'::"text"])) AND ("closed_at" IS NOT NULL)))),
    CONSTRAINT "crm_leads_currency_iso" CHECK ((("currency" IS NULL) OR ("currency" ~ '^[A-Z]{3}$'::"text"))),
    CONSTRAINT "crm_leads_lost_reason_required" CHECK ((("status" <> 'lost'::"text") OR (("lost_reason" IS NOT NULL) AND ("length"("lost_reason") > 0)))),
    CONSTRAINT "crm_leads_status_enum" CHECK (("status" = ANY (ARRAY['open'::"text", 'won'::"text", 'lost'::"text"])))
);


ALTER TABLE "public"."crm_leads" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."crm_pipelines" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "organization_id" "uuid" NOT NULL,
    "name" "text" NOT NULL,
    "slug" "text" NOT NULL,
    "description" "text",
    "is_default" boolean DEFAULT false NOT NULL,
    "is_archived" boolean DEFAULT false NOT NULL,
    "position" numeric DEFAULT 1000 NOT NULL,
    "vocabulary" "jsonb" DEFAULT "jsonb_build_object"('lead', 'Cliente', 'lead_plural', 'Clientes', 'deal', 'Pedido', 'deal_plural', 'Pedidos', 'won', 'Pago', 'lost', 'Cancelado', 'stage', 'Etapa', 'stage_plural', 'Etapas') NOT NULL,
    "settings" "jsonb" DEFAULT "jsonb_build_object"('fields', '[]'::"jsonb", 'canonical_tags', '[]'::"jsonb", 'lost_reasons', '[]'::"jsonb", 'identity_resolution', "jsonb_build_object"('fields_in_priority_order', "jsonb_build_array"('cpf', 'phone_e164', 'email'))) NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "crm_pipelines_slug_format" CHECK (("slug" ~ '^[a-z0-9_-]{2,40}$'::"text"))
);


ALTER TABLE "public"."crm_pipelines" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."crm_stages" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "organization_id" "uuid" NOT NULL,
    "pipeline_id" "uuid" NOT NULL,
    "name" "text" NOT NULL,
    "slug" "text" NOT NULL,
    "description" "text",
    "position" numeric NOT NULL,
    "color" "text",
    "is_won" boolean DEFAULT false NOT NULL,
    "is_lost" boolean DEFAULT false NOT NULL,
    "is_archived" boolean DEFAULT false NOT NULL,
    "expected_duration_hours" numeric,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "requires_human" boolean DEFAULT false NOT NULL,
    CONSTRAINT "crm_stages_color_format" CHECK ((("color" IS NULL) OR ("color" ~ '^#[0-9a-fA-F]{6}$'::"text"))),
    CONSTRAINT "crm_stages_slug_format" CHECK (("slug" ~ '^[a-z0-9_-]{2,40}$'::"text")),
    CONSTRAINT "crm_stages_won_lost_mutex" CHECK ((NOT ("is_won" AND "is_lost")))
);


ALTER TABLE "public"."crm_stages" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."event_log" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "organization_id" "uuid" NOT NULL,
    "event_type" "text" NOT NULL,
    "entity_kind" "text" NOT NULL,
    "entity_id" "uuid",
    "payload" "jsonb" DEFAULT '{}'::"jsonb" NOT NULL,
    "metadata" "jsonb" DEFAULT '{}'::"jsonb" NOT NULL,
    "consumed_by" "text"[] DEFAULT '{}'::"text"[] NOT NULL,
    "attempts" smallint DEFAULT 0 NOT NULL,
    "last_error" "text",
    "next_attempt_at" timestamp with time zone,
    "status" "text" DEFAULT 'pending'::"text" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "event_log_status_check" CHECK (("status" = ANY (ARRAY['pending'::"text", 'processing'::"text", 'done'::"text", 'dead'::"text"]))),
    CONSTRAINT "event_type_format" CHECK (("event_type" ~ '^[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*$'::"text"))
);


ALTER TABLE "public"."event_log" OWNER TO "postgres";


COMMENT ON TABLE "public"."event_log" IS 'Bus interno do CRM. Triggers e ServerActions inserem aqui via emit_event(). Workers consomem.';



CREATE TABLE IF NOT EXISTS "public"."idempotency_keys" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "organization_id" "uuid" NOT NULL,
    "key" "text" NOT NULL,
    "endpoint" "text" NOT NULL,
    "request_hash" "bytea" NOT NULL,
    "status_code" integer NOT NULL,
    "response_body" "jsonb" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "expires_at" timestamp with time zone DEFAULT ("now"() + '24:00:00'::interval) NOT NULL
);


ALTER TABLE "public"."idempotency_keys" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."incidents" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "organization_id" "uuid",
    "type" "text" NOT NULL,
    "severity" "text" NOT NULL,
    "payload" "jsonb" DEFAULT '{}'::"jsonb" NOT NULL,
    "status" "text" DEFAULT 'open'::"text" NOT NULL,
    "acknowledged_at" timestamp with time zone,
    "acknowledged_by" "uuid",
    "resolved_at" timestamp with time zone,
    "resolved_by" "uuid",
    "resolution_note" "text",
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "incidents_severity_check" CHECK (("severity" = ANY (ARRAY['info'::"text", 'warning'::"text", 'critical'::"text"]))),
    CONSTRAINT "incidents_status_check" CHECK (("status" = ANY (ARRAY['open'::"text", 'acknowledged'::"text", 'resolved'::"text"])))
);


ALTER TABLE "public"."incidents" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."lgpd_requests" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "organization_id" "uuid" NOT NULL,
    "request_type" "text" NOT NULL,
    "source" "text" NOT NULL,
    "contact_id" "uuid",
    "external_customer_id" "text",
    "status" "text" DEFAULT 'received'::"text" NOT NULL,
    "attempts" integer DEFAULT 0 NOT NULL,
    "received_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "due_at" timestamp with time zone NOT NULL,
    "completed_at" timestamp with time zone,
    "request_payload" "jsonb" DEFAULT '{}'::"jsonb" NOT NULL,
    "result" "jsonb",
    "error_message" "text",
    "cascaded_to" "jsonb",
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "emergency" boolean DEFAULT false NOT NULL,
    "scope" "text" DEFAULT 'contact'::"text" NOT NULL,
    CONSTRAINT "lgpd_requests_request_type_check" CHECK (("request_type" = ANY (ARRAY['data_request'::"text", 'redact'::"text", 'store_redact'::"text"]))),
    CONSTRAINT "lgpd_requests_scope_check" CHECK (("scope" = ANY (ARRAY['contact'::"text", 'tenant'::"text"]))),
    CONSTRAINT "lgpd_requests_source_check" CHECK (("source" = ANY (ARRAY['nuvemshop'::"text", 'manual'::"text", 'api'::"text", 'support'::"text"]))),
    CONSTRAINT "lgpd_requests_status_check" CHECK (("status" = ANY (ARRAY['received'::"text", 'processing'::"text", 'completed'::"text", 'failed'::"text", 'expired'::"text"])))
);


ALTER TABLE "public"."lgpd_requests" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."merge_queue" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "organization_id" "uuid" NOT NULL,
    "candidates" "uuid"[] NOT NULL,
    "reason" "text" NOT NULL,
    "trigger_payload" "jsonb" DEFAULT '{}'::"jsonb" NOT NULL,
    "status" "text" DEFAULT 'pending'::"text" NOT NULL,
    "resolution" "jsonb",
    "resolved_by_user_id" "uuid",
    "resolved_at" timestamp with time zone,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "merge_queue_candidates_min2" CHECK (("array_length"("candidates", 1) >= 2)),
    CONSTRAINT "merge_queue_status_enum" CHECK (("status" = ANY (ARRAY['pending'::"text", 'resolved'::"text", 'discarded'::"text"])))
);


ALTER TABLE "public"."merge_queue" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."messages" (
    "id" "uuid" DEFAULT "extensions"."uuid_generate_v4"() NOT NULL,
    "organization_id" "uuid" NOT NULL,
    "conversation_id" "uuid" NOT NULL,
    "channel_session_id" "uuid" NOT NULL,
    "contact_id" "uuid" NOT NULL,
    "external_id" "text",
    "type" "text" NOT NULL,
    "direction" "text" NOT NULL,
    "status" "text" DEFAULT 'received'::"text" NOT NULL,
    "ack" integer,
    "error_code" "text",
    "error_message" "text",
    "body" "text",
    "media_url" "text",
    "media_mime" "text",
    "media_size_bytes" bigint,
    "media_storage_path" "text",
    "sent_via" "text" DEFAULT 'crm'::"text" NOT NULL,
    "sent_by_user_id" "uuid",
    "sent_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "delivered_at" timestamp with time zone,
    "read_at" timestamp with time zone,
    "metadata" "jsonb" DEFAULT '{}'::"jsonb" NOT NULL,
    "activity_id" "uuid",
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "messages_direction_check" CHECK (("direction" = ANY (ARRAY['inbound'::"text", 'outbound'::"text"]))),
    CONSTRAINT "messages_sent_via_check" CHECK (("sent_via" = ANY (ARRAY['crm'::"text", 'external_device'::"text", 'automation'::"text", 'ai'::"text", 'user'::"text", 'system'::"text"]))),
    CONSTRAINT "messages_status_check" CHECK (("status" = ANY (ARRAY['queued'::"text", 'received'::"text", 'sending'::"text", 'sent'::"text", 'delivered'::"text", 'read'::"text", 'failed'::"text"]))),
    CONSTRAINT "messages_type_check" CHECK (("type" = ANY (ARRAY['text'::"text", 'image'::"text", 'video'::"text", 'audio'::"text", 'document'::"text", 'sticker'::"text", 'location'::"text", 'contact'::"text", 'reaction'::"text", 'system'::"text"])))
);


ALTER TABLE "public"."messages" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."nuvemshop_products" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "organization_id" "uuid" NOT NULL,
    "external_id" "text" NOT NULL,
    "title" "text" NOT NULL,
    "description" "text",
    "price_cents" bigint NOT NULL,
    "available_qty" integer DEFAULT 0 NOT NULL,
    "url" "text",
    "image_url" "text",
    "rag_indexed_at" timestamp with time zone,
    "rag_chunk_count" integer DEFAULT 0 NOT NULL,
    "payload" "jsonb" DEFAULT '{}'::"jsonb" NOT NULL,
    "last_updated_at" timestamp with time zone NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "nuvemshop_products_price_cents_check" CHECK (("price_cents" >= 0))
);


ALTER TABLE "public"."nuvemshop_products" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."orders" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "organization_id" "uuid" NOT NULL,
    "external_id" "text" NOT NULL,
    "external_provider" "text" NOT NULL,
    "customer_external_id" "text",
    "contact_id" "uuid",
    "status" "text" NOT NULL,
    "total_cents" bigint NOT NULL,
    "currency" character(3) DEFAULT 'BRL'::"bpchar" NOT NULL,
    "payment_method" "text",
    "fulfillment_status" "text",
    "tracking_code" "text",
    "payload" "jsonb" DEFAULT '{}'::"jsonb" NOT NULL,
    "ordered_at" timestamp with time zone NOT NULL,
    "updated_at_remote" timestamp with time zone,
    "is_anonymized" boolean DEFAULT false NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "orders_external_provider_check" CHECK (("external_provider" = ANY (ARRAY['nuvemshop'::"text", 'vtex'::"text", 'shopify'::"text"]))),
    CONSTRAINT "orders_fulfillment_status_check" CHECK (("fulfillment_status" = ANY (ARRAY['unpacked'::"text", 'packed'::"text", 'shipped'::"text", 'delivered'::"text"]))),
    CONSTRAINT "orders_status_check" CHECK (("status" = ANY (ARRAY['pending'::"text", 'paid'::"text", 'cancelled'::"text", 'fulfilled'::"text", 'shipped'::"text", 'delivered'::"text", 'refunded'::"text"]))),
    CONSTRAINT "orders_total_cents_check" CHECK (("total_cents" >= 0))
);


ALTER TABLE "public"."orders" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."organizations" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "slug" "public"."citext" NOT NULL,
    "legal_name" "text" NOT NULL,
    "display_name" "text" NOT NULL,
    "cnpj" "text",
    "status" "text" DEFAULT 'active'::"text" NOT NULL,
    "timezone" "text" DEFAULT 'America/Sao_Paulo'::"text" NOT NULL,
    "locale" "text" DEFAULT 'pt-BR'::"text" NOT NULL,
    "rate_limit_rps" integer DEFAULT 100 NOT NULL,
    "ai_budget_cents" bigint,
    "media_retention_days" integer DEFAULT 365 NOT NULL,
    "settings" "jsonb" DEFAULT '{}'::"jsonb" NOT NULL,
    "dpo_email" "public"."citext",
    "privacy_policy_url" "text",
    "onboarded_at" timestamp with time zone,
    "suspended_at" timestamp with time zone,
    "redacted_at" timestamp with time zone,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "created_by" "uuid",
    "onboarding_state" "jsonb" DEFAULT '{}'::"jsonb" NOT NULL,
    "suspended_reason" "text",
    "suspended_by" "uuid",
    CONSTRAINT "organizations_status_check" CHECK (("status" = ANY (ARRAY['active'::"text", 'suspended'::"text", 'redacted'::"text", 'archived'::"text"])))
);


ALTER TABLE "public"."organizations" OWNER TO "postgres";


COMMENT ON TABLE "public"."organizations" IS 'Tenants do DeskcommCRM. Cada linha = 1 e-commerce cliente.';



COMMENT ON COLUMN "public"."organizations"."onboarded_at" IS 'Null = ainda em onboarding; populado quando step 5 completa';



COMMENT ON COLUMN "public"."organizations"."onboarding_state" IS 'Wizard state: { welcome?: {accepted_at, timezone, display_name}, whatsapp?: {session_id, status}, nuvemshop?: {connected_at, store_id}, ai?: {agent_id}, team?: {invites_sent} }';



CREATE TABLE IF NOT EXISTS "public"."platform_admins" (
    "user_id" "uuid" NOT NULL,
    "granted_by" "uuid" NOT NULL,
    "granted_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "scope" "text" DEFAULT 'full'::"text" NOT NULL,
    "mfa_required" boolean DEFAULT true NOT NULL,
    "reason" "text" NOT NULL,
    "revoked_at" timestamp with time zone,
    "revoked_by" "uuid",
    "revoke_reason" "text",
    CONSTRAINT "platform_admins_scope_check" CHECK (("scope" = ANY (ARRAY['full'::"text", 'support_readonly'::"text"])))
);


ALTER TABLE "public"."platform_admins" OWNER TO "postgres";


COMMENT ON TABLE "public"."platform_admins" IS 'Super-admins que cruzam tenants. Modificacao SOMENTE via DBA + double-confirmation. T-04.';



CREATE TABLE IF NOT EXISTS "public"."storage_redaction_queue" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "organization_id" "uuid" NOT NULL,
    "request_id" "uuid",
    "bucket" "text" NOT NULL,
    "object_path" "text" NOT NULL,
    "status" "text" DEFAULT 'pending'::"text" NOT NULL,
    "attempts" integer DEFAULT 0 NOT NULL,
    "error_message" "text",
    "enqueued_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "processed_at" timestamp with time zone,
    CONSTRAINT "storage_redaction_queue_status_check" CHECK (("status" = ANY (ARRAY['pending'::"text", 'deleted'::"text", 'failed'::"text", 'skipped'::"text"])))
);


ALTER TABLE "public"."storage_redaction_queue" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."tenant_integrations" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "organization_id" "uuid" NOT NULL,
    "provider" "text" NOT NULL,
    "oauth_access_token_encrypted" "bytea" NOT NULL,
    "oauth_refresh_token_encrypted" "bytea",
    "scopes" "text"[] DEFAULT ARRAY[]::"text"[] NOT NULL,
    "expires_at" timestamp with time zone,
    "status" "text" DEFAULT 'connecting'::"text" NOT NULL,
    "status_reason" "text",
    "store_metadata" "jsonb" DEFAULT '{}'::"jsonb" NOT NULL,
    "webhook_path_token" "text" DEFAULT "encode"("extensions"."gen_random_bytes"(24), 'hex'::"text") NOT NULL,
    "webhook_secret_encrypted" "bytea" NOT NULL,
    "webhook_subscriptions" "jsonb" DEFAULT '[]'::"jsonb" NOT NULL,
    "last_sync_at" timestamp with time zone,
    "last_health_check_at" timestamp with time zone,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "tenant_integrations_provider_check" CHECK (("provider" = ANY (ARRAY['nuvemshop'::"text", 'vtex'::"text", 'shopify'::"text"]))),
    CONSTRAINT "tenant_integrations_status_check" CHECK (("status" = ANY (ARRAY['connecting'::"text", 'healthy'::"text", 'token_expired'::"text", 'scope_missing'::"text", 'disconnected'::"text", 'rate_limited'::"text", 'error'::"text"])))
);


ALTER TABLE "public"."tenant_integrations" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."user_organizations" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "user_id" "uuid" NOT NULL,
    "organization_id" "uuid" NOT NULL,
    "role" "text" NOT NULL,
    "invited_by" "uuid",
    "invited_at" timestamp with time zone,
    "accepted_at" timestamp with time zone,
    "revoked_at" timestamp with time zone,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "user_organizations_role_check" CHECK (("role" = ANY (ARRAY['viewer'::"text", 'agent'::"text", 'manager'::"text", 'admin'::"text"])))
);


ALTER TABLE "public"."user_organizations" OWNER TO "postgres";


COMMENT ON COLUMN "public"."user_organizations"."role" IS '4 roles canônicos: viewer (1) < agent (2) < manager (3) < admin (4). Hierarquia.';



CREATE TABLE IF NOT EXISTS "public"."user_recovery_codes" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "user_id" "uuid" NOT NULL,
    "code_hash" "bytea" NOT NULL,
    "used_at" timestamp with time zone,
    "used_ip" "inet",
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL
);


ALTER TABLE "public"."user_recovery_codes" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."webhook_events_log" (
    "id" "uuid" DEFAULT "extensions"."uuid_generate_v4"() NOT NULL,
    "organization_id" "uuid",
    "channel_session_id" "uuid",
    "provider" "text" DEFAULT 'waha'::"text" NOT NULL,
    "webhook_path_token" "text",
    "http_method" "text" DEFAULT 'POST'::"text" NOT NULL,
    "headers" "jsonb",
    "raw_body" "text" NOT NULL,
    "payload_parsed" "jsonb",
    "signature_header" "text",
    "valid_signature" boolean,
    "event_type" "text",
    "external_id" "text",
    "status" "text" DEFAULT 'received'::"text" NOT NULL,
    "attempts" integer DEFAULT 0 NOT NULL,
    "error_message" "text",
    "processed_at" timestamp with time zone,
    "received_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "archived_at" timestamp with time zone,
    CONSTRAINT "webhook_events_log_provider_check" CHECK (("provider" = ANY (ARRAY['waha'::"text", 'nuvemshop'::"text", 'generic'::"text"]))),
    CONSTRAINT "webhook_events_log_status_check" CHECK (("status" = ANY (ARRAY['received'::"text", 'processed'::"text", 'error'::"text", 'dead'::"text"])))
);


ALTER TABLE "public"."webhook_events_log" OWNER TO "postgres";


ALTER TABLE ONLY "public"."ai_agent_runs"
    ADD CONSTRAINT "ai_agent_runs_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."ai_agent_versions"
    ADD CONSTRAINT "ai_agent_versions_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."ai_agent_versions"
    ADD CONSTRAINT "ai_agent_versions_unique_number" UNIQUE ("agent_id", "version_number");



ALTER TABLE ONLY "public"."ai_agents"
    ADD CONSTRAINT "ai_agents_name_unique" UNIQUE ("organization_id", "name");



ALTER TABLE ONLY "public"."ai_agents"
    ADD CONSTRAINT "ai_agents_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."ai_budgets"
    ADD CONSTRAINT "ai_budgets_pkey" PRIMARY KEY ("organization_id");



ALTER TABLE ONLY "public"."ai_chunks"
    ADD CONSTRAINT "ai_chunks_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."ai_chunks"
    ADD CONSTRAINT "ai_chunks_position_unique" UNIQUE ("knowledge_source_id", "kb_version_id", "position");



ALTER TABLE ONLY "public"."ai_faq_items"
    ADD CONSTRAINT "ai_faq_items_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."ai_invocations"
    ADD CONSTRAINT "ai_invocations_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."ai_knowledge_versions"
    ADD CONSTRAINT "ai_kbv_version_unique" UNIQUE ("agent_id", "version_number");



ALTER TABLE ONLY "public"."ai_knowledge_sources"
    ADD CONSTRAINT "ai_knowledge_sources_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."ai_knowledge_versions"
    ADD CONSTRAINT "ai_knowledge_versions_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."ai_models"
    ADD CONSTRAINT "ai_models_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."ai_models"
    ADD CONSTRAINT "ai_models_unique" UNIQUE ("provider", "model_id");



ALTER TABLE ONLY "public"."ai_pricing"
    ADD CONSTRAINT "ai_pricing_pkey" PRIMARY KEY ("model");



ALTER TABLE ONLY "public"."ai_provider_credentials"
    ADD CONSTRAINT "ai_provider_credentials_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."ai_provider_credentials"
    ADD CONSTRAINT "ai_provider_credentials_unique" UNIQUE ("organization_id", "provider", "label");



ALTER TABLE ONLY "public"."api_audit_log"
    ADD CONSTRAINT "api_audit_log_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."api_tokens"
    ADD CONSTRAINT "api_tokens_organization_id_prefix_key" UNIQUE ("organization_id", "prefix");



ALTER TABLE ONLY "public"."api_tokens"
    ADD CONSTRAINT "api_tokens_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."channel_session_warmup"
    ADD CONSTRAINT "channel_session_warmup_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."channel_sessions"
    ADD CONSTRAINT "channel_sessions_phone_per_org_unique" UNIQUE ("organization_id", "phone_number") DEFERRABLE INITIALLY DEFERRED;



ALTER TABLE ONLY "public"."channel_sessions"
    ADD CONSTRAINT "channel_sessions_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."channel_sessions"
    ADD CONSTRAINT "channel_sessions_waha_session_name_unique" UNIQUE ("waha_session_name");



ALTER TABLE ONLY "public"."channel_sessions"
    ADD CONSTRAINT "channel_sessions_webhook_path_token_unique" UNIQUE ("webhook_path_token");



ALTER TABLE ONLY "public"."contacts"
    ADD CONSTRAINT "contacts_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."conversations"
    ADD CONSTRAINT "conversations_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."conversations"
    ADD CONSTRAINT "conversations_unique_per_contact_session" UNIQUE ("organization_id", "contact_id", "channel_session_id", "group_chat_id");



ALTER TABLE ONLY "public"."crm_lead_activities"
    ADD CONSTRAINT "crm_lead_activities_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."crm_lead_links"
    ADD CONSTRAINT "crm_lead_links_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."crm_leads"
    ADD CONSTRAINT "crm_leads_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."crm_pipelines"
    ADD CONSTRAINT "crm_pipelines_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."crm_stages"
    ADD CONSTRAINT "crm_stages_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."event_log"
    ADD CONSTRAINT "event_log_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."idempotency_keys"
    ADD CONSTRAINT "idempotency_keys_organization_id_key_endpoint_key" UNIQUE ("organization_id", "key", "endpoint");



ALTER TABLE ONLY "public"."idempotency_keys"
    ADD CONSTRAINT "idempotency_keys_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."incidents"
    ADD CONSTRAINT "incidents_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."lgpd_requests"
    ADD CONSTRAINT "lgpd_requests_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."merge_queue"
    ADD CONSTRAINT "merge_queue_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."messages"
    ADD CONSTRAINT "messages_org_external_id_unique" UNIQUE ("organization_id", "external_id") DEFERRABLE INITIALLY DEFERRED;



ALTER TABLE ONLY "public"."messages"
    ADD CONSTRAINT "messages_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."nuvemshop_products"
    ADD CONSTRAINT "nuvemshop_products_organization_id_external_id_key" UNIQUE ("organization_id", "external_id");



ALTER TABLE ONLY "public"."nuvemshop_products"
    ADD CONSTRAINT "nuvemshop_products_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."orders"
    ADD CONSTRAINT "orders_organization_id_external_provider_external_id_key" UNIQUE ("organization_id", "external_provider", "external_id");



ALTER TABLE ONLY "public"."orders"
    ADD CONSTRAINT "orders_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."organizations"
    ADD CONSTRAINT "organizations_cnpj_key" UNIQUE ("cnpj");



ALTER TABLE ONLY "public"."organizations"
    ADD CONSTRAINT "organizations_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."organizations"
    ADD CONSTRAINT "organizations_slug_key" UNIQUE ("slug");



ALTER TABLE ONLY "public"."platform_admins"
    ADD CONSTRAINT "platform_admins_pkey" PRIMARY KEY ("user_id");



ALTER TABLE ONLY "public"."storage_redaction_queue"
    ADD CONSTRAINT "storage_redaction_queue_bucket_object_path_key" UNIQUE ("bucket", "object_path");



ALTER TABLE ONLY "public"."storage_redaction_queue"
    ADD CONSTRAINT "storage_redaction_queue_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."tenant_integrations"
    ADD CONSTRAINT "tenant_integrations_organization_id_provider_key" UNIQUE ("organization_id", "provider");



ALTER TABLE ONLY "public"."tenant_integrations"
    ADD CONSTRAINT "tenant_integrations_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."user_organizations"
    ADD CONSTRAINT "user_organizations_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."user_organizations"
    ADD CONSTRAINT "user_organizations_user_id_organization_id_key" UNIQUE ("user_id", "organization_id");



ALTER TABLE ONLY "public"."user_recovery_codes"
    ADD CONSTRAINT "user_recovery_codes_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."channel_session_warmup"
    ADD CONSTRAINT "warmup_session_day_unique" UNIQUE ("channel_session_id", "day");



ALTER TABLE ONLY "public"."webhook_events_log"
    ADD CONSTRAINT "webhook_events_log_pkey" PRIMARY KEY ("id");



CREATE INDEX "ai_agent_runs_agent_idx" ON "public"."ai_agent_runs" USING "btree" ("agent_id", "started_at" DESC);



CREATE UNIQUE INDEX "ai_agent_runs_one_running_per_conv" ON "public"."ai_agent_runs" USING "btree" ("conversation_id") WHERE (("status" = 'running'::"text") AND ("is_dry_run" = false));



CREATE INDEX "ai_agent_runs_org_started_idx" ON "public"."ai_agent_runs" USING "btree" ("organization_id", "started_at" DESC);



CREATE INDEX "ai_agent_runs_status_idx" ON "public"."ai_agent_runs" USING "btree" ("status", "started_at") WHERE ("status" = ANY (ARRAY['pending'::"text", 'running'::"text"]));



CREATE INDEX "ai_agent_versions_agent_idx" ON "public"."ai_agent_versions" USING "btree" ("agent_id", "version_number" DESC);



CREATE UNIQUE INDEX "ai_agents_one_default_per_org" ON "public"."ai_agents" USING "btree" ("organization_id") WHERE "is_default";



CREATE INDEX "ai_agents_org_active_idx" ON "public"."ai_agents" USING "btree" ("organization_id") WHERE "is_active";



CREATE INDEX "ai_agents_published_idx" ON "public"."ai_agents" USING "btree" ("organization_id", "priority" DESC) WHERE (("published_version_id" IS NOT NULL) AND ("archived_at" IS NULL));



CREATE INDEX "ai_chunks_embedding_ivfflat_idx" ON "public"."ai_chunks" USING "ivfflat" ("embedding" "public"."vector_cosine_ops") WITH ("lists"='100');



CREATE INDEX "ai_chunks_metadata_gin_idx" ON "public"."ai_chunks" USING "gin" ("metadata");



CREATE INDEX "ai_chunks_org_kbv_idx" ON "public"."ai_chunks" USING "btree" ("organization_id", "kb_version_id");



CREATE INDEX "ai_chunks_source_idx" ON "public"."ai_chunks" USING "btree" ("knowledge_source_id");



CREATE INDEX "ai_faq_items_org_idx" ON "public"."ai_faq_items" USING "btree" ("organization_id");



CREATE INDEX "ai_faq_items_source_idx" ON "public"."ai_faq_items" USING "btree" ("knowledge_source_id", "position");



CREATE INDEX "ai_invocations_agent_kind_idx" ON "public"."ai_invocations" USING "btree" ("agent_id", "invocation_kind");



CREATE INDEX "ai_invocations_conversation_idx" ON "public"."ai_invocations" USING "btree" ("conversation_id") WHERE ("conversation_id" IS NOT NULL);



CREATE INDEX "ai_invocations_org_created_idx" ON "public"."ai_invocations" USING "btree" ("organization_id", "created_at" DESC);



CREATE UNIQUE INDEX "ai_kbv_one_active_per_agent" ON "public"."ai_knowledge_versions" USING "btree" ("agent_id") WHERE "is_active";



CREATE INDEX "ai_knowledge_sources_agent_idx" ON "public"."ai_knowledge_sources" USING "btree" ("agent_id", "is_active");



CREATE UNIQUE INDEX "ai_knowledge_sources_unique_per_agent" ON "public"."ai_knowledge_sources" USING "btree" ("agent_id", "source_type") WHERE "is_active";



CREATE UNIQUE INDEX "ai_models_one_default_per_provider" ON "public"."ai_models" USING "btree" ("provider") WHERE "is_default_for_provider";



CREATE INDEX "ai_provider_credentials_org_provider_idx" ON "public"."ai_provider_credentials" USING "btree" ("organization_id", "provider") WHERE "is_active";



CREATE INDEX "conversations_bot_silenced_idx" ON "public"."conversations" USING "btree" ("bot_silenced_until") WHERE ("bot_silenced_until" IS NOT NULL);



CREATE INDEX "conversations_usable_rag_idx" ON "public"."conversations" USING "btree" ("organization_id", "usable_for_rag", "usable_for_rag_marked_at") WHERE ("usable_for_rag" = true);



CREATE INDEX "event_log_consumed_by_gin" ON "public"."event_log" USING "gin" ("consumed_by");



CREATE INDEX "event_log_dead_idx" ON "public"."event_log" USING "btree" ("organization_id", "created_at" DESC) WHERE ("status" = 'dead'::"text");



CREATE INDEX "event_log_entity_idx" ON "public"."event_log" USING "btree" ("entity_kind", "entity_id", "created_at" DESC);



CREATE INDEX "event_log_org_type_idx" ON "public"."event_log" USING "btree" ("organization_id", "event_type", "created_at" DESC);



CREATE INDEX "event_log_pending_idx" ON "public"."event_log" USING "btree" ("organization_id", "created_at") WHERE ("status" = 'pending'::"text");



CREATE INDEX "idx_api_tokens_hash" ON "public"."api_tokens" USING "btree" ("token_hash") WHERE ("revoked_at" IS NULL);



CREATE INDEX "idx_api_tokens_org" ON "public"."api_tokens" USING "btree" ("organization_id") WHERE ("revoked_at" IS NULL);



CREATE INDEX "idx_audit_action_time" ON "public"."api_audit_log" USING "btree" ("action", "created_at" DESC);



CREATE INDEX "idx_audit_actor_time" ON "public"."api_audit_log" USING "btree" ("actor_user_id", "created_at" DESC);



CREATE INDEX "idx_audit_org_time" ON "public"."api_audit_log" USING "btree" ("organization_id", "created_at" DESC);



CREATE INDEX "idx_audit_request" ON "public"."api_audit_log" USING "btree" ("request_id");



CREATE INDEX "idx_audit_resource" ON "public"."api_audit_log" USING "btree" ("resource_type", "resource_id");



CREATE INDEX "idx_channel_sessions_health" ON "public"."channel_sessions" USING "btree" ("last_health_check_at") WHERE ("status" = 'WORKING'::"text");



CREATE INDEX "idx_channel_sessions_org_status" ON "public"."channel_sessions" USING "btree" ("organization_id", "status");



CREATE INDEX "idx_contacts_consent_gin" ON "public"."contacts" USING "gin" ("consent" "jsonb_path_ops");



CREATE INDEX "idx_contacts_org_blocked" ON "public"."contacts" USING "btree" ("organization_id") WHERE ("is_blocked" = true);



CREATE INDEX "idx_contacts_org_last_activity" ON "public"."contacts" USING "btree" ("organization_id", "last_activity_at" DESC NULLS LAST);



CREATE INDEX "idx_contacts_org_name_trgm" ON "public"."contacts" USING "gin" ("name" "public"."gin_trgm_ops");



CREATE INDEX "idx_contacts_tags_gin" ON "public"."contacts" USING "gin" ("tags");



CREATE INDEX "idx_conversations_assigned" ON "public"."conversations" USING "btree" ("assigned_to_user_id", "status") WHERE ("assigned_to_user_id" IS NOT NULL);



CREATE INDEX "idx_conversations_open_unassigned" ON "public"."conversations" USING "btree" ("organization_id", "last_inbound_at" DESC) WHERE (("status" = 'open'::"text") AND ("assigned_to_user_id" IS NULL));



CREATE INDEX "idx_conversations_org_last_msg" ON "public"."conversations" USING "btree" ("organization_id", "last_message_at" DESC NULLS LAST);



CREATE INDEX "idx_crm_lead_links_lead" ON "public"."crm_lead_links" USING "btree" ("lead_id");



CREATE INDEX "idx_crm_lead_links_org_target" ON "public"."crm_lead_links" USING "btree" ("organization_id", "target_kind", "target_id");



CREATE INDEX "idx_crm_leads_custom_fields_gin" ON "public"."crm_leads" USING "gin" ("custom_fields" "jsonb_path_ops");



CREATE INDEX "idx_crm_leads_org_contact" ON "public"."crm_leads" USING "btree" ("organization_id", "contact_id");



CREATE INDEX "idx_crm_leads_org_expected_close_overdue" ON "public"."crm_leads" USING "btree" ("organization_id", "expected_close_date") WHERE (("status" = 'open'::"text") AND ("expected_close_date" IS NOT NULL));



CREATE INDEX "idx_crm_leads_org_last_activity" ON "public"."crm_leads" USING "btree" ("organization_id", "last_activity_at" DESC NULLS LAST);



CREATE INDEX "idx_crm_leads_org_owner_status" ON "public"."crm_leads" USING "btree" ("organization_id", "owner_user_id", "status") WHERE ("status" = 'open'::"text");



CREATE INDEX "idx_crm_leads_org_pipeline_status" ON "public"."crm_leads" USING "btree" ("organization_id", "pipeline_id", "status");



CREATE INDEX "idx_crm_leads_org_stage_position" ON "public"."crm_leads" USING "btree" ("organization_id", "stage_id", "position_in_stage");



CREATE INDEX "idx_crm_leads_tags_gin" ON "public"."crm_leads" USING "gin" ("tags");



CREATE INDEX "idx_crm_pipelines_org_position" ON "public"."crm_pipelines" USING "btree" ("organization_id", "position") WHERE ("is_archived" = false);



CREATE INDEX "idx_crm_stages_pipeline_position" ON "public"."crm_stages" USING "btree" ("pipeline_id", "position") WHERE ("is_archived" = false);



CREATE INDEX "idx_idem_expiry" ON "public"."idempotency_keys" USING "btree" ("expires_at");



CREATE INDEX "idx_idem_lookup" ON "public"."idempotency_keys" USING "btree" ("organization_id", "key", "endpoint");



CREATE INDEX "idx_lead_activities_org_contact" ON "public"."crm_lead_activities" USING "btree" ("organization_id", "contact_id", "performed_at" DESC);



CREATE INDEX "idx_lead_activities_org_lead_perf" ON "public"."crm_lead_activities" USING "btree" ("organization_id", "lead_id", "performed_at" DESC);



CREATE INDEX "idx_lead_activities_org_type_perf" ON "public"."crm_lead_activities" USING "btree" ("organization_id", "type", "performed_at" DESC);



CREATE INDEX "idx_lead_activities_payload_gin" ON "public"."crm_lead_activities" USING "gin" ("payload" "jsonb_path_ops");



CREATE INDEX "idx_merge_queue_org_status" ON "public"."merge_queue" USING "btree" ("organization_id", "status", "created_at");



CREATE INDEX "idx_messages_conversation_sent" ON "public"."messages" USING "btree" ("conversation_id", "sent_at" DESC);



CREATE INDEX "idx_messages_external_lookup" ON "public"."messages" USING "btree" ("organization_id", "external_id") WHERE ("external_id" IS NOT NULL);



CREATE INDEX "idx_messages_org_status_created" ON "public"."messages" USING "btree" ("organization_id", "status", "created_at") WHERE ("status" = ANY (ARRAY['sending'::"text", 'failed'::"text"]));



CREATE INDEX "idx_organizations_pending_onboarding" ON "public"."organizations" USING "btree" ("id") WHERE ("onboarded_at" IS NULL);



CREATE INDEX "idx_orgs_slug" ON "public"."organizations" USING "btree" ("slug");



CREATE INDEX "idx_orgs_status" ON "public"."organizations" USING "btree" ("status") WHERE ("status" = 'active'::"text");



CREATE UNIQUE INDEX "idx_recovery_unique" ON "public"."user_recovery_codes" USING "btree" ("user_id", "code_hash");



CREATE INDEX "idx_recovery_user" ON "public"."user_recovery_codes" USING "btree" ("user_id") WHERE ("used_at" IS NULL);



CREATE INDEX "idx_user_orgs_org_role" ON "public"."user_organizations" USING "btree" ("organization_id", "role") WHERE ("revoked_at" IS NULL);



CREATE INDEX "idx_user_orgs_user" ON "public"."user_organizations" USING "btree" ("user_id") WHERE ("revoked_at" IS NULL);



CREATE INDEX "idx_warmup_org_day" ON "public"."channel_session_warmup" USING "btree" ("organization_id", "day" DESC);



CREATE INDEX "idx_webhook_events_external_id" ON "public"."webhook_events_log" USING "btree" ("organization_id", "provider", "external_id") WHERE ("external_id" IS NOT NULL);



CREATE INDEX "idx_webhook_events_org_received" ON "public"."webhook_events_log" USING "btree" ("organization_id", "received_at" DESC);



CREATE INDEX "idx_webhook_events_status_received" ON "public"."webhook_events_log" USING "btree" ("status", "received_at") WHERE ("status" = ANY (ARRAY['received'::"text", 'error'::"text"]));



CREATE INDEX "incidents_org_idx" ON "public"."incidents" USING "btree" ("organization_id", "created_at" DESC);



CREATE INDEX "incidents_severity_idx" ON "public"."incidents" USING "btree" ("severity", "status");



CREATE INDEX "incidents_status_idx" ON "public"."incidents" USING "btree" ("status", "created_at" DESC) WHERE ("status" <> 'resolved'::"text");



CREATE INDEX "lgpd_requests_contact_idx" ON "public"."lgpd_requests" USING "btree" ("contact_id") WHERE ("contact_id" IS NOT NULL);



CREATE INDEX "lgpd_requests_emergency_idx" ON "public"."lgpd_requests" USING "btree" ("organization_id", "emergency", "due_at") WHERE ("emergency" = true);



CREATE INDEX "lgpd_requests_org_due_idx" ON "public"."lgpd_requests" USING "btree" ("organization_id", "due_at") WHERE ("status" = ANY (ARRAY['received'::"text", 'processing'::"text"]));



CREATE INDEX "lgpd_requests_org_status_idx" ON "public"."lgpd_requests" USING "btree" ("organization_id", "status");



CREATE INDEX "nuvemshop_products_org_idx" ON "public"."nuvemshop_products" USING "btree" ("organization_id");



CREATE INDEX "nuvemshop_products_rag_pending_idx" ON "public"."nuvemshop_products" USING "btree" ("organization_id") WHERE ("rag_indexed_at" IS NULL);



CREATE INDEX "nuvemshop_products_title_trgm" ON "public"."nuvemshop_products" USING "gin" ("title" "public"."gin_trgm_ops");



CREATE INDEX "orders_contact_idx" ON "public"."orders" USING "btree" ("contact_id") WHERE ("contact_id" IS NOT NULL);



CREATE INDEX "orders_customer_external_idx" ON "public"."orders" USING "btree" ("organization_id", "external_provider", "customer_external_id");



CREATE INDEX "orders_org_ordered_idx" ON "public"."orders" USING "btree" ("organization_id", "ordered_at" DESC);



CREATE INDEX "orders_payload_gin" ON "public"."orders" USING "gin" ("payload" "jsonb_path_ops");



CREATE INDEX "orders_status_idx" ON "public"."orders" USING "btree" ("organization_id", "status");



CREATE INDEX "storage_redaction_queue_org_idx" ON "public"."storage_redaction_queue" USING "btree" ("organization_id");



CREATE INDEX "storage_redaction_queue_status_idx" ON "public"."storage_redaction_queue" USING "btree" ("status", "enqueued_at") WHERE ("status" = 'pending'::"text");



CREATE INDEX "tenant_integrations_expires_idx" ON "public"."tenant_integrations" USING "btree" ("expires_at") WHERE ("expires_at" IS NOT NULL);



CREATE INDEX "tenant_integrations_org_idx" ON "public"."tenant_integrations" USING "btree" ("organization_id");



CREATE UNIQUE INDEX "tenant_integrations_path_token_idx" ON "public"."tenant_integrations" USING "btree" ("webhook_path_token");



CREATE INDEX "tenant_integrations_status_idx" ON "public"."tenant_integrations" USING "btree" ("status") WHERE ("status" = ANY (ARRAY['token_expired'::"text", 'error'::"text"]));



CREATE UNIQUE INDEX "uniq_contacts_org_cpf" ON "public"."contacts" USING "btree" ("organization_id", "cpf_hash") WHERE (("cpf_hash" IS NOT NULL) AND ("is_merged_into" IS NULL));



CREATE UNIQUE INDEX "uniq_contacts_org_email" ON "public"."contacts" USING "btree" ("organization_id", "email_normalized") WHERE (("email_normalized" IS NOT NULL) AND ("is_merged_into" IS NULL));



CREATE UNIQUE INDEX "uniq_contacts_org_phone" ON "public"."contacts" USING "btree" ("organization_id", "phone_number") WHERE (("phone_number" IS NOT NULL) AND ("is_merged_into" IS NULL));



CREATE UNIQUE INDEX "uniq_crm_lead_links_lead_target_link" ON "public"."crm_lead_links" USING "btree" ("lead_id", "target_kind", "target_id", "link_kind");



CREATE UNIQUE INDEX "uniq_crm_leads_org_source_external" ON "public"."crm_leads" USING "btree" ("organization_id", "source", "external_id") WHERE ("external_id" IS NOT NULL);



CREATE UNIQUE INDEX "uniq_crm_pipelines_org_default" ON "public"."crm_pipelines" USING "btree" ("organization_id") WHERE ("is_default" = true);



CREATE UNIQUE INDEX "uniq_crm_pipelines_org_slug" ON "public"."crm_pipelines" USING "btree" ("organization_id", "slug");



CREATE UNIQUE INDEX "uniq_crm_stages_pipeline_lost" ON "public"."crm_stages" USING "btree" ("pipeline_id") WHERE (("is_lost" = true) AND ("is_archived" = false));



CREATE UNIQUE INDEX "uniq_crm_stages_pipeline_slug" ON "public"."crm_stages" USING "btree" ("pipeline_id", "slug");



CREATE UNIQUE INDEX "uniq_crm_stages_pipeline_won" ON "public"."crm_stages" USING "btree" ("pipeline_id") WHERE (("is_won" = true) AND ("is_archived" = false));



CREATE INDEX "webhook_events_log_dlq_idx" ON "public"."webhook_events_log" USING "btree" ("organization_id", "provider") WHERE ("status" = 'dead'::"text");



CREATE INDEX "webhook_events_log_lgpd_idx" ON "public"."webhook_events_log" USING "btree" ("organization_id", "provider", "event_type", "received_at" DESC) WHERE ("event_type" = ANY (ARRAY['customer/redact'::"text", 'customer/data_request'::"text", 'store/redact'::"text"]));



CREATE OR REPLACE TRIGGER "ai_faq_items_updated_at" BEFORE UPDATE ON "public"."ai_faq_items" FOR EACH ROW EXECUTE FUNCTION "public"."fn_set_updated_at"();



CREATE OR REPLACE TRIGGER "incidents_updated_at" BEFORE UPDATE ON "public"."incidents" FOR EACH ROW EXECUTE FUNCTION "public"."fn_set_updated_at"();



CREATE OR REPLACE TRIGGER "trg_ai_agent_runs_audit" AFTER INSERT OR DELETE OR UPDATE ON "public"."ai_agent_runs" FOR EACH ROW EXECUTE FUNCTION "public"."fn_audit_log_row"();



CREATE OR REPLACE TRIGGER "trg_ai_agent_versions_audit" AFTER INSERT OR DELETE OR UPDATE ON "public"."ai_agent_versions" FOR EACH ROW EXECUTE FUNCTION "public"."fn_audit_log_row"();



CREATE OR REPLACE TRIGGER "trg_ai_agents_audit" AFTER INSERT OR DELETE OR UPDATE ON "public"."ai_agents" FOR EACH ROW EXECUTE FUNCTION "public"."fn_audit_log_row"();



CREATE OR REPLACE TRIGGER "trg_ai_agents_updated_at" BEFORE UPDATE ON "public"."ai_agents" FOR EACH ROW EXECUTE FUNCTION "public"."fn_set_updated_at"();



CREATE OR REPLACE TRIGGER "trg_ai_budgets_updated_at" BEFORE UPDATE ON "public"."ai_budgets" FOR EACH ROW EXECUTE FUNCTION "public"."fn_set_updated_at"();



CREATE OR REPLACE TRIGGER "trg_ai_invocations_budget" AFTER INSERT ON "public"."ai_invocations" FOR EACH ROW EXECUTE FUNCTION "public"."fn_update_budget_consumption"();



CREATE OR REPLACE TRIGGER "trg_ai_knowledge_sources_updated_at" BEFORE UPDATE ON "public"."ai_knowledge_sources" FOR EACH ROW EXECUTE FUNCTION "public"."fn_set_updated_at"();



CREATE OR REPLACE TRIGGER "trg_ai_provider_credentials_audit" AFTER INSERT OR DELETE OR UPDATE ON "public"."ai_provider_credentials" FOR EACH ROW EXECUTE FUNCTION "public"."fn_audit_log_row"();



CREATE OR REPLACE TRIGGER "trg_api_tokens_touch" BEFORE UPDATE ON "public"."api_tokens" FOR EACH ROW EXECUTE FUNCTION "public"."fn_touch_updated_at"();



CREATE OR REPLACE TRIGGER "trg_channel_sessions_status_audit" AFTER UPDATE OF "status" ON "public"."channel_sessions" FOR EACH ROW WHEN (("old"."status" IS DISTINCT FROM "new"."status")) EXECUTE FUNCTION "public"."fn_emit_channel_session_status_changed"();



CREATE OR REPLACE TRIGGER "trg_channel_sessions_updated_at" BEFORE UPDATE ON "public"."channel_sessions" FOR EACH ROW EXECUTE FUNCTION "public"."fn_set_updated_at"();



CREATE OR REPLACE TRIGGER "trg_contacts_updated_at" BEFORE UPDATE ON "public"."contacts" FOR EACH ROW EXECUTE FUNCTION "public"."fn_set_updated_at"();



CREATE OR REPLACE TRIGGER "trg_conversations_updated_at" BEFORE UPDATE ON "public"."conversations" FOR EACH ROW EXECUTE FUNCTION "public"."fn_set_updated_at"();



CREATE OR REPLACE TRIGGER "trg_crm_lead_close_on_stage" BEFORE INSERT OR UPDATE OF "stage_id" ON "public"."crm_leads" FOR EACH ROW EXECUTE FUNCTION "public"."fn_crm_lead_close_on_stage"();



CREATE OR REPLACE TRIGGER "trg_crm_leads_updated_at" BEFORE UPDATE ON "public"."crm_leads" FOR EACH ROW EXECUTE FUNCTION "public"."fn_set_updated_at"();



CREATE OR REPLACE TRIGGER "trg_crm_pipelines_updated_at" BEFORE UPDATE ON "public"."crm_pipelines" FOR EACH ROW EXECUTE FUNCTION "public"."fn_set_updated_at"();



CREATE OR REPLACE TRIGGER "trg_crm_stages_updated_at" BEFORE UPDATE ON "public"."crm_stages" FOR EACH ROW EXECUTE FUNCTION "public"."fn_set_updated_at"();



CREATE OR REPLACE TRIGGER "trg_emit_event_on_lead_change" AFTER INSERT OR UPDATE ON "public"."crm_leads" FOR EACH ROW EXECUTE FUNCTION "public"."fn_emit_event_on_lead_change"();



CREATE OR REPLACE TRIGGER "trg_event_log_touch" BEFORE UPDATE ON "public"."event_log" FOR EACH ROW EXECUTE FUNCTION "public"."fn_touch_updated_at"();



CREATE OR REPLACE TRIGGER "trg_lgpd_requests_updated_at" BEFORE UPDATE ON "public"."lgpd_requests" FOR EACH ROW EXECUTE FUNCTION "public"."fn_set_updated_at"();



CREATE OR REPLACE TRIGGER "trg_messages_emit_event" AFTER INSERT ON "public"."messages" FOR EACH ROW EXECUTE FUNCTION "public"."fn_emit_message_event"();



CREATE OR REPLACE TRIGGER "trg_messages_updated_at" BEFORE UPDATE ON "public"."messages" FOR EACH ROW EXECUTE FUNCTION "public"."fn_set_updated_at"();



CREATE OR REPLACE TRIGGER "trg_nuvemshop_products_updated_at" BEFORE UPDATE ON "public"."nuvemshop_products" FOR EACH ROW EXECUTE FUNCTION "public"."fn_set_updated_at"();



CREATE OR REPLACE TRIGGER "trg_orders_updated_at" BEFORE UPDATE ON "public"."orders" FOR EACH ROW EXECUTE FUNCTION "public"."fn_set_updated_at"();



CREATE OR REPLACE TRIGGER "trg_organizations_touch" BEFORE UPDATE ON "public"."organizations" FOR EACH ROW EXECUTE FUNCTION "public"."fn_touch_updated_at"();



CREATE OR REPLACE TRIGGER "trg_seed_default_pipeline_for_org" AFTER INSERT ON "public"."organizations" FOR EACH ROW EXECUTE FUNCTION "public"."fn_seed_default_pipeline_for_org"();



CREATE OR REPLACE TRIGGER "trg_tenant_integrations_updated_at" BEFORE UPDATE ON "public"."tenant_integrations" FOR EACH ROW EXECUTE FUNCTION "public"."fn_set_updated_at"();



CREATE OR REPLACE TRIGGER "trg_update_last_activity_at" AFTER INSERT ON "public"."crm_lead_activities" FOR EACH ROW EXECUTE FUNCTION "public"."fn_update_last_activity_at"();



CREATE OR REPLACE TRIGGER "trg_user_orgs_touch" BEFORE UPDATE ON "public"."user_organizations" FOR EACH ROW EXECUTE FUNCTION "public"."fn_touch_updated_at"();



CREATE OR REPLACE TRIGGER "trg_validate_activity_lead_org" BEFORE INSERT ON "public"."crm_lead_activities" FOR EACH ROW EXECUTE FUNCTION "public"."fn_validate_activity_lead_org"();



CREATE OR REPLACE TRIGGER "trg_validate_lost_reason_required" BEFORE INSERT OR UPDATE OF "status", "lost_reason" ON "public"."crm_leads" FOR EACH ROW EXECUTE FUNCTION "public"."fn_validate_lost_reason_required"();



ALTER TABLE ONLY "public"."ai_agent_runs"
    ADD CONSTRAINT "ai_agent_runs_agent_id_fkey" FOREIGN KEY ("agent_id") REFERENCES "public"."ai_agents"("id") ON DELETE RESTRICT;



ALTER TABLE ONLY "public"."ai_agent_runs"
    ADD CONSTRAINT "ai_agent_runs_agent_version_id_fkey" FOREIGN KEY ("agent_version_id") REFERENCES "public"."ai_agent_versions"("id") ON DELETE RESTRICT;



ALTER TABLE ONLY "public"."ai_agent_runs"
    ADD CONSTRAINT "ai_agent_runs_channel_session_id_fkey" FOREIGN KEY ("channel_session_id") REFERENCES "public"."channel_sessions"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."ai_agent_runs"
    ADD CONSTRAINT "ai_agent_runs_contact_id_fkey" FOREIGN KEY ("contact_id") REFERENCES "public"."contacts"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."ai_agent_runs"
    ADD CONSTRAINT "ai_agent_runs_conversation_id_fkey" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversations"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."ai_agent_runs"
    ADD CONSTRAINT "ai_agent_runs_inbound_message_id_fkey" FOREIGN KEY ("inbound_message_id") REFERENCES "public"."messages"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."ai_agent_runs"
    ADD CONSTRAINT "ai_agent_runs_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."ai_agent_runs"
    ADD CONSTRAINT "ai_agent_runs_outbound_message_id_fkey" FOREIGN KEY ("outbound_message_id") REFERENCES "public"."messages"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."ai_agent_versions"
    ADD CONSTRAINT "ai_agent_versions_agent_id_fkey" FOREIGN KEY ("agent_id") REFERENCES "public"."ai_agents"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."ai_agent_versions"
    ADD CONSTRAINT "ai_agent_versions_channel_session_id_fkey" FOREIGN KEY ("channel_session_id") REFERENCES "public"."channel_sessions"("id") ON DELETE RESTRICT;



ALTER TABLE ONLY "public"."ai_agent_versions"
    ADD CONSTRAINT "ai_agent_versions_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "auth"."users"("id");



ALTER TABLE ONLY "public"."ai_agent_versions"
    ADD CONSTRAINT "ai_agent_versions_credential_id_fkey" FOREIGN KEY ("credential_id") REFERENCES "public"."ai_provider_credentials"("id") ON DELETE RESTRICT;



ALTER TABLE ONLY "public"."ai_agent_versions"
    ADD CONSTRAINT "ai_agent_versions_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."ai_agents"
    ADD CONSTRAINT "ai_agents_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "auth"."users"("id");



ALTER TABLE ONLY "public"."ai_agents"
    ADD CONSTRAINT "ai_agents_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."ai_agents"
    ADD CONSTRAINT "ai_agents_published_version_id_fkey" FOREIGN KEY ("published_version_id") REFERENCES "public"."ai_agent_versions"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."ai_budgets"
    ADD CONSTRAINT "ai_budgets_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."ai_chunks"
    ADD CONSTRAINT "ai_chunks_knowledge_source_id_fkey" FOREIGN KEY ("knowledge_source_id") REFERENCES "public"."ai_knowledge_sources"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."ai_chunks"
    ADD CONSTRAINT "ai_chunks_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."ai_faq_items"
    ADD CONSTRAINT "ai_faq_items_knowledge_source_id_fkey" FOREIGN KEY ("knowledge_source_id") REFERENCES "public"."ai_knowledge_sources"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."ai_faq_items"
    ADD CONSTRAINT "ai_faq_items_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."ai_invocations"
    ADD CONSTRAINT "ai_invocations_agent_id_fkey" FOREIGN KEY ("agent_id") REFERENCES "public"."ai_agents"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."ai_invocations"
    ADD CONSTRAINT "ai_invocations_conversation_id_fkey" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversations"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."ai_invocations"
    ADD CONSTRAINT "ai_invocations_message_id_fkey" FOREIGN KEY ("message_id") REFERENCES "public"."messages"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."ai_invocations"
    ADD CONSTRAINT "ai_invocations_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."ai_knowledge_sources"
    ADD CONSTRAINT "ai_knowledge_sources_agent_id_fkey" FOREIGN KEY ("agent_id") REFERENCES "public"."ai_agents"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."ai_knowledge_sources"
    ADD CONSTRAINT "ai_knowledge_sources_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."ai_knowledge_versions"
    ADD CONSTRAINT "ai_knowledge_versions_activated_by_fkey" FOREIGN KEY ("activated_by") REFERENCES "auth"."users"("id");



ALTER TABLE ONLY "public"."ai_knowledge_versions"
    ADD CONSTRAINT "ai_knowledge_versions_agent_id_fkey" FOREIGN KEY ("agent_id") REFERENCES "public"."ai_agents"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."ai_knowledge_versions"
    ADD CONSTRAINT "ai_knowledge_versions_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."ai_provider_credentials"
    ADD CONSTRAINT "ai_provider_credentials_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "auth"."users"("id");



ALTER TABLE ONLY "public"."ai_provider_credentials"
    ADD CONSTRAINT "ai_provider_credentials_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."api_audit_log"
    ADD CONSTRAINT "api_audit_log_actor_api_token_id_fkey" FOREIGN KEY ("actor_api_token_id") REFERENCES "public"."api_tokens"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."api_audit_log"
    ADD CONSTRAINT "api_audit_log_actor_user_id_fkey" FOREIGN KEY ("actor_user_id") REFERENCES "auth"."users"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."api_audit_log"
    ADD CONSTRAINT "api_audit_log_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."api_tokens"
    ADD CONSTRAINT "api_tokens_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "auth"."users"("id") ON DELETE RESTRICT;



ALTER TABLE ONLY "public"."api_tokens"
    ADD CONSTRAINT "api_tokens_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."api_tokens"
    ADD CONSTRAINT "api_tokens_revoked_by_fkey" FOREIGN KEY ("revoked_by") REFERENCES "auth"."users"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."channel_session_warmup"
    ADD CONSTRAINT "channel_session_warmup_channel_session_id_fkey" FOREIGN KEY ("channel_session_id") REFERENCES "public"."channel_sessions"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."channel_session_warmup"
    ADD CONSTRAINT "channel_session_warmup_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."channel_sessions"
    ADD CONSTRAINT "channel_sessions_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "auth"."users"("id");



ALTER TABLE ONLY "public"."channel_sessions"
    ADD CONSTRAINT "channel_sessions_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."contacts"
    ADD CONSTRAINT "contacts_is_merged_into_fkey" FOREIGN KEY ("is_merged_into") REFERENCES "public"."contacts"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."contacts"
    ADD CONSTRAINT "contacts_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."conversations"
    ADD CONSTRAINT "conversations_assigned_to_user_id_fkey" FOREIGN KEY ("assigned_to_user_id") REFERENCES "auth"."users"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."conversations"
    ADD CONSTRAINT "conversations_channel_session_id_fkey" FOREIGN KEY ("channel_session_id") REFERENCES "public"."channel_sessions"("id") ON DELETE RESTRICT;



ALTER TABLE ONLY "public"."conversations"
    ADD CONSTRAINT "conversations_contact_id_fkey" FOREIGN KEY ("contact_id") REFERENCES "public"."contacts"("id") ON DELETE RESTRICT;



ALTER TABLE ONLY "public"."conversations"
    ADD CONSTRAINT "conversations_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."conversations"
    ADD CONSTRAINT "conversations_usable_for_rag_marked_by_fkey" FOREIGN KEY ("usable_for_rag_marked_by") REFERENCES "auth"."users"("id");



ALTER TABLE ONLY "public"."crm_lead_activities"
    ADD CONSTRAINT "crm_lead_activities_contact_id_fkey" FOREIGN KEY ("contact_id") REFERENCES "public"."contacts"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."crm_lead_activities"
    ADD CONSTRAINT "crm_lead_activities_lead_id_fkey" FOREIGN KEY ("lead_id") REFERENCES "public"."crm_leads"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."crm_lead_activities"
    ADD CONSTRAINT "crm_lead_activities_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."crm_lead_links"
    ADD CONSTRAINT "crm_lead_links_lead_id_fkey" FOREIGN KEY ("lead_id") REFERENCES "public"."crm_leads"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."crm_lead_links"
    ADD CONSTRAINT "crm_lead_links_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."crm_leads"
    ADD CONSTRAINT "crm_leads_contact_id_fkey" FOREIGN KEY ("contact_id") REFERENCES "public"."contacts"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."crm_leads"
    ADD CONSTRAINT "crm_leads_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."crm_leads"
    ADD CONSTRAINT "crm_leads_pipeline_id_fkey" FOREIGN KEY ("pipeline_id") REFERENCES "public"."crm_pipelines"("id") ON DELETE RESTRICT;



ALTER TABLE ONLY "public"."crm_leads"
    ADD CONSTRAINT "crm_leads_stage_id_fkey" FOREIGN KEY ("stage_id") REFERENCES "public"."crm_stages"("id") ON DELETE RESTRICT;



ALTER TABLE ONLY "public"."crm_pipelines"
    ADD CONSTRAINT "crm_pipelines_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."crm_stages"
    ADD CONSTRAINT "crm_stages_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."crm_stages"
    ADD CONSTRAINT "crm_stages_pipeline_id_fkey" FOREIGN KEY ("pipeline_id") REFERENCES "public"."crm_pipelines"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."event_log"
    ADD CONSTRAINT "event_log_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."idempotency_keys"
    ADD CONSTRAINT "idempotency_keys_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."incidents"
    ADD CONSTRAINT "incidents_acknowledged_by_fkey" FOREIGN KEY ("acknowledged_by") REFERENCES "auth"."users"("id");



ALTER TABLE ONLY "public"."incidents"
    ADD CONSTRAINT "incidents_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."incidents"
    ADD CONSTRAINT "incidents_resolved_by_fkey" FOREIGN KEY ("resolved_by") REFERENCES "auth"."users"("id");



ALTER TABLE ONLY "public"."lgpd_requests"
    ADD CONSTRAINT "lgpd_requests_contact_id_fkey" FOREIGN KEY ("contact_id") REFERENCES "public"."contacts"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."lgpd_requests"
    ADD CONSTRAINT "lgpd_requests_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."merge_queue"
    ADD CONSTRAINT "merge_queue_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."messages"
    ADD CONSTRAINT "messages_activity_id_fkey" FOREIGN KEY ("activity_id") REFERENCES "public"."crm_lead_activities"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."messages"
    ADD CONSTRAINT "messages_channel_session_id_fkey" FOREIGN KEY ("channel_session_id") REFERENCES "public"."channel_sessions"("id") ON DELETE RESTRICT;



ALTER TABLE ONLY "public"."messages"
    ADD CONSTRAINT "messages_contact_id_fkey" FOREIGN KEY ("contact_id") REFERENCES "public"."contacts"("id") ON DELETE RESTRICT;



ALTER TABLE ONLY "public"."messages"
    ADD CONSTRAINT "messages_conversation_id_fkey" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversations"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."messages"
    ADD CONSTRAINT "messages_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."messages"
    ADD CONSTRAINT "messages_sent_by_user_id_fkey" FOREIGN KEY ("sent_by_user_id") REFERENCES "auth"."users"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."nuvemshop_products"
    ADD CONSTRAINT "nuvemshop_products_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."orders"
    ADD CONSTRAINT "orders_contact_id_fkey" FOREIGN KEY ("contact_id") REFERENCES "public"."contacts"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."orders"
    ADD CONSTRAINT "orders_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."organizations"
    ADD CONSTRAINT "organizations_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "auth"."users"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."organizations"
    ADD CONSTRAINT "organizations_suspended_by_fkey" FOREIGN KEY ("suspended_by") REFERENCES "auth"."users"("id");



ALTER TABLE ONLY "public"."platform_admins"
    ADD CONSTRAINT "platform_admins_granted_by_fkey" FOREIGN KEY ("granted_by") REFERENCES "auth"."users"("id") ON DELETE RESTRICT;



ALTER TABLE ONLY "public"."platform_admins"
    ADD CONSTRAINT "platform_admins_revoked_by_fkey" FOREIGN KEY ("revoked_by") REFERENCES "auth"."users"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."platform_admins"
    ADD CONSTRAINT "platform_admins_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "auth"."users"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."storage_redaction_queue"
    ADD CONSTRAINT "storage_redaction_queue_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."storage_redaction_queue"
    ADD CONSTRAINT "storage_redaction_queue_request_id_fkey" FOREIGN KEY ("request_id") REFERENCES "public"."lgpd_requests"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."tenant_integrations"
    ADD CONSTRAINT "tenant_integrations_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."user_organizations"
    ADD CONSTRAINT "user_organizations_invited_by_fkey" FOREIGN KEY ("invited_by") REFERENCES "auth"."users"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."user_organizations"
    ADD CONSTRAINT "user_organizations_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."user_organizations"
    ADD CONSTRAINT "user_organizations_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "auth"."users"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."user_recovery_codes"
    ADD CONSTRAINT "user_recovery_codes_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "auth"."users"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."webhook_events_log"
    ADD CONSTRAINT "webhook_events_log_channel_session_id_fkey" FOREIGN KEY ("channel_session_id") REFERENCES "public"."channel_sessions"("id") ON DELETE SET NULL;



ALTER TABLE "public"."ai_agent_runs" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."ai_agent_versions" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."ai_agents" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."ai_budgets" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."ai_chunks" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."ai_faq_items" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."ai_invocations" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."ai_knowledge_sources" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."ai_knowledge_versions" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."ai_models" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "ai_models_read_all" ON "public"."ai_models" FOR SELECT USING (true);



ALTER TABLE "public"."ai_pricing" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "ai_pricing_public_read" ON "public"."ai_pricing" FOR SELECT USING (true);



ALTER TABLE "public"."ai_provider_credentials" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."api_audit_log" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."api_tokens" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "api_tokens_admin_only" ON "public"."api_tokens" USING (("public"."fn_role_at_least"("organization_id", 'admin'::"text") OR "public"."fn_is_platform_admin"())) WITH CHECK (("public"."fn_role_at_least"("organization_id", 'admin'::"text") OR "public"."fn_is_platform_admin"()));



CREATE POLICY "audit_log_insert_tenant_member" ON "public"."api_audit_log" FOR INSERT TO "authenticated" WITH CHECK ((("organization_id" IS NULL) OR ("organization_id" IN ( SELECT "public"."fn_user_org_ids"() AS "fn_user_org_ids")) OR "public"."fn_is_platform_admin"()));



CREATE POLICY "audit_log_select" ON "public"."api_audit_log" FOR SELECT USING (("public"."fn_is_platform_admin"() OR (("organization_id" IN ( SELECT "public"."fn_user_org_ids"() AS "fn_user_org_ids")) AND "public"."fn_role_at_least"("organization_id", 'admin'::"text"))));



ALTER TABLE "public"."channel_session_warmup" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."channel_sessions" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "channel_sessions_tenant_isolation_all" ON "public"."channel_sessions" USING ((("organization_id" IN ( SELECT "public"."fn_user_org_ids"() AS "fn_user_org_ids")) OR "public"."fn_is_platform_admin"())) WITH CHECK ((("organization_id" IN ( SELECT "public"."fn_user_org_ids"() AS "fn_user_org_ids")) OR "public"."fn_is_platform_admin"()));



ALTER TABLE "public"."contacts" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."conversations" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "conversations_tenant_isolation_all" ON "public"."conversations" USING ((("organization_id" IN ( SELECT "public"."fn_user_org_ids"() AS "fn_user_org_ids")) OR "public"."fn_is_platform_admin"())) WITH CHECK ((("organization_id" IN ( SELECT "public"."fn_user_org_ids"() AS "fn_user_org_ids")) OR "public"."fn_is_platform_admin"()));



ALTER TABLE "public"."crm_lead_activities" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."crm_lead_links" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."crm_leads" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."crm_pipelines" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."crm_stages" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."event_log" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "event_log_select" ON "public"."event_log" FOR SELECT USING ((("organization_id" IN ( SELECT "public"."fn_user_org_ids"() AS "fn_user_org_ids")) OR "public"."fn_is_platform_admin"()));



ALTER TABLE "public"."idempotency_keys" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "idempotency_tenant" ON "public"."idempotency_keys" USING (("organization_id" IN ( SELECT "public"."fn_user_org_ids"() AS "fn_user_org_ids"))) WITH CHECK (("organization_id" IN ( SELECT "public"."fn_user_org_ids"() AS "fn_user_org_ids")));



ALTER TABLE "public"."incidents" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."lgpd_requests" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "lgpd_requests_admin_select" ON "public"."lgpd_requests" FOR SELECT USING (("public"."fn_is_platform_admin"() OR (("organization_id" IN ( SELECT "public"."fn_user_org_ids"() AS "fn_user_org_ids")) AND "public"."fn_role_at_least"("organization_id", 'admin'::"text"))));



CREATE POLICY "lgpd_requests_admin_write" ON "public"."lgpd_requests" USING (("public"."fn_is_platform_admin"() OR (("organization_id" IN ( SELECT "public"."fn_user_org_ids"() AS "fn_user_org_ids")) AND "public"."fn_role_at_least"("organization_id", 'admin'::"text")))) WITH CHECK (("public"."fn_is_platform_admin"() OR (("organization_id" IN ( SELECT "public"."fn_user_org_ids"() AS "fn_user_org_ids")) AND "public"."fn_role_at_least"("organization_id", 'admin'::"text"))));



ALTER TABLE "public"."merge_queue" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "merge_queue_manager_select" ON "public"."merge_queue" FOR SELECT USING (("public"."fn_is_platform_admin"() OR (("organization_id" IN ( SELECT "public"."fn_user_org_ids"() AS "fn_user_org_ids")) AND "public"."fn_role_at_least"("organization_id", 'manager'::"text"))));



CREATE POLICY "merge_queue_manager_write" ON "public"."merge_queue" USING (("public"."fn_is_platform_admin"() OR (("organization_id" IN ( SELECT "public"."fn_user_org_ids"() AS "fn_user_org_ids")) AND "public"."fn_role_at_least"("organization_id", 'manager'::"text")))) WITH CHECK (("public"."fn_is_platform_admin"() OR (("organization_id" IN ( SELECT "public"."fn_user_org_ids"() AS "fn_user_org_ids")) AND "public"."fn_role_at_least"("organization_id", 'manager'::"text"))));



ALTER TABLE "public"."messages" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "messages_tenant_isolation_all" ON "public"."messages" USING ((("organization_id" IN ( SELECT "public"."fn_user_org_ids"() AS "fn_user_org_ids")) OR "public"."fn_is_platform_admin"())) WITH CHECK ((("organization_id" IN ( SELECT "public"."fn_user_org_ids"() AS "fn_user_org_ids")) OR "public"."fn_is_platform_admin"()));



ALTER TABLE "public"."nuvemshop_products" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "nuvemshop_products_tenant" ON "public"."nuvemshop_products" USING ((("organization_id" IN ( SELECT "public"."fn_user_org_ids"() AS "fn_user_org_ids")) OR "public"."fn_is_platform_admin"())) WITH CHECK ((("organization_id" IN ( SELECT "public"."fn_user_org_ids"() AS "fn_user_org_ids")) OR "public"."fn_is_platform_admin"()));



ALTER TABLE "public"."orders" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "orders_tenant_select" ON "public"."orders" FOR SELECT USING ((("organization_id" IN ( SELECT "public"."fn_user_org_ids"() AS "fn_user_org_ids")) OR "public"."fn_is_platform_admin"()));



CREATE POLICY "orders_tenant_write" ON "public"."orders" USING ((("organization_id" IN ( SELECT "public"."fn_user_org_ids"() AS "fn_user_org_ids")) OR "public"."fn_is_platform_admin"())) WITH CHECK ((("organization_id" IN ( SELECT "public"."fn_user_org_ids"() AS "fn_user_org_ids")) OR "public"."fn_is_platform_admin"()));



ALTER TABLE "public"."organizations" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "orgs_select" ON "public"."organizations" FOR SELECT USING ((("id" IN ( SELECT "public"."fn_user_org_ids"() AS "fn_user_org_ids")) OR "public"."fn_is_platform_admin"()));



CREATE POLICY "orgs_write_platform_admin" ON "public"."organizations" USING ("public"."fn_is_platform_admin"()) WITH CHECK ("public"."fn_is_platform_admin"());



CREATE POLICY "platform_admin_only_incidents" ON "public"."incidents" USING ("public"."fn_is_platform_admin"()) WITH CHECK ("public"."fn_is_platform_admin"());



ALTER TABLE "public"."platform_admins" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "platform_admins_self" ON "public"."platform_admins" FOR SELECT USING ("public"."fn_is_platform_admin"());



CREATE POLICY "recovery_codes_self" ON "public"."user_recovery_codes" USING (("user_id" = "auth"."uid"())) WITH CHECK (("user_id" = "auth"."uid"()));



ALTER TABLE "public"."storage_redaction_queue" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."tenant_integrations" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "tenant_integrations_admin_write" ON "public"."tenant_integrations" USING (("public"."fn_is_platform_admin"() OR (("organization_id" IN ( SELECT "public"."fn_user_org_ids"() AS "fn_user_org_ids")) AND "public"."fn_role_at_least"("organization_id", 'manager'::"text")))) WITH CHECK (("public"."fn_is_platform_admin"() OR (("organization_id" IN ( SELECT "public"."fn_user_org_ids"() AS "fn_user_org_ids")) AND "public"."fn_role_at_least"("organization_id", 'manager'::"text"))));



CREATE POLICY "tenant_integrations_select" ON "public"."tenant_integrations" FOR SELECT USING ((("organization_id" IN ( SELECT "public"."fn_user_org_ids"() AS "fn_user_org_ids")) OR "public"."fn_is_platform_admin"()));



CREATE POLICY "tenant_isolation_ai_agent_runs_all" ON "public"."ai_agent_runs" USING (("organization_id" IN ( SELECT "fn_user_org_ids"."fn_user_org_ids"
   FROM "public"."fn_user_org_ids"() "fn_user_org_ids"("fn_user_org_ids")))) WITH CHECK (("organization_id" IN ( SELECT "fn_user_org_ids"."fn_user_org_ids"
   FROM "public"."fn_user_org_ids"() "fn_user_org_ids"("fn_user_org_ids"))));



CREATE POLICY "tenant_isolation_ai_agent_versions_all" ON "public"."ai_agent_versions" USING (("organization_id" IN ( SELECT "fn_user_org_ids"."fn_user_org_ids"
   FROM "public"."fn_user_org_ids"() "fn_user_org_ids"("fn_user_org_ids")))) WITH CHECK (("organization_id" IN ( SELECT "fn_user_org_ids"."fn_user_org_ids"
   FROM "public"."fn_user_org_ids"() "fn_user_org_ids"("fn_user_org_ids"))));



CREATE POLICY "tenant_isolation_ai_agents_all" ON "public"."ai_agents" USING ((("organization_id" IN ( SELECT "public"."fn_user_org_ids"() AS "fn_user_org_ids")) OR "public"."fn_is_platform_admin"())) WITH CHECK ((("organization_id" IN ( SELECT "public"."fn_user_org_ids"() AS "fn_user_org_ids")) OR "public"."fn_is_platform_admin"()));



CREATE POLICY "tenant_isolation_ai_budgets_all" ON "public"."ai_budgets" USING ((("organization_id" IN ( SELECT "public"."fn_user_org_ids"() AS "fn_user_org_ids")) OR "public"."fn_is_platform_admin"())) WITH CHECK ((("organization_id" IN ( SELECT "public"."fn_user_org_ids"() AS "fn_user_org_ids")) OR "public"."fn_is_platform_admin"()));



CREATE POLICY "tenant_isolation_ai_chunks_all" ON "public"."ai_chunks" USING ((("organization_id" IN ( SELECT "public"."fn_user_org_ids"() AS "fn_user_org_ids")) OR "public"."fn_is_platform_admin"())) WITH CHECK ((("organization_id" IN ( SELECT "public"."fn_user_org_ids"() AS "fn_user_org_ids")) OR "public"."fn_is_platform_admin"()));



CREATE POLICY "tenant_isolation_ai_faq_items_all" ON "public"."ai_faq_items" USING (("organization_id" IN ( SELECT "public"."fn_user_org_ids"() AS "fn_user_org_ids"))) WITH CHECK (("organization_id" IN ( SELECT "public"."fn_user_org_ids"() AS "fn_user_org_ids")));



CREATE POLICY "tenant_isolation_ai_invocations_all" ON "public"."ai_invocations" USING ((("organization_id" IN ( SELECT "public"."fn_user_org_ids"() AS "fn_user_org_ids")) OR "public"."fn_is_platform_admin"())) WITH CHECK ((("organization_id" IN ( SELECT "public"."fn_user_org_ids"() AS "fn_user_org_ids")) OR "public"."fn_is_platform_admin"()));



CREATE POLICY "tenant_isolation_ai_kbv_all" ON "public"."ai_knowledge_versions" USING ((("organization_id" IN ( SELECT "public"."fn_user_org_ids"() AS "fn_user_org_ids")) OR "public"."fn_is_platform_admin"())) WITH CHECK ((("organization_id" IN ( SELECT "public"."fn_user_org_ids"() AS "fn_user_org_ids")) OR "public"."fn_is_platform_admin"()));



CREATE POLICY "tenant_isolation_ai_knowledge_sources_all" ON "public"."ai_knowledge_sources" USING ((("organization_id" IN ( SELECT "public"."fn_user_org_ids"() AS "fn_user_org_ids")) OR "public"."fn_is_platform_admin"())) WITH CHECK ((("organization_id" IN ( SELECT "public"."fn_user_org_ids"() AS "fn_user_org_ids")) OR "public"."fn_is_platform_admin"()));



CREATE POLICY "tenant_isolation_ai_provider_credentials_modify" ON "public"."ai_provider_credentials" USING (("organization_id" IN ( SELECT "fn_user_org_ids"."fn_user_org_ids"
   FROM "public"."fn_user_org_ids"() "fn_user_org_ids"("fn_user_org_ids")))) WITH CHECK (("organization_id" IN ( SELECT "fn_user_org_ids"."fn_user_org_ids"
   FROM "public"."fn_user_org_ids"() "fn_user_org_ids"("fn_user_org_ids"))));



CREATE POLICY "tenant_isolation_ai_provider_credentials_select" ON "public"."ai_provider_credentials" FOR SELECT USING (("organization_id" IN ( SELECT "fn_user_org_ids"."fn_user_org_ids"
   FROM "public"."fn_user_org_ids"() "fn_user_org_ids"("fn_user_org_ids"))));



CREATE POLICY "tenant_isolation_contacts_all" ON "public"."contacts" USING ((("organization_id" IN ( SELECT "public"."fn_user_org_ids"() AS "fn_user_org_ids")) OR "public"."fn_is_platform_admin"())) WITH CHECK ((("organization_id" IN ( SELECT "public"."fn_user_org_ids"() AS "fn_user_org_ids")) OR "public"."fn_is_platform_admin"()));



CREATE POLICY "tenant_isolation_crm_lead_activities_insert" ON "public"."crm_lead_activities" FOR INSERT WITH CHECK ((("organization_id" IN ( SELECT "public"."fn_user_org_ids"() AS "fn_user_org_ids")) OR "public"."fn_is_platform_admin"()));



CREATE POLICY "tenant_isolation_crm_lead_activities_select" ON "public"."crm_lead_activities" FOR SELECT USING ((("organization_id" IN ( SELECT "public"."fn_user_org_ids"() AS "fn_user_org_ids")) OR "public"."fn_is_platform_admin"()));



CREATE POLICY "tenant_isolation_crm_lead_links_all" ON "public"."crm_lead_links" USING ((("organization_id" IN ( SELECT "public"."fn_user_org_ids"() AS "fn_user_org_ids")) OR "public"."fn_is_platform_admin"())) WITH CHECK ((("organization_id" IN ( SELECT "public"."fn_user_org_ids"() AS "fn_user_org_ids")) OR "public"."fn_is_platform_admin"()));



CREATE POLICY "tenant_isolation_crm_leads_all" ON "public"."crm_leads" USING ((("organization_id" IN ( SELECT "public"."fn_user_org_ids"() AS "fn_user_org_ids")) OR "public"."fn_is_platform_admin"())) WITH CHECK ((("organization_id" IN ( SELECT "public"."fn_user_org_ids"() AS "fn_user_org_ids")) OR "public"."fn_is_platform_admin"()));



CREATE POLICY "tenant_isolation_crm_pipelines_all" ON "public"."crm_pipelines" USING ((("organization_id" IN ( SELECT "public"."fn_user_org_ids"() AS "fn_user_org_ids")) OR "public"."fn_is_platform_admin"())) WITH CHECK ((("organization_id" IN ( SELECT "public"."fn_user_org_ids"() AS "fn_user_org_ids")) OR "public"."fn_is_platform_admin"()));



CREATE POLICY "tenant_isolation_crm_stages_all" ON "public"."crm_stages" USING ((("organization_id" IN ( SELECT "public"."fn_user_org_ids"() AS "fn_user_org_ids")) OR "public"."fn_is_platform_admin"())) WITH CHECK ((("organization_id" IN ( SELECT "public"."fn_user_org_ids"() AS "fn_user_org_ids")) OR "public"."fn_is_platform_admin"()));



CREATE POLICY "tenant_isolation_storage_redaction_queue_all" ON "public"."storage_redaction_queue" USING (("organization_id" IN ( SELECT "fn_user_org_ids"."fn_user_org_ids"
   FROM "public"."fn_user_org_ids"() "fn_user_org_ids"("fn_user_org_ids")))) WITH CHECK (("organization_id" IN ( SELECT "fn_user_org_ids"."fn_user_org_ids"
   FROM "public"."fn_user_org_ids"() "fn_user_org_ids"("fn_user_org_ids"))));



ALTER TABLE "public"."user_organizations" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "user_orgs_delete" ON "public"."user_organizations" FOR DELETE USING (("public"."fn_role_at_least"("organization_id", 'admin'::"text") OR "public"."fn_is_platform_admin"()));



CREATE POLICY "user_orgs_insert" ON "public"."user_organizations" FOR INSERT WITH CHECK (("public"."fn_role_at_least"("organization_id", 'admin'::"text") OR "public"."fn_is_platform_admin"()));



CREATE POLICY "user_orgs_select" ON "public"."user_organizations" FOR SELECT USING ((("user_id" = "auth"."uid"()) OR "public"."fn_role_at_least"("organization_id", 'admin'::"text") OR "public"."fn_is_platform_admin"()));



CREATE POLICY "user_orgs_update" ON "public"."user_organizations" FOR UPDATE USING (("public"."fn_role_at_least"("organization_id", 'admin'::"text") OR "public"."fn_is_platform_admin"()));



ALTER TABLE "public"."user_recovery_codes" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "warmup_tenant_isolation_all" ON "public"."channel_session_warmup" USING ((("organization_id" IN ( SELECT "public"."fn_user_org_ids"() AS "fn_user_org_ids")) OR "public"."fn_is_platform_admin"())) WITH CHECK ((("organization_id" IN ( SELECT "public"."fn_user_org_ids"() AS "fn_user_org_ids")) OR "public"."fn_is_platform_admin"()));



ALTER TABLE "public"."webhook_events_log" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "webhook_events_log_tenant_read" ON "public"."webhook_events_log" FOR SELECT USING (("public"."fn_is_platform_admin"() OR (("organization_id" IS NOT NULL) AND ("organization_id" IN ( SELECT "public"."fn_user_org_ids"() AS "fn_user_org_ids")))));



GRANT USAGE ON SCHEMA "public" TO "postgres";
GRANT USAGE ON SCHEMA "public" TO "anon";
GRANT USAGE ON SCHEMA "public" TO "authenticated";
GRANT USAGE ON SCHEMA "public" TO "service_role";



REVOKE ALL ON FUNCTION "public"."activate_kb_version"("p_agent_id" "uuid", "p_version_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."activate_kb_version"("p_agent_id" "uuid", "p_version_id" "uuid") TO "authenticated";
GRANT ALL ON FUNCTION "public"."activate_kb_version"("p_agent_id" "uuid", "p_version_id" "uuid") TO "service_role";



GRANT ALL ON FUNCTION "public"."emit_event"("p_event_type" "text", "p_entity_kind" "text", "p_entity_id" "uuid", "p_payload" "jsonb", "p_metadata" "jsonb", "p_organization_id" "uuid") TO "authenticated";
GRANT ALL ON FUNCTION "public"."emit_event"("p_event_type" "text", "p_entity_kind" "text", "p_entity_id" "uuid", "p_payload" "jsonb", "p_metadata" "jsonb", "p_organization_id" "uuid") TO "service_role";



GRANT ALL ON FUNCTION "public"."fn_audit_log_row"() TO "service_role";



GRANT ALL ON FUNCTION "public"."fn_crm_lead_close_on_stage"() TO "anon";
GRANT ALL ON FUNCTION "public"."fn_crm_lead_close_on_stage"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."fn_crm_lead_close_on_stage"() TO "service_role";



REVOKE ALL ON FUNCTION "public"."fn_decrypt_oauth"("ciphertext" "bytea") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."fn_decrypt_oauth"("ciphertext" "bytea") TO "service_role";



GRANT ALL ON FUNCTION "public"."fn_emit_channel_session_status_changed"() TO "anon";
GRANT ALL ON FUNCTION "public"."fn_emit_channel_session_status_changed"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."fn_emit_channel_session_status_changed"() TO "service_role";



GRANT ALL ON FUNCTION "public"."fn_emit_event_on_lead_change"() TO "anon";
GRANT ALL ON FUNCTION "public"."fn_emit_event_on_lead_change"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."fn_emit_event_on_lead_change"() TO "service_role";



GRANT ALL ON FUNCTION "public"."fn_emit_message_event"() TO "anon";
GRANT ALL ON FUNCTION "public"."fn_emit_message_event"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."fn_emit_message_event"() TO "service_role";



REVOKE ALL ON FUNCTION "public"."fn_encrypt_oauth"("plaintext" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."fn_encrypt_oauth"("plaintext" "text") TO "service_role";



GRANT ALL ON FUNCTION "public"."fn_is_platform_admin"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."fn_is_platform_admin"() TO "service_role";



REVOKE ALL ON FUNCTION "public"."fn_lgpd_cascade_redact_contact"("p_organization_id" "uuid", "p_contact_id" "uuid", "p_request_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."fn_lgpd_cascade_redact_contact"("p_organization_id" "uuid", "p_contact_id" "uuid", "p_request_id" "uuid") TO "service_role";



GRANT ALL ON FUNCTION "public"."fn_log_event"("p_organization_id" "uuid", "p_event_type" "text", "p_payload" "jsonb") TO "authenticated";
GRANT ALL ON FUNCTION "public"."fn_log_event"("p_organization_id" "uuid", "p_event_type" "text", "p_payload" "jsonb") TO "service_role";



GRANT ALL ON FUNCTION "public"."fn_publish_ai_agent_version"("p_org_id" "uuid", "p_agent_id" "uuid", "p_version_id" "uuid") TO "anon";
GRANT ALL ON FUNCTION "public"."fn_publish_ai_agent_version"("p_org_id" "uuid", "p_agent_id" "uuid", "p_version_id" "uuid") TO "authenticated";
GRANT ALL ON FUNCTION "public"."fn_publish_ai_agent_version"("p_org_id" "uuid", "p_agent_id" "uuid", "p_version_id" "uuid") TO "service_role";



GRANT ALL ON FUNCTION "public"."fn_role_at_least"("p_org" "uuid", "p_min" "text") TO "authenticated";
GRANT ALL ON FUNCTION "public"."fn_role_at_least"("p_org" "uuid", "p_min" "text") TO "service_role";



GRANT ALL ON FUNCTION "public"."fn_seed_default_pipeline_for_org"() TO "anon";
GRANT ALL ON FUNCTION "public"."fn_seed_default_pipeline_for_org"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."fn_seed_default_pipeline_for_org"() TO "service_role";



GRANT ALL ON FUNCTION "public"."fn_set_updated_at"() TO "anon";
GRANT ALL ON FUNCTION "public"."fn_set_updated_at"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."fn_set_updated_at"() TO "service_role";



GRANT ALL ON FUNCTION "public"."fn_touch_updated_at"() TO "anon";
GRANT ALL ON FUNCTION "public"."fn_touch_updated_at"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."fn_touch_updated_at"() TO "service_role";



REVOKE ALL ON FUNCTION "public"."fn_update_budget_consumption"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."fn_update_budget_consumption"() TO "service_role";



GRANT ALL ON FUNCTION "public"."fn_update_last_activity_at"() TO "anon";
GRANT ALL ON FUNCTION "public"."fn_update_last_activity_at"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."fn_update_last_activity_at"() TO "service_role";



GRANT ALL ON FUNCTION "public"."fn_user_org_ids"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."fn_user_org_ids"() TO "service_role";



GRANT ALL ON FUNCTION "public"."fn_user_role_in"("p_org" "uuid") TO "authenticated";
GRANT ALL ON FUNCTION "public"."fn_user_role_in"("p_org" "uuid") TO "service_role";



GRANT ALL ON FUNCTION "public"."fn_user_role_in_org"("p_org" "uuid") TO "authenticated";
GRANT ALL ON FUNCTION "public"."fn_user_role_in_org"("p_org" "uuid") TO "service_role";



GRANT ALL ON FUNCTION "public"."fn_validate_activity_lead_org"() TO "anon";
GRANT ALL ON FUNCTION "public"."fn_validate_activity_lead_org"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."fn_validate_activity_lead_org"() TO "service_role";



GRANT ALL ON FUNCTION "public"."fn_validate_lost_reason_required"() TO "anon";
GRANT ALL ON FUNCTION "public"."fn_validate_lost_reason_required"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."fn_validate_lost_reason_required"() TO "service_role";



GRANT ALL ON FUNCTION "public"."midpoint"("p_prev" numeric, "p_next" numeric) TO "anon";
GRANT ALL ON FUNCTION "public"."midpoint"("p_prev" numeric, "p_next" numeric) TO "authenticated";
GRANT ALL ON FUNCTION "public"."midpoint"("p_prev" numeric, "p_next" numeric) TO "service_role";



REVOKE ALL ON FUNCTION "public"."retrieve_top_k_chunks"("p_organization_id" "uuid", "p_kb_version_id" "uuid", "p_embedding" "public"."vector", "p_k" integer, "p_threshold" real) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."retrieve_top_k_chunks"("p_organization_id" "uuid", "p_kb_version_id" "uuid", "p_embedding" "public"."vector", "p_k" integer, "p_threshold" real) TO "authenticated";
GRANT ALL ON FUNCTION "public"."retrieve_top_k_chunks"("p_organization_id" "uuid", "p_kb_version_id" "uuid", "p_embedding" "public"."vector", "p_k" integer, "p_threshold" real) TO "service_role";



GRANT ALL ON FUNCTION "public"."rls_auto_enable"() TO "anon";
GRANT ALL ON FUNCTION "public"."rls_auto_enable"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."rls_auto_enable"() TO "service_role";



GRANT ALL ON TABLE "public"."ai_agent_runs" TO "authenticated";
GRANT ALL ON TABLE "public"."ai_agent_runs" TO "service_role";



GRANT ALL ON TABLE "public"."ai_agent_versions" TO "authenticated";
GRANT ALL ON TABLE "public"."ai_agent_versions" TO "service_role";



GRANT ALL ON TABLE "public"."ai_agents" TO "anon";
GRANT ALL ON TABLE "public"."ai_agents" TO "authenticated";
GRANT ALL ON TABLE "public"."ai_agents" TO "service_role";



GRANT ALL ON TABLE "public"."ai_budgets" TO "anon";
GRANT ALL ON TABLE "public"."ai_budgets" TO "authenticated";
GRANT ALL ON TABLE "public"."ai_budgets" TO "service_role";



GRANT ALL ON TABLE "public"."ai_chunks" TO "anon";
GRANT ALL ON TABLE "public"."ai_chunks" TO "authenticated";
GRANT ALL ON TABLE "public"."ai_chunks" TO "service_role";



GRANT ALL ON TABLE "public"."ai_faq_items" TO "anon";
GRANT ALL ON TABLE "public"."ai_faq_items" TO "authenticated";
GRANT ALL ON TABLE "public"."ai_faq_items" TO "service_role";



GRANT ALL ON TABLE "public"."ai_invocations" TO "anon";
GRANT ALL ON TABLE "public"."ai_invocations" TO "authenticated";
GRANT ALL ON TABLE "public"."ai_invocations" TO "service_role";



GRANT ALL ON TABLE "public"."ai_knowledge_sources" TO "anon";
GRANT ALL ON TABLE "public"."ai_knowledge_sources" TO "authenticated";
GRANT ALL ON TABLE "public"."ai_knowledge_sources" TO "service_role";



GRANT ALL ON TABLE "public"."ai_knowledge_versions" TO "anon";
GRANT ALL ON TABLE "public"."ai_knowledge_versions" TO "authenticated";
GRANT ALL ON TABLE "public"."ai_knowledge_versions" TO "service_role";



GRANT ALL ON TABLE "public"."ai_models" TO "anon";
GRANT ALL ON TABLE "public"."ai_models" TO "authenticated";
GRANT ALL ON TABLE "public"."ai_models" TO "service_role";



GRANT ALL ON TABLE "public"."ai_pricing" TO "anon";
GRANT ALL ON TABLE "public"."ai_pricing" TO "authenticated";
GRANT ALL ON TABLE "public"."ai_pricing" TO "service_role";



GRANT ALL ON TABLE "public"."ai_provider_credentials" TO "authenticated";
GRANT ALL ON TABLE "public"."ai_provider_credentials" TO "service_role";



GRANT ALL ON TABLE "public"."ai_provider_credentials_safe" TO "authenticated";
GRANT ALL ON TABLE "public"."ai_provider_credentials_safe" TO "service_role";



GRANT SELECT,INSERT,REFERENCES,TRIGGER,TRUNCATE,MAINTAIN ON TABLE "public"."api_audit_log" TO "anon";
GRANT SELECT,INSERT,REFERENCES,TRIGGER,TRUNCATE,MAINTAIN ON TABLE "public"."api_audit_log" TO "authenticated";
GRANT SELECT,INSERT,REFERENCES,TRIGGER,TRUNCATE,MAINTAIN ON TABLE "public"."api_audit_log" TO "service_role";



GRANT ALL ON TABLE "public"."api_tokens" TO "anon";
GRANT ALL ON TABLE "public"."api_tokens" TO "authenticated";
GRANT ALL ON TABLE "public"."api_tokens" TO "service_role";



GRANT ALL ON TABLE "public"."channel_session_warmup" TO "anon";
GRANT ALL ON TABLE "public"."channel_session_warmup" TO "authenticated";
GRANT ALL ON TABLE "public"."channel_session_warmup" TO "service_role";



GRANT ALL ON TABLE "public"."channel_sessions" TO "anon";
GRANT ALL ON TABLE "public"."channel_sessions" TO "authenticated";
GRANT ALL ON TABLE "public"."channel_sessions" TO "service_role";



GRANT ALL ON TABLE "public"."contacts" TO "anon";
GRANT ALL ON TABLE "public"."contacts" TO "authenticated";
GRANT ALL ON TABLE "public"."contacts" TO "service_role";



GRANT ALL ON TABLE "public"."conversations" TO "anon";
GRANT ALL ON TABLE "public"."conversations" TO "authenticated";
GRANT ALL ON TABLE "public"."conversations" TO "service_role";



GRANT SELECT,INSERT,REFERENCES,TRIGGER,TRUNCATE,MAINTAIN ON TABLE "public"."crm_lead_activities" TO "anon";
GRANT SELECT,INSERT,REFERENCES,TRIGGER,TRUNCATE,MAINTAIN ON TABLE "public"."crm_lead_activities" TO "authenticated";
GRANT ALL ON TABLE "public"."crm_lead_activities" TO "service_role";



GRANT ALL ON TABLE "public"."crm_lead_links" TO "anon";
GRANT ALL ON TABLE "public"."crm_lead_links" TO "authenticated";
GRANT ALL ON TABLE "public"."crm_lead_links" TO "service_role";



GRANT ALL ON TABLE "public"."crm_leads" TO "anon";
GRANT ALL ON TABLE "public"."crm_leads" TO "authenticated";
GRANT ALL ON TABLE "public"."crm_leads" TO "service_role";



GRANT ALL ON TABLE "public"."crm_pipelines" TO "anon";
GRANT ALL ON TABLE "public"."crm_pipelines" TO "authenticated";
GRANT ALL ON TABLE "public"."crm_pipelines" TO "service_role";



GRANT ALL ON TABLE "public"."crm_stages" TO "anon";
GRANT ALL ON TABLE "public"."crm_stages" TO "authenticated";
GRANT ALL ON TABLE "public"."crm_stages" TO "service_role";



GRANT SELECT,REFERENCES,TRIGGER,TRUNCATE,MAINTAIN ON TABLE "public"."event_log" TO "anon";
GRANT SELECT,REFERENCES,TRIGGER,TRUNCATE,MAINTAIN ON TABLE "public"."event_log" TO "authenticated";
GRANT ALL ON TABLE "public"."event_log" TO "service_role";



GRANT ALL ON TABLE "public"."idempotency_keys" TO "anon";
GRANT ALL ON TABLE "public"."idempotency_keys" TO "authenticated";
GRANT ALL ON TABLE "public"."idempotency_keys" TO "service_role";



GRANT ALL ON TABLE "public"."incidents" TO "anon";
GRANT ALL ON TABLE "public"."incidents" TO "authenticated";
GRANT ALL ON TABLE "public"."incidents" TO "service_role";



GRANT ALL ON TABLE "public"."lgpd_requests" TO "anon";
GRANT ALL ON TABLE "public"."lgpd_requests" TO "authenticated";
GRANT ALL ON TABLE "public"."lgpd_requests" TO "service_role";



GRANT ALL ON TABLE "public"."merge_queue" TO "anon";
GRANT ALL ON TABLE "public"."merge_queue" TO "authenticated";
GRANT ALL ON TABLE "public"."merge_queue" TO "service_role";



GRANT ALL ON TABLE "public"."messages" TO "anon";
GRANT ALL ON TABLE "public"."messages" TO "authenticated";
GRANT ALL ON TABLE "public"."messages" TO "service_role";



GRANT ALL ON TABLE "public"."nuvemshop_products" TO "anon";
GRANT ALL ON TABLE "public"."nuvemshop_products" TO "authenticated";
GRANT ALL ON TABLE "public"."nuvemshop_products" TO "service_role";



GRANT ALL ON TABLE "public"."orders" TO "anon";
GRANT ALL ON TABLE "public"."orders" TO "authenticated";
GRANT ALL ON TABLE "public"."orders" TO "service_role";



GRANT ALL ON TABLE "public"."organizations" TO "anon";
GRANT ALL ON TABLE "public"."organizations" TO "authenticated";
GRANT ALL ON TABLE "public"."organizations" TO "service_role";



GRANT ALL ON TABLE "public"."platform_admins" TO "anon";
GRANT ALL ON TABLE "public"."platform_admins" TO "authenticated";
GRANT ALL ON TABLE "public"."platform_admins" TO "service_role";



GRANT ALL ON TABLE "public"."storage_redaction_queue" TO "authenticated";
GRANT ALL ON TABLE "public"."storage_redaction_queue" TO "service_role";



GRANT ALL ON TABLE "public"."tenant_integrations" TO "anon";
GRANT ALL ON TABLE "public"."tenant_integrations" TO "authenticated";
GRANT ALL ON TABLE "public"."tenant_integrations" TO "service_role";



GRANT ALL ON TABLE "public"."user_organizations" TO "anon";
GRANT ALL ON TABLE "public"."user_organizations" TO "authenticated";
GRANT ALL ON TABLE "public"."user_organizations" TO "service_role";



GRANT ALL ON TABLE "public"."user_recovery_codes" TO "anon";
GRANT ALL ON TABLE "public"."user_recovery_codes" TO "authenticated";
GRANT ALL ON TABLE "public"."user_recovery_codes" TO "service_role";



GRANT SELECT,REFERENCES,TRIGGER,TRUNCATE,MAINTAIN ON TABLE "public"."webhook_events_log" TO "anon";
GRANT SELECT,REFERENCES,TRIGGER,TRUNCATE,MAINTAIN ON TABLE "public"."webhook_events_log" TO "authenticated";
GRANT ALL ON TABLE "public"."webhook_events_log" TO "service_role";



ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON SEQUENCES TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON SEQUENCES TO "anon";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON SEQUENCES TO "authenticated";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON SEQUENCES TO "service_role";






ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON FUNCTIONS TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON FUNCTIONS TO "anon";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON FUNCTIONS TO "authenticated";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON FUNCTIONS TO "service_role";






ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON TABLES TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON TABLES TO "anon";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON TABLES TO "authenticated";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON TABLES TO "service_role";








-- ============================================================================
-- COMPLEMENTO DO BASELINE (não capturado pelo dump --schema public):
--   storage buckets + policies (migrations 0014/0017) e realtime publication.
--   Aplicar DEPOIS do schema public (dependem de public.user_organizations).
-- ============================================================================

-- ---- storage: bucket ai-policy + policies (migration 0014) ----

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'ai-policy',
  'ai-policy',
  false,
  20971520,
  array['application/pdf', 'text/markdown', 'text/x-markdown', 'text/plain']
)
on conflict (id) do nothing;

create policy "tenant_read_ai_policy" on storage.objects for select
  using (
    bucket_id = 'ai-policy'
    and exists (
      select 1 from public.user_organizations uo
      where uo.user_id = auth.uid()
        and uo.revoked_at is null
        and uo.organization_id = (split_part(name, '/', 1))::uuid
    )
  );

create policy "tenant_write_ai_policy" on storage.objects for insert
  with check (
    bucket_id = 'ai-policy'
    and exists (
      select 1 from public.user_organizations uo
      where uo.user_id = auth.uid()
        and uo.revoked_at is null
        and uo.organization_id = (split_part(name, '/', 1))::uuid
    )
  );

create policy "tenant_delete_ai_policy" on storage.objects for delete
  using (
    bucket_id = 'ai-policy'
    and exists (
      select 1 from public.user_organizations uo
      where uo.user_id = auth.uid()
        and uo.revoked_at is null
        and uo.organization_id = (split_part(name, '/', 1))::uuid
    )
  );

-- ---- storage: bucket lgpd-exports + policy (migration 0017) ----

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'lgpd-exports',
  'lgpd-exports',
  false,
  52428800,
  array['application/pdf', 'application/json']
)
on conflict (id) do nothing;

create policy "tenant_read_lgpd_exports" on storage.objects for select
  using (
    bucket_id = 'lgpd-exports'
    and exists (
      select 1 from public.user_organizations uo
      where uo.user_id = auth.uid()
        and uo.revoked_at is null
        and uo.organization_id = (split_part(name, '/', 1))::uuid
    )
  );

-- ---- bucket de assets de skills (migration 0068) ----
insert into storage.buckets (id, name, public, file_size_limit)
values ('skill-assets', 'skill-assets', false, 5242880)
on conflict (id) do nothing;

-- Leitura por org (path {org_id}/...) OU plataforma (path platform/...) por qualquer
-- usuário autenticado (assets de plataforma são públicos p/ tenants; conteúdo é curado).
drop policy if exists "skill_assets_read" on storage.objects;
create policy "skill_assets_read" on storage.objects for select to authenticated
  using (
    bucket_id = 'skill-assets'
    and (
      split_part(name, '/', 1) = 'platform'
      or exists (
        select 1 from public.user_organizations uo
        where uo.user_id = auth.uid() and uo.revoked_at is null
          and uo.organization_id = (split_part(name, '/', 1))::uuid
      )
    )
  );
-- Escrita/DELETE de assets é sempre via service role (rota de import) — sem policy de write.

-- ---- realtime: inbox (messages/conversations), kanban (crm_leads) e IA ----
do $$ begin
  if not exists (select 1 from pg_publication where pubname='supabase_realtime') then
    create publication supabase_realtime;
  end if;
end $$;
do $$
declare t text;
begin
  -- crm_lead_activities (migration 0071): o dossiê assina a timeline filtrada
  -- por lead_id (§3.5). O board não assina esta tabela — ele escuta crm_leads
  -- por pipeline_id, e toda atividade toca o lead via fn_update_last_activity_at.
  foreach t in array array['messages','conversations','crm_leads','ai_agents','ai_agent_runs','ai_knowledge_sources','crm_lead_activities']
  loop
    if not exists (
      select 1 from pg_publication_tables
      where pubname='supabase_realtime' and schemaname='public' and tablename=t
    ) then
      execute format('alter publication supabase_realtime add table public.%I', t);
    end if;
  end loop;
end $$;

-- ---- ai_models: catálogo curado global (migration 0023, §Seed Spec 10 §2.2) ----
-- Também não capturado pelo dump --schema-only. Sem isto, /api/v1/ai/providers/:p/models
-- devolve lista vazia pra todo provedor e o seletor de modelo do agente fica sem opções.
insert into public.ai_models (provider, model_id, display_name, description, context_window, input_price_per_million_cents, output_price_per_million_cents, supports_tools, is_default_for_provider)
values
  ('anthropic', 'claude-opus-4-7',    'Claude Opus 4.7',    'Flagship Anthropic — raciocínio complexo',                  200000,  1500, 7500, true, false),
  ('anthropic', 'claude-sonnet-4-6',  'Claude Sonnet 4.6',  'Default recomendado — equilíbrio custo/qualidade',           200000,   300, 1500, true, true),
  ('anthropic', 'claude-haiku-4-5',   'Claude Haiku 4.5',   'Cheap/fast — atendimentos curtos e classificação',           200000,   100,  500, true, false),
  ('openai',    'gpt-5',              'GPT-5',              'Flagship OpenAI',                                           400000,   500, 4000, true, false),
  ('openai',    'gpt-5-mini',         'GPT-5 Mini',         'Cheap/fast OpenAI',                                         400000,   150,  600, true, true),
  ('openai',    'gpt-4o',             'GPT-4o (legacy)',    'Compat — uso legado',                                       128000,   250, 1000, true, false),
  ('google',    'gemini-2.5-pro',     'Gemini 2.5 Pro',     'Flagship Google',                                          1000000,   125,  500, true, false),
  ('google',    'gemini-2.5-flash',   'Gemini 2.5 Flash',   'Cheap/fast Google',                                        1000000,    30,  120, true, true)
on conflict (provider, model_id) do nothing;

-- ---- WhatsApp: unificação de conversas por contato (migration 0027) ----
-- O dump --schema-only não traz mudanças pós-snapshot. Sem este bloco, clones
-- (install.sh) e clones atualizando (update.sh, que re-aplica baseline.sql)
-- ficam com o bug: 1 pessoa vira N contatos/conversas (WAHA emite
-- message+message.any por mensagem; contatos @lid sem unique + check-then-act).
-- Idempotente e AUTO-CURATIVO: em banco novo o dedup é no-op; em clone já bugado
-- ele deduplica o histórico ANTES de criar as constraints. Ver a migration
-- 20260706210000_0027_whatsapp_conversation_unification.sql para o detalhe.

-- A. Identidade canônica (generated)
alter table public.contacts
  add column if not exists wa_identity text
  generated always as (
    case
      when phone_number is not null then 'phone:' || phone_number
      when source_metadata->>'waha_lid' is not null
        then 'lid:' || regexp_replace(source_metadata->>'waha_lid', '@.*$', '')
      else null
    end
  ) stored;

-- B1. Merge de contatos duplicados (usa is_merged_into como mapa; sem temp tables)
with ranked as (
  select id, first_value(id) over (partition by organization_id, wa_identity order by created_at asc, id asc) as canonical_id
  from public.contacts where wa_identity is not null and is_merged_into is null
)
update public.contacts c set is_merged_into = r.canonical_id, merged_at = now()
from ranked r where c.id = r.id and r.id <> r.canonical_id;

update public.conversations       t set contact_id = c.is_merged_into from public.contacts c where t.contact_id = c.id and c.is_merged_into is not null;
update public.messages            t set contact_id = c.is_merged_into from public.contacts c where t.contact_id = c.id and c.is_merged_into is not null;
update public.ai_agent_runs       t set contact_id = c.is_merged_into from public.contacts c where t.contact_id = c.id and c.is_merged_into is not null;
update public.crm_lead_activities t set contact_id = c.is_merged_into from public.contacts c where t.contact_id = c.id and c.is_merged_into is not null;
update public.crm_leads           t set contact_id = c.is_merged_into from public.contacts c where t.contact_id = c.id and c.is_merged_into is not null;
update public.lgpd_requests       t set contact_id = c.is_merged_into from public.contacts c where t.contact_id = c.id and c.is_merged_into is not null;
update public.orders              t set contact_id = c.is_merged_into from public.contacts c where t.contact_id = c.id and c.is_merged_into is not null;

update public.contacts can set display_name = better.name
from (
  select coalesce(c.is_merged_into, c.id) as canonical_id,
    (array_agg(c.display_name order by (c.display_name ~ '^Contato ') asc, c.created_at asc)
       filter (where c.display_name is not null and c.display_name <> ''))[1] as name
  from public.contacts c
  where coalesce(c.is_merged_into, c.id) in (select is_merged_into from public.contacts where is_merged_into is not null)
  group by 1
) better
where can.id = better.canonical_id and better.name is not null
  and (can.display_name is null or can.display_name = '' or can.display_name ~ '^Contato ');

-- B2. Merge de conversas 1:1 duplicadas
update public.messages t set conversation_id = canon.canonical_id
from (select id, first_value(id) over (partition by organization_id, contact_id, channel_session_id order by created_at asc, id asc) as canonical_id from public.conversations where is_group = false) canon
where t.conversation_id = canon.id and canon.id <> canon.canonical_id;
update public.ai_agent_runs t set conversation_id = canon.canonical_id
from (select id, first_value(id) over (partition by organization_id, contact_id, channel_session_id order by created_at asc, id asc) as canonical_id from public.conversations where is_group = false) canon
where t.conversation_id = canon.id and canon.id <> canon.canonical_id;
update public.ai_invocations t set conversation_id = canon.canonical_id
from (select id, first_value(id) over (partition by organization_id, contact_id, channel_session_id order by created_at asc, id asc) as canonical_id from public.conversations where is_group = false) canon
where t.conversation_id = canon.id and canon.id <> canon.canonical_id;
delete from public.conversations d
using (select id, first_value(id) over (partition by organization_id, contact_id, channel_session_id order by created_at asc, id asc) as canonical_id from public.conversations where is_group = false) canon
where d.id = canon.id and canon.id <> canon.canonical_id;

-- C. Constraints anti-reduplicação
create unique index if not exists uniq_contacts_org_wa_identity
  on public.contacts (organization_id, wa_identity)
  where wa_identity is not null and is_merged_into is null;
create unique index if not exists uniq_conversations_1to1_per_contact_session
  on public.conversations (organization_id, contact_id, channel_session_id)
  where is_group = false;

-- D. Upsert atômico (a aplicação usa via lib/waha/ingest.ts)
create or replace function public.fn_upsert_wa_contact(
  p_org uuid, p_kind text, p_phone text, p_lid text, p_chat_id text, p_notify text
) returns uuid language plpgsql security definer set search_path = public as $$
declare v_id uuid;
begin
  insert into public.contacts (organization_id, phone_number, source, consent, tags, source_metadata, display_name)
  values (p_org, case when p_kind = 'phone' then p_phone end, 'whatsapp', '{}'::jsonb, '{}'::text[],
    case when p_kind = 'lid' then jsonb_build_object('waha_lid', p_lid, 'notify_name', nullif(p_notify, ''))
      else jsonb_build_object('waha_chat_id', p_chat_id, 'notify_name', nullif(p_notify, '')) end,
    nullif(p_notify, ''))
  on conflict (organization_id, wa_identity) where wa_identity is not null and is_merged_into is null
  do update set display_name = coalesce(contacts.display_name, excluded.display_name), updated_at = now()
  returning id into v_id;
  return v_id;
end; $$;

create or replace function public.fn_upsert_wa_conversation(
  p_org uuid, p_contact uuid, p_session uuid
) returns uuid language plpgsql security definer set search_path = public as $$
declare v_id uuid;
begin
  insert into public.conversations (organization_id, contact_id, channel_session_id, channel, status, is_group, unread_count_for_assignee, metadata)
  values (p_org, p_contact, p_session, 'whatsapp', 'open', false, 0, '{}'::jsonb)
  on conflict (organization_id, contact_id, channel_session_id) where is_group = false
  do update set updated_at = now()
  returning id into v_id;
  return v_id;
end; $$;

create or replace function public.fn_mark_conversation_message(
  p_conv uuid, p_direction text, p_preview text, p_at timestamptz
) returns void language plpgsql security definer set search_path = public as $$
begin
  update public.conversations set
    last_message_at = p_at, last_message_preview = p_preview,
    last_inbound_at  = case when p_direction = 'inbound'  then p_at else last_inbound_at  end,
    last_outbound_at = case when p_direction = 'outbound' then p_at else last_outbound_at end,
    unread_count_for_assignee = unread_count_for_assignee + case when p_direction = 'inbound' then 1 else 0 end,
    updated_at = now()
  where id = p_conv;
end; $$;

revoke all on function public.fn_upsert_wa_contact(uuid, text, text, text, text, text) from public;
revoke all on function public.fn_upsert_wa_conversation(uuid, uuid, uuid) from public;
revoke all on function public.fn_mark_conversation_message(uuid, text, text, timestamptz) from public;
grant execute on function public.fn_upsert_wa_contact(uuid, text, text, text, text, text) to service_role;
grant execute on function public.fn_upsert_wa_conversation(uuid, uuid, uuid) to service_role;
grant execute on function public.fn_mark_conversation_message(uuid, text, text, timestamptz) to service_role;

-- ---- RLS por role em tabelas de config + viewer read-only (migration 0030) ----
-- G2-03: spec 13 §4 — pipelines/stages (config) write manager+; conversations
-- write agent+ (viewer read-only). SELECT permanece org-flat (escopo own é G4).
-- Idempotente: drop if exists + create (auto-curativo no update.sh de clones).

drop policy if exists "tenant_isolation_crm_pipelines_all" on public.crm_pipelines;
drop policy if exists "crm_pipelines_select" on public.crm_pipelines;
drop policy if exists "crm_pipelines_manager_write" on public.crm_pipelines;

create policy "crm_pipelines_select" on public.crm_pipelines
  for select using (
    (organization_id in (select public.fn_user_org_ids()))
    or public.fn_is_platform_admin()
  );

create policy "crm_pipelines_manager_write" on public.crm_pipelines
  using (
    public.fn_is_platform_admin()
    or ((organization_id in (select public.fn_user_org_ids()))
        and public.fn_role_at_least(organization_id, 'manager'))
  )
  with check (
    public.fn_is_platform_admin()
    or ((organization_id in (select public.fn_user_org_ids()))
        and public.fn_role_at_least(organization_id, 'manager'))
  );

drop policy if exists "tenant_isolation_crm_stages_all" on public.crm_stages;
drop policy if exists "crm_stages_select" on public.crm_stages;
drop policy if exists "crm_stages_manager_write" on public.crm_stages;

create policy "crm_stages_select" on public.crm_stages
  for select using (
    (organization_id in (select public.fn_user_org_ids()))
    or public.fn_is_platform_admin()
  );

create policy "crm_stages_manager_write" on public.crm_stages
  using (
    public.fn_is_platform_admin()
    or ((organization_id in (select public.fn_user_org_ids()))
        and public.fn_role_at_least(organization_id, 'manager'))
  )
  with check (
    public.fn_is_platform_admin()
    or ((organization_id in (select public.fn_user_org_ids()))
        and public.fn_role_at_least(organization_id, 'manager'))
  );

drop policy if exists "conversations_tenant_isolation_all" on public.conversations;
drop policy if exists "conversations_select" on public.conversations;
drop policy if exists "conversations_agent_write" on public.conversations;

create policy "conversations_select" on public.conversations
  for select using (
    (organization_id in (select public.fn_user_org_ids()))
    or public.fn_is_platform_admin()
  );

create policy "conversations_agent_write" on public.conversations
  using (
    public.fn_is_platform_admin()
    or ((organization_id in (select public.fn_user_org_ids()))
        and public.fn_role_at_least(organization_id, 'agent'))
  )
  with check (
    public.fn_is_platform_admin()
    or ((organization_id in (select public.fn_user_org_ids()))
        and public.fn_role_at_least(organization_id, 'agent'))
  );

-- ---- Auditoria de atribuição de conversas + fn_conversation_assign (migration 0031) ----
-- G3-01 (gov-loop): toda mudança de dono de conversa vira evento estruturado
-- (spec 13 §3.1) e as rotas de claim/transfer/release passam a mudar o dono via
-- fn_conversation_assign — UPDATE condicional + INSERT do evento na MESMA
-- transação (spec 04 §9; 0 rows = optimistic lock perdeu → 409). Idempotente:
-- em clone atualizado é no-op; sem dados a corrigir.

create table if not exists public.conversation_assignment_events (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  conversation_id uuid not null references public.conversations(id) on delete cascade,
  from_user_id    uuid references auth.users(id) on delete set null,
  to_user_id      uuid references auth.users(id) on delete set null,
  changed_by      uuid references auth.users(id) on delete set null,
  reason          text not null
                  check (reason in ('claim','transfer','release','routing','handoff')),
  created_at      timestamptz not null default now()
);

create index if not exists idx_cae_conversation
  on public.conversation_assignment_events (conversation_id, created_at desc);

alter table public.conversation_assignment_events enable row level security;

drop policy if exists cae_select on public.conversation_assignment_events;
create policy cae_select on public.conversation_assignment_events
  for select using (
    (organization_id in (select public.fn_user_org_ids()))
    or public.fn_is_platform_admin()
  );

drop policy if exists cae_insert on public.conversation_assignment_events;
create policy cae_insert on public.conversation_assignment_events
  for insert with check (
    (organization_id in (select public.fn_user_org_ids()))
    or public.fn_is_platform_admin()
  );

revoke all on public.conversation_assignment_events from anon;

create or replace function public.fn_conversation_assign(
  p_organization_id uuid,
  p_conversation_id uuid,
  p_to_user_id uuid,
  p_reason text,
  p_expected_assignee uuid default null,
  p_enforce_expected boolean default false
) returns setof public.conversations
language plpgsql
set search_path = public
as $$
declare
  v_from uuid;
  v_conv public.conversations%rowtype;
begin
  select assigned_to_user_id into v_from
    from public.conversations
   where id = p_conversation_id
     and organization_id = p_organization_id
   for update;

  if not found then
    return;
  end if;

  if p_enforce_expected and v_from is distinct from p_expected_assignee then
    return;
  end if;

  update public.conversations
     set assigned_to_user_id = p_to_user_id,
         assigned_at = case when p_to_user_id is null then null else now() end,
         status = case when p_to_user_id is null then 'open' else 'claimed' end,
         status_changed_at = now(),
         unread_count_for_assignee = 0,
         updated_at = now()
   where id = p_conversation_id
   returning * into v_conv;

  insert into public.conversation_assignment_events
    (organization_id, conversation_id, from_user_id, to_user_id, changed_by, reason)
  values
    (p_organization_id, p_conversation_id, v_from, p_to_user_id, auth.uid(), p_reason);

  return next v_conv;
end;
$$;

revoke all on function public.fn_conversation_assign(uuid, uuid, uuid, text, uuid, boolean) from public;
grant execute on function public.fn_conversation_assign(uuid, uuid, uuid, text, uuid, boolean)
  to authenticated, service_role;

-- ---- assignee_kind + guard de membership na fn_conversation_assign (migration 0032) ----
-- G3-02 (gov-loop): IA como assignee de 1ª classe (spec 13 §3.2). Coluna
-- conversations.assignee_kind ('user'|'ai') + CHECK de coerência em forma de
-- implicação (kind='user' ⇒ dono humano; kind='ai' ⇒ sem dono; kind null livre
-- pra escritas legadas). Backfill ANTES da constraint (auto-curativo em clones).
-- Forward-fix INB-06a: fn_conversation_assign valida DENTRO da função que o
-- destino é membro ativo agent+ da org (via fn_member_role_in_org, SECURITY
-- DEFINER) e mantém assignee_kind coerente em claim/transfer/release/handoff.
-- fn_member_role_in_org é executável APENAS por authenticated (responde só a
-- membro ativo da org) e service_role (auth.uid() null); anon tem EXECUTE
-- revogado EXPLICITAMENTE — o default privilege do Supabase concede EXECUTE a
-- anon em toda função nova e o JWT anon também tem uid null.

alter table public.conversations
  add column if not exists assignee_kind text
  check (assignee_kind in ('user','ai'));

update public.conversations
   set assignee_kind = 'user'
 where assigned_to_user_id is not null
   and assignee_kind is distinct from 'user';

update public.conversations
   set assignee_kind = null
 where assigned_to_user_id is null
   and assignee_kind = 'user';

update public.conversations
   set assignee_kind = 'ai'
 where status = 'ai_handling'
   and assigned_to_user_id is null
   and assignee_kind is distinct from 'ai';

alter table public.conversations
  drop constraint if exists conversations_assignee_kind_coherence;
alter table public.conversations
  add constraint conversations_assignee_kind_coherence check (
    (assignee_kind = 'user' and assigned_to_user_id is not null) or
    (assignee_kind = 'ai'   and assigned_to_user_id is null)     or
    (assignee_kind is null)
  );

create or replace function public.fn_member_role_in_org(p_user uuid, p_org uuid)
returns text
language sql stable security definer
set search_path = public
as $$
  select uo.role
    from public.user_organizations uo
   where uo.user_id = p_user
     and uo.organization_id = p_org
     and uo.revoked_at is null
     and (
       auth.uid() is null
       or exists (
         select 1 from public.user_organizations me
          where me.user_id = auth.uid()
            and me.organization_id = p_org
            and me.revoked_at is null
       )
     )
   limit 1;
$$;

revoke all on function public.fn_member_role_in_org(uuid, uuid) from public;
-- O revoke from public NÃO cobre o grant DIRETO que anon carrega via
-- ALTER DEFAULT PRIVILEGES ... GRANT ALL ON FUNCTIONS TO anon (padrão
-- Supabase). Sem esta linha, o PostgREST expõe a função como RPC pública
-- (anon key vai pro browser) e o ramo auth.uid() null responde a request
-- anônimo — enumeração de membership/role de qualquer tenant.
revoke execute on function public.fn_member_role_in_org(uuid, uuid) from anon;
grant execute on function public.fn_member_role_in_org(uuid, uuid)
  to authenticated, service_role;

create or replace function public.fn_conversation_assign(
  p_organization_id uuid,
  p_conversation_id uuid,
  p_to_user_id uuid,
  p_reason text,
  p_expected_assignee uuid default null,
  p_enforce_expected boolean default false
) returns setof public.conversations
language plpgsql
set search_path = public
as $$
declare
  v_from uuid;
  v_conv public.conversations%rowtype;
begin
  if p_to_user_id is not null then
    if coalesce(public.fn_member_role_in_org(p_to_user_id, p_organization_id), 'none')
         not in ('agent','manager','admin') then
      raise exception 'assignee_not_eligible_member'
        using hint = 'target must be an active agent+ member of the organization';
    end if;
  end if;

  select assigned_to_user_id into v_from
    from public.conversations
   where id = p_conversation_id
     and organization_id = p_organization_id
   for update;

  if not found then
    return;
  end if;

  if p_enforce_expected and v_from is distinct from p_expected_assignee then
    return;
  end if;

  update public.conversations
     set assigned_to_user_id = p_to_user_id,
         assigned_at = case when p_to_user_id is null then null else now() end,
         assignee_kind = case when p_to_user_id is null then null else 'user' end,
         status = case when p_to_user_id is null then 'open' else 'claimed' end,
         status_changed_at = now(),
         unread_count_for_assignee = 0,
         updated_at = now()
   where id = p_conversation_id
   returning * into v_conv;

  insert into public.conversation_assignment_events
    (organization_id, conversation_id, from_user_id, to_user_id, changed_by, reason)
  values
    (p_organization_id, p_conversation_id, v_from, p_to_user_id, auth.uid(), p_reason);

  return next v_conv;
end;
$$;

revoke all on function public.fn_conversation_assign(uuid, uuid, uuid, text, uuid, boolean) from public;
grant execute on function public.fn_conversation_assign(uuid, uuid, uuid, text, uuid, boolean)
  to authenticated, service_role;


-- ---- conversation tags (migration 0033) ----
-- G3-05 (gov-loop): eixo 7 — tags de conversa (spec 13 §3.3). Mesmo shape de
-- contacts.tags/crm_leads.tags (text[] + GIN). Vocabulário canônico em
-- organizations.settings.canonical_conversation_tags (org-scoped), semeado só
-- onde ausente. Idempotente/auto-curativo.
alter table public.conversations
  add column if not exists tags text[] not null default '{}';

create index if not exists idx_conversations_tags_gin
  on public.conversations using gin (tags);

update public.organizations
   set settings = coalesce(settings, '{}'::jsonb)
       || jsonb_build_object(
            'canonical_conversation_tags',
            jsonb_build_array(
              'dúvida', 'reclamação', 'troca', 'devolução',
              'elogio', 'orçamento', 'pós-venda', 'urgente'
            )
          )
 where not (coalesce(settings, '{}'::jsonb) ? 'canonical_conversation_tags');


-- ---- revoke anon EXECUTE em SECURITY DEFINER de escrita (migration 0034) ----
-- G4-00 (gov-loop): defesa em profundidade (INB-07). Duas origens de EXECUTE a
-- anon: (A) grant DIRETO do ALTER DEFAULT PRIVILEGES ... TO anon acima (funções
-- criadas depois dele, já sem grant a PUBLIC) → revoke anon; (B) grant via
-- PUBLIC (funções criadas ANTES do ALTER e nunca revogadas de public) → revoke
-- public + re-afirma authenticated/service_role (call sites legítimos). Nenhum
-- fluxo anônimo depende delas. Idempotente/auto-curativo.
revoke execute on function public.fn_upsert_wa_contact(uuid, text, text, text, text, text) from anon;
revoke execute on function public.fn_upsert_wa_conversation(uuid, uuid, uuid) from anon;
revoke execute on function public.fn_mark_conversation_message(uuid, text, text, timestamptz) from anon;

revoke execute on function public.emit_event(text, text, uuid, jsonb, jsonb, uuid) from public;
revoke execute on function public.emit_event(text, text, uuid, jsonb, jsonb, uuid) from anon;
grant execute on function public.emit_event(text, text, uuid, jsonb, jsonb, uuid) to authenticated, service_role;

revoke execute on function public.fn_log_event(uuid, text, jsonb) from public;
revoke execute on function public.fn_log_event(uuid, text, jsonb) from anon;
grant execute on function public.fn_log_event(uuid, text, jsonb) to authenticated, service_role;

revoke execute on function public.fn_audit_log_row() from public;
revoke execute on function public.fn_audit_log_row() from anon;
grant execute on function public.fn_audit_log_row() to service_role;


-- ---- visibility_mode: RLS de conversas/mensagens por atendente (migration 0035) ----
-- G4-01 (gov-loop): eixo 5 (spec 13 §3.5 + §4). organizations.settings.visibility_mode
-- ('all'|'own_and_unassigned'|'own', default 'own_and_unassigned' — G1-06a) restringe o
-- SELECT de conversations/messages APENAS para o role agent; viewer/manager/admin seguem
-- org-wide read. fn_can_view_conversation recebe os campos da ROW (evita lookup/recursão
-- por-row); DEFINER + search_path blindado + revoke anon/public (lição G4-00). A escrita
-- 0030 era FOR ALL, cujo USING também governa SELECT (policies OR-adas) — por isso é
-- re-expressa por-comando (mesmo agent+/org; quem escreve não muda), removendo só o grant
-- implícito de SELECT. messages SELECT herda o escopo da conversa via exists(). Idempotente,
-- auto-curativo. Escrita não restringida; ingestão/outbound via service_role bypassa RLS.

create or replace function public.fn_can_view_conversation(
  p_org uuid,
  p_assigned_to_user_id uuid
) returns boolean
language sql stable security definer
set search_path = public
as $$
  select case
    when public.fn_is_platform_admin() then true
    when public.fn_user_role_in_org(p_org) is null then false
    when public.fn_user_role_in_org(p_org) in ('viewer','manager','admin') then true
    when p_assigned_to_user_id = auth.uid() then true
    else case coalesce(
           (select settings->>'visibility_mode' from public.organizations where id = p_org),
           'own_and_unassigned')
         when 'all' then true
         when 'own_and_unassigned' then p_assigned_to_user_id is null
         else false
       end
  end;
$$;

revoke all on function public.fn_can_view_conversation(uuid, uuid) from public;
revoke execute on function public.fn_can_view_conversation(uuid, uuid) from anon;
grant execute on function public.fn_can_view_conversation(uuid, uuid)
  to authenticated, service_role;

drop policy if exists "conversations_select" on public.conversations;
create policy "conversations_select" on public.conversations
  for select using (
    public.fn_can_view_conversation(organization_id, assigned_to_user_id)
  );

drop policy if exists "conversations_agent_write" on public.conversations;
drop policy if exists "conversations_agent_insert" on public.conversations;
drop policy if exists "conversations_agent_update" on public.conversations;
drop policy if exists "conversations_agent_delete" on public.conversations;

create policy "conversations_agent_insert" on public.conversations
  for insert with check (
    public.fn_is_platform_admin()
    or ((organization_id in (select public.fn_user_org_ids()))
        and public.fn_role_at_least(organization_id, 'agent'))
  );
create policy "conversations_agent_update" on public.conversations
  for update using (
    public.fn_is_platform_admin()
    or ((organization_id in (select public.fn_user_org_ids()))
        and public.fn_role_at_least(organization_id, 'agent'))
  ) with check (
    public.fn_is_platform_admin()
    or ((organization_id in (select public.fn_user_org_ids()))
        and public.fn_role_at_least(organization_id, 'agent'))
  );
create policy "conversations_agent_delete" on public.conversations
  for delete using (
    public.fn_is_platform_admin()
    or ((organization_id in (select public.fn_user_org_ids()))
        and public.fn_role_at_least(organization_id, 'agent'))
  );

drop policy if exists "messages_tenant_isolation_all" on public.messages;
drop policy if exists "messages_select" on public.messages;
drop policy if exists "messages_insert" on public.messages;
drop policy if exists "messages_update" on public.messages;
drop policy if exists "messages_delete" on public.messages;

create policy "messages_select" on public.messages
  for select using (
    public.fn_is_platform_admin()
    or exists (
      select 1 from public.conversations c
      where c.id = messages.conversation_id
    )
  );

create policy "messages_insert" on public.messages
  for insert with check (
    (organization_id in (select public.fn_user_org_ids()))
    or public.fn_is_platform_admin()
  );
create policy "messages_update" on public.messages
  for update using (
    (organization_id in (select public.fn_user_org_ids()))
    or public.fn_is_platform_admin()
  ) with check (
    (organization_id in (select public.fn_user_org_ids()))
    or public.fn_is_platform_admin()
  );
create policy "messages_delete" on public.messages
  for delete using (
    (organization_id in (select public.fn_user_org_ids()))
    or public.fn_is_platform_admin()
  );

-- Forward-fix do G4-01: fn_conversation_assign (0031/0032) passa a SECURITY
-- DEFINER. Com o SELECT de conversations visibility-aware, o `update ... returning
-- *` re-aplica a policy de SELECT à NOVA linha — numa transferência o dono passa a
-- ser outro atendente, invisível ao autor, e o RETURNING falharia. DEFINER bypassa
-- a RLS na escrita interna; a autorização do caller (antes garantida pela RLS
-- INVOKER) é re-afirmada dentro da função: agent+ ativo da MESMA org (service_role
-- com auth.uid() null é dispensado). Corpo idêntico ao 0032 fora o guard.
create or replace function public.fn_conversation_assign(
  p_organization_id uuid,
  p_conversation_id uuid,
  p_to_user_id uuid,
  p_reason text,
  p_expected_assignee uuid default null,
  p_enforce_expected boolean default false
) returns setof public.conversations
language plpgsql security definer
set search_path = public
as $$
declare
  v_from uuid;
  v_conv public.conversations%rowtype;
begin
  if auth.uid() is not null
     and not public.fn_role_at_least(p_organization_id, 'agent') then
    raise exception 'caller_not_authorized_for_org'
      using hint = 'caller must be an active agent+ member of the organization';
  end if;

  if p_to_user_id is not null then
    if coalesce(public.fn_member_role_in_org(p_to_user_id, p_organization_id), 'none')
         not in ('agent','manager','admin') then
      raise exception 'assignee_not_eligible_member'
        using hint = 'target must be an active agent+ member of the organization';
    end if;
  end if;

  select assigned_to_user_id into v_from
    from public.conversations
   where id = p_conversation_id
     and organization_id = p_organization_id
   for update;

  if not found then
    return;
  end if;

  if p_enforce_expected and v_from is distinct from p_expected_assignee then
    return;
  end if;

  update public.conversations
     set assigned_to_user_id = p_to_user_id,
         assigned_at = case when p_to_user_id is null then null else now() end,
         assignee_kind = case when p_to_user_id is null then null else 'user' end,
         status = case when p_to_user_id is null then 'open' else 'claimed' end,
         status_changed_at = now(),
         unread_count_for_assignee = 0,
         updated_at = now()
   where id = p_conversation_id
   returning * into v_conv;

  insert into public.conversation_assignment_events
    (organization_id, conversation_id, from_user_id, to_user_id, changed_by, reason)
  values
    (p_organization_id, p_conversation_id, v_from, p_to_user_id, auth.uid(), p_reason);

  return next v_conv;
end;
$$;

revoke all on function public.fn_conversation_assign(uuid, uuid, uuid, text, uuid, boolean) from public;
revoke execute on function public.fn_conversation_assign(uuid, uuid, uuid, text, uuid, boolean) from anon;
grant execute on function public.fn_conversation_assign(uuid, uuid, uuid, text, uuid, boolean)
  to authenticated, service_role;

-- ---- visibility_mode: RLS de crm_leads (kanban) por atendente (migration 0036) ----
-- G4-03 (gov-loop): eixo 5 (spec 13 §4 linha 220). Espelha a G4-01 (conversations,
-- 0035) para crm_leads — "dono" do lead = owner_user_id (não assigned_to). REUSE do
-- mesmo organizations.settings.visibility_mode ('all'|'own_and_unassigned'|'own',
-- default 'own_and_unassigned' — G1-06a; a matriz diz "mesmo escopo"). Só o role
-- agent é restrito; viewer/manager/admin org-wide read; platform_admin tudo.
-- fn_can_view_lead recebe os campos da ROW (sem lookup/recursão); DEFINER +
-- search_path blindado + revoke anon/public (lição G4-00). A FOR ALL org-flat
-- `tenant_isolation_crm_leads_all` governava SELECT junto (USING OR-ado) — dropada e
-- re-expressa por-comando: SELECT visibility-aware + escrita por-role (agent=own-scope
-- via a mesma fn, manager+=org-wide, viewer=none via piso 'agent'). Drag-and-drop de
-- lead próprio (UPDATE de stage/position sem mudar owner) passa; lead de outro agent
-- bloqueado; bulk assign (G3-04, ≥manager) intacto. Idempotente, auto-curativo.

create or replace function public.fn_can_view_lead(
  p_org uuid,
  p_owner_user_id uuid
) returns boolean
language sql stable security definer
set search_path = public
as $$
  select case
    when public.fn_is_platform_admin() then true
    when public.fn_user_role_in_org(p_org) is null then false
    when public.fn_user_role_in_org(p_org) in ('viewer','manager','admin') then true
    when p_owner_user_id = auth.uid() then true
    else case coalesce(
           (select settings->>'visibility_mode' from public.organizations where id = p_org),
           'own_and_unassigned')
         when 'all' then true
         when 'own_and_unassigned' then p_owner_user_id is null
         else false
       end
  end;
$$;

revoke all on function public.fn_can_view_lead(uuid, uuid) from public;
revoke execute on function public.fn_can_view_lead(uuid, uuid) from anon;
grant execute on function public.fn_can_view_lead(uuid, uuid)
  to authenticated, service_role;

drop policy if exists "tenant_isolation_crm_leads_all" on public.crm_leads;
drop policy if exists "crm_leads_select" on public.crm_leads;
drop policy if exists "crm_leads_insert" on public.crm_leads;
drop policy if exists "crm_leads_update" on public.crm_leads;
drop policy if exists "crm_leads_delete" on public.crm_leads;

create policy "crm_leads_select" on public.crm_leads
  for select using (
    public.fn_can_view_lead(organization_id, owner_user_id)
  );

create policy "crm_leads_insert" on public.crm_leads
  for insert with check (
    public.fn_is_platform_admin()
    or ((organization_id in (select public.fn_user_org_ids()))
        and public.fn_role_at_least(organization_id, 'agent')
        and (public.fn_role_at_least(organization_id, 'manager')
             or public.fn_can_view_lead(organization_id, owner_user_id)))
  );
create policy "crm_leads_update" on public.crm_leads
  for update using (
    public.fn_is_platform_admin()
    or ((organization_id in (select public.fn_user_org_ids()))
        and public.fn_role_at_least(organization_id, 'agent')
        and (public.fn_role_at_least(organization_id, 'manager')
             or public.fn_can_view_lead(organization_id, owner_user_id)))
  ) with check (
    public.fn_is_platform_admin()
    or ((organization_id in (select public.fn_user_org_ids()))
        and public.fn_role_at_least(organization_id, 'agent')
        and (public.fn_role_at_least(organization_id, 'manager')
             or public.fn_can_view_lead(organization_id, owner_user_id)))
  );
create policy "crm_leads_delete" on public.crm_leads
  for delete using (
    public.fn_is_platform_admin()
    or ((organization_id in (select public.fn_user_org_ids()))
        and public.fn_role_at_least(organization_id, 'agent')
        and (public.fn_role_at_least(organization_id, 'manager')
             or public.fn_can_view_lead(organization_id, owner_user_id)))
  );


-- ---- métricas por responsável: índices + fn_attendant_metrics (migration 0037) ----
-- spec 13 §6. Índices dedicados (won/lost por owner na janela de closed_at;
-- conversas por assignee org-leading) + agregação SECURITY INVOKER (a RLS de
-- crm_leads/conversations define o escopo por atendente). Idempotente.

create index if not exists idx_crm_leads_org_status_closed_owner
  on public.crm_leads (organization_id, status, closed_at, owner_user_id)
  where closed_at is not null;

create index if not exists idx_conversations_org_assignee_assigned
  on public.conversations (organization_id, assigned_to_user_id, assigned_at)
  where assigned_to_user_id is not null;

create or replace function public.fn_attendant_metrics(
  p_org uuid,
  p_from timestamptz,
  p_to timestamptz,
  p_owner uuid default null
) returns jsonb
language sql stable
set search_path = public
as $$
  with
  lead_agg as (
    select
      owner_user_id as user_id,
      count(*) filter (where status = 'won')  as won,
      count(*) filter (where status = 'lost') as lost
    from public.crm_leads
    where organization_id = p_org
      and status in ('won', 'lost')
      and closed_at >= p_from and closed_at < p_to
      and owner_user_id is not null
      and (p_owner is null or owner_user_id = p_owner)
    group by owner_user_id
  ),
  conv_agg as (
    select
      assigned_to_user_id as user_id,
      count(*) as conversations_handled
    from public.conversations
    where organization_id = p_org
      and assigned_to_user_id is not null
      and assigned_at >= p_from and assigned_at < p_to
      and (p_owner is null or assigned_to_user_id = p_owner)
    group by assigned_to_user_id
  ),
  ttfr as (
    select
      c.assigned_to_user_id as user_id,
      avg(extract(epoch from (fr.first_human_out - fr.first_in))) as avg_first_response_seconds
    from public.conversations c
    cross join lateral (
      select
        min(m.sent_at) filter (where m.direction = 'inbound') as first_in,
        min(m.sent_at) filter (
          where m.direction = 'outbound' and m.sent_by_user_id is not null
        ) as first_human_out
      from public.messages m
      where m.conversation_id = c.id
    ) fr
    where c.organization_id = p_org
      and c.assigned_to_user_id is not null
      and (p_owner is null or c.assigned_to_user_id = p_owner)
      and fr.first_in is not null
      and fr.first_human_out is not null
      and fr.first_human_out > fr.first_in
      and fr.first_human_out >= p_from and fr.first_human_out < p_to
    group by c.assigned_to_user_id
  ),
  attendant_ids as (
    select user_id from lead_agg
    union select user_id from conv_agg
    union select user_id from ttfr
  )
  select jsonb_build_object(
    'funnel', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'stage_id', s.id,
          'stage_name', s.name,
          'position', s.position,
          'count', coalesce(l.cnt, 0)
        ) order by s.position, s.name
      )
      from public.crm_stages s
      left join (
        select stage_id, count(*) as cnt
        from public.crm_leads
        where organization_id = p_org
          and status = 'open'
          and (p_owner is null or owner_user_id = p_owner)
        group by stage_id
      ) l on l.stage_id = s.id
      where s.organization_id = p_org
        and s.is_archived = false
    ), '[]'::jsonb),
    'attendants', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'user_id', a.user_id,
          'won', coalesce(la.won, 0),
          'lost', coalesce(la.lost, 0),
          'conversations_handled', coalesce(ca.conversations_handled, 0),
          'avg_first_response_seconds', tf.avg_first_response_seconds
        ) order by coalesce(la.won, 0) desc, a.user_id
      )
      from attendant_ids a
      left join lead_agg la on la.user_id = a.user_id
      left join conv_agg ca on ca.user_id = a.user_id
      left join ttfr tf on tf.user_id = a.user_id
    ), '[]'::jsonb)
  );
$$;

revoke all on function public.fn_attendant_metrics(uuid, timestamptz, timestamptz, uuid) from public;
revoke execute on function public.fn_attendant_metrics(uuid, timestamptz, timestamptz, uuid) from anon;
grant execute on function public.fn_attendant_metrics(uuid, timestamptz, timestamptz, uuid)
  to authenticated, service_role;


-- ---- webhooks universais + motor de regras (migration 0038) ----
-- Spec: docs/superpowers/specs/2026-07-17-webhooks-design.md. Idempotente
-- (create if not exists / drop policy if exists) — auto-curativo no update.sh.

create table if not exists public.webhook_sources (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  name text not null,
  path_token text not null unique,
  secret text,
  kind text not null default 'lead_capture' check (kind in ('lead_capture')),
  default_pipeline_id uuid not null references public.crm_pipelines(id) on delete cascade,
  default_stage_id uuid not null references public.crm_stages(id) on delete cascade,
  field_map jsonb not null default '{}'::jsonb,
  redirect_to text,
  is_active boolean not null default true,
  last_received_at timestamptz,
  created_by_user_id uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.automation_rules (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  name text not null,
  trigger_event text not null
    check (trigger_event ~ '^[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*$'),
  conditions jsonb not null default '[]'::jsonb,
  actions jsonb not null default '[]'::jsonb,
  is_active boolean not null default false,
  last_run_at timestamptz,
  run_count integer not null default 0,
  created_by_user_id uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_automation_rules_org_trigger
  on public.automation_rules (organization_id, trigger_event)
  where is_active;

create table if not exists public.automation_rule_runs (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  rule_id uuid not null references public.automation_rules(id) on delete cascade,
  event_id uuid references public.event_log(id) on delete set null,
  status text not null check (status in ('success', 'partial', 'failed')),
  actions_result jsonb not null default '[]'::jsonb,
  error text,
  created_at timestamptz not null default now()
);

create index if not exists idx_automation_rule_runs_org_created
  on public.automation_rule_runs (organization_id, created_at desc);
create index if not exists idx_automation_rule_runs_rule
  on public.automation_rule_runs (rule_id, created_at desc);

alter table public.webhook_sources enable row level security;
alter table public.automation_rules enable row level security;
alter table public.automation_rule_runs enable row level security;

drop policy if exists "webhook_sources_select" on public.webhook_sources;
drop policy if exists "webhook_sources_manager_write" on public.webhook_sources;

create policy "webhook_sources_select" on public.webhook_sources
  for select using (
    (organization_id in (select public.fn_user_org_ids()))
    or public.fn_is_platform_admin()
  );

create policy "webhook_sources_manager_write" on public.webhook_sources
  using (
    public.fn_is_platform_admin()
    or ((organization_id in (select public.fn_user_org_ids()))
        and public.fn_role_at_least(organization_id, 'manager'))
  )
  with check (
    public.fn_is_platform_admin()
    or ((organization_id in (select public.fn_user_org_ids()))
        and public.fn_role_at_least(organization_id, 'manager'))
  );

drop policy if exists "automation_rules_select" on public.automation_rules;
drop policy if exists "automation_rules_manager_write" on public.automation_rules;

create policy "automation_rules_select" on public.automation_rules
  for select using (
    (organization_id in (select public.fn_user_org_ids()))
    or public.fn_is_platform_admin()
  );

create policy "automation_rules_manager_write" on public.automation_rules
  using (
    public.fn_is_platform_admin()
    or ((organization_id in (select public.fn_user_org_ids()))
        and public.fn_role_at_least(organization_id, 'manager'))
  )
  with check (
    public.fn_is_platform_admin()
    or ((organization_id in (select public.fn_user_org_ids()))
        and public.fn_role_at_least(organization_id, 'manager'))
  );

drop policy if exists "automation_rule_runs_select" on public.automation_rule_runs;

create policy "automation_rule_runs_select" on public.automation_rule_runs
  for select using (
    (organization_id in (select public.fn_user_org_ids()))
    or public.fn_is_platform_admin()
  );

-- ---- disponibilidade/horário por atendente: attendant_availability (migration 0039) ----
-- spec 13 §3.4/§5. Persiste o <AttendantStatusToggle> (spec 04 §8): is_available,
-- capacity (>0), schedule jsonb tz-aware, last_heartbeat_at (AT-08 auto-offline
-- 15min via worker TS). RLS por-comando (nunca FOR ALL): SELECT org-wide;
-- INSERT/UPDATE/DELETE = própria linha OU manager+. Idempotente.

create table if not exists public.attendant_availability (
  id                uuid primary key default gen_random_uuid(),
  organization_id   uuid not null references public.organizations(id) on delete cascade,
  user_id           uuid not null references auth.users(id) on delete cascade,
  is_available      boolean not null default false,
  capacity          integer not null default 5 check (capacity > 0),
  schedule          jsonb not null default '{}',
  last_heartbeat_at timestamptz,
  updated_at        timestamptz not null default now(),
  unique (organization_id, user_id)
);

create index if not exists idx_attendant_availability_available
  on public.attendant_availability (organization_id)
  where is_available;

alter table public.attendant_availability enable row level security;

drop policy if exists "attendant_availability_select" on public.attendant_availability;
create policy "attendant_availability_select" on public.attendant_availability
  for select using (
    public.fn_is_platform_admin()
    or organization_id in (select public.fn_user_org_ids())
  );

drop policy if exists "attendant_availability_insert" on public.attendant_availability;
create policy "attendant_availability_insert" on public.attendant_availability
  for insert with check (
    public.fn_is_platform_admin()
    or (organization_id in (select public.fn_user_org_ids())
        and (user_id = auth.uid()
             or public.fn_role_at_least(organization_id, 'manager')))
  );

drop policy if exists "attendant_availability_update" on public.attendant_availability;
create policy "attendant_availability_update" on public.attendant_availability
  for update using (
    public.fn_is_platform_admin()
    or (organization_id in (select public.fn_user_org_ids())
        and (user_id = auth.uid()
             or public.fn_role_at_least(organization_id, 'manager')))
  ) with check (
    public.fn_is_platform_admin()
    or (organization_id in (select public.fn_user_org_ids())
        and (user_id = auth.uid()
             or public.fn_role_at_least(organization_id, 'manager')))
  );

drop policy if exists "attendant_availability_delete" on public.attendant_availability;
create policy "attendant_availability_delete" on public.attendant_availability
  for delete using (
    public.fn_is_platform_admin()
    or (organization_id in (select public.fn_user_org_ids())
        and (user_id = auth.uid()
             or public.fn_role_at_least(organization_id, 'manager')))
  );

-- ---- roteamento: disponibilidade/horário por atendente (migration 0039) ----
-- spec 13 §3.4/§5. attendant_availability (1 linha por org×user): toggle
-- online/offline + capacity ajustável + schedule tz-aware + last_heartbeat_at
-- (AT-08). RLS por-comando (nunca FOR ALL): SELECT org-wide; WRITE própria linha
-- OU manager+. settings.routing (§3.5) fica no jsonb organizations.settings,
-- validado por Zod (lib/schemas/routing.ts) — sem coluna nova. Idempotente.

create table if not exists public.attendant_availability (
  id                uuid primary key default gen_random_uuid(),
  organization_id   uuid not null references public.organizations(id) on delete cascade,
  user_id           uuid not null references auth.users(id) on delete cascade,
  is_available      boolean not null default false,
  capacity          integer not null default 5 check (capacity > 0),
  schedule          jsonb not null default '{}',
  last_heartbeat_at timestamptz,
  updated_at        timestamptz not null default now(),
  unique (organization_id, user_id)
);

create index if not exists idx_attendant_availability_available
  on public.attendant_availability (organization_id)
  where is_available;

alter table public.attendant_availability enable row level security;

drop policy if exists "attendant_availability_select" on public.attendant_availability;
create policy "attendant_availability_select" on public.attendant_availability
  for select using (
    public.fn_is_platform_admin()
    or organization_id in (select public.fn_user_org_ids())
  );

drop policy if exists "attendant_availability_insert" on public.attendant_availability;
create policy "attendant_availability_insert" on public.attendant_availability
  for insert with check (
    public.fn_is_platform_admin()
    or (organization_id in (select public.fn_user_org_ids())
        and (user_id = auth.uid()
             or public.fn_role_at_least(organization_id, 'manager')))
  );

drop policy if exists "attendant_availability_update" on public.attendant_availability;
create policy "attendant_availability_update" on public.attendant_availability
  for update using (
    public.fn_is_platform_admin()
    or (organization_id in (select public.fn_user_org_ids())
        and (user_id = auth.uid()
             or public.fn_role_at_least(organization_id, 'manager')))
  ) with check (
    public.fn_is_platform_admin()
    or (organization_id in (select public.fn_user_org_ids())
        and (user_id = auth.uid()
             or public.fn_role_at_least(organization_id, 'manager')))
  );

drop policy if exists "attendant_availability_delete" on public.attendant_availability;
create policy "attendant_availability_delete" on public.attendant_availability
  for delete using (
    public.fn_is_platform_admin()
    or (organization_id in (select public.fn_user_org_ids())
        and (user_id = auth.uid()
             or public.fn_role_at_least(organization_id, 'manager')))
  );


-- ---- roteamento: emissão de conversation.routing_requested (migration 0040) ----
-- AT-03: a ENTRADA de uma conversa na fila emite o evento; o worker (cron TS
-- lib/routing/worker.ts) consome e distribui. Trigger NUNCA faz HTTP — só
-- emit_event. ANTI-ECO: AFTER INSERT APENAS + WHEN sem-dono numa fila aberta;
-- não há trigger de UPDATE, então o UPDATE de atribuição do worker NUNCA re-emite
-- (sem isso ⇒ loop infinito). Idempotente (create or replace + drop if exists).
create or replace function public.fn_emit_conversation_routing() returns trigger
  language plpgsql
  security definer
  set search_path = public
as $$
begin
  perform public.emit_event(
    'conversation.routing_requested',
    'conversation',
    new.id,
    jsonb_build_object('conversation_id', new.id, 'organization_id', new.organization_id),
    '{}'::jsonb,
    new.organization_id
  );
  return null;
end;
$$;

alter function public.fn_emit_conversation_routing() owner to postgres;

drop trigger if exists trg_conversation_routing_requested on public.conversations;
create trigger trg_conversation_routing_requested
  after insert on public.conversations
  for each row
  when (new.assigned_to_user_id is null and new.status in ('open', 'pending'))
  execute function public.fn_emit_conversation_routing();


-- ---- cifragem at-rest dos secrets de webhooks (migration 0041) ----
-- Idempotente e auto-curativo (ver migrations/20260718150000_0041). Chave em
-- private.app_secrets (GUC como override); sem chave, plaintext é descartado com WARNING.
-- Forward-fix de raiz: fn_encrypt_oauth/fn_decrypt_oauth fixavam
-- search_path='public', mas pgcrypto vive no schema `extensions` no Supabase
-- (e faltava no baseline) — pgp_sym_* NUNCA resolvia. Garante a extensão e
-- recria as funções com o search_path correto.
create schema if not exists extensions;
create extension if not exists pgcrypto with schema extensions;

-- Fonte da chave: Supabase cloud NÃO permite ALTER DATABASE/ROLE SET de GUC
-- custom (42501) — GUC-only nunca funcionaria lá. A chave vive em
-- private.app_secrets (schema sem grants; só as SECURITY DEFINER leem);
-- a GUC, quando setada (VPS/psql/testes), tem precedência como override.
create schema if not exists private;
create table if not exists private.app_secrets (
  name text primary key,
  value text not null,
  updated_at timestamptz not null default now()
);
revoke all on schema private from public;
revoke all on all tables in schema private from public;

create or replace function private.fn_oauth_key() returns text
    language sql security definer
    set search_path to 'private', 'pg_temp'
    as $$
  select coalesce(
    nullif(current_setting('app.nuvemshop_oauth_key', true), ''),
    (select value from private.app_secrets where name = 'nuvemshop_oauth_key')
  );
$$;
revoke all on function private.fn_oauth_key() from public;

create or replace function public.fn_encrypt_oauth(plaintext text) returns bytea
    language plpgsql security definer
    set search_path to 'public', 'private', 'extensions', 'pg_temp'
    as $$
declare
  k text := private.fn_oauth_key();
begin
  if k is null or length(k) < 32 then
    raise exception 'NUVEMSHOP_OAUTH_ENCRYPTION_KEY ausente';
  end if;
  return pgp_sym_encrypt(plaintext, k, 'cipher-algo=aes256');
end$$;

create or replace function public.fn_decrypt_oauth(ciphertext bytea) returns text
    language plpgsql security definer
    set search_path to 'public', 'private', 'extensions', 'pg_temp'
    as $$
declare
  k text := private.fn_oauth_key();
begin
  return pgp_sym_decrypt(ciphertext, k);
end$$;

revoke all on function public.fn_encrypt_oauth(text) from public;
revoke all on function public.fn_decrypt_oauth(bytea) from public;
grant execute on function public.fn_encrypt_oauth(text) to service_role;
grant execute on function public.fn_decrypt_oauth(bytea) to service_role;

alter table public.webhook_sources
  add column if not exists secret_encrypted bytea;

do $$
declare
  k text := current_setting('app.nuvemshop_oauth_key', true);
  has_plain boolean;
  n_dropped int;
begin
  select exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'webhook_sources' and column_name = 'secret'
  ) into has_plain;
  if not has_plain then
    return; -- já migrado
  end if;

  if k is not null and length(k) >= 32 then
    update public.webhook_sources
      set secret_encrypted = public.fn_encrypt_oauth(secret)
      where secret is not null and secret_encrypted is null;
  else
    select count(*) into n_dropped from public.webhook_sources where secret is not null;
    if n_dropped > 0 then
      raise warning 'webhook_sources: % secret(s) plaintext descartado(s) — GUC app.nuvemshop_oauth_key ausente; re-configure os secrets pela UI', n_dropped;
    end if;
  end if;

  alter table public.webhook_sources drop column secret;
end$$;

-- automation_rules: reescreve configs de call_webhook trocando secret -> secret_enc
do $$
declare
  k text := current_setting('app.nuvemshop_oauth_key', true);
  r record;
  new_actions jsonb;
  a jsonb;
  n_dropped int := 0;
begin
  for r in
    select id, actions from public.automation_rules
    where actions::text like '%"secret"%'
  loop
    new_actions := '[]'::jsonb;
    for a in select * from jsonb_array_elements(r.actions) loop
      if a->>'type' = 'call_webhook' and (a->'config') ? 'secret' then
        if k is not null and length(k) >= 32 then
          a := jsonb_set(
            a #- '{config,secret}',
            '{config,secret_enc}',
            to_jsonb(encode(public.fn_encrypt_oauth(a#>>'{config,secret}'), 'hex'))
          );
        else
          a := a #- '{config,secret}';
          n_dropped := n_dropped + 1;
        end if;
      end if;
      new_actions := new_actions || jsonb_build_array(a);
    end loop;
    update public.automation_rules set actions = new_actions, updated_at = now()
      where id = r.id;
  end loop;
  if n_dropped > 0 then
    raise warning 'automation_rules: % secret(s) de call_webhook descartado(s) — GUC app.nuvemshop_oauth_key ausente; re-configure pela UI', n_dropped;
  end if;
end$$;


-- ---- trigger de leads sem duplicatas de evento (migration 0043) ----
-- Idempotente (create or replace + drop/create trigger). Ver migrations/20260718160001_0043.
create or replace function public.fn_emit_event_on_lead_change() returns trigger
    language plpgsql
    set search_path to 'public', 'pg_temp'
    as $$
begin
  if tg_op = 'INSERT' then
    -- lead.created é emitido pelo createLeadHandler (entity_kind='crm_lead').
    return new;
  end if;

  -- lead.stage_changed é emitido pelo moveLeadHandler (entity_kind='crm_lead').

  if new.status is distinct from old.status then
    if new.status = 'won' then
      perform public.fn_log_event(new.organization_id, 'lead.won',
        jsonb_build_object('lead_id', new.id, 'value_cents', new.value_cents));
    elsif new.status = 'lost' then
      perform public.fn_log_event(new.organization_id, 'lead.lost',
        jsonb_build_object('lead_id', new.id, 'lost_reason', new.lost_reason));
    elsif new.status = 'open' then
      perform public.fn_log_event(new.organization_id, 'lead.reopened',
        jsonb_build_object('lead_id', new.id));
    end if;
  end if;

  if new.owner_user_id is distinct from old.owner_user_id then
    perform public.fn_log_event(new.organization_id, 'lead.assigned',
      jsonb_build_object('lead_id', new.id, 'from_user_id', old.owner_user_id, 'to_user_id', new.owner_user_id));
  end if;

  return new;
end$$;

-- INSERT não emite mais nada — dispara só em UPDATE.
drop trigger if exists trg_emit_event_on_lead_change on public.crm_leads;
create trigger trg_emit_event_on_lead_change
  after update on public.crm_leads
  for each row execute function public.fn_emit_event_on_lead_change();

-- Backlog morto: duplicatas antigas do trigger nunca terão consumer.
update public.event_log
  set status = 'done', updated_at = now()
  where status = 'pending'
    and entity_kind = 'lead'
    and event_type in ('lead.created', 'lead.stage_changed');

-- ---- RLS por role em crm_lead_activities/crm_lead_links (migration 0042) ----
-- G6-00 (INB-10): timeline/vínculos de lead seguiam org-flat no SELECT — agent em
-- modo 'own' não via o lead (0036) mas lia as activities/links dele por query direta.
-- FIX: SELECT das tabelas-filhas HERDA a visibilidade do lead-pai via a MESMA
-- fn_can_view_lead (0036), por EXISTS no lead_id (NÃO scalar de owner — lição G4-01:
-- scalar devolveria NULL pro lead oculto e own_and_unassigned trataria como fila ⇒
-- vazamento; o EXISTS fecha). WRITE fica org-scope IDÊNTICO ao de hoje (defesa em
-- profundidade, não o vetor: todo escritor real usa service role e bypassa RLS;
-- activities é append-only). crm_lead_links era FOR ALL (USING governa SELECT via OR,
-- a armadilha G4-01) — dropada e re-expressa POR-COMANDO. Idempotente, auto-curativo.

drop policy if exists "tenant_isolation_crm_lead_activities_select" on public.crm_lead_activities;
drop policy if exists "tenant_isolation_crm_lead_activities_insert" on public.crm_lead_activities;
drop policy if exists "crm_lead_activities_select" on public.crm_lead_activities;
drop policy if exists "crm_lead_activities_insert" on public.crm_lead_activities;

create policy "crm_lead_activities_select" on public.crm_lead_activities
  for select using (
    exists (
      select 1 from public.crm_leads l
      where l.id = crm_lead_activities.lead_id
        and public.fn_can_view_lead(l.organization_id, l.owner_user_id)
    )
  );

create policy "crm_lead_activities_insert" on public.crm_lead_activities
  for insert with check (
    (organization_id in (select public.fn_user_org_ids()))
    or public.fn_is_platform_admin()
  );

drop policy if exists "tenant_isolation_crm_lead_links_all" on public.crm_lead_links;
drop policy if exists "crm_lead_links_select" on public.crm_lead_links;
drop policy if exists "crm_lead_links_insert" on public.crm_lead_links;
drop policy if exists "crm_lead_links_update" on public.crm_lead_links;
drop policy if exists "crm_lead_links_delete" on public.crm_lead_links;

create policy "crm_lead_links_select" on public.crm_lead_links
  for select using (
    exists (
      select 1 from public.crm_leads l
      where l.id = crm_lead_links.lead_id
        and public.fn_can_view_lead(l.organization_id, l.owner_user_id)
    )
  );

create policy "crm_lead_links_insert" on public.crm_lead_links
  for insert with check (
    (organization_id in (select public.fn_user_org_ids()))
    or public.fn_is_platform_admin()
  );
create policy "crm_lead_links_update" on public.crm_lead_links
  for update using (
    (organization_id in (select public.fn_user_org_ids()))
    or public.fn_is_platform_admin()
  ) with check (
    (organization_id in (select public.fn_user_org_ids()))
    or public.fn_is_platform_admin()
  );
create policy "crm_lead_links_delete" on public.crm_lead_links
  for delete using (
    (organization_id in (select public.fn_user_org_ids()))
    or public.fn_is_platform_admin()
  );


-- ---- user_organizations SELECT org-wide para manager+ (migration 0044) ----
-- G6-06 (INB-14): manager passa a ler todo o roster da org (matriz spec 13 §4:
-- team=org:read a manager). Antes: só admin org-wide, manager caía no self-read
-- e GET /api/v1/team devolvia 1 linha. Self-read preservado p/ todos; WRITE
-- inalterado (insert/update/delete = admin). Idempotente e auto-curativo.
drop policy if exists "user_orgs_select" on public.user_organizations;
create policy "user_orgs_select" on public.user_organizations
  for select using (
    (user_id = auth.uid())
    or public.fn_role_at_least(organization_id, 'manager')
    or public.fn_is_platform_admin()
  );

-- ============================================================================
-- Dumps do Supabase zeram o search_path (set_config('search_path','',false));
-- os apêndices da fusão criam objetos NÃO-qualificados — restaura o público.
select pg_catalog.set_config('search_path', 'public, extensions', false);

-- APÊNDICE 0050_agent_harness (fusão Vendaval) — idempotente, espelho exato da
-- migration 20260719000000 (kit self-host aplica via install.sh/update.sh).
-- ============================================================================

-- 0050_agent_harness — schema do motor SDR (harness) portado do Vendaval para o
-- banco do CRM (fusão). Mapeamento canônico (lib/agent-engine/PORT-NOTES.md):
--   tenants → organizations · tenant_id → organization_id · leads → contacts ·
--   lead_id → contact_id · channel_session_id → FK real p/ channel_sessions(id).
-- Mortos no porte: tenants/leads (espelhos — o CRM é o mesmo banco agora),
-- event_inbox (o drain lê event_log direto), org_llm_credentials (BYOK do CRM =
-- ai_provider_credentials), colunas LGPD/handoff de leads (contacts.consent /
-- is_anonymized / conversations.bot_silenced_until já existem).
-- Idempotente (if not exists / or replace / do $$); SEM begin/commit; psql puro.

-- ============================================================================
-- Escalação humana do RUNTIME (ex-inbox_items do Vendaval; a UI lê daqui).
-- organization_id NULL = plataforma (ex.: infra) — visível só ao service role.
-- Kind já inclui 'judge_unaligned' (extensão da 0025 do Vendaval, embutida).
-- ============================================================================
create table if not exists agent_inbox_items (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid references organizations(id) on delete cascade,
  kind text not null check (kind in
    ('qr_rescan','job_dead','event_dead','budget_exceeded','handoff',
     'promotion_review','judge_unaligned','other')),
  severity text not null default 'warn' check (severity in ('info','warn','critical')),
  title text not null,
  body text,
  ref_kind text,
  ref_id uuid,
  status text not null default 'open' check (status in ('open','ack','resolved')),
  created_at timestamptz not null default now()
);
create index if not exists idx_agent_inbox_items_open on agent_inbox_items (organization_id, created_at desc)
  where status = 'open';

-- ============================================================================
-- 0002 — fila durável FOR UPDATE SKIP LOCKED com lane por contact_id.
-- ============================================================================
create table if not exists job_queue (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  contact_id uuid references contacts(id) on delete cascade, -- NULL para watchdog/flywheel (jobs sem contato)
  kind text not null check (kind in ('inbound_turn','followup_turn','watchdog','flywheel')),
  source_event_id uuid,                -- event_log.id (CRM, mesmo banco) que originou o job — dedup evento→job
  payload jsonb not null default '{}',
  status text not null default 'pending'
    check (status in ('pending','running','done','failed','dead')),
  priority smallint not null default 100,
  run_after timestamptz not null default now(),
  attempts smallint not null default 0,
  max_attempts smallint not null default 5,
  last_error text,                     -- normalizado/truncado no código — nunca conteúdo de mensagem (PII)
  locked_by text,
  locked_at timestamptz,
  created_at timestamptz not null default now(),
  -- jobs de turno TÊM contato; watchdog/flywheel NÃO — o schema força a coerência
  check ((kind in ('inbound_turn','followup_turn')) = (contact_id is not null))
);

create index if not exists idx_job_queue_claim on job_queue (status, run_after) where status = 'pending';

-- INVARIANTE (lane): 1 job 'running' por contato por vez; paralelismo entre contatos.
-- É o CINTO — o claim em duas etapas evita chegar aqui; na corrida residual o 23505
-- é capturado e o claim perde só a rodada.
create unique index if not exists uniq_job_queue_one_running_per_contact on job_queue (contact_id)
  where status = 'running' and contact_id is not null;

-- DEDUP evento→job: o handoff é at-least-once; evento re-entregue não vira 2º turno.
create unique index if not exists uniq_job_queue_source_event on job_queue (organization_id, source_event_id)
  where source_event_id is not null;

-- ============================================================================
-- 0003 — ledger de envio idempotente. Uma linha por mensagem `seq` do turno; `id`
-- É a idempotency_key da tentativa LÓGICA (re-attempt após 'failed' rotaciona o id).
-- ============================================================================
create table if not exists send_ledger (
  id uuid primary key default gen_random_uuid(), -- a idempotency_key da tentativa lógica corrente
  organization_id uuid not null references organizations(id) on delete cascade,
  contact_id uuid references contacts(id) on delete cascade,
  job_id uuid not null references job_queue(id) on delete cascade,
  seq smallint not null,
  -- sha256 hex do corpo — PII (o corpo em si) NUNCA entra no ledger nem em log.
  body_hash text not null,
  -- requested: inserido imediatamente antes do envio (crash aqui → retry re-envia a MESMA key)
  -- accepted:  envio confirmado ('sent') — retry pula
  -- queued:    aceito e retido (sessão ≠ WORKING / waha_not_configured)
  -- vetoed:    is_blocked — veto permanente de negócio (irrevogável)
  -- failed:    'failed' (sem telefone / erro WAHA) — retry = tentativa lógica nova
  status text not null default 'requested'
    check (status in ('requested','accepted','queued','vetoed','failed')),
  crm_message_id uuid,                 -- messages.id (mesmo banco; vem na resposta do handler de envio)
  last_error text,                     -- normalizado/truncado no código — nunca corpo de mensagem (PII)
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  -- 1 linha por mensagem do turno — a base do "intenção exactly-once".
  unique (job_id, seq)
);

-- O throttle/spinning da cadeia before_send consulta envios recentes por org.
create index if not exists idx_send_ledger_recent on send_ledger (organization_id, created_at desc);

-- ============================================================================
-- Imutabilidade compartilhada das tabelas *_versions: conteúdo publicado é
-- imutável — mudança = versão nova; rollback = mover o ponteiro. DELETE fica de
-- fora de propósito (o cascade de organizations precisa passar; versão apontada
-- é protegida pelo FK do ponteiro correspondente).
-- ============================================================================
create or replace function fn_agent_versions_immutable() returns trigger
language plpgsql as $fn$
begin
  raise exception '% é imutável: mudança = versão nova; rollback = mover o ponteiro (%)',
    tg_table_name, replace(tg_table_name, '_versions', '_pointers');
end;
$fn$;

-- ============================================================================
-- 0004 — playbook em camadas versionado + carga por ponteiro. 1 linha por CAMADA
-- (platform|tenant|campaign); o runtime carrega por ponteiro no início de cada
-- run: trocar versão/rollback = mover ponteiro, sem restart. Camada platform é
-- global (organization_id NULL); tenant/campaign pertencem a uma org.
-- ============================================================================
create table if not exists playbook_versions (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid references organizations(id) on delete cascade, -- NULL = plataforma (global)
  layer text not null check (layer in ('platform', 'tenant', 'campaign')),
  -- Markdown com seções nomeadas (## ...), máx. 200 linhas por camada — validado no insert.
  content text not null,
  created_at timestamptz not null default now(),
  -- platform é global; tenant/campaign SEMPRE têm dono — o schema força a coerência
  check ((layer = 'platform') = (organization_id is null))
);

drop trigger if exists trg_playbook_versions_immutable on playbook_versions;
create trigger trg_playbook_versions_immutable
  before update on playbook_versions
  for each row execute function fn_agent_versions_immutable();

-- Ponteiro → versão ativa por escopo. SEM cascade no version_id: versão apontada
-- não pode sumir debaixo do ponteiro.
create table if not exists playbook_pointers (
  organization_id uuid references organizations(id) on delete cascade, -- NULL = plataforma (global)
  layer text not null check (layer in ('platform', 'tenant', 'campaign')),
  version_id uuid not null references playbook_versions(id),
  updated_at timestamptz not null default now(),
  check ((layer = 'platform') = (organization_id is null))
);

-- Unicidade do escopo (PK não serve: organization_id é NULL na plataforma).
create unique index if not exists uniq_playbook_pointers_org
  on playbook_pointers (organization_id, layer) where organization_id is not null;
create unique index if not exists uniq_playbook_pointers_platform
  on playbook_pointers (layer) where organization_id is null;

-- ============================================================================
-- 0005 + 0012 — espelho de saúde da sessão WAHA + circuito de saúde do número.
-- status_changed_at só avança quando o status MUDA (métrica "tempo no estado").
-- Os holds de status e de saúde coexistem — job retido sob QUALQUER hold.
-- ============================================================================
create table if not exists channel_session_health (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  channel_session_id uuid not null references channel_sessions(id) on delete cascade,
  status text not null,
  status_changed_at timestamptz not null default now(),
  -- Status já escalado (agent_inbox_items kind='qr_rescan') no EPISÓDIO corrente —
  -- dedup do "exatamente 1×". Volta a null quando a sessão volta a WORKING.
  escalated_status text,
  -- Circuito de saúde (0012): default false — linhas criadas pelo watchdog NÃO
  -- nascem health-held; o "nasce em hold" (fail-safe de go-live) é decidido pelo
  -- tick de saúde quando health_released_at is null, nunca pelo default.
  health_hold_active boolean not null default false,
  health_hold_reason text,          -- 'go_live' | 'block_rate' | 'response_rate'
  health_held_at timestamptz,       -- início do episódio de hold (base do cool-down)
  -- Liberação explícita inicial (go-live). NULL = número novo, nunca liberado →
  -- nasce em hold (fail-safe). Uma vez setado, permanece.
  health_released_at timestamptz,
  updated_at timestamptz not null default now(),
  unique (organization_id, channel_session_id)
);

-- Cursor durável de consumo do event_log do CRM por consumidor do harness (o
-- watchdog é o 1º). Tabela de PLATAFORMA (sem org): RLS habilitada sem policy —
-- só o service role (worker) lê/escreve.
create table if not exists watchdog_cursors (
  consumer text primary key,
  last_created_at timestamptz not null default 'epoch',
  last_event_id uuid not null default '00000000-0000-0000-0000-000000000000',
  updated_at timestamptz not null default now()
);

-- ============================================================================
-- 0006 — toda chamada de modelo (custo, cache, atribuição); agregado mensal =
-- enforcement do budget. Credenciais BYOK são do CRM (ai_provider_credentials) —
-- org_llm_credentials do Vendaval NÃO foi portada.
-- ============================================================================
create table if not exists llm_calls (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  contact_id uuid references contacts(id) on delete set null,
  job_id uuid references job_queue(id) on delete set null,
  variant_id uuid,                       -- experiment_variants (flywheel); nasce p/ atribuição
  purpose text not null default 'agent_turn',  -- 'agent_turn' | 'classifier' | 'compaction' | 'connection_test'
  provider text not null,
  model text not null,
  input_tokens int not null default 0,
  output_tokens int not null default 0,
  cache_read_tokens int not null default 0,   -- métrica de 1ª classe
  cache_write_tokens int not null default 0,
  cost_cents numeric,                    -- null = preço desconhecido — nunca inventar 0
  latency_ms int,
  created_at timestamptz not null default now()
);
create index if not exists idx_llm_calls_org_time on llm_calls (organization_id, created_at);

-- ============================================================================
-- 0007 — artefato durável do loop do agente: cada run fecha escrevendo um
-- checkpoint; o run seguinte do MESMO contato abre lendo o mais recente —
-- sessões descartáveis, artefatos duráveis. Conteúdo validado por Zod no handler.
-- ============================================================================
create table if not exists lead_checkpoints (
  id uuid primary key default gen_random_uuid(),
  -- ordem de escrita estrita (created_at pode empatar) — abertura lê por seq.
  seq bigint generated always as identity,
  organization_id uuid not null references organizations(id) on delete cascade,
  contact_id uuid not null references contacts(id) on delete cascade,
  job_id uuid references job_queue(id) on delete set null, -- o run É o job
  commitments jsonb not null default '[]',      -- string[] — compromissos assumidos no turno
  objections jsonb not null default '[]',       -- string[] — objeções levantadas
  next_action text,
  rolling_summary text not null default '',
  created_at timestamptz not null default now()
);
create index if not exists idx_lead_checkpoints_latest
  on lead_checkpoints (organization_id, contact_id, seq desc);

-- ============================================================================
-- 0008 — estado do funil por contato. O modelo MARCA avanços via tool; quem
-- valida a transição é a máquina de estados NO CÓDIGO — o CHECK é backstop.
-- ============================================================================
create table if not exists lead_state (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  contact_id uuid not null references contacts(id) on delete cascade,
  stage text not null default 'new' check (stage in
    ('new','contacted','qualifying','qualified','negotiating','won','lost')),
  -- qualificação whitelisted (BANT) — Zod .strict() rejeita outras chaves antes daqui.
  qualification jsonb not null default '{}',
  next_action text,
  updated_at timestamptz not null default now(),
  unique (organization_id, contact_id)
);

-- Histórico append-only de transições — auditoria/diffabilidade do funil.
create table if not exists lead_state_transitions (
  id uuid primary key default gen_random_uuid(),
  seq bigint generated always as identity,
  organization_id uuid not null references organizations(id) on delete cascade,
  contact_id uuid not null references contacts(id) on delete cascade,
  job_id uuid references job_queue(id) on delete set null,
  from_stage text not null,
  to_stage text not null,
  reason text,
  created_at timestamptz not null default now()
);
create index if not exists idx_lead_state_transitions_contact
  on lead_state_transitions (organization_id, contact_id, seq desc);

-- ============================================================================
-- 0009 — métricas de 1ª classe persistidas. Labels SÓ com ids/contagens — PII
-- jamais entra. organization_id NULL = plataforma.
-- ============================================================================
create table if not exists metrics (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid references organizations(id) on delete cascade, -- null = plataforma
  name text not null,
  labels jsonb not null default '{}',
  value double precision not null,
  created_at timestamptz not null default now()
);
create index if not exists idx_metrics_name_time on metrics (name, created_at desc);
create index if not exists idx_metrics_org_name_time on metrics (organization_id, name, created_at desc);

-- ============================================================================
-- 0010 + 0011 + 0012 — knobs anti-ban por número/sessão + ledger de pacing.
-- Coluna NULL = default conservador no código (knobs, nunca constantes). O cap
-- diário ABSOLUTO não mora aqui: fonte única é channel_sessions.daily_message_limit.
-- ============================================================================
create table if not exists channel_knobs (
  organization_id uuid not null references organizations(id) on delete cascade,
  channel_session_id uuid not null references channel_sessions(id) on delete cascade,
  throttle_ms integer,                -- intervalo mínimo entre envios do número
  jitter_max_ms integer,              -- teto do jitter randômico somado ao throttle
  window_start_hour smallint,         -- janela [start, end) na hora local da org
  window_end_hour smallint,
  allow_sunday boolean,               -- domingo evitado por default
  timezone text,                      -- IANA tz da org (a janela é avaliada nela)
  -- degraus [{"minAgeDays":N,"cap":M|null}, ...]; CHECK (array NÃO-VAZIO) +
  -- validação de shape no load — NULL cai no default; `[]` é rejeitado.
  warmup_daily_caps jsonb
    constraint channel_knobs_warmup_caps_is_array
    check (
      warmup_daily_caps is null
      or (jsonb_typeof(warmup_daily_caps) = 'array' and jsonb_array_length(warmup_daily_caps) > 0)
    ),
  -- knobs de spinning / saúde (0011/0012): CHECK só garante "é objeto"; campo a
  -- campo é validado no load. NULL ou shape inválido → defaults conservadores.
  spinning_knobs jsonb
    constraint channel_knobs_spinning_is_object
    check (spinning_knobs is null or jsonb_typeof(spinning_knobs) = 'object'),
  health_knobs jsonb
    constraint channel_knobs_health_is_object
    check (health_knobs is null or jsonb_typeof(health_knobs) = 'object'),
  number_activated_at timestamptz not null default now(), -- idade do número p/ warm-up
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (organization_id, channel_session_id)
);

-- Ledger de envios efetivados por número — estado durável do throttle e dos caps
-- diários (na tz da org).
create table if not exists pacing_ledger (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  channel_session_id uuid not null references channel_sessions(id) on delete cascade,
  sent_at timestamptz not null default now()
);
create index if not exists idx_pacing_ledger_session
  on pacing_ledger (organization_id, channel_session_id, sent_at desc);

-- 0011 — janela deslizante de copies enviadas (gate anti-template-idêntico):
-- copy NORMALIZADA das últimas outbound por NÚMERO (across contatos).
create table if not exists outbound_copies (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  channel_session_id uuid not null references channel_sessions(id) on delete cascade,
  normalized_text text not null,      -- copy normalizada (lower/trim/whitespace) p/ similaridade
  normalized_hash text not null,      -- sha256 do normalizado p/ igualdade exata
  sent_at timestamptz not null default now()
);
create index if not exists idx_outbound_copies_session
  on outbound_copies (organization_id, channel_session_id, sent_at desc);

-- ============================================================================
-- 0013 — cron persistente POR CONTATO. Irmão da fila: a fila processa AGORA, o
-- cron AGENDA e, no disparo, ENFILEIRA um job em job_queue. Sobrevive a restart
-- porque TODO o estado mora aqui.
-- ============================================================================
create table if not exists cron_jobs (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  contact_id uuid not null references contacts(id) on delete cascade,
  kind text not null check (kind in ('at','every','cron')),
  --   'at'   → one-shot: next_run_at guarda o instante; dispara e desabilita.
  --   'every'→ recorrência fixa: interval_ms é o período (ms).
  --   'cron' → expressão 5-campos avaliada em tz (IANA).
  interval_ms bigint check (interval_ms is null or interval_ms > 0),
  cron_expr text,
  tz text not null default 'UTC',
  -- o que enfileirar quando disparar; coerência kind⇔contato é do CHECK de
  -- job_queue no enqueue — cron mal-configurado falha PERMANENTE (23514), nunca
  -- silenciosamente.
  job_kind text not null default 'followup_turn'
    check (job_kind in ('inbound_turn','followup_turn','watchdog','flywheel')),
  payload jsonb not null default '{}',
  -- próximo disparo — JÁ com o offset de stagger determinístico (anti-rajada).
  next_run_at timestamptz not null,
  enabled boolean not null default true,
  -- retry do disparo CORRENTE: transiente incrementa + adia (backoff); esgotar
  -- max_attempts desabilita + agent_inbox_items.
  attempts smallint not null default 0,
  max_attempts smallint not null default 5,
  last_error text,                        -- normalizado/truncado — nunca PII
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (kind <> 'every' or interval_ms is not null),
  check (kind <> 'cron' or cron_expr is not null)
);
create index if not exists idx_cron_jobs_due on cron_jobs (next_run_at)
  where enabled = true;

-- ============================================================================
-- 0014 — templates de re-entrada versionados + ponteiro. Uma versão guarda N
-- VARIANTES pt-br de spinning; a re-entrada determinística envia a variante
-- DIRETO pela cadeia de guardrails, sem LLM — custo $0.
-- ============================================================================
create table if not exists reentry_template_versions (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  variants text[] not null check (array_length(variants, 1) >= 1),
  created_at timestamptz not null default now()
);

drop trigger if exists trg_reentry_template_versions_immutable on reentry_template_versions;
create trigger trg_reentry_template_versions_immutable
  before update on reentry_template_versions
  for each row execute function fn_agent_versions_immutable();

create table if not exists reentry_template_pointers (
  organization_id uuid primary key references organizations(id) on delete cascade,
  version_id uuid not null references reentry_template_versions(id),
  updated_at timestamptz not null default now()
);

-- ============================================================================
-- 0015 + 0016 — memória durável por contato. O ÍNDICE (headlines) é injetado no
-- sufixo do prompt com orçamento fixo; o CORPO vem sob demanda. Hard cap imposto
-- na ESCRITA (recusa nota que estouraria) — sem truncamento silencioso.
-- Nota de um contato NUNCA aparece em run de outro (query sempre filtra
-- organization_id + contact_id de fonte confiável).
-- ============================================================================
create table if not exists lead_notes (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  contact_id uuid not null references contacts(id) on delete cascade,
  headline text not null check (length(headline) > 0), -- a LINHA do índice
  body text not null check (length(body) > 0),         -- corpo sob demanda
  -- 0016: vetor derivado p/ recall híbrido. jsonb (array de floats), não pgvector:
  -- a DIMENSÃO é do provedor (BYOK agnóstico) e o conjunto por contato é pequeno
  -- (hard cap) ⇒ cosseno exato em app, sem índice ANN. Populado preguiçosamente;
  -- notas são write-once ⇒ o embedding cacheado nunca fica stale.
  embedding jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists idx_lead_notes_contact
  on lead_notes (organization_id, contact_id, created_at);

-- ============================================================================
-- 0017 — playbooks SITUACIONAIS como skills versionadas com disclosure
-- progressivo: só name+description (o ÍNDICE) reside no prompt; o body carrega
-- SÓ quando o matcher if-then DETERMINÍSTICO dispara. platform = global
-- (organization_id NULL, ex.: "STOP ambíguo"/compliance).
-- ============================================================================
create table if not exists skill_versions (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid references organizations(id) on delete cascade, -- NULL = plataforma (global)
  name text not null check (length(name) > 0),
  description text not null check (length(description) > 0),
  body text not null check (length(body) > 0), -- markdown ≤200 linhas; carrega SÓ no match
  -- { "any_keywords": string[], "probe_keywords"?: string[] } — shape validado no código.
  matcher jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

drop trigger if exists trg_skill_versions_immutable on skill_versions;
create trigger trg_skill_versions_immutable
  before update on skill_versions
  for each row execute function fn_agent_versions_immutable();

create table if not exists skill_pointers (
  organization_id uuid references organizations(id) on delete cascade, -- NULL = plataforma (global)
  name text not null check (length(name) > 0),
  version_id uuid not null references skill_versions(id),
  updated_at timestamptz not null default now()
);
create unique index if not exists uniq_skill_pointers_org
  on skill_pointers (organization_id, name) where organization_id is not null;
create unique index if not exists uniq_skill_pointers_platform
  on skill_pointers (name) where organization_id is null;

-- ============================================================================
-- 0018 — tabela de preços/promessas versionada por ponteiro (anti-"vendo por
-- R$1"): o gate before_send carrega por ponteiro sob o lock de cada tentativa.
-- ============================================================================
create table if not exists promise_table_versions (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  -- { minPriceCents?, maxDiscountPercent?, maxInstallments? } — shape validado no
  -- insert. Campo ausente = dimensão não fiscalizada.
  values jsonb not null,
  created_at timestamptz not null default now()
);

drop trigger if exists trg_promise_table_versions_immutable on promise_table_versions;
create trigger trg_promise_table_versions_immutable
  before update on promise_table_versions
  for each row execute function fn_agent_versions_immutable();

create table if not exists promise_table_pointers (
  organization_id uuid not null references organizations(id) on delete cascade,
  version_id uuid not null references promise_table_versions(id),
  updated_at timestamptz not null default now()
);
create unique index if not exists uniq_promise_table_pointers_org
  on promise_table_pointers (organization_id);

-- ============================================================================
-- 0019 — template de disclosure "assistente virtual" versionado por ponteiro
-- (disclosure by design — CDC hoje / PL 2338 amanhã). Injetado na 1ª mensagem
-- (modo inject) ou exigido do modelo (modo veto).
-- ============================================================================
create table if not exists disclosure_template_versions (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  body text not null, -- texto pt-br do disclosure
  created_at timestamptz not null default now()
);

drop trigger if exists trg_disclosure_template_versions_immutable on disclosure_template_versions;
create trigger trg_disclosure_template_versions_immutable
  before update on disclosure_template_versions
  for each row execute function fn_agent_versions_immutable();

create table if not exists disclosure_template_pointers (
  organization_id uuid not null references organizations(id) on delete cascade,
  version_id uuid not null references disclosure_template_versions(id),
  updated_at timestamptz not null default now()
);
create unique index if not exists uniq_disclosure_template_pointers_org
  on disclosure_template_pointers (organization_id);

-- ============================================================================
-- 0021 — trace de auditoria da cadeia before_send por tentativa: array de gates
-- avaliados + gate/código do veto (null = passou). Escrita autônoma (fora da tx
-- serializada) — a auditoria do veto SOBREVIVE ao rollback. PII fora: só
-- gate/verdict/code/detail — o CORPO da mensagem NUNCA entra aqui.
-- ============================================================================
create table if not exists before_send_traces (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  job_id uuid not null references job_queue(id) on delete cascade, -- RUN = job_queue.id
  contact_id uuid references contacts(id) on delete cascade,
  channel_session_id uuid not null references channel_sessions(id) on delete cascade,
  -- GateTraceEntry[]: [{ gate, verdict, code?, detail? }, ...] — sem PII.
  trace jsonb not null,
  vetoed_gate text,
  vetoed_code text,
  created_at timestamptz not null default now()
);
create index if not exists idx_before_send_traces_run
  on before_send_traces (organization_id, job_id, created_at);

-- ============================================================================
-- 0023 — vereditos dos judges em produção, batch offline (NUNCA inline por
-- mensagem). Idempotente/resumível: unique (dataset, trace_id, dimension) +
-- on conflict do nothing. PII fora do DB: só metadata/proveniência anonimizada.
-- ============================================================================
create table if not exists flywheel_judge_verdicts (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  dataset text not null,               -- namespace da proveniência (replay)
  trace_id text not null,
  dimension text not null,
  verdict text not null check (verdict in ('yes', 'no', 'unknown')),
  option_order text not null,          -- auditoria da mitigação de position bias
  judge_family text not null,
  model text not null,
  -- ORIGEM do trace: proveniência do dataset (replay) ou playbook_version (live).
  provenance jsonb not null default '{}',
  run_id uuid not null,                -- agrupa uma RODADA de batch
  judged_at timestamptz not null default now()
);
create unique index if not exists uq_flywheel_judge_verdicts_key
  on flywheel_judge_verdicts (dataset, trace_id, dimension);
create index if not exists idx_flywheel_judge_verdicts_run
  on flywheel_judge_verdicts (organization_id, run_id);
create index if not exists idx_flywheel_judge_verdicts_dataset
  on flywheel_judge_verdicts (dataset, dimension);

-- ============================================================================
-- 0024 — CANDIDATOS de melhoria propostos pelo distiller isolado. NUNCA aplica:
-- aplicar é o merge sob gate humano. Este é o ÚNICO store de escrita do distiller
-- (anti "curator-takeover"). Cada proposta REFERENCIA a evidência que a motivou.
-- ============================================================================
create table if not exists flywheel_distiller_proposals (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  run_id uuid not null,
  dataset text not null,
  type text not null check (type in ('playbook_bullet', 'golden_case', 'reentry_trigger')),
  target text not null,                -- camada de playbook / arquivo golden / família de gatilho
  content text not null check (length(content) > 0), -- texto proposto, pt-br, sem PII
  evidence jsonb not null,             -- trace_ids + run_ids + taxa/amostra
  proposed_at timestamptz not null default now()
);
create index if not exists idx_flywheel_distiller_proposals_run
  on flywheel_distiller_proposals (organization_id, run_id);
create index if not exists idx_flywheel_distiller_proposals_dataset
  on flywheel_distiller_proposals (dataset, type);

-- ============================================================================
-- 0025 — MANUTENÇÃO do judge: rotaciona casos frescos julgados em produção para
-- um POOL de alinhamento (candidatos a novo lote de labels humanos no drift).
-- A unique é o DEDUP da rotação. (A extensão de kind 'judge_unaligned' já está
-- embutida no CHECK de agent_inbox_items acima.)
-- ============================================================================
create table if not exists judge_alignment_pool (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  dataset text not null,
  trace_id text not null,
  dimension text not null,
  added_at timestamptz not null default now()
);
create unique index if not exists uq_judge_alignment_pool_key
  on judge_alignment_pool (dataset, trace_id, dimension);
create index if not exists idx_judge_alignment_pool_dim
  on judge_alignment_pool (organization_id, dimension);

-- ============================================================================
-- 0026 — knobs de re-entrada (timing de follow-up + segmentação) versionados +
-- ponteiro. O 1º alvo concreto do flywheel: timing não é constante nem env —
-- é config versionada por org, otimizável e rollbackável pelo ponteiro.
-- ============================================================================
create table if not exists reentry_knob_versions (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  -- { follow_up_window_hours: number>0, enabled_segments: string[] } — shape
  -- revalidado no insert.
  knobs jsonb not null,
  created_at timestamptz not null default now()
);

drop trigger if exists trg_reentry_knob_versions_immutable on reentry_knob_versions;
create trigger trg_reentry_knob_versions_immutable
  before update on reentry_knob_versions
  for each row execute function fn_agent_versions_immutable();

create table if not exists reentry_knob_pointers (
  organization_id uuid primary key references organizations(id) on delete cascade,
  version_id uuid not null references reentry_knob_versions(id),
  updated_at timestamptz not null default now()
);

-- ============================================================================
-- RLS — padrão do repo: tenant_isolation_<tabela>_all via fn_user_org_ids() +
-- revoke de anon. Nas tabelas com organization_id nullable (agent_inbox_items,
-- playbook_versions/pointers, skill_versions/pointers, metrics) a MESMA policy
-- serve: `null in (...)` nunca é true ⇒ linhas de plataforma são visíveis só ao
-- service role (que bypassa RLS).
-- ============================================================================
do $$
declare
  t text;
begin
  foreach t in array array[
    'agent_inbox_items', 'job_queue', 'send_ledger',
    'playbook_versions', 'playbook_pointers',
    'channel_session_health', 'llm_calls',
    'lead_checkpoints', 'lead_state', 'lead_state_transitions',
    'metrics', 'channel_knobs', 'pacing_ledger', 'outbound_copies',
    'cron_jobs',
    'reentry_template_versions', 'reentry_template_pointers',
    'lead_notes', 'skill_versions', 'skill_pointers',
    'promise_table_versions', 'promise_table_pointers',
    'disclosure_template_versions', 'disclosure_template_pointers',
    'before_send_traces',
    'flywheel_judge_verdicts', 'flywheel_distiller_proposals',
    'judge_alignment_pool',
    'reentry_knob_versions', 'reentry_knob_pointers'
  ]
  loop
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists tenant_isolation_%s_all on public.%I', t, t);
    execute format(
      'create policy tenant_isolation_%s_all on public.%I for all
         using (organization_id in (select * from public.fn_user_org_ids()))
         with check (organization_id in (select * from public.fn_user_org_ids()))',
      t, t
    );
    execute format('revoke all on public.%I from anon', t);
  end loop;
end
$$;

-- watchdog_cursors não tem organization_id (infra de plataforma): RLS habilitada
-- SEM policy ⇒ só o service role acessa.
alter table watchdog_cursors enable row level security;
revoke all on watchdog_cursors from anon;


-- APÊNDICE 0051_agent_version_immutability (fusão Fase 2B) — espelho exato da migration.

-- 0051_agent_version_immutability — Fase 2B da fusão Vendaval.
--
-- ai_agent_versions passa a ser a fonte de config que o agent-engine LÊ POR
-- PONTEIRO no início de cada turno (published_version_id). Uma versão publicada
-- precisa ser imutável NO BANCO (não só por convenção de app): editar = criar
-- versão draft nova; rollback = revert (clona + publica). Mesmo princípio do
-- fn_agent_versions_immutable do harness (0050), adaptado ao lifecycle desta
-- tabela — o UPDATE de CONTEÚDO é vetado fora de status='draft'; as transições
-- de lifecycle (draft→published→superseded→archived + timestamps) continuam
-- livres (é o que o RPC fn_publish_ai_agent_version faz).
-- Idempotente; sem BEGIN/COMMIT; psql puro.

create or replace function fn_ai_agent_version_content_immutable() returns trigger
language plpgsql as $fn$
begin
  -- Conteúdo congelado fora de draft. Campos de lifecycle ficam de fora do
  -- veto de propósito: status/published_at/superseded_at mudam no publish.
  if old.status <> 'draft' and (
       new.system_prompt          is distinct from old.system_prompt
    or new.provider               is distinct from old.provider
    or new.model                  is distinct from old.model
    or new.credential_id          is distinct from old.credential_id
    or new.tool_ids               is distinct from old.tool_ids
    or new.trigger_config         is distinct from old.trigger_config
    or new.channel_session_id     is distinct from old.channel_session_id
    or new.max_steps              is distinct from old.max_steps
    or new.token_budget           is distinct from old.token_budget
    or new.cost_budget_cents      is distinct from old.cost_budget_cents
    or new.history_message_window is distinct from old.history_message_window
    or new.history_token_window   is distinct from old.history_token_window
    or new.handoff_keywords       is distinct from old.handoff_keywords
    or new.handoff_tool_enabled   is distinct from old.handoff_tool_enabled
    or new.version_number         is distinct from old.version_number
    or new.agent_id               is distinct from old.agent_id
    or new.organization_id        is distinct from old.organization_id
  ) then
    raise exception 'ai_agent_versions % é imutável (status=%): mudança de conteúdo = versão draft nova; rollback = revert (clona + publica)',
      old.id, old.status;
  end if;
  return new;
end;
$fn$;

drop trigger if exists trg_ai_agent_versions_content_immutable on public.ai_agent_versions;
create trigger trg_ai_agent_versions_content_immutable
  before update on public.ai_agent_versions
  for each row execute function fn_ai_agent_version_content_immutable();


-- APÊNDICE 0052_republish_fn_uppercase_fix — re-assenta a fn de publish correta (anti-drift).

-- 0052_republish_fn_uppercase_fix — forward-fix de DRIFT de função.
--
-- Sintoma (Fase 2B da fusão): publish na tela falhava com channel_session_offline
-- mesmo com a sessão WORKING. Diagnóstico no banco hospedado: a função
-- fn_publish_ai_agent_version deployada continha `v_session.status <> 'working'`
-- (minúsculo) — a versão PRÉ-0026 — apesar de 20260706200000_0026 constar como
-- aplicada em schema_migrations. Ou seja: algo re-aplicou a definição antiga por
-- FORA do fluxo de migrations depois da 0026 (drift).
-- Conserto: re-assentar a definição correta da 0026 como migration NOVA (forward-
-- fix; migração aplicada nunca é editada). Idempotente por natureza (or replace).

create or replace function public.fn_publish_ai_agent_version(
  p_org_id uuid,
  p_agent_id uuid,
  p_version_id uuid
)
returns table (
  agent_id uuid,
  version_id uuid,
  previous_version_id uuid,
  published_at timestamptz
)
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_agent record;
  v_version record;
  v_credential record;
  v_session record;
  v_model_count integer;
  v_previous_version_id uuid;
  v_published_at timestamptz := now();
begin
  select a.id, a.organization_id, a.published_version_id, a.archived_at
    into v_agent
  from public.ai_agents a
  where a.id = p_agent_id
  for update;

  if not found then
    raise exception 'agent_not_found' using errcode = 'P0001';
  end if;
  if v_agent.organization_id <> p_org_id then
    raise exception 'agent_not_found' using errcode = 'P0001';
  end if;
  if v_agent.archived_at is not null then
    raise exception 'agent_archived' using errcode = 'P0001';
  end if;

  select v.id, v.organization_id, v.agent_id, v.status, v.provider, v.model,
         v.credential_id, v.channel_session_id
    into v_version
  from public.ai_agent_versions v
  where v.id = p_version_id
  for update;

  if not found then
    raise exception 'version_not_found' using errcode = 'P0001';
  end if;
  if v_version.agent_id <> p_agent_id or v_version.organization_id <> p_org_id then
    raise exception 'version_not_found' using errcode = 'P0001';
  end if;
  if v_version.status not in ('draft', 'superseded') then
    raise exception 'version_invalid_state' using errcode = 'P0001';
  end if;

  if v_version.credential_id is null then
    raise exception 'credential_missing' using errcode = 'P0001';
  end if;

  select c.id, c.organization_id, c.provider, c.is_active, c.validated_at
    into v_credential
  from public.ai_provider_credentials c
  where c.id = v_version.credential_id;

  if not found or v_credential.organization_id <> p_org_id then
    raise exception 'credential_not_found' using errcode = 'P0001';
  end if;
  if not v_credential.is_active then
    raise exception 'credential_inactive' using errcode = 'P0001';
  end if;
  if v_credential.validated_at is null then
    raise exception 'credential_not_validated' using errcode = 'P0001';
  end if;
  if v_credential.provider <> v_version.provider then
    raise exception 'credential_provider_mismatch' using errcode = 'P0001';
  end if;

  select s.id, s.organization_id, s.status
    into v_session
  from public.channel_sessions s
  where s.id = v_version.channel_session_id;

  if not found or v_session.organization_id <> p_org_id then
    raise exception 'channel_session_not_found' using errcode = 'P0001';
  end if;
  if v_session.status <> 'WORKING' then
    raise exception 'channel_session_offline' using errcode = 'P0001';
  end if;

  select count(*)
    into v_model_count
  from public.ai_models m
  where m.provider = v_version.provider
    and m.model_id = v_version.model
    and m.deprecated_at is null;

  if v_model_count = 0 then
    raise exception 'model_not_found' using errcode = 'P0001';
  end if;

  v_previous_version_id := v_agent.published_version_id;

  if v_previous_version_id is not null and v_previous_version_id <> p_version_id then
    update public.ai_agent_versions
       set status = 'superseded', superseded_at = v_published_at
     where id = v_previous_version_id;
  end if;

  update public.ai_agent_versions
     set status = 'published',
         published_at = v_published_at,
         superseded_at = null
   where id = p_version_id;

  update public.ai_agents
     set published_version_id = p_version_id,
         updated_at = v_published_at
   where id = p_agent_id;

  return query
    select p_agent_id, p_version_id, v_previous_version_id, v_published_at;
end;
$$;

comment on function public.fn_publish_ai_agent_version(uuid, uuid, uuid) is
  'EPIC-13 S-13.06 (fixed in 0026): compares channel_sessions.status against WORKING (uppercase), matching channel_sessions_status_check. 0024/0025 compared against lowercase working and always raised channel_session_offline.';

-- ============================================================================
-- 0053 — Operação Visível F3: rastro de aplicação de proposta do flywheel
-- (applied_at/applied_version_id/applied_by; null = pendente). Idempotente.
-- ============================================================================
alter table flywheel_distiller_proposals
  add column if not exists applied_at timestamptz,
  add column if not exists applied_version_id uuid references ai_agent_versions(id) on delete set null,
  add column if not exists applied_by uuid;

-- ---- followup flows (migration 0054) ----

create table if not exists followup_flow_versions (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  graph jsonb not null,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now()
);

create table if not exists followup_flow_pointers (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  name text not null,
  status text not null default 'draft' check (status in ('draft','active','disabled')),
  active_version_id uuid references followup_flow_versions(id),
  draft_graph jsonb,
  handoff_policy text not null default 'pause' check (handoff_policy in ('pause','cancel','allow')),
  trigger_config jsonb not null default '{"kind":"manual"}',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, name)
);

create table if not exists followup_enrollments (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  pointer_id uuid not null references followup_flow_pointers(id) on delete cascade,
  version_id uuid not null references followup_flow_versions(id),
  contact_id uuid not null references contacts(id) on delete cascade,
  conversation_id uuid references conversations(id) on delete set null,
  current_node_id text not null,
  status text not null default 'active'
    check (status in ('active','waiting_reply','paused_handoff','completed','cancelled','dead')),
  next_eval_at timestamptz,
  claimed_until timestamptz,
  attempts smallint not null default 0,
  max_attempts smallint not null default 5,
  last_error text,
  steps_taken smallint not null default 0,
  outcome text check (outcome in ('converted','replied','exhausted','opted_out','handoff')),
  cancel_reason text,
  started_at timestamptz not null default now(),
  completed_at timestamptz,
  updated_at timestamptz not null default now(),
  -- estados com relógio TÊM next_eval_at; pausados/terminais NÃO — coerência no schema
  check (
    (status in ('active','waiting_reply') and next_eval_at is not null)
    or (status in ('paused_handoff','completed','cancelled','dead'))
  )
);

create index if not exists idx_followup_enrollments_due
  on followup_enrollments (next_eval_at)
  where status in ('active','waiting_reply');

create unique index if not exists idx_followup_enrollments_one_live
  on followup_enrollments (pointer_id, contact_id)
  where status in ('active','waiting_reply','paused_handoff');

create index if not exists idx_followup_enrollments_contact
  on followup_enrollments (organization_id, contact_id);

create table if not exists followup_enrollment_events (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  enrollment_id uuid not null references followup_enrollments(id) on delete cascade,
  node_id text,
  event_type text not null,
  payload jsonb not null default '{}',
  idempotency_key text,
  created_at timestamptz not null default now()
);

create unique index if not exists idx_followup_events_idem
  on followup_enrollment_events (enrollment_id, idempotency_key)
  where idempotency_key is not null;

-- RLS (padrão fn_user_org_ids)
alter table followup_flow_versions enable row level security;
alter table followup_flow_pointers enable row level security;
alter table followup_enrollments enable row level security;
alter table followup_enrollment_events enable row level security;

do $$ begin
  create policy tenant_isolation_followup_flow_versions_all on followup_flow_versions
    for all using (organization_id in (select fn_user_org_ids()))
    with check (organization_id in (select fn_user_org_ids()));
exception when duplicate_object then null; end $$;
do $$ begin
  create policy tenant_isolation_followup_flow_pointers_all on followup_flow_pointers
    for all using (organization_id in (select fn_user_org_ids()))
    with check (organization_id in (select fn_user_org_ids()));
exception when duplicate_object then null; end $$;
do $$ begin
  create policy tenant_isolation_followup_enrollments_all on followup_enrollments
    for all using (organization_id in (select fn_user_org_ids()))
    with check (organization_id in (select fn_user_org_ids()));
exception when duplicate_object then null; end $$;
do $$ begin
  create policy tenant_isolation_followup_enrollment_events_all on followup_enrollment_events
    for all using (organization_id in (select fn_user_org_ids()))
    with check (organization_id in (select fn_user_org_ids()));
exception when duplicate_object then null; end $$;

-- Claim atômico do worker (SKIP LOCKED) — service role only
create or replace function fn_claim_due_followup_enrollments(p_limit int, p_lease_seconds int)
returns setof followup_enrollments
language sql
security definer
set search_path = public
as $$
  update followup_enrollments e
  set claimed_until = now() + make_interval(secs => p_lease_seconds),
      updated_at = now()
  where e.id in (
    select id from followup_enrollments
    where status in ('active','waiting_reply')
      and next_eval_at <= now()
      and (claimed_until is null or claimed_until < now())
    order by next_eval_at
    limit p_limit
    for update skip locked
  )
  returning e.*;
$$;
revoke all on function fn_claim_due_followup_enrollments(int, int) from public, anon, authenticated;

-- ---- followup version lineage + atomic publish (migration 0056) ----

alter table followup_flow_versions
  add column if not exists pointer_id uuid references followup_flow_pointers(id) on delete cascade;

update followup_flow_versions v
set pointer_id = p.id
from followup_flow_pointers p
where p.active_version_id = v.id
  and v.pointer_id is null;

create index if not exists idx_followup_versions_pointer
  on followup_flow_versions (pointer_id);

create or replace function fn_publish_followup_flow_version(
  p_org uuid,
  p_pointer uuid,
  p_graph jsonb,
  p_created_by uuid
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_pointer record;
  v_version_id uuid;
begin
  select p.id, p.organization_id
    into v_pointer
  from followup_flow_pointers p
  where p.id = p_pointer
  for update;

  if not found or v_pointer.organization_id <> p_org then
    raise exception 'pointer_not_found' using errcode = 'P0001';
  end if;

  insert into followup_flow_versions (organization_id, pointer_id, graph, created_by)
  values (p_org, p_pointer, p_graph, p_created_by)
  returning id into v_version_id;

  update followup_flow_pointers
     set active_version_id = v_version_id,
         status = 'active',
         updated_at = now()
   where id = p_pointer;

  return v_version_id;
end;
$$;
revoke all on function fn_publish_followup_flow_version(uuid, uuid, jsonb, uuid) from public, anon, authenticated;

-- ---- agent_inbox_items: kind 'followup_dead' (migration 0057) ----

-- A constraint NÃO é reconstruída aqui: o vocabulário desta migration já está
-- contido no bloco único do fim deste apêndice. Reconstruí-la com a lista da
-- época quebrava o update.sh de quem já tem linha com kind mais novo (era o
-- caso deste bloco: 'snooze_expired' e os 4 seguintes ainda não existiam).

-- ---- agent editor: seletor de fluxo de follow-up (migration 0061) ----

alter table ai_agent_versions
  add column if not exists followup jsonb not null default '{"enabled": false, "flow_pointer_ids": []}'::jsonb;

create or replace function fn_ai_agent_version_content_immutable() returns trigger
language plpgsql as $fn$
begin
  if old.status <> 'draft' and (
       new.system_prompt          is distinct from old.system_prompt
    or new.provider               is distinct from old.provider
    or new.model                  is distinct from old.model
    or new.credential_id          is distinct from old.credential_id
    or new.tool_ids               is distinct from old.tool_ids
    or new.trigger_config         is distinct from old.trigger_config
    or new.channel_session_id     is distinct from old.channel_session_id
    or new.max_steps              is distinct from old.max_steps
    or new.token_budget           is distinct from old.token_budget
    or new.cost_budget_cents      is distinct from old.cost_budget_cents
    or new.history_message_window is distinct from old.history_message_window
    or new.history_token_window   is distinct from old.history_token_window
    or new.handoff_keywords       is distinct from old.handoff_keywords
    or new.handoff_tool_enabled   is distinct from old.handoff_tool_enabled
    or new.followup               is distinct from old.followup
    or new.version_number         is distinct from old.version_number
    or new.agent_id               is distinct from old.agent_id
    or new.organization_id        is distinct from old.organization_id
  ) then
    raise exception 'ai_agent_versions % é imutável (status=%): mudança de conteúdo = versão draft nova; rollback = revert (clona + publica)',
      old.id, old.status;
  end if;
  return new;
end;
$fn$;

drop trigger if exists trg_ai_agent_versions_content_immutable on public.ai_agent_versions;
create trigger trg_ai_agent_versions_content_immutable
  before update on public.ai_agent_versions
  for each row execute function fn_ai_agent_version_content_immutable();

-- ---- followup enrollment: 1 vivo por lead ORG-WIDE + agent_id (migration 0064) ----
-- Dedup ANTES de trocar o índice (self-host-safe: o update.sh re-aplica sem
-- ON_ERROR_STOP, então o dado sujo tem que ser curado antes da constraint).
with ranked as (
  select id,
         row_number() over (
           partition by organization_id, contact_id
           order by started_at desc, id desc
         ) as rn
  from followup_enrollments
  where status in ('active', 'waiting_reply', 'paused_handoff')
)
update followup_enrollments e
set status = 'cancelled',
    cancel_reason = 'exclusivity_backfill',
    next_eval_at = null,
    updated_at = now()
from ranked
where e.id = ranked.id
  and ranked.rn > 1;

drop index if exists idx_followup_enrollments_one_live;
create unique index if not exists idx_followup_enrollments_one_live
  on followup_enrollments (organization_id, contact_id)
  where status in ('active', 'waiting_reply', 'paused_handoff');

alter table followup_enrollments
  add column if not exists agent_id uuid references ai_agents(id) on delete set null;
create index if not exists idx_followup_enrollments_agent
  on followup_enrollments (agent_id);
-- ---- bucket whatsapp-media (migration 0055) ----
insert into storage.buckets (id, name, public, file_size_limit)
values ('whatsapp-media', 'whatsapp-media', false, 52428800)
on conflict (id) do update set file_size_limit = excluded.file_size_limit;

-- ---- media multimodal: derivado + flags (migration 0058) ----
alter table messages
  add column if not exists media_derived_text text,
  add column if not exists media_derived_status text;
alter table ai_agent_versions
  add column if not exists multimodal_input boolean not null default true,
  add column if not exists video_frames_enabled boolean not null default false;

-- ---- split de mensagens por-agente (migration 0059) ----
alter table ai_agent_versions
  add column if not exists split_messages boolean not null default false,
  add column if not exists split_max_chars integer not null default 600;

-- ---- templates de script do vendedor (migration 0060) ----
create table if not exists message_templates (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  owner_user_id uuid references auth.users(id) on delete cascade,
  title text not null,
  body text not null,
  shortcut text,
  created_by_user_id uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists idx_message_templates_org on message_templates (organization_id);

alter table message_templates enable row level security;

drop policy if exists "message_templates_select" on message_templates;
create policy "message_templates_select" on message_templates
  for select using (
    (
      organization_id in (select fn_user_org_ids())
      and (owner_user_id is null or owner_user_id = auth.uid())
    )
    or fn_is_platform_admin()
  );

drop policy if exists "message_templates_write" on message_templates;
create policy "message_templates_write" on message_templates
  for all using (
    organization_id in (select fn_user_org_ids())
    and (
      (owner_user_id = auth.uid() and fn_role_at_least(organization_id, 'agent'))
      or (owner_user_id is null and fn_role_at_least(organization_id, 'manager'))
    )
  )
  with check (
    organization_id in (select fn_user_org_ids())
    and (
      (owner_user_id = auth.uid() and fn_role_at_least(organization_id, 'agent'))
      or (owner_user_id is null and fn_role_at_least(organization_id, 'manager'))
    )
  );

-- ---- snooze por conversa (migration 0062) ----
alter table conversations
  add column if not exists snooze_until timestamptz,
  add column if not exists snoozed_by_user_id uuid references auth.users(id) on delete set null,
  add column if not exists snoozed_at timestamptz;

create index if not exists idx_conversations_snooze_until
  on conversations (snooze_until) where snooze_until is not null;

-- (constraint agent_inbox_items_kind_check: definida uma vez só, no fim deste
--  apêndice — ver "vocabulário completo". 'snooze_expired' está lá.)

-- ---- notas internas de conversa (migration 0063) ----
create table if not exists conversation_notes (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  conversation_id uuid not null references conversations(id) on delete cascade,
  body text not null,
  created_by_user_id uuid references auth.users(id) on delete set null,
  created_by_name text,
  created_at timestamptz not null default now()
);
create index if not exists idx_conversation_notes_conversation
  on conversation_notes (conversation_id, created_at);

alter table conversation_notes enable row level security;

drop policy if exists "conversation_notes_select" on conversation_notes;
create policy "conversation_notes_select" on conversation_notes
  for select using (
    organization_id in (select fn_user_org_ids()) or fn_is_platform_admin()
  );

drop policy if exists "conversation_notes_write" on conversation_notes;
create policy "conversation_notes_write" on conversation_notes
  for all using (
    organization_id in (select fn_user_org_ids()) and fn_role_at_least(organization_id, 'agent')
  )
  with check (
    organization_id in (select fn_user_org_ids()) and fn_role_at_least(organization_id, 'agent')
  );

-- ---- human cases (migration 0066) ----
create table if not exists agent_cases (
  id uuid primary key default uuid_generate_v4(),
  organization_id uuid not null references organizations(id) on delete cascade,
  conversation_id uuid not null references conversations(id) on delete cascade,
  lead_id uuid references crm_leads(id) on delete set null,
  agent_id uuid references ai_agents(id) on delete set null,
  status text not null default 'awaiting_human'
    check (status in ('awaiting_human','awaiting_lead','resolved','escalated','cancelled')),
  title text not null,
  summary text not null,
  blocker text not null,
  context_snapshot jsonb not null default '{}'::jsonb,
  source text not null default 'agent' check (source in ('agent','guardrail_autofallback')),
  followup_attempts smallint not null default 0,
  opened_at timestamptz not null default now(),
  closed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists agent_cases_open_idx
  on agent_cases (organization_id, status) where status in ('awaiting_human','awaiting_lead');
create index if not exists agent_cases_lead_idx on agent_cases (organization_id, lead_id);
create index if not exists agent_cases_conv_idx on agent_cases (organization_id, conversation_id);

create table if not exists agent_case_events (
  id uuid primary key default uuid_generate_v4(),
  organization_id uuid not null references organizations(id) on delete cascade,
  case_id uuid not null references agent_cases(id) on delete cascade,
  kind text not null check (kind in
    ('opened','human_replied','lead_asked','lead_provided','lead_unresponsive','resolved','escalated','cancelled')),
  actor_kind text not null check (actor_kind in ('agent','human','system','lead')),
  actor_user_id uuid references auth.users(id) on delete set null,
  human_action text check (human_action in ('resolved','need_lead_info','escalate')),
  body text,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists agent_case_events_case_idx on agent_case_events (case_id, created_at);

alter table ai_agent_versions add column if not exists cases_enabled boolean not null default false;

alter table agent_cases enable row level security;
alter table agent_case_events enable row level security;
drop policy if exists tenant_isolation_agent_cases_all on agent_cases;
create policy tenant_isolation_agent_cases_all on agent_cases
  for all using (organization_id in (select fn_user_org_ids())) with check (organization_id in (select fn_user_org_ids()));
drop policy if exists tenant_isolation_agent_case_events_select on agent_case_events;
create policy tenant_isolation_agent_case_events_select on agent_case_events
  for select using (organization_id in (select fn_user_org_ids()));
drop policy if exists tenant_isolation_agent_case_events_insert on agent_case_events;
create policy tenant_isolation_agent_case_events_insert on agent_case_events
  for insert with check (organization_id in (select fn_user_org_ids()));

-- estender CHECKs de job_queue (kind + coerência kind⇔contato) p/ case_reply_turn
-- nomes reais conferidos no banco linkado: job_queue_kind_check (named) e
-- job_queue_check (anônimo, gerado pelo Postgres) para o CHECK de coerência.
alter table job_queue drop constraint if exists job_queue_kind_check;
alter table job_queue add constraint job_queue_kind_check
  -- 'operator_turn' (migration 0111, spec 16 §3.2) entra NESTE bloco, não num
  -- novo no fim: reconstruir a mesma constraint em N blocos quebra o update.sh
  -- de todo clone que já tenha uma linha de vocabulário posterior — os blocos
  -- antigos rodam antes e falham em cadeia. Vigiado por
  -- tests/unit/baseline-constraint-reconstruida.test.ts.
  check (kind in ('inbound_turn','followup_turn','watchdog','flywheel','case_reply_turn','operator_turn'));
alter table job_queue drop constraint if exists job_queue_turn_needs_contact;
do $$
declare c text;
begin
  select conname into c from pg_constraint
   where conrelid = 'job_queue'::regclass and contype='c'
     and pg_get_constraintdef(oid) ilike '%contact_id is not null%';
  if c is not null then execute format('alter table job_queue drop constraint %I', c); end if;
end $$;
alter table job_queue add constraint job_queue_turn_needs_contact
  check ((kind in ('inbound_turn','followup_turn','case_reply_turn','operator_turn')) = (contact_id is not null));

alter table cron_jobs drop constraint if exists cron_jobs_job_kind_check;
alter table cron_jobs add constraint cron_jobs_job_kind_check
  check (job_kind in ('inbound_turn','followup_turn','watchdog','flywheel','case_reply_turn'));

-- ---- agent_inbox_items: reconcilia kind check followup_dead+snooze_expired (migration 0065) ----

-- (constraint agent_inbox_items_kind_check: definida uma vez só, no fim deste
--  apêndice — ver "vocabulário completo". Os dois valores desta migration
--  estão lá.)
-- ---- memória geral da org: org_memory_versions/pointers/entries (migration 0067) ----
-- 0067: Memória Geral da Org (Fase 1 do épico harness — spec 2026-07-23).
-- Doc-mãe versionado (padrão versões-imutáveis+ponteiro do playbook 0004/0050)
-- + entradas de aprendizado individuais (manual | flywheel com aprovação humana).

create table if not exists org_memory_versions (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  version_number int not null,
  content text not null,
  created_by uuid,
  created_at timestamptz not null default now(),
  unique (organization_id, version_number)
);

drop trigger if exists trg_org_memory_versions_immutable on org_memory_versions;
create trigger trg_org_memory_versions_immutable
  before update on org_memory_versions
  for each row execute function fn_agent_versions_immutable();

create table if not exists org_memory_pointers (
  organization_id uuid not null unique references organizations(id) on delete cascade,
  version_id uuid not null references org_memory_versions(id),
  updated_at timestamptz not null default now()
);

create table if not exists org_memory_entries (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  title text not null check (length(title) > 0),
  body text not null check (length(body) > 0),
  source text not null check (source in ('manual', 'flywheel')),
  status text not null default 'active' check (status in ('proposed', 'active', 'archived')),
  proposal_id uuid references flywheel_distiller_proposals(id) on delete set null,
  created_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_org_memory_entries_org_status
  on org_memory_entries (organization_id, status, created_at);

-- Flywheel: novo destino de proposta (entry de memória da org).
alter table flywheel_distiller_proposals drop constraint if exists flywheel_distiller_proposals_type_check;
alter table flywheel_distiller_proposals add constraint flywheel_distiller_proposals_type_check
  check (type in ('playbook_bullet', 'golden_case', 'reentry_trigger', 'org_memory_entry'));

-- RLS (mesmo shape do loop tenant_isolation_* do baseline).
do $$
declare t text;
begin
  foreach t in array array['org_memory_versions', 'org_memory_pointers', 'org_memory_entries'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists tenant_isolation_%s_all on public.%I', t, t);
    execute format(
      'create policy tenant_isolation_%s_all on public.%I for all
         using (organization_id in (select * from public.fn_user_org_ids()))
         with check (organization_id in (select * from public.fn_user_org_ids()))',
      t, t
    );
    execute format('revoke all on public.%I from anon', t);
  end loop;
end $$;

-- ---- skills instaláveis: manifest + skill_activations + catálogo (migration 0068) ----
-- 0068: Skills instaláveis + marketplace (Fase 2 do épico harness — spec 2026-07-23).
-- Manifest de arquivos na versão de skill + telemetria de ativação + bucket de
-- assets + leitura do catálogo de plataforma por clientes user-scoped.

alter table skill_versions add column if not exists manifest jsonb not null default '[]'::jsonb;
alter table skill_versions add column if not exists forked_from_version_id uuid references skill_versions(id) on delete set null;

create table if not exists skill_activations (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  skill_name text not null,
  skill_version_id uuid references skill_versions(id) on delete set null,
  trigger text not null check (trigger in ('hard', 'probe')),
  job_id uuid,
  created_at timestamptz not null default now()
);
create index if not exists idx_skill_activations_org_created
  on skill_activations (organization_id, created_at);
create index if not exists idx_skill_activations_skill
  on skill_activations (organization_id, skill_name, created_at);

-- RLS das tabelas org-scoped novas (skill_activations). skill_versions/pointers já
-- estão no loop tenant_isolation do baseline; a leitura de catálogo é policy extra abaixo.
do $$
declare t text;
begin
  foreach t in array array['skill_activations'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists tenant_isolation_%s_all on public.%I', t, t);
    execute format(
      'create policy tenant_isolation_%s_all on public.%I for all
         using (organization_id in (select * from public.fn_user_org_ids()))
         with check (organization_id in (select * from public.fn_user_org_ids()))',
      t, t
    );
    execute format('revoke all on public.%I from anon', t);
  end loop;
end $$;

-- Catálogo do marketplace: qualquer usuário autenticado LÊ as skills de plataforma
-- (organization_id null). Só SELECT; escrita de plataforma continua service-role.
drop policy if exists catalog_read_skill_versions on skill_versions;
create policy catalog_read_skill_versions on skill_versions for select
  to authenticated using (organization_id is null);
drop policy if exists catalog_read_skill_pointers on skill_pointers;
create policy catalog_read_skill_pointers on skill_pointers for select
  to authenticated using (organization_id is null);

-- ---- seed de skills de plataforma: catálogo inicial do marketplace (migration 0069) ----
-- 0069: seed de skills de plataforma (organization_id null) — catálogo inicial do
-- marketplace de skills (Fase 2 do épico harness). Duas skills de fábrica, qualidade
-- sobre quantidade: `objecao-preco` (vendas/genérico) e `agendamento` (clínicas/
-- serviços). Visíveis em toda org via a policy catalog_read_* acima.
--
-- Idempotente: cada bloco só insere versão+ponteiro se o ponteiro de plataforma
-- ainda não existir pra aquele nome — evita versão órfã (skill_versions é imutável,
-- sem UPDATE possível) e respeita o unique index uniq_skill_pointers_platform em
-- re-run.

do $seed$
declare
  v_id uuid;
begin
  if not exists (
    select 1 from skill_pointers where organization_id is null and name = 'objecao-preco'
  ) then
    insert into skill_versions (organization_id, name, description, body, matcher)
    values (
      null,
      'objecao-preco',
      'Playbook pra contornar objeção de preço no WhatsApp — diagnostica o motivo real por trás do "caro" antes de reagir, sem ceder desconto não autorizado.',
      $body$# Playbook: contornar objeção de preço

## Quando usar
O lead reagiu ao preço/valor com resistência — direta ("tá caro") ou indireta (pediu
desconto, comparou com concorrente, sumiu depois de saber o valor). Objetivo: entender
a objeção real por trás do "caro" antes de reagir, e nunca ceder desconto que a
organização não autorizou.

## Diagnóstico primeiro — "caro" quase nunca é sobre o número
Antes de responder, identifique QUAL objeção está por trás:

1. **Orçamento real insuficiente** — "não tenho esse valor agora", "tá fora do meu orçamento"
2. **Não enxergou o valor ainda** — "por que custa isso?", silêncio após o preço, comparação vaga
3. **Comparação com concorrente/opção mais barata** — "vi mais barato em [X]", "achei um mais em conta"
4. **Tática de negociação** — pede desconto de cara, sem ter perguntado nada sobre o produto antes
5. **Timing** — "vou pensar", "deixa eu ver com [sócio/cônjuge]" disfarçado de objeção de preço

Se não der pra diagnosticar pela mensagem, PERGUNTE antes de argumentar: "Só pra eu
te ajudar melhor — é o valor em si, ou você tava esperando algo diferente do que
ofereci?"

## If-then por diagnóstico

**SE orçamento real insuficiente:**
- Não insista no preço cheio. Ofereça: parcelamento, plano de entrada, versão
  reduzida — SÓ o que já estiver documentado como opção legítima na base de
  conhecimento do tenant.
- NUNCA invente parcelamento ou desconto que não está documentado — se não souber a
  política, faça handoff.
- Não deprecie o lead por não ter orçamento. Trate como informação, não como recusa.

**SE não enxergou valor ainda:**
- Não repita o preço. Reforce o resultado concreto que o cliente ganha (não a lista
  de features).
- Use um número ou prova social real se a base de conhecimento tiver ("cliente X
  reduziu Y em Z semanas").
- Pergunta de reengajamento: "Faz sentido pra você o que isso resolve, ou ficou
  alguma dúvida sobre o que está incluso?"

**SE comparação com concorrente:**
- Não ataque o concorrente. Pergunte o que ele viu de diferente ("o que tinha nessa
  outra opção?") — geralmente revela se é preço mesmo ou outro critério (prazo,
  suporte, garantia).
- Destaque o diferencial real do tenant (o que a base de conhecimento tiver de
  posicionamento), não genérico.

**SE tática de negociação (pediu desconto sem contexto):**
- Não ceda automaticamente. Pergunte o que faria sentido fechar hoje — muitas vezes
  revela o número real que o lead tem em mente.
- Desconto SÓ se a organização tiver uma política documentada na base de
  conhecimento (RAG) pra esse cenário. Sem isso, handoff — decisão de preço fora do
  script é gate humano.

**SE for timing disfarçado ("vou pensar"):**
- Não pressione. Pergunte objetivamente o que falta pra decidir ("o que te ajudaria
  a decidir com mais segurança agora?").
- Agende um follow-up explícito (data/hora), não deixe em aberto — lead que "vai
  pensar" sem follow-up marcado esfria.

## Regras duras
- Nunca prometa desconto, brinde ou condição especial que não esteja na base de
  conhecimento do tenant (RAG) ou explicitamente configurada no agente.
- Nunca minta sobre "promoção que acaba hoje" ou crie urgência falsa.
- Se o lead ficar hostil, ameaçar cancelar ou pedir falar com humano — handoff
  imediato, sem insistir mais uma vez.
- Se depois de 2 trocas de mensagem a objeção não resolver, ofereça handoff
  explicitamente: "Quer que eu chame alguém do time pra fechar os detalhes com
  você?"

## Exemplos de resposta (tom, não copiar literal)
- "Entendo — antes de eu te passar mais opção, me conta: é o valor em si ou esperava
  algo diferente do que te mostrei?"
- "Faz sentido. Sobre o valor, hoje temos [opção documentada]. Isso ajudaria a caber
  no seu momento?"
- "Show, deixa eu confirmar contigo: o que faria sentido fechar hoje pra você?"

## O que NÃO fazer
- Não despeje a lista de preços de novo sem contexto.
- Não ignore a objeção e mude de assunto.
- Não use frases de pressão tipo "só até hoje" sem essa condição existir de verdade.
$body$,
      '{"any_keywords": ["caro", "tá caro", "está caro", "muito caro", "desconto", "abaixar o preço", "mais barato", "achei mais barato", "fora do meu orçamento", "não cabe no orçamento", "valor alto", "preço alto"], "probe_keywords": ["quanto custa", "qual o valor", "quanto é", "parcelamento", "condições de pagamento", "forma de pagamento"]}'::jsonb
    )
    returning id into v_id;

    insert into skill_pointers (organization_id, name, version_id)
    values (null, 'objecao-preco', v_id);
  end if;
end
$seed$;

do $seed$
declare
  v_id uuid;
begin
  if not exists (
    select 1 from skill_pointers where organization_id is null and name = 'agendamento'
  ) then
    insert into skill_versions (organization_id, name, description, body, matcher)
    values (
      null,
      'agendamento',
      'Playbook pra marcar/remarcar horário (consulta, visita, sessão) — oferece opções concretas de agenda real, nunca inventa disponibilidade, confirma por escrito antes de fechar.',
      $body$# Playbook: marcar horário/agendamento

## Quando usar
O lead pede pra marcar um horário, consulta, visita, demonstração ou sessão —
qualquer compromisso com data/hora. Comum em clínicas, imobiliárias (visitas),
serviços e consultorias.

## Regra de ouro: nunca invente disponibilidade
Se o agente não tiver acesso confirmado à agenda real do tenant (integração/consulta
de disponibilidade), NÃO ofereça horário específico. Diga que vai confirmar e faça
handoff, ou pergunte a preferência do lead e sinalize que a confirmação virá em
seguida. Prometer um horário que depois não existe quebra confiança e gera
reagendamento forçado.

## Fluxo padrão (if-then)

**1. Identifique o serviço/motivo antes de oferecer horário**
- SE o lead só disse "quero agendar" sem contexto → pergunte o motivo/serviço
  primeiro. Agendar sem saber o quê gera erro de encaixe (ex.: consulta de 20min
  marcada num slot de 1h de procedimento).

**2. Ofereça opções fechadas, não uma pergunta aberta**
- SE tiver acesso à agenda real → ofereça 2-3 horários concretos ("tenho terça 14h
  ou quarta 10h, qual funciona?"). Pergunta aberta tipo "qual horário você prefere?"
  gera ida e volta desnecessária e trava a conversa.
- SE não tiver acesso à agenda → não invente. Diga algo como "vou confirmar a
  disponibilidade e te retorno em instantes" e sinalize handoff/task pra quem tem
  acesso.

**3. Colete os dados obrigatórios antes de confirmar**
- Nome completo do lead (ou confirme o que já está no CRM).
- Serviço/motivo específico.
- Unidade/local, se o tenant tiver mais de uma (clínica com filiais, imobiliária com
  múltiplos imóveis).
- Se for reagendamento, o horário anterior a ser substituído.

**4. Confirme por escrito antes de encerrar**
- SE o lead aceitar um horário → repita de volta por escrito: "Confirmado:
  [serviço] dia [data] às [hora], em [local]. Confirma pra mim?"
- Só considere o agendamento fechado depois do "sim"/confirmação explícita do lead —
  silêncio ou "ok" vago não é confirmação suficiente pra compromissos com custo de
  no-show alto (ex. consulta médica, visita a imóvel).

**5. Reagendamento e cancelamento**
- SE o lead pedir pra remarcar → trate como novo agendamento: pergunte novo horário
  disponível, e cancele/substitua o anterior explicitamente (não deixe os dois
  marcados).
- SE o lead pedir pra cancelar → confirme o cancelamento e pergunte se quer remarcar
  pra outra data, sem pressionar.

**6. Risco de no-show**
- Se o negócio tiver política de confirmação D-1 documentada na base de
  conhecimento, siga-a (ex.: mensagem de lembrete automática). Se não houver, não
  invente política — apenas confirme o agendamento normalmente.

## Regras duras
- Nunca confirme horário sem ter checado disponibilidade real (ou sem sinalizar que
  ainda vai confirmar).
- Nunca marque dois compromissos conflitantes pro mesmo lead sem avisar.
- Se o lead pedir um horário fora do funcionamento do negócio (ex. domingo,
  madrugada) e isso não estiver nas regras do tenant, não confirme — explique a
  janela real de atendimento.
- Dado sensível (endereço completo, documento) só é coletado se o fluxo do tenant
  realmente exigir — não peça informação a mais que o agendamento precisa.

## Exemplos de resposta (tom, não copiar literal)
- "Pra eu te encaixar certo: é pra qual serviço/motivo?"
- "Tenho quinta às 15h ou sexta às 9h — qual fica melhor pra você?"
- "Confirmado: consulta dia 28/07 às 15h, na unidade Centro. Pode confirmar pra
  mim?"

## O que NÃO fazer
- Não pergunte "qual horário você prefere?" sem oferecer opções concretas quando
  você tem a agenda.
- Não confirme agendamento sem resposta explícita do lead.
- Não invente disponibilidade que você não checou.
$body$,
      '{"any_keywords": ["agendar", "marcar horário", "marcar consulta", "marcar uma visita", "agenda", "que horas vocês", "horário disponível", "remarcar", "reagendar", "cancelar o horário", "desmarcar"], "probe_keywords": ["que horas", "qual dia", "tem vaga", "disponibilidade"]}'::jsonb
    )
    returning id into v_id;

    insert into skill_pointers (organization_id, name, version_id)
    values (null, 'agendamento', v_id);
  end if;
end
$seed$;


-- ---- ai_pricing backfill (migration 0113, renumerada de 0068) ----
-- O NNNN original colidia com `0068_skills_marketplace`. O arquivo foi renomeado
-- (o timestamp `20260725150000` NAO mudou, entao a version do Supabase e a mesma e
-- ninguem re-aplica). As strings `notes` abaixo continuam dizendo "backfill 0068"
-- DE PROPOSITO: sao dado ja gravado nos bancos existentes, e reescrever dado para
-- acompanhar renumeracao de arquivo criaria divergencia entre clone antigo e novo
-- sem ganho nenhum. O guard `not exists` casa por `model`, nunca por `notes`.
-- BUG: ai_pricing nascia VAZIA em toda instalação nova. Os seeds existem só na
-- migration 0010, mas a cadeia fresh não sobe (as 10 primeiras são stubs
-- `SELECT 1;`) e quem instala aplica este baseline, que semeia ai_models mas
-- não ai_pricing. Com a tabela vazia, computeCost() devolve 0 sem log e o teto
-- de ai_budgets nunca dispara. Derivado de ai_models: idempotente e
-- auto-curativo, cobre qualquer modelo futuro do catálogo.
insert into public.ai_pricing (model, prompt_cents_per_million_tokens, completion_cents_per_million_tokens, notes)
select
  m.model_id,
  m.input_price_per_million_cents,
  m.output_price_per_million_cents,
  'backfill 0068 a partir de ai_models'
from public.ai_models m
where m.deprecated_at is null
  and m.input_price_per_million_cents is not null
  and m.output_price_per_million_cents is not null
  and not exists (
    select 1 from public.ai_pricing p
    where p.model = m.model_id and p.superseded_at is null
  );

-- Embedding do RAG — não vive em ai_models.
insert into public.ai_pricing (model, embedding_cents_per_million_tokens, notes)
select 'openai/text-embedding-3-small', 20, 'backfill 0068 (seed original da 0010)'
where not exists (
  select 1 from public.ai_pricing p
  where p.model = 'openai/text-embedding-3-small' and p.superseded_at is null
);
-- ---- crm_leads owner_kind/owner_agent_id (migration 0070) ----
-- CRM Vivo · Wave 1 (CORE 1): a IA é dona do NEGÓCIO, não só da conversa.
-- Mesmo padrão da 0032 (conversations.assignee_kind): backfill ANTES da
-- constraint, CHECK de coerência em forma de implicação, drop+add re-aplicável.
-- owner_agent_id aponta para ai_agents (identidade), NUNCA ai_agent_versions —
-- o tooltip "Nome · vN" resolve a versão publicada por join na hora de exibir.
alter table public.crm_leads
  add column if not exists owner_kind text
  check (owner_kind in ('user','ai'));

alter table public.crm_leads
  add column if not exists owner_agent_id uuid
  references public.ai_agents(id) on delete set null;

update public.crm_leads
   set owner_kind = 'user'
 where owner_user_id is not null
   and owner_kind is distinct from 'user';

update public.crm_leads
   set owner_kind = null
 where owner_user_id is null
   and owner_agent_id is null
   and owner_kind = 'user';

update public.crm_leads
   set owner_kind = 'ai'
 where owner_agent_id is not null
   and owner_kind is distinct from 'ai';

alter table public.crm_leads
  drop constraint if exists crm_leads_owner_kind_coherence;
alter table public.crm_leads
  add constraint crm_leads_owner_kind_coherence check (
    (owner_kind = 'user' and owner_user_id is not null and owner_agent_id is null) or
    (owner_kind = 'ai'   and owner_agent_id is not null and owner_user_id is null) or
    (owner_kind is null)
  );

create index if not exists idx_crm_leads_owner_agent
  on public.crm_leads (organization_id, owner_agent_id)
  where owner_agent_id is not null;

-- lead.assigned passa a cobrir o dono agente (corpo da 0043 + ramo do agente).
create or replace function public.fn_emit_event_on_lead_change() returns trigger
    language plpgsql
    set search_path to 'public', 'pg_temp'
    as $$
begin
  if tg_op = 'INSERT' then
    return new;
  end if;

  if new.status is distinct from old.status then
    if new.status = 'won' then
      perform public.fn_log_event(new.organization_id, 'lead.won',
        jsonb_build_object('lead_id', new.id, 'value_cents', new.value_cents));
    elsif new.status = 'lost' then
      perform public.fn_log_event(new.organization_id, 'lead.lost',
        jsonb_build_object('lead_id', new.id, 'lost_reason', new.lost_reason));
    elsif new.status = 'open' then
      perform public.fn_log_event(new.organization_id, 'lead.reopened',
        jsonb_build_object('lead_id', new.id));
    end if;
  end if;

  if new.owner_user_id is distinct from old.owner_user_id
     or new.owner_agent_id is distinct from old.owner_agent_id then
    perform public.fn_log_event(new.organization_id, 'lead.assigned',
      jsonb_build_object(
        'lead_id', new.id,
        'from_user_id', old.owner_user_id, 'to_user_id', new.owner_user_id,
        'from_agent_id', old.owner_agent_id, 'to_agent_id', new.owner_agent_id,
        'owner_kind', new.owner_kind));
  end if;

  return new;
end$$;


-- ---- crm_lead_activities: barramento único da vida do lead (migration 0071) ----
-- Wave 3, bloco 1 do CRM Vivo. actor_kind/actor_agent_id/reason/evidence +
-- stage_changed_at em crm_leads. Realtime desta tabela entra pelo array do loop
-- de publicação, acima.
--
-- FRONTEIRA DIRC: source_module/source_id = O QUE ORIGINOU (um ponteiro);
-- evidence = O QUE SUSTENTA (N referências). evidence nunca repete o source_id.
--
-- Idempotente e AUTO-CURATIVO: o backfill lê actor_kind/reason de metadata (onde
-- o orquestrador de handoff já os grava hoje) ANTES de a constraint existir, e
-- degrada para 'system' a linha marcada como 'ai' sem lastro nenhum — senão o
-- update.sh de um clone quebraria ao criar a constraint.

-- ---------------------------------------------------------------------------
-- A. Colunas do barramento
-- ---------------------------------------------------------------------------

-- 'contact' é a PESSOA do outro lado — não 'lead': deste lado da casa lead é o
-- NEGÓCIO (crm_leads), então 'lead' diria "o negócio falou". Também não
-- adotamos 'agent'/'human' de agent_case_events: aqui 'agent' já é papel humano
-- de RBAC (viewer < agent < manager < admin) e colidiria.
alter table public.crm_lead_activities
  add column if not exists actor_kind text
  check (actor_kind in ('user','ai','system','rule','contact'));

alter table public.crm_lead_activities
  add column if not exists actor_agent_id uuid
  references public.ai_agents(id) on delete set null;

-- O PORQUÊ em texto legível por humano — é o que a timeline mostra embaixo da
-- linha, e o que torna a decisão da IA discutível em vez de mágica.
alter table public.crm_lead_activities
  add column if not exists reason text;

-- O LASTRO: {"run_ids": [...], "trace_ids": [...]} — mesmo formato de
-- flywheel_distiller_proposals.evidence.
alter table public.crm_lead_activities
  add column if not exists evidence jsonb;

comment on column public.crm_lead_activities.actor_kind is
  'Quem agiu: user (humano do time) | ai (agente) | system (o produto) | rule (automação) | contact (a pessoa atendida). NUNCA "lead": lead aqui é o negócio.';
comment on column public.crm_lead_activities.evidence is
  'O que SUSTENTA a atividade: {"run_ids":[],"trace_ids":[]} (N referências). Não confundir com source_module/source_id, que é O QUE ORIGINOU (um ponteiro). evidence nunca repete o source_id — origem não é prova.';
comment on column public.crm_lead_activities.reason is
  'Por que esta atividade existe, em texto legível. Sem PII: é exibido na timeline e exportado no LGPD.';

-- ---------------------------------------------------------------------------
-- B. Backfill A PARTIR DO JSONB — antes de qualquer default e antes da
--    constraint (doutrina de migrations §8).
--
--    actor_kind e reason JÁ são gravados hoje dentro de metadata
--    (lib/ai/handoff/orchestrator.ts). Backfillar tudo como 'system' apagaria
--    informação que já existe — seria perda de dado disfarçada de migration.
-- ---------------------------------------------------------------------------

-- ORDEM IMPORTA: o lastro sobe ANTES do ator. Promover para 'ai' e degradar
-- depois funciona na primeira aplicação (a constraint ainda não existe) e
-- QUEBRA no update.sh de um clone, onde ela já existe e recusa a linha no ato.
-- Aqui nenhum estado intermediário inválido chega a existir.

-- 1. Lastro que já existe em metadata sobe para a coluna (nunca inventado).
update public.crm_lead_activities
   set evidence = jsonb_strip_nulls(
         jsonb_build_object(
           'run_ids',   metadata->'run_ids',
           'trace_ids', metadata->'trace_ids'
         ))
 where evidence is null
   and (jsonb_typeof(metadata->'run_ids') = 'array'
     or jsonb_typeof(metadata->'trace_ids') = 'array');

-- 2. Atores que não são a IA: promoção direta.
update public.crm_lead_activities
   set actor_kind = metadata->>'actor_kind'
 where actor_kind is null
   and metadata->>'actor_kind' in ('user','system','rule','contact');

-- 3. 'ai' só quando há execução que sustente a afirmação.
update public.crm_lead_activities
   set actor_kind = 'ai'
 where actor_kind is null
   and metadata->>'actor_kind' = 'ai'
   and (coalesce(jsonb_array_length(evidence->'run_ids'), 0) > 0
     or coalesce(jsonb_array_length(evidence->'trace_ids'), 0) > 0);

-- 4. 'ai' sem lastro nenhum vira 'system': o registro continua inteiro (o
--    reason é preservado); o que se recusa a afirmar é a AUTORIA da IA, porque
--    não há execução que a sustente.
update public.crm_lead_activities
   set actor_kind = 'system'
 where actor_kind is null
   and metadata->>'actor_kind' = 'ai';

update public.crm_lead_activities
   set reason = metadata->>'reason'
 where reason is null
   and nullif(metadata->>'reason', '') is not null;

-- 5. Quem tem autor humano registrado é 'user' — o dado está na coluna, só não
--    estava nomeado.
update public.crm_lead_activities
   set actor_kind = 'user'
 where actor_kind is null
   and performed_by_user_id is not null;

-- 6. Cura de banco onde a constraint ainda não existia e uma linha 'ai' entrou
--    sem lastro (não alcançável depois que a constraint existe — por isso vem
--    por último e é no-op no caminho feliz).
update public.crm_lead_activities
   set actor_kind = 'system'
 where actor_kind = 'ai'
   and coalesce(jsonb_array_length(evidence->'run_ids'), 0) = 0
   and coalesce(jsonb_array_length(evidence->'trace_ids'), 0) = 0;

-- ---------------------------------------------------------------------------
-- C. Constraint de lastro (drop+add — re-aplicável)
--
--    A doutrina do CORE 3 ("número sem porquê não é gravado") aplicada uma wave
--    antes: se a IA afirma algo na timeline, existe run_id ou trace_id que
--    sustente. `jsonb_array_length(...) > 0`, NÃO `evidence ? 'run_ids'` — a
--    segunda passa com array VAZIO, e lastro vazio não sustenta nada.
-- ---------------------------------------------------------------------------

alter table public.crm_lead_activities
  drop constraint if exists crm_lead_activities_ai_needs_evidence;
-- A constraint NÃO é recriada aqui, e sim uma vez só mais abaixo, na versão que
-- também aceita `llm_call_ids`. Recriá-la com a lista da época derrubava o
-- update.sh de quem já tem atividade de IA cuja evidência é só `llm_call_ids`.

-- Timeline por ator (o dossiê filtra "só o que a IA fez"), parcial porque a
-- maioria das linhas não é de agente.
create index if not exists idx_lead_activities_org_actor_agent
  on public.crm_lead_activities (organization_id, actor_agent_id, performed_at desc)
  where actor_agent_id is not null;

-- ---------------------------------------------------------------------------
-- D. stage_changed_at — de carona, porque esta wave passa a emitir atividade na
--    mudança de estágio. Sem a coluna, "3d em Negociação" no card continua
--    medindo tempo SEM RESPOSTA (last_activity_at) e mente sobre o estágio.
--    Trigger puro: carimba a coluna, sem HTTP (doutrina — trigger nunca faz rede).
-- ---------------------------------------------------------------------------

alter table public.crm_leads
  add column if not exists stage_changed_at timestamptz;

-- Bancos existentes: o melhor palito honesto é a criação do lead — nunca
-- inventar uma data de entrada no estágio que ninguém registrou.
update public.crm_leads
   set stage_changed_at = created_at
 where stage_changed_at is null;

alter table public.crm_leads
  alter column stage_changed_at set default now();

create or replace function public.fn_stamp_stage_changed_at() returns trigger
    language plpgsql
    set search_path to 'public', 'pg_temp'
    as $$
begin
  if tg_op = 'INSERT' then
    new.stage_changed_at := coalesce(new.stage_changed_at, now());
  elsif new.stage_id is distinct from old.stage_id then
    new.stage_changed_at := now();
  end if;
  return new;
end$$;

drop trigger if exists trg_stamp_stage_changed_at on public.crm_leads;
create trigger trg_stamp_stage_changed_at
  before insert or update on public.crm_leads
  for each row execute function public.fn_stamp_stage_changed_at();

comment on column public.crm_leads.stage_changed_at is
  'Quando o lead entrou no estágio atual. Carimbado por trigger. É o relógio de "tempo no estágio" do card — distinto de last_activity_at, que é "tempo sem resposta".';

-- ---- evidence: lastro pode apontar para llm_calls (migration 0072) ----
-- Só AFROUXA a constraint (acrescenta uma terceira forma de lastro), então
-- nenhuma linha existente passa a violá-la e o update.sh de clone não quebra.
-- Idempotente por drop+add.
alter table public.crm_lead_activities
  drop constraint if exists crm_lead_activities_ai_needs_evidence;

alter table public.crm_lead_activities
  add constraint crm_lead_activities_ai_needs_evidence check (
    actor_kind <> 'ai'
    or coalesce(jsonb_array_length(evidence->'run_ids'), 0) > 0
    or coalesce(jsonb_array_length(evidence->'trace_ids'), 0) > 0
    or coalesce(jsonb_array_length(evidence->'llm_call_ids'), 0) > 0
  );

comment on column public.crm_lead_activities.evidence is
  'O que SUSTENTA a atividade (N referências), cada chave apontando para UMA tabela: run_ids→ai_agent_runs, trace_ids→o trace do turno, llm_call_ids→llm_calls. Não confundir com source_module/source_id, que é O QUE ORIGINOU (um ponteiro). evidence nunca repete o source_id — origem não é prova.';

-- ---- identidade da próxima ação + caixa para o caso ambíguo (migration 0073) ----
-- Duas mudanças independentes, ambas idempotentes e auto-curativas.
--
-- `next_action_seq` distingue "a mesma proposta" de "a mesma frase": o agente
-- pode reescrever o mesmo texto significando outra coisa, e a autorização
-- humana precisa saber QUAL proposta foi lida. Default 0 para as linhas que já
-- existem — o primeiro reescrever leva a 1, que é o correto: a proposta que
-- estava lá antes desta coluna nunca foi autorizada por ninguém.
alter table public.lead_state
  add column if not exists next_action_seq bigint not null default 0;

comment on column public.lead_state.next_action_seq is
  'Identidade da proposta corrente. Incrementa a CADA escrita de next_action, inclusive quando o texto novo é idêntico ao anterior — é o que distingue "a mesma proposta" de "a mesma frase". A autorização humana carrega este número; a execução o compara. Nunca usar updated_at no lugar: ele se move por outras escritas do estado.';

-- Só ACRESCENTA um kind, então nenhuma linha existente passa a violar a
-- constraint e o update.sh de um clone não quebra. Idempotente por drop+add.
-- `followup_dead` está aqui porque a lista é a do BASELINE, não a do banco de
-- dev: os dois divergiram, e o dev está com uma versão ANTERIOR da constraint
-- (sem esse valor) enquanto lib/followup/engine.ts insere exatamente esse kind.
-- Reconstruir a partir do banco apagaria o valor e mataria, em silêncio, o
-- aviso de enrollment morto. A fonte de verdade é o arquivo versionado.
-- (constraint agent_inbox_items_kind_check: definida uma vez só, no fim deste
--  apêndice — ver "vocabulário completo". 'next_action_ambiguous' está lá.)

-- ---- score de probabilidade com evidência, em tabela própria (migrations 0074+0075) ----
-- O baseline salta o passo intermediário de propósito: quem instala do zero não
-- deve ganhar as colunas em `crm_leads` para perdê-las na linha seguinte. Para
-- quem ATUALIZA (update.sh) o bloco continua correto — o `drop column if exists`
-- e a migração de dados abaixo cuidam de um clone que já aplicou a 0074.
create table if not exists public.crm_lead_scores (
  lead_id uuid primary key references public.crm_leads(id) on delete cascade,
  organization_id uuid not null references public.organizations(id) on delete cascade,
  ai_probability numeric(5, 2),
  ai_probability_reason text,
  ai_probability_evidence jsonb not null default '{}'::jsonb,
  ai_probability_at timestamptz,
  ai_probability_band text,
  ai_probability_band_since timestamptz,
  updated_at timestamptz not null default now()
);

-- `primary key (lead_id)` já garante o 1:1 — um lead tem no máximo uma linha de
-- score. FK com `on delete cascade`: score é sobre o negócio, e sem o negócio
-- não significa nada (não é histórico, é estado corrente).

comment on table public.crm_lead_scores is
  'Score de probabilidade por lead, FORA de crm_leads de propósito. Ver o cabeçalho da migration 0075: trazer estes campos de volta reintroduz o pulso que mente (board assina crm_leads) e o 409 fantasma (trava otimista do move + trigger de updated_at). Fica FORA da publicação supabase_realtime — recálculo é telemetria e não deve pintar card; quem pinta é a atividade emitida na travessia de faixa.';

-- ---- migra o que existir (clones que já aplicaram a 0074) ----
-- SQL DINÂMICO de propósito: numa instalação NOVA as colunas nunca existiram em
-- `crm_leads`, e o Postgres faz o parse do comando ANTES de avaliar qualquer
-- guarda — `where exists (select from information_schema...)` não salva, porque
-- o erro é de parse, não de execução. Só `execute` adia a resolução do nome.
do $$
begin
  if exists (
    select 1 from information_schema.columns
     where table_schema = 'public' and table_name = 'crm_leads'
       and column_name = 'ai_probability'
  ) then
    execute $mig$
      insert into public.crm_lead_scores (
        lead_id, organization_id, ai_probability, ai_probability_reason,
        ai_probability_evidence, ai_probability_at, ai_probability_band,
        ai_probability_band_since
      )
      select l.id, l.organization_id, l.ai_probability, l.ai_probability_reason,
             coalesce(l.ai_probability_evidence, '{}'::jsonb), l.ai_probability_at,
             l.ai_probability_band, l.ai_probability_band_since
        from public.crm_leads l
       where l.ai_probability is not null
      on conflict (lead_id) do nothing
    $mig$;
  end if;
end $$;

alter table public.crm_leads
  drop constraint if exists crm_leads_score_needs_reason,
  drop constraint if exists crm_leads_score_range,
  drop constraint if exists crm_leads_score_band_check,
  drop constraint if exists crm_leads_score_band_coherence;

alter table public.crm_leads
  drop column if exists ai_probability,
  drop column if exists ai_probability_reason,
  drop column if exists ai_probability_evidence,
  drop column if exists ai_probability_at,
  drop column if exists ai_probability_band,
  drop column if exists ai_probability_band_since;

-- ---- as mesmas garantias, agora na tabela certa ----
alter table public.crm_lead_scores
  drop constraint if exists crm_lead_scores_needs_reason;

-- ---- evidência do score: FONTE ÚNICA (migrations 0076+0077) ----
-- ---- limpeza ANTES da constraint ----
-- Hoje são 0 linhas de 2, mas o CHECK nunca exigiu âncora DENTRO do fator: um
-- clone pode ter `factors` sem âncora nenhuma, e essa linha passa hoje e
-- reprovaria depois. Apaga o SCORE — não inventa âncora, porque âncora
-- fabricada aponta para um registro que não sustenta nada e é indistinguível
-- da verdadeira.
update public.crm_lead_scores
   set ai_probability = null,
       ai_probability_reason = null,
       ai_probability_at = null,
       ai_probability_band = null,
       ai_probability_band_since = null,
       updated_at = now()
 where ai_probability is not null
   and (
     coalesce(jsonb_array_length(ai_probability_evidence -> 'factors'), 0) = 0
     or not (ai_probability_evidence @? '$.factors[*].ancora')
   );

alter table public.crm_lead_scores
  drop constraint if exists crm_lead_scores_needs_reason;

alter table public.crm_lead_scores
  add constraint crm_lead_scores_needs_reason check (
    ai_probability is null
    or (
      ai_probability_reason is not null
      and btrim(ai_probability_reason) <> ''
      -- LEGÍVEL: o que o hover revela.
      and coalesce(jsonb_array_length(ai_probability_evidence -> 'factors'), 0) > 0
      -- RASTREÁVEL: para onde o clique leva. `@?` com jsonpath em vez de
      -- subconsulta, que CHECK não aceita — e é o que permite exigir a âncora
      -- DENTRO do fator, mantendo a fonte única.
      and ai_probability_evidence @? '$.factors[*].ancora'
    )
  );

comment on column public.crm_lead_scores.ai_probability_evidence is
  'O QUE SUSTENTA o score, em FONTE ÚNICA: `factors` — cada parcela com `pontos` (com sinal), `frase` legível e, quando há ponto no tempo, `ancora` {kind,id}. A constraint exige factors não-vazio E pelo menos um fator com âncora: legível sem rastreável é adjetivo, rastreável sem legível é um id que ninguém entende. NÃO unificar com o formato de crm_lead_activities.evidence (arrays de ids por tabela): a diferença é deliberada e está explicada na migration 0077 — atividade cita FATOS de N tabelas, score cita PARCELAS de um cálculo. Unificar reintroduz as duas listas que já divergiram uma vez (0076), com o banco cobrando uma chave e a tela lendo outra.';

alter table public.crm_lead_scores
  drop constraint if exists crm_lead_scores_range;

alter table public.crm_lead_scores
  add constraint crm_lead_scores_range check (
    ai_probability is null or (ai_probability >= 0 and ai_probability <= 100)
  );

alter table public.crm_lead_scores
  drop constraint if exists crm_lead_scores_band_check;

alter table public.crm_lead_scores
  add constraint crm_lead_scores_band_check check (
    ai_probability_band is null
    or ai_probability_band = any (array['frio', 'morno', 'quente']::text[])
  );

alter table public.crm_lead_scores
  drop constraint if exists crm_lead_scores_band_coherence;

alter table public.crm_lead_scores
  add constraint crm_lead_scores_band_coherence check (
    ai_probability_band is null
    or ai_probability is null
    or (ai_probability_band = 'quente' and ai_probability >= 65)
    or (ai_probability_band = 'morno' and ai_probability >= 35 and ai_probability <= 75)
    or (ai_probability_band = 'frio' and ai_probability <= 45)
  );

comment on column public.crm_lead_scores.ai_probability is
  'Probabilidade 0-100 por FÓRMULA determinística sobre sinais que já existem — nunca chamada de modelo. Com fórmula, o reason é DERIVADO do cálculo e "número sem porquê" é impossível por construção; com modelo, a frase é gerada ao lado do número e a lei só pareceria cumprida. null = sinal insuficiente, e é estado legítimo: nunca zero.';

comment on column public.crm_lead_scores.ai_probability_reason is
  'O PORQUÊ em português, obrigatório por constraint quando há score. Existe para o humano poder DISCORDAR: sem razão citável o número é opinião sem apelação.';

comment on column public.crm_lead_scores.ai_probability_evidence is
  'O QUE SUSTENTA (N referências): activity_ids→crm_lead_activities, message_ids→messages, checkpoint_ids→lead_checkpoints. A constraint exige pelo menos uma — razão sem referência é adjetivo.';

comment on column public.crm_lead_scores.ai_probability_band is
  'Faixa exibida. Persistida porque histerese precisa da faixa anterior; o CHECK de coerência torna divergir do score IMPOSSÍVEL de gravar, não só improvável. Cortes em FAIXA_LIMITES (lib/kanban/score-band.ts), fonte única do CHECK, do emissor e da UI.';

-- ---- tenancy ----
alter table public.crm_lead_scores enable row level security;

drop policy if exists tenant_isolation_crm_lead_scores_all on public.crm_lead_scores;
create policy tenant_isolation_crm_lead_scores_all on public.crm_lead_scores
  for all
  using (organization_id in (select fn_user_org_ids()))
  with check (organization_id in (select fn_user_org_ids()));

create index if not exists idx_crm_lead_scores_org_band
  on public.crm_lead_scores (organization_id, ai_probability_band);

-- FORA da publicação de realtime — é o ponto inteiro desta migration. Remover
-- é defensivo: se um clone tiver a tabela publicada por engano, isto corrige.
do $$
begin
  if exists (
    select 1 from pg_publication_tables
     where pubname = 'supabase_realtime'
       and schemaname = 'public'
       and tablename = 'crm_lead_scores'
  ) then
    execute 'alter publication supabase_realtime drop table public.crm_lead_scores';
  end if;
end $$;

-- ---- estado de risco do negócio (migration 0078) ----
-- 0078 — "esfriando" deixa de ser adjetivo calculado e vira ESTADO do negócio
--
-- O QUE ESTAVA ERRADO: `classifyRisk` é função pura recalculada a cada leitura,
-- e os únicos chamadores são rotas de LEITURA. Nenhum worker, nenhum emissor.
-- Consequência medida: "esfriando" não existia até alguém abrir a tela, não
-- tinha tipo de atividade (o vocabulário não sabia dizer "esfriou" nem
-- "voltou"), e — o pior — não era RETIDO: não havia como responder "há quanto
-- tempo está esfriando" nem "quantas vezes já esfriou e voltou".
--
-- A ironia que motivou a wave: o cabeçalho de `lib/leads/risk-radar.ts` declara
-- ser o desilhamento C1 da doutrina do sistema vivo — "uma demanda que esfriou
-- e não tem próximo passo garantido está morrendo sem ninguém ver; o radar a
-- torna visível". Mas tornar visível numa tela que ninguém é obrigado a abrir
-- não é mecanismo anti-morte: é a mesma morte, com testemunha opcional.
--
-- ⚠️ POR QUE FORA DE `crm_leads` — os dois motivos são os MESMOS da 0075 e
-- valem palavra por palavra aqui; leia aquele cabeçalho antes de "simplificar"
-- isto para dentro do lead:
--   1. o PULSO QUE MENTE — o board assina `crm_leads`; uma varredura de risco
--      em lote faria dezenas de cards piscarem sem novidade nenhuma;
--   2. o 409 FANTASMA — `trg_crm_leads_updated_at` invalida a trava otimista do
--      arrasto em voo, e o usuário recebe "alguém editou este lead" quando
--      ninguém editou.
--
-- ⚠️ MAS ESTA TABELA FICA **DENTRO** DA PUBLICAÇÃO DE REALTIME, ao contrário da
-- `crm_lead_scores`. Isso NÃO contradiz a 0075 — é a mesma regra aplicada:
-- "silêncio para telemetria, pulso para mudança de estado". Score é telemetria
-- (número que se move sozinho o tempo todo); risco é transição discreta e rara
-- que EXIGE ação humana. É por aqui que a borda de aviso aparece sem reload,
-- sem tocar o lead — e é justamente não tocar o lead que preserva 1 e 2.
--
-- A CONTRAPARTIDA, que vive no escritor e não dá para o banco garantir: só
-- escreva quando o BUCKET MUDAR. Um `update` que só refresca `detected_at`
-- publicaria evento de realtime sem mudança de estado, e o board voltaria a
-- piscar à toa — o defeito que esta separação toda existe para impedir.

create table if not exists public.crm_lead_risk_states (
  lead_id uuid primary key references public.crm_leads(id) on delete cascade,
  organization_id uuid not null references public.organizations(id) on delete cascade,
  bucket text not null,
  -- QUANDO O NEGÓCIO ENTROU NESTE ESTADO, que não é quando o sistema percebeu.
  -- A distinção é o que torna o acervo honesto: os 48 negócios já frios no dia
  -- da estreia entram com `since` no passado (o instante em que de fato
  -- esfriaram) e `detected_at` em now. Sem os dois campos, o histórico diria
  -- que todos esfriaram no mesmo minuto — e diria isso para sempre.
  since timestamptz not null,
  detected_at timestamptz not null default now(),
  -- A janela do estágio usada na decisão, gravada JUNTO. Sem ela, mudar
  -- `expected_duration_hours` reescreve retroativamente o significado de todo
  -- estado já gravado, e ninguém consegue explicar por que aquele negócio
  -- esfriou "às 24h" se hoje o estágio diz 72h.
  cold_hours numeric not null,
  updated_at timestamptz not null default now()
);

comment on table public.crm_lead_risk_states is
  'Estado de risco por negócio (wave 7 — o ciclo). FORA de crm_leads pelos motivos da 0075 (pulso que mente, 409 fantasma), mas DENTRO da publicação supabase_realtime, ao contrário de crm_lead_scores: risco é mudança de estado, não telemetria. O escritor só grava quando o bucket muda.';

alter table public.crm_lead_risk_states
  drop constraint if exists crm_lead_risk_states_bucket_check;
alter table public.crm_lead_risk_states
  add constraint crm_lead_risk_states_bucket_check check (
    bucket = any (array['em_dia', 'em_voo', 'em_risco', 'critico']::text[])
  );

-- Estado não começa no futuro. Trava o erro de gravar `since = now + janela`
-- (o instante em que VAI esfriar) em vez de `last_activity_at + janela`.
alter table public.crm_lead_risk_states
  drop constraint if exists crm_lead_risk_states_since_no_passado;
alter table public.crm_lead_risk_states
  add constraint crm_lead_risk_states_since_no_passado check (since <= detected_at);

alter table public.crm_lead_risk_states
  drop constraint if exists crm_lead_risk_states_cold_hours_positivo;
alter table public.crm_lead_risk_states
  add constraint crm_lead_risk_states_cold_hours_positivo check (cold_hours > 0);

alter table public.crm_lead_risk_states enable row level security;

drop policy if exists tenant_isolation_crm_lead_risk_states_all on public.crm_lead_risk_states;
create policy tenant_isolation_crm_lead_risk_states_all on public.crm_lead_risk_states
  for all
  using (organization_id in (select fn_user_org_ids()))
  with check (organization_id in (select fn_user_org_ids()));

-- O radar lê "quem está em risco nesta org", nesta ordem.
create index if not exists idx_crm_lead_risk_states_org_bucket
  on public.crm_lead_risk_states (organization_id, bucket, since);

-- DENTRO da publicação — ver o cabeçalho. Idempotente: só adiciona se faltar.
do $$
begin
  if not exists (
    select 1 from pg_publication_tables
     where pubname = 'supabase_realtime'
       and schemaname = 'public'
       and tablename = 'crm_lead_risk_states'
  ) then
    execute 'alter publication supabase_realtime add table public.crm_lead_risk_states';
  end if;
end $$;

-- ---- relógio do silêncio só conta interação (migration 0079) ----
-- 0079 — o relógio do silêncio para de ser zerado pela constatação do silêncio
--
-- O DEFEITO, medido antes de escrever: `fn_update_last_activity_at` carimba
-- `crm_leads.last_activity_at` para QUALQUER atividade, sem filtro de tipo. E
-- `last_activity_at` é exatamente o relógio que decide o esfriamento. Então o
-- produtor do estado apagaria o próprio estado ao registrá-lo: o negócio esfria,
-- o sistema registra "esfriou", o trigger zera o relógio, e o negócio volta a
-- "em dia" no mesmo instante. Vinte e quatro horas depois, de novo — uma linha
-- de timeline por janela, para sempre, sem ninguém ter feito nada.
--
-- Provado em transação revertida (lead 08b70b48, o mais frio com relógio
-- não-nulo): 484h de silêncio, bucket CRÍTICO → insere uma atividade → 0h,
-- bucket "em dia".
--
-- A regra geral: CONSTATAR O SILÊNCIO NÃO É QUEBRAR O SILÊNCIO. Toda métrica do
-- tipo "tempo desde o último X" é aniquilada por registrar observação sobre ela,
-- se o registro contar como X.
--
-- ⚠️ POR QUE LISTA POSITIVA E NÃO LISTA DE EXCEÇÕES — a assimetria é o ponto
-- inteiro, e inverter parece inofensivo:
--
--   com lista de exceções ("ignore lead_cooled"), um tipo NOVO de observação de
--   sistema, daqui a seis meses, volta a carimbar o relógio. O negócio parece
--   vivo estando morto: morte silenciosa, que é a doença que esta wave existe
--   para curar;
--
--   com lista positiva, um tipo novo de interação REAL fica de fora e o negócio
--   parece frio estando quente: alarme falso, visível, alguém reclama e conserta.
--
-- O default para o que ainda não existe tem de ser o erro BARULHENTO.
--
-- AS ESCOLHAS DE FORA, cada uma com sua razão — revisáveis, mas não por
-- distração:
--   send_vetoed        o envio não chegou ao cliente. Se contasse, um negócio em
--                      que a IA tenta e é barrada em looping pareceria vivo
--                      estando travado;
--   handoff_triggered  passar para humano é PROMESSA de atendimento, não
--                      atendimento. Se contasse, o negócio transferido e nunca
--                      atendido ficaria mascarado justamente na janela em que
--                      alguém deveria notar;
--   next_action_dismissed  o humano decidiu NÃO agir. O negócio fica sem próximo
--                      passo, que é a definição de risco na doutrina — deveria
--                      esfriar mais rápido, não menos.

create or replace function public.fn_update_last_activity_at()
  returns trigger
  language plpgsql
  set search_path to 'public', 'pg_temp'
as $function$
begin
  -- LISTA POSITIVA: só isto conta como "alguém tocou este negócio". Tipo que
  -- não está aqui NÃO quebra o silêncio — inclusive tipo que ainda não existe.
  -- Ver o cabeçalho da 0079 antes de acrescentar linha nesta lista.
  if new.type not in (
    'ai_turn',              -- a IA falou com o cliente
    'note',                 -- alguém registrou trabalho no negócio
    'lead_edited',          -- humano mexeu nos dados
    'stage_changed',        -- humano moveu o negócio
    'next_action_approved'  -- humano decidiu agir
  ) then
    return new;
  end if;

  update public.crm_leads
     set last_activity_at = greatest(coalesce(last_activity_at, '-infinity'::timestamptz), new.performed_at)
   where id = new.lead_id;

  if new.contact_id is not null then
    update public.contacts
       set last_activity_at = greatest(coalesce(last_activity_at, '-infinity'::timestamptz), new.performed_at)
     where id = new.contact_id;
  end if;
  return new;
end$function$;

comment on function public.fn_update_last_activity_at() is
  'Carimba last_activity_at SÓ para tipos que contam como interação (lista positiva — ver migration 0079). Constatar o silêncio não é quebrar o silêncio: sem este filtro, a atividade que registra "este negócio esfriou" zera o próprio relógio que produziu o estado.';

-- ---- kind de caixa para o acervo de risco (migration 0080) ----
-- 0080 — o acervo de negócios já frios ganha UM item de caixa, com ação nomeada
--
-- POR QUE ISTO EXISTE: quando o estado de risco (0078) começa a ser gravado, os
-- negócios que JÁ estavam frios entram todos de uma vez. Medido no banco de
-- desenvolvimento: 48 críticos e 2 em risco, de 66 abertos.
--
-- Eles NÃO podem emitir atividade de timeline ("esfriou agora" seria falso: eles
-- esfriaram há dias) e não podem entrar em silêncio, porque aí ficariam
-- absolvidos por decreto de migração — cinquenta demandas abertas que ninguém
-- decidiu abandonar e ninguém vai revisar. O `event_log` sozinho não resolve:
-- é rastro de máquina, e não coloca ninguém para agir.
--
-- Daí UM item agregado (não cinquenta) com dono e AÇÃO NOMEADA. Item de caixa
-- sem ação nomeada é o ruído que a própria doutrina proíbe: "revise os 48 e
-- decida quais encerrar" é trabalho; "48 negócios em risco" é um número.
--
-- ⚠️ O `InboxKind` em `lib/agent-engine/db/repository.ts` é a outra ponta deste
-- CHECK e JÁ FICOU TRÊS VALORES ATRÁS DO BANCO sem nada falhar. Kind novo aqui
-- = kind novo lá, na mesma mudança. Está sendo feito neste commit.

-- (constraint agent_inbox_items_kind_check: definida uma vez só, no fim deste
--  apêndice — ver "vocabulário completo". 'risk_backlog_seeded' está lá.)

-- ---- detected_at é carimbo do banco (migration 0081) ----
-- 0081 — `detected_at` deixa de ser dado do cliente e vira CARIMBO do banco
--
-- O DEFEITO, encontrado rodando o observador de travessia (peça 5) e não por
-- inspeção: `since` deriva de `last_activity_at`, que o trigger carimba com o
-- `now()` do BANCO. `detected_at` vinha do processo Node. Medido nesta máquina:
-- **o banco está 2 segundos à frente**. Um negócio tocado no instante anterior à
-- passada do worker produzia `since > detected_at`, violava
-- `crm_lead_risk_states_since_no_passado`, e o worker INTEIRO abortava.
--
-- Omitir a coluna no `upsert` NÃO resolve, e é o detalhe que engana: o default
-- só se aplica no INSERT. No UPDATE — que é o caminho de toda travessia depois
-- da primeira — a coluna mantém o valor ANTIGO, e aí o `since` novo fica maior
-- que um `detected_at` de dias atrás. Pior que o caso do relógio: acontece
-- SEMPRE, não só na janela de dois segundos.
--
-- A constraint estava certa e pegou o que eu não teria visto. O conserto não é
-- afrouxá-la: é tirar do cliente a chance de errar. `detected_at` passa a ser
-- carimbado pelo banco em TODA escrita, como `updated_at` — quem escreve não
-- decide quando percebeu, o banco decide.
--
-- ⚠️ A LIÇÃO É MAIOR QUE A COLUNA: `since` e `detected_at` são comparados por um
-- CHECK, então TÊM de vir do mesmo relógio. O relógio do processo continua
-- classificando (`classifyRisk` compara janelas de HORAS, onde segundos não
-- mudam bucket); o CHECK compara INSTANTES, onde mudam. Grandezas diferentes
-- toleram precisões diferentes, e confundir as duas foi exatamente o defeito.

create or replace function public.fn_carimba_detected_at()
  returns trigger
  language plpgsql
  set search_path to 'public', 'pg_temp'
as $function$
begin
  new.detected_at := now();
  new.updated_at := now();
  return new;
end$function$;

comment on function public.fn_carimba_detected_at() is
  'detected_at é quando o BANCO percebeu, nunca quando o processo achou que percebeu. Ver migration 0081: com o valor vindo do cliente, a deriva de relógio violava o CHECK since <= detected_at e derrubava o worker inteiro.';

drop trigger if exists trg_crm_lead_risk_states_detected_at on public.crm_lead_risk_states;
create trigger trg_crm_lead_risk_states_detected_at
  before insert or update on public.crm_lead_risk_states
  for each row
  execute function public.fn_carimba_detected_at();

-- ---- proposta de reativação com prazo (migration 0082) ----
-- 0082 — a proposta de reativação, com PRAZO e destino
--
-- O cenário 23 fecha o ciclo da wave 7: o negócio esfria (0078-0081), alguém
-- decide reativá-lo, o agente envia, a atividade fica registrada e o estado
-- volta ao normal.
--
-- ⚠️ O BLOCO OBRIGATÓRIO, e ele é RECURSIVO: a wave existe para "esfriando"
-- virar DEMANDA, e a demanda que ela cria TAMBÉM PODE MORRER. Proposta de
-- reativação que ninguém decide fica pendente para sempre, e o negócio volta a
-- ser card parado AGORA COM UM BOTÃO EM CIMA — que é pior que antes: card
-- parado sem nada se lê como abandono; com proposta pendente SIMULA ATENÇÃO, e
-- simulação de atendimento ADIA a intervenção humana em vez de provocá-la.
--
-- Daí `expires_at` ser NOT NULL: não existe proposta sem prazo nesta tabela, e
-- é o banco que garante. No vencimento ela sai do card e vira item de caixa —
-- demanda sem dono não mora no Kanban.
--
-- ⚠️ POR QUE NÃO REUSAR `lead_state.next_action`: ela é por CONTATO (unique
-- organization_id, contact_id) e o risco é por NEGÓCIO — um contato com dois
-- negócios, um esfriando e outro quente, teria uma proposta só para os dois. E
-- é texto livre, sem estado nem prazo. Caberia à força, distorcendo as duas
-- coisas; a decisão é registrada aqui para ninguém "simplificar" depois.
--
-- ⚠️ O ENVIO NÃO NASCE AQUI. Aceitar a proposta dispara o caminho que já existe
-- (`cron_jobs` + o motor de follow-up). Esta tabela guarda a DECISÃO, não a
-- mensagem — criar um segundo caminho de envio seria o mesmo erro de ter duas
-- definições de "esfriando".

create table if not exists public.crm_lead_reactivations (
  id uuid primary key default gen_random_uuid(),
  lead_id uuid not null references public.crm_leads(id) on delete cascade,
  organization_id uuid not null references public.organizations(id) on delete cascade,
  status text not null default 'pending',
  -- Carimbados pelo BANCO, nunca pelo processo: a 0081 custou um worker
  -- abortando inteiro porque `since` vinha do banco e `detected_at` do Node,
  -- com 2 segundos de deriva entre eles. Instantes comparados entre si vêm do
  -- mesmo relógio.
  proposed_at timestamptz not null default now(),
  expires_at timestamptz not null,
  -- O texto que o agente enviaria. É proposta do AGENTE — texto de máquina —,
  -- não campo do negócio: vale a mesma regra do `reason` da timeline, e nenhum
  -- dado do lead entra aqui por cópia.
  draft text,
  decided_at timestamptz,
  decided_by_user_id uuid references auth.users(id) on delete set null,
  updated_at timestamptz not null default now()
);

comment on table public.crm_lead_reactivations is
  'Proposta de reativação de negócio esfriado (wave 7, cenário 23). SEMPRE com prazo: proposta que ninguém decide vira card parado com botão em cima, que simula atenção e adia a intervenção humana. No vencimento sai do card e vira item de caixa.';

alter table public.crm_lead_reactivations
  drop constraint if exists crm_lead_reactivations_status_check;
alter table public.crm_lead_reactivations
  add constraint crm_lead_reactivations_status_check check (
    status = any (array['pending', 'accepted', 'dismissed', 'expired']::text[])
  );

-- Prazo no futuro em relação à proposta. Trava o erro de nascer vencida — que
-- criaria um item de caixa no primeiro tick e ninguém entenderia de onde veio.
alter table public.crm_lead_reactivations
  drop constraint if exists crm_lead_reactivations_prazo_no_futuro;
alter table public.crm_lead_reactivations
  add constraint crm_lead_reactivations_prazo_no_futuro check (expires_at > proposed_at);

-- Decisão e decisor andam juntos: status decidido SEM `decided_at` é registro
-- que não sabe dizer quando aconteceu, e a timeline depende dessa resposta.
alter table public.crm_lead_reactivations
  drop constraint if exists crm_lead_reactivations_decisao_datada;
alter table public.crm_lead_reactivations
  add constraint crm_lead_reactivations_decisao_datada check (
    (status = 'pending' and decided_at is null)
    or (status <> 'pending' and decided_at is not null)
  );

-- UMA proposta viva por negócio. Índice parcial: propostas já decididas ficam
-- como histórico e não bloqueiam a próxima — o negócio pode esfriar de novo, e
-- impedir isso deixaria o segundo esfriamento sem proposta nenhuma.
create unique index if not exists uq_crm_lead_reactivations_uma_viva
  on public.crm_lead_reactivations (lead_id)
  where status = 'pending';

-- O worker de vencimento varre por aqui.
create index if not exists idx_crm_lead_reactivations_vencendo
  on public.crm_lead_reactivations (organization_id, expires_at)
  where status = 'pending';

alter table public.crm_lead_reactivations enable row level security;

drop policy if exists tenant_isolation_crm_lead_reactivations_all on public.crm_lead_reactivations;
create policy tenant_isolation_crm_lead_reactivations_all on public.crm_lead_reactivations
  for all
  using (organization_id in (select fn_user_org_ids()))
  with check (organization_id in (select fn_user_org_ids()));

-- `proposed_at` e `updated_at` são do banco, como na 0081.
create or replace function public.fn_carimba_reativacao()
  returns trigger
  language plpgsql
  set search_path to 'public', 'pg_temp'
as $function$
begin
  if tg_op = 'INSERT' then
    new.proposed_at := now();
  end if;
  new.updated_at := now();
  return new;
end$function$;

drop trigger if exists trg_crm_lead_reactivations_carimbo on public.crm_lead_reactivations;
create trigger trg_crm_lead_reactivations_carimbo
  before insert or update on public.crm_lead_reactivations
  for each row
  execute function public.fn_carimba_reativacao();

-- DENTRO da publicação de realtime, pela mesma regra da 0078: proposta nascendo
-- ou vencendo é MUDANÇA DE ESTADO que o card precisa mostrar sem reload —
-- não é telemetria.
do $$
begin
  if not exists (
    select 1 from pg_publication_tables
     where pubname = 'supabase_realtime'
       and schemaname = 'public'
       and tablename = 'crm_lead_reactivations'
  ) then
    execute 'alter publication supabase_realtime add table public.crm_lead_reactivations';
  end if;
end $$;

-- ---- kind de caixa para reativação vencida (migration 0083) ----
-- 0083 — a proposta de reativação vencida tem PARA ONDE IR
--
-- Sem este kind, o vencimento seria uma linha de banco e nada mais: a proposta
-- sai do card e desaparece. "Some do card" resolve a simulação de atenção e
-- cria o problema anterior de volta — o negócio parado sem ninguém sabendo.
--
-- A demanda que a wave criou não pode morrer por silêncio, e é EXATAMENTE a
-- mesma forma da promessa cujo prazo depende de terceiro: sem fallback
-- declarado, ela não é quebrada por decisão — ELA EXPIRA SOZINHA E NINGUÉM
-- PERCEBE QUE DECIDIU. O item de caixa é o fallback, e ele tem dono e ação
-- nomeada porque item sem ação é o ruído que a doutrina proíbe.
--
-- ⚠️ O `InboxKind` em `lib/agent-engine/db/repository.ts` e o
-- `Record<InboxKind, string>` em `lib/ai/agent-inbox-copy.ts` são as outras
-- pontas deste CHECK. Kind novo aqui = kind novo nos dois, no mesmo commit —
-- e agora o invariante `vocabulario-banco-x-typescript` LÊ o arquivo de
-- verdade, então esquecer não passa mais em silêncio.

-- (constraint agent_inbox_items_kind_check: definida uma vez só, no fim deste
--  apêndice — ver "vocabulário completo". 'reactivation_expired' está lá.)

-- ---- agent_stage_hint (migration 0084) ----
-- 0084 — o funil do AGENTE aprende a falar o vocabulário do TENANT
--
-- Dois vocabulários que hoje não se conhecem:
--
--   AGENTE    `lead_state.stage` — SETE valores fixos: new, contacted,
--             qualifying, qualified, negotiating, won, lost;
--   PIPELINE  `crm_stages` — arbitrários por tenant. Medidos neste banco:
--             clínica  → Primeiro contato, Avaliação, Proposta enviada,
--                        Negociação, Tratamento fechado, Perdido
--             e-commerce → Carrinho abandonado, Aguardando pagamento, Pago,
--                        Em separação, Enviado, Entregue, Pós-venda, Cancelado
--
-- Sem ponte, o agente que avança o próprio funil não move o card — e o board
-- mostra um negócio parado num estágio que já não é verdade.
--
-- ⚠️ E A PONTE JÁ EXISTE PELA METADE: `crm_stages` tem `is_won` e `is_lost`.
-- Dois dos sete já estão mapeados, por colunas booleanas. Esta migration NÃO
-- cria um mecanismo novo — GENERALIZA um que existe incompleto. A consequência
-- é o CHECK de coerência abaixo: sem ele, `is_won` e `agent_stage_hint`
-- passariam a ser DUAS FONTES capazes de dizer coisas diferentes sobre o mesmo
-- estágio, que é a família de defeito que esta entrega inteira encontrou seis
-- vezes ("um lado mudou e o outro não acompanhou").
--
-- `null` é estado LEGÍTIMO e comum: "Em separação", "Pós-venda" e "Carrinho
-- abandonado" não têm equivalente no funil do agente, e forçar um mapeamento
-- seria inventar semântica que o tenant não declarou.

alter table public.crm_stages
  add column if not exists agent_stage_hint text;

comment on column public.crm_stages.agent_stage_hint is
  'A que passo do funil do AGENTE este estágio corresponde (lead_state.stage). NULL = não corresponde a nenhum, que é legítimo. Coerente com is_won/is_lost por CHECK — ver migration 0084.';

alter table public.crm_stages
  drop constraint if exists crm_stages_agent_stage_hint_check;
alter table public.crm_stages
  add constraint crm_stages_agent_stage_hint_check check (
    agent_stage_hint is null
    or agent_stage_hint = any (array[
      'new', 'contacted', 'qualifying', 'qualified', 'negotiating', 'won', 'lost'
    ]::text[])
  );

-- ⚠️ A COERÊNCIA COM O QUE JÁ EXISTIA. Um estágio marcado `is_won` que se
-- anuncia como 'qualifying' faria o agente e o board discordarem sobre o mesmo
-- lugar — e cada um estaria "certo" pela sua própria fonte. O CHECK torna a
-- divergência IMPOSSÍVEL em vez de improvável.
--
-- Nos dois sentidos, de propósito: `is_won` sem hint é o estado de hoje (válido,
-- e é como todos os clones começam), mas hint='won' num estágio que não é de
-- ganho seria mentira na direção oposta.
alter table public.crm_stages
  drop constraint if exists crm_stages_hint_coerente_com_won_lost;
alter table public.crm_stages
  add constraint crm_stages_hint_coerente_com_won_lost check (
    (agent_stage_hint <> 'won' or is_won)
    and (agent_stage_hint <> 'lost' or is_lost)
    and (not is_won or agent_stage_hint is null or agent_stage_hint = 'won')
    and (not is_lost or agent_stage_hint is null or agent_stage_hint = 'lost')
  );

-- ⚠️ UM ESTÁGIO POR HINT, POR PIPELINE — e este índice é UNIQUE de propósito.
--
-- Eu ia tratar a ambiguidade no resolvedor ("dois estágios com o mesmo hint →
-- recuse mover"). O schema já respondeu melhor: `uniq_crm_stages_pipeline_won` e
-- `uniq_crm_stages_pipeline_lost` JÁ EXISTEM, com o mesmo desenho — parcial, e
-- excluindo arquivados. O produto já decidiu que "dois lugares de ganho no mesmo
-- funil" é impossível, não improvável; não havia razão para os outros cinco
-- passos serem tratados com menos rigor que os dois.
--
-- E a diferença é grande: com o UNIQUE, o tenant DESCOBRE o erro ao configurar
-- — o banco recusa na hora, com o estágio na frente dele. Com tratamento no
-- resolvedor, ele descobriria meses depois, quando um negócio não se movesse e
-- ninguém soubesse dizer por quê.
--
-- `is_archived = false` acompanha o precedente: estágio arquivado é histórico e
-- não disputa o mapeamento com o que está em uso.
create unique index if not exists uniq_crm_stages_pipeline_hint
  on public.crm_stages (pipeline_id, agent_stage_hint)
  where agent_stage_hint is not null and is_archived = false;

-- ---- backfill do que JÁ ESTÁ DECIDIDO, e só dele ----
-- `is_won`/`is_lost` são declaração explícita do tenant sobre aquele estágio;
-- copiá-los para o hint não inventa nada. NENHUM outro estágio é adivinhado:
-- inferir 'qualifying' de um nome como "Avaliação" seria o sistema decidindo
-- semântica por semelhança de palavra, e erraria em português de outro nicho.
update public.crm_stages
   set agent_stage_hint = 'won'
 where is_won and agent_stage_hint is null;

update public.crm_stages
   set agent_stage_hint = 'lost'
 where is_lost and agent_stage_hint is null;

-- ANALYZE: `ALTER TABLE` deixa o planner sem estatística e ele passa a errar a
-- escolha de índice em consultas de crm_leads (medido no G4-04). Custa
-- milissegundos numa tabela vazia.
analyze public.crm_leads;
-- ---- intent router: ai_routers/members/decisions + stickiness (migration 0085) ----

-- 0085: Intent Router (Fase 3 do épico harness — spec 2026-07-23).
-- Um router pluga num channel_session e roteia a conversa para o agente cuja
-- intenção declarada casa com a mensagem. Tabelas EDITÁVEIS (não versão+ponteiro):
-- mutação é auditada por trigger, como ai_agents.

create table if not exists ai_routers (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  name text not null check (length(name) > 0),
  channel_session_id uuid not null references channel_sessions(id) on delete cascade,
  is_active boolean not null default true,
  config jsonb not null default jsonb_build_object(
    'classifier_model', 'claude-haiku-4-5',
    'sticky', true,
    'min_confidence', 0.6
  ),
  fallback_agent_id uuid references ai_agents(id) on delete set null,
  created_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Um router ativo por sessão de canal (dois routers disputando o mesmo número
-- seria ambiguidade de roteamento — o índice parcial impede).
create unique index if not exists uniq_ai_routers_active_session
  on ai_routers (channel_session_id) where is_active;

create table if not exists ai_router_members (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  router_id uuid not null references ai_routers(id) on delete cascade,
  agent_id uuid not null references ai_agents(id) on delete cascade,
  intent_name text not null check (length(intent_name) > 0),
  intent_description text not null check (length(intent_description) > 0),
  examples text[] not null default '{}',
  position integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (router_id, intent_name)
);

create index if not exists idx_ai_router_members_router
  on ai_router_members (router_id, position);

-- Telemetria de decisão (append-only, SEM PII — o texto do lead nunca entra aqui).
create table if not exists ai_router_decisions (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  router_id uuid references ai_routers(id) on delete set null,
  conversation_id uuid,
  intent_name text,
  confidence numeric(4,3),
  agent_id uuid references ai_agents(id) on delete set null,
  outcome text not null check (outcome in ('classified', 'sticky', 'reclassified', 'fallback', 'no_match', 'classifier_failed')),
  job_id uuid,
  created_at timestamptz not null default now()
);

create index if not exists idx_ai_router_decisions_org_created
  on ai_router_decisions (organization_id, created_at);
create index if not exists idx_ai_router_decisions_router
  on ai_router_decisions (router_id, created_at);

-- Stickiness por conversa: qual agente o router entregou e qual intenção.
alter table conversations add column if not exists active_ai_agent_id uuid references ai_agents(id) on delete set null;
alter table conversations add column if not exists active_intent text;
alter table conversations add column if not exists active_agent_set_at timestamptz;

-- Triggers: audit de mutação + updated_at (padrão de ai_agents).
drop trigger if exists trg_ai_routers_audit on ai_routers;
create trigger trg_ai_routers_audit
  after insert or update or delete on ai_routers
  for each row execute function fn_audit_log_row();
drop trigger if exists trg_ai_routers_updated_at on ai_routers;
create trigger trg_ai_routers_updated_at
  before update on ai_routers
  for each row execute function fn_set_updated_at();

drop trigger if exists trg_ai_router_members_audit on ai_router_members;
create trigger trg_ai_router_members_audit
  after insert or update or delete on ai_router_members
  for each row execute function fn_audit_log_row();
drop trigger if exists trg_ai_router_members_updated_at on ai_router_members;
create trigger trg_ai_router_members_updated_at
  before update on ai_router_members
  for each row execute function fn_set_updated_at();

-- RLS (mesmo shape do loop tenant_isolation_* do baseline).
do $$
declare t text;
begin
  foreach t in array array['ai_routers', 'ai_router_members', 'ai_router_decisions'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists tenant_isolation_%s_all on public.%I', t, t);
    execute format(
      'create policy tenant_isolation_%s_all on public.%I for all
         using (organization_id in (select * from public.fn_user_org_ids()))
         with check (organization_id in (select * from public.fn_user_org_ids()))',
      t, t
    );
    execute format('revoke all on public.%I from anon', t);
  end loop;
end $$;

-- ---- knowledge_searches: telemetria de busca de conhecimento (migration 0086) ----

-- 0086 — telemetria de busca de conhecimento (Fase 4 do épico do Harness)
--
-- POR QUE UMA TABELA E NÃO `metrics`: a pergunta que o painel precisa responder
-- é "quantas buscas QUASE acertaram", e ela exige o `top_score` da busca ao lado
-- do `threshold` que estava valendo naquele momento. Métrica agregada perde
-- exatamente essa distância, que é o número que vira ação.
--
-- SEM PII, pelo mesmo contrato de `ai_router_decisions` (0085): não gravamos o
-- texto da pergunta. `hits`/`top_score` respondem à pergunta do painel sem
-- carregar conteúdo de conversa para uma tabela de telemetria de retenção longa.

create table if not exists knowledge_searches (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  job_id uuid,
  kb_version_id uuid,
  -- Quantos chunks passaram do limiar. 0 = o agente perguntou e a base não tinha.
  hits int not null default 0,
  -- Similaridade do MELHOR candidato, mesmo que abaixo do limiar. É o que
  -- distingue "a base não tem isso" (top_score baixo) de "a base tem e o limiar
  -- cortou" (top_score logo abaixo do threshold).
  top_score numeric,
  -- O limiar vigente na busca. Guardado junto porque ele é configurável por
  -- agente: comparar `top_score` com o limiar de HOJE mentiria sobre buscas de
  -- ontem.
  threshold numeric not null,
  created_at timestamptz not null default now()
);

create index if not exists idx_knowledge_searches_org_created
  on knowledge_searches (organization_id, created_at desc);

alter table knowledge_searches enable row level security;

drop policy if exists tenant_isolation_knowledge_searches_all on knowledge_searches;
create policy tenant_isolation_knowledge_searches_all on knowledge_searches
  for all
  using (organization_id in (select fn_user_org_ids()))
  with check (organization_id in (select fn_user_org_ids()));

-- Defesa em profundidade, mesmo contrato da 0085: a policy já devolve zero linha
-- para JWT anônimo (auth.uid() null => fn_user_org_ids() vazio), mas o grant que
-- o Supabase concede por default privilege não tem razão de existir aqui — esta
-- tabela nunca é lida sem sessão. Idempotente: revogar o que não está lá é no-op.
revoke all on public.knowledge_searches from anon;

-- ---- atualização self-service pela UI (migration 0089) ----
--
-- Duas tabelas de INSTÂNCIA (sem organization_id): descrevem o servidor, não o
-- inquilino. Sem policy de RLS de propósito — com RLS habilitada e zero policy,
-- `anon` e `authenticated` não leem nada pelo PostgREST; o acesso passa só pelas
-- rotas /api/v1/system/*, que usam service role e checam is_platform_admin.
create table if not exists public.system_version (
  id                  smallint primary key default 1 check (id = 1),
  current_version     text not null default '',
  current_sha         text not null default '',
  off_release         boolean not null default false,
  latest_version      text not null default '',
  changelog_raw       text not null default '',
  agent_last_seen_at  timestamptz,
  update_requested_at timestamptz,
  update_requested_by uuid references auth.users(id) on delete set null,
  updated_at          timestamptz not null default now()
);
comment on table public.system_version is
  'Singleton: versão instalada e disponível desta instância. Escrito pelo agente do host.';
insert into public.system_version (id) values (1) on conflict (id) do nothing;
create table if not exists public.system_update_runs (
  id            uuid primary key default gen_random_uuid(),
  from_version  text not null default '',
  to_version    text not null default '',
  status        text not null default 'dispatched'
                check (status in ('dispatched','success','failed','failed_rolled_back')),
  last_step     text check (last_step in ('backup','codigo','banco')),
  requested_by  uuid references auth.users(id) on delete set null,
  dispatched_at timestamptz not null default now(),
  finished_at   timestamptz,
  log_tail      text not null default ''
);
comment on table public.system_update_runs is
  'Histórico append de atualizações disparadas pela UI. status/last_step espelham RunStatus/RunStep em lib/system/update-run.ts.';
create index if not exists idx_system_update_runs_dispatched
  on public.system_update_runs (dispatched_at desc);
alter table public.system_version    enable row level security;
alter table public.system_update_runs enable row level security;

-- ---- índice único parcial: no máximo 1 run "dispatched" por vez (migration 0090) ----
--
-- Dedup defensivo ANTES da constraint (clone com dado inconsistente não pode
-- quebrar o update.sh): mantém só a linha "dispatched" mais recente, marca
-- as demais como failed.
with ranked as (
  select id, row_number() over (order by dispatched_at desc) as rn
  from public.system_update_runs
  where status = 'dispatched'
)
update public.system_update_runs
set status = 'failed', finished_at = coalesce(finished_at, now())
where id in (select id from ranked where rn > 1);

create unique index if not exists uniq_system_update_runs_dispatched
  on public.system_update_runs (status)
  where status = 'dispatched';

-- ---- acentos nas etapas padrão do funil (migration 0092) ----
-- O seed do funil "Pedidos" criava "Em separacao" e "Pos-venda" sem acento —
-- nomes visíveis no quadro principal, a tela mais usada do CRM. O seed acima já
-- nasce corrigido; este bloco cura quem instalou antes. Idempotente e seguro:
-- só casa com o nome padrão intacto, então tenant que renomeou a etapa não é
-- tocado.
update public.crm_stages set name = 'Em separação' where name = 'Em separacao';
update public.crm_stages set name = 'Pós-venda'    where name = 'Pos-venda';

-- ---- channel provider (migration 0087) ----
-- O canal deixa de ser suposto. Até aqui o sistema INTEIRO supunha WAHA (o
-- handler de envio chamava `getAdapter("waha")` com literal; o ctx de produção
-- do `before_send` fixava `provider: 'waha'`), e supor o canal é o que impede o
-- seam de existir.
--
-- Tagged union, não flag: `provider` sozinho aceitaria uma sessão `meta_cloud`
-- sem `meta_phone_number_id` e uma `waha` sem `waha_session_name` — as duas
-- irresolvíveis na hora do envio, descobertas em runtime com a mensagem do
-- cliente já aceita. O CHECK move a descoberta para o INSERT.
--
-- `waha_session_name` perde o NOT NULL porque ele É o identificador de um dos
-- ramos da união; obrigatório, `meta_cloud` seria inexprimível. A UNIQUE dele
-- continua valendo (NULLs são distintos no Postgres).
--
-- NÃO cria índice único de (organization_id, phone_number): a trava já existe
-- desde o snapshot — `channel_sessions_phone_per_org_unique ... DEFERRABLE
-- INITIALLY DEFERRED` — e já responde a "um número vive em UM provider", porque
-- não olha o provider. Duplicá-la custaria checagem em toda escrita e colocaria
-- uma trava NÃO-deferível ao lado de uma deferível, quebrando no meio qualquer
-- transação que hoje troca números entre sessões.
--
-- Auto-curativo para o `update.sh` de clone: o default preenche as linhas
-- existentes no mesmo ALTER e `waha_session_name` era NOT NULL antes desta
-- mudança — então TODA linha pré-existente já satisfaz o ramo 'waha' quando o
-- CHECK nasce. Não há dado a deduplicar antes da constraint.
alter table public.channel_sessions
  add column if not exists provider text not null default 'waha',
  add column if not exists meta_phone_number_id text,
  add column if not exists meta_waba_id text,
  add column if not exists meta_token_encrypted bytea;

alter table public.channel_sessions alter column waha_session_name drop not null;

-- (constraints channel_sessions_provider_check e channel_sessions_provider_ref_check:
--  definidas uma vez só, no fim deste arquivo, com o vocabulário FINAL — regra de
--  `tests/unit/baseline-constraint-reconstruida.test.ts`. Reconstruí-las aqui com a
--  lista de dois providers faria o `update.sh` de um clone que já tem o terceiro
--  falhar ao re-aplicar, e deixaria a tabela sem constraint entre o drop e o add
--  que funciona.)

-- ---- vocabulário do terceiro canal (migration 0131) ----
-- Espelho idempotente da 0116. Racional completo no arquivo da migration; o que
-- importa aqui é POR QUE os dois CHECKs são recriados em vez de criados com
-- `exception when duplicate_object`: os blocos acima já os criaram na versão de
-- DOIS providers, e num clone que roda `update.sh` eles JÁ EXISTEM. O
-- `duplicate_object` engoliria a versão nova em silêncio e o banco ficaria
-- recusando a sessão do canal novo com o script tendo passado verde — a
-- falha-em-verde que a doutrina do self-host proíbe.
--
-- Ordem importa: a coluna nasce ANTES do CHECK que a referencia, e nullable,
-- então nenhuma linha existente a viola. Toda linha pré-existente tem provider
-- 'waha' ou 'meta_cloud' e já satisfaz o ramo correspondente — nada a
-- deduplicar antes das constraints.
alter table public.channel_sessions
  add column if not exists zernio_account_id text;

alter table public.channel_sessions
  drop constraint if exists channel_sessions_provider_check;

alter table public.channel_sessions
  add constraint channel_sessions_provider_check
  check (provider = any (array['waha'::text, 'meta_cloud'::text, 'zernio'::text]));

alter table public.channel_sessions
  drop constraint if exists channel_sessions_provider_ref_check;

alter table public.channel_sessions
  add constraint channel_sessions_provider_ref_check check (
    (provider = 'waha'       and waha_session_name    is not null) or
    (provider = 'meta_cloud' and meta_phone_number_id is not null) or
    (provider = 'zernio'     and zernio_account_id    is not null)
  );

comment on column public.channel_sessions.zernio_account_id is
  'Identificador da conta conectada NO INTERMEDIÁRIO (accountId), não o phone_number_id da Meta. É o que endereça envio e webhook. Espelhado em lib/channels/session-ref.ts.';

-- ---- o que falta para o terceiro canal ENVIAR (migration 0132) ----
-- Espelho idempotente da 0117. Racional completo no arquivo da migration.
--
-- `provider_conversation_id`: os dois canais existentes DERIVAM o destinatário
-- do contato (chatId ou E.164). Este não — quem endereça é um id de 24 hex que
-- o intermediário inventa e devolve pelo webhook. Sem guardá-lo não há como
-- responder dentro da janela de 24h, porque o endpoint que aceita telefone
-- exige template. Nome genérico: é o mesmo conceito para qualquer provider que
-- enderece por thread própria, e carimbar nome de provider numa tabela que hoje
-- não tem nenhum seria dívida gratuita.
--
-- As duas colunas nascem NULLABLE e sem constraint nova: nenhuma linha
-- existente as viola, então não há dado a corrigir antes — o `update.sh` de um
-- clone com dados aplica isto sem tocar em nada.
alter table public.conversations
  add column if not exists provider_conversation_id text;

comment on column public.conversations.provider_conversation_id is
  'Id que o PROVIDER dá a esta thread, quando ele endereça por thread própria em vez de por telefone. Chega pelo webhook de mensagem recebida. NULL = provider endereça por telefone (WAHA, oficial) ou ainda não houve primeiro contato.';

create index if not exists idx_conversations_provider_conversation_id
  on public.conversations (organization_id, provider_conversation_id)
  where provider_conversation_id is not null;

alter table public.channel_sessions
  add column if not exists zernio_token_encrypted bytea;

comment on column public.channel_sessions.zernio_token_encrypted is
  'API key do intermediário, cifrada por fn_encrypt_oauth. Por SESSÃO (não por instalação) — mesma decisão da 0087 para o canal oficial.';

-- ---- carimbo do lookup de telefone (migration 0119) ----
-- Espelho idempotente da 0119. Racional completo no arquivo da migration.
--
-- O canal identifica quem escreve por id opaco, e a tradução para telefone é
-- povoada por ATIVIDADE — hoje não sabe, semana que vem talvez. Sem carimbar a
-- tentativa, a varredura reprocessaria sempre os mesmos primeiros N e os do fim
-- da fila nunca seriam perguntados.
--
-- NULLABLE de propósito: NULL = nunca perguntado; com valor e telefone ainda
-- nulo = o canal não sabia na ocasião. Um `not null default now()` colapsaria
-- os dois e faria contato novo nascer como "já tentado".
alter table public.contacts
  add column if not exists phone_lookup_at timestamptz;

comment on column public.contacts.phone_lookup_at is
  'Última vez que se PERGUNTOU ao canal o telefone por trás da identidade opaca. NULL = nunca perguntado. Com valor e phone_number ainda null = o canal não sabia na ocasião.';

create index if not exists idx_contacts_phone_lookup_pendente
  on public.contacts (organization_id, phone_lookup_at nulls first)
  where phone_number is null;

comment on column public.channel_sessions.provider is
  'Canal desta sessão. Vocabulário espelhado em lib/channels/types.ts → ChannelProvider (cobrado por tests/invariants/vocabulario-banco-x-typescript.test.ts).';

-- ---- meta templates (migration 0088) ----
-- Espelho idempotente da migration 0088. Racional completo no arquivo da
-- migration; aqui fica o que o install.sh/update.sh precisa executar.

create table if not exists public.meta_templates (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  waba_id text not null,
  name text not null,
  language text not null,
  status text not null,                 -- APPROVED | PENDING | REJECTED | PAUSED | DISABLED
  category text,
  rejected_reason text,
  quality_score text,
  -- Payload de `components` como a Meta o devolveu. É a ENTRADA de
  -- deriveTemplateContract; guardar o derivado seria a segunda fonte da verdade
  -- que esta fase inteira existe para eliminar.
  components jsonb not null,
  -- sha256 do contrato DERIVADO (não do jsonb cru): muda quando parâmetro muda,
  -- não muda quando alguém corrige uma vírgula no texto.
  contract_hash text not null,
  parameter_format text not null default 'POSITIONAL',
  synced_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

do $$ begin
  alter table public.meta_templates
    add constraint meta_templates_parameter_format_check
    check (parameter_format in ('POSITIONAL', 'NAMED'));
exception when duplicate_object then null; end $$;

-- COMMENTs ficam no banco: aparecem em `\d+` e no Supabase Studio, onde quem
-- inspeciona a tabela não tem este arquivo à mão.
comment on table public.meta_templates is
  'Espelho local dos templates hospedados na Meta (migration 0088). Derivado, nunca autoritativo: o schema vive na Meta. contract_hash sai de lib/channels/meta/contract-hash.ts e é a âncora da trava por obsolescência.';
comment on column public.meta_templates.status is
  'Vocabulário ABERTO da Meta — deliberadamente SEM CHECK (ela cria estado novo sem avisar; CHECK quebraria o update.sh do clone). Espelhado em lib/channels/meta/template-sync.ts.';
comment on column public.meta_templates.contract_hash is
  'SHA-256 do contrato DERIVADO (slots + parameter_format), não do JSON cru. Config de disparo guarda este hash; divergência = config obsoleta.';
comment on column public.meta_templates.parameter_format is
  'Valor NORMALIZADO por deriveTemplateContract, não o cru da Meta — por isso TEM CHECK, ao contrário de status.';

create unique index if not exists meta_templates_org_waba_name_lang_uniq
  on public.meta_templates (organization_id, waba_id, name, language);

-- `name` no fim serve a listagem ordenada da tela sem sort extra (índice dele,
-- superset do meu — combinado em vez de escolhido).
create index if not exists meta_templates_org_status_idx
  on public.meta_templates (organization_id, status, name);

alter table public.meta_templates enable row level security;

drop policy if exists tenant_isolation_meta_templates_all on public.meta_templates;
create policy tenant_isolation_meta_templates_all on public.meta_templates
  for all
  using (organization_id in (select public.fn_user_org_ids()))
  with check (organization_id in (select public.fn_user_org_ids()));

-- ---- message type: template (migration 0091) ----
-- Espelho idempotente. Racional completo no arquivo da migration: `template` NAO
-- podia ser gravado como 'text' porque o tipo e a unica coluna que carrega custo
-- (template e cobrado por entrega), conformidade de janela, e o que o contato viu.
-- Backfill: nenhum por construcao — o conjunto antigo e subconjunto do novo.
--
-- ÚNICO bloco que reconstrói `messages_type_check` no baseline (doutrina de
-- `tests/unit/baseline-constraint-reconstruida.test.ts`) — migration que só
-- AMPLIA o vocabulário edita este array, não abre um novo `drop`/`add`. O
-- valor `button` (migration 0170) já está incluído aqui por isso mesmo.

do $$ begin
  alter table public.messages drop constraint if exists messages_type_check;
  alter table public.messages add constraint messages_type_check
    check (type = any (array[
      'text', 'image', 'video', 'audio', 'document', 'sticker',
      'location', 'contact', 'reaction', 'system',
      -- envio de template aprovado (canal oficial, fora da janela de 24h) — 0091
      'template',
      -- resposta a botão de resposta rápida de template — 0170
      'button'
    ]));
end $$;

-- Nome do template disparado. Fica em coluna, não só em `metadata`, porque é o que
-- responde "quanto gastei com o template X?" sem varrer jsonb — e porque `metadata`
-- é vocabulário aberto por desenho, o que tornaria a consulta uma aposta.
alter table public.messages
  add column if not exists template_name text,
  add column if not exists template_language text;

comment on column public.messages.template_name is
  'Nome do template da Meta quando type = template. Null nos demais tipos. Em coluna (não em metadata) porque é a chave de custo e de auditoria de janela.';

create index if not exists messages_template_idx
  on public.messages (organization_id, template_name)
  where template_name is not null;
-- ---- "não consegui comparar" não é "está em dia" (migration 0093) ----
--
-- Sem esta coluna, o agente que falha ao comparar (clone raso sem conseguir
-- completar a história) simplesmente não anuncia versão nova, e a tela lê a
-- ausência como boa notícia — informando "é a mais recente" a uma instalação
-- atrasada. Idempotente: `add column if not exists` com default.
alter table public.system_version
  add column if not exists compare_failed boolean not null default false;
comment on column public.system_version.compare_failed is
  'true quando o agente do host não conseguiu comparar a versão instalada com a última publicada (ex.: clone raso sem conseguir completar a história). A tela mostra "não consegui checar", nunca "você está em dia".';

-- ---- distingue "à frente da publicada" de "nunca houve publicada" (migration 0094) ----
--
-- Sem esta coluna, um fork sem nenhuma tag `v*` recebia a MESMA combinação
-- (off_release=true, latest_version='', compare_failed=false) de uma
-- instalação que já contém a última tag publicada — e a tela afirmava "você
-- está à frente da versão publicada" sem versão publicada nenhuma existir.
-- Default `true` preserva o comportamento anterior para agentes antigos.
alter table public.system_version
  add column if not exists has_known_release boolean not null default true;
comment on column public.system_version.has_known_release is
  'false quando o agente do host nunca viu nenhuma tag v* no repositório (fork sem releases). Default true preserva o comportamento anterior para agentes antigos que ainda não enviam este campo.';

-- ---- orçamento de IA conta o runtime real (migration 0095) ----
-- O gatilho de consumo existia só em ai_invocations (workers legados); o
-- agent-engine grava em llm_calls, então o contador ficava zerado e o alarme
-- de 80% / pausa em 100% nunca disparavam. Idempotente.
drop trigger if exists trg_llm_calls_budget on public.llm_calls;
create trigger trg_llm_calls_budget
  after insert on public.llm_calls
  for each row execute function public.fn_update_budget_consumption();

-- ESTE RECOMPUTO NÃO É O QUE VALE, e não dá para consertá-lo aqui. Desde a 0130
-- as linhas de `ai_invocations` são copiadas para `llm_calls`, então somar as
-- duas tabelas inteiras conta a MESMA linha duas vezes; a correção precisa da
-- coluna `legacy_invocation_id`, que só nasce lá embaixo, no bloco da 0130 —
-- referenciá-la aqui derruba o install com `column c2.legacy_invocation_id does
-- not exist` (medido). Quem dá a última palavra é o bloco da migration 0140,
-- depois do backfill: ele ATRIBUI o gasto real do mês, contando cada linha uma
-- vez só, e o valor deste bloco é sobrescrito.
insert into public.ai_budgets (organization_id, current_month_consumed_cents)
select o.id,
       coalesce((select sum(cost_cents) from public.llm_calls c
                 where c.organization_id = o.id and c.created_at >= date_trunc('month', now())), 0)
     + coalesce((select sum(cost_cents) from public.ai_invocations i
                 where i.organization_id = o.id and i.created_at >= date_trunc('month', now())), 0)
from public.organizations o
on conflict (organization_id) do update
set current_month_consumed_cents = excluded.current_month_consumed_cents,
    updated_at = now();

-- ---- modelo de LLM padrão da organização (migration 0096) ----
-- Sem isto o caminho GENÉRICO do turno (documentado em resolve-turn-agent.ts)
-- fica sem modelo e o turno morre com 'modelo LLM não definido'. Idempotente.
update public.organizations o
set settings = jsonb_set(
      coalesce(o.settings, '{}'::jsonb),
      '{llm}',
      coalesce(o.settings->'llm', '{}'::jsonb)
        || jsonb_build_object(
             'provider', coalesce(o.settings->'llm'->>'provider', 'anthropic'),
             'default_model', coalesce(
               (select m.model_id from public.ai_models m
                where m.provider = coalesce(o.settings->'llm'->>'provider', 'anthropic')
                  and m.is_default_for_provider
                  and m.deprecated_at is null
                limit 1),
               'claude-sonnet-4-6'
             )
           ),
      true
    )
where coalesce(o.settings->'llm'->>'default_model', '') = '';

-- Organização nova já nasce configurada: o mesmo seed que cria o funil padrão
-- passa a semear o modelo.
CREATE OR REPLACE FUNCTION "public"."fn_seed_org_llm_defaults"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    SET "search_path" TO 'public', 'pg_temp'
    AS $$
begin
  if coalesce(new.settings->'llm'->>'default_model', '') = '' then
    new.settings := jsonb_set(
      coalesce(new.settings, '{}'::jsonb),
      '{llm}',
      coalesce(new.settings->'llm', '{}'::jsonb)
        || jsonb_build_object(
             'provider', 'anthropic',
             'default_model', coalesce(
               (select m.model_id from public.ai_models m
                where m.provider = 'anthropic' and m.is_default_for_provider
                  and m.deprecated_at is null limit 1),
               'claude-sonnet-4-6'
             )
           ),
      true
    );
  end if;
  return new;
end;
$$;

drop trigger if exists trg_seed_org_llm_defaults on public.organizations;
create trigger trg_seed_org_llm_defaults
  before insert on public.organizations
  for each row execute function public.fn_seed_org_llm_defaults();

-- ---- limiar do RAG calibrado (migration 0097) ----
-- 0.72 descartava toda parafrase; medido: relevante 0.49-0.85, irrelevante 0.27.
alter table public.ai_agents
  alter column config set default jsonb_build_object(
    'temperature', 0.3, 'max_tokens', 1024, 'rag_top_k', 5,
    'rag_similarity_threshold', 0.40, 'context_message_window', 20,
    'confidence_threshold', 0.55, 'sentiment_threshold', 0.3,
    'zero_data_retention', false);

-- Cura quem está com o padrão antigo INTACTO. Quem já ajustou o valor na mão
-- não é tocado.
update public.ai_agents
set config = jsonb_set(config, '{rag_similarity_threshold}', '0.40'::jsonb)
where (config->>'rag_similarity_threshold')::numeric = 0.72;

-- Default da função de busca, para quem chama sem passar o limiar.
CREATE OR REPLACE FUNCTION "public"."retrieve_top_k_chunks"("p_organization_id" "uuid", "p_kb_version_id" "uuid", "p_embedding" "public"."vector", "p_k" integer DEFAULT 5, "p_threshold" real DEFAULT 0.40) RETURNS TABLE("chunk_id" "uuid", "knowledge_source_id" "uuid", "content" "text", "similarity" real, "metadata" "jsonb")
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $$
  select
    c.id as chunk_id,
    c.knowledge_source_id,
    c.content,
    (1 - (c.embedding <=> p_embedding))::real as similarity,
    c.metadata
  from public.ai_chunks c
  where c.organization_id = p_organization_id
    and c.kb_version_id   = p_kb_version_id
    and (1 - (c.embedding <=> p_embedding)) >= p_threshold
  order by c.embedding <=> p_embedding asc
  limit greatest(p_k, 0);
$$;

-- ---- idioma do contato (migration 0098) ----
-- O ai-response-worker seleciona contacts.locale e o prompt usa {{contact_locale}},
-- mas a coluna nunca existiu no snapshot: em toda instalação self-host o PostgREST
-- respondia "column contacts_1.locale does not exist" e o worker pulava TODA
-- conversa, com o erro escondido num log de nível info.
-- NULL = herda o padrão da organização (o código resolve com fallback pt-BR).
-- Sem CHECK: locale é vocabulário aberto; constraint aqui quebraria o update.sh
-- de clones com valores legados.
alter table public.contacts
  add column if not exists locale text;

comment on column public.contacts.locale is
  'Idioma preferido do contato (ex.: pt-BR, es-PY). NULL = herda o padrão da organização; o código resolve com fallback pt-BR.';
-- ---- foto de perfil do contato (migration 0099) ----
-- O WAHA devolve a foto como URL assinada do CDN do WhatsApp, com validade de
-- ~9 dias (medido). Guardar a URL crua faria todo avatar quebrar em uma semana,
-- em silêncio. Por isso o arquivo vai para o bucket whatsapp-media e aqui fica
-- só o CAMINHO — mesmo padrão de messages.media_storage_path. É também o que
-- torna a LGPD cumprível: foto é dado pessoal e some na anonimização, o que só
-- se garante sobre arquivo próprio.
alter table public.contacts
  add column if not exists avatar_storage_path text,
  add column if not exists avatar_updated_at   timestamptz;

comment on column public.contacts.avatar_storage_path is
  'Caminho da foto de perfil no bucket whatsapp-media. NULL = sem foto. Guardamos o arquivo, não a URL do WhatsApp, que expira em ~9 dias.';
comment on column public.contacts.avatar_updated_at is
  'Quando a foto foi buscada pela última vez. NULL = nunca tentado. Usado pelo cron de refresh para escolher quem revisitar.';

-- Índice PARCIAL, e não composto liderado por organization_id: a varredura do
-- cron não filtra organização nenhuma (varre a plataforma inteira), então com a
-- coluna líder irrestrita o planner não percorre em ordem de avatar_updated_at e
-- cai em seq scan + top-N sort. Medido em pg17 com 20.000 contatos, 17.665
-- elegíveis, melhor de 3:  composto 10,272 ms · parcial 0,090 ms (114x), e o
-- parcial ocupa 160 kB porque só indexa quem o cron pode escolher.
-- O predicado de data fica fora do WHERE: now() não é imutável e o Postgres
-- recusa. Não faz falta — os NULL vêm primeiro e o Index Scan para nas 25.
-- O drop é auto-curativo e só dispara em quem tenha a versão composta: em banco
-- novo, e na re-aplicação do update.sh, o bloco é no-op (nada é reconstruído).
do $$
begin
  if exists (
    select 1 from pg_indexes
    where schemaname = 'public'
      and indexname  = 'idx_contacts_avatar_refresh'
      and indexdef ilike '%organization_id%'
  ) then
    execute 'drop index public.idx_contacts_avatar_refresh';
  end if;
end
$$;

create index if not exists idx_contacts_avatar_refresh
  on public.contacts (avatar_updated_at nulls first)
  where wa_identity is not null and is_anonymized = false;


-- ---- autoria da configuração da operação (migration 0101) ----
-- Quem mexeu na CONFIGURAÇÃO, ao lado do estado que mudou.
--
-- ⚠️ POR QUE EXISTE. Até o agente de IA ganhar mãos sobre a operação (épico IA
-- 360), toda mudança em etapa de funil, entrada automática de contatos e regra
-- automática vinha de uma pessoa `manager+` — quem olhava a tela era, por
-- construção, quem tinha mudado. Uma regra automática ligada pelo assistente
-- muda o comportamento do sistema quando ninguém está olhando: sem esta coluna,
-- a tela mostra "Ativa" e não diz mais nada. O `api_audit_log` registra, mas
-- nenhuma tela de configuração o lê — e log que não aparece é log morto
-- (docs/doctrine/sistema-vivo.md, invariante 3).
--
-- ⚠️ NÃO HÁ COLUNA DE "QUAL AGENTE", E É DELIBERADO: `Actor.id` para `ai_agent`
-- ainda não é chave estável de agente nos três caminhos — `lib/mcp/auth.ts`
-- devolve o id do RUN ou do TOKEN no caminho do cliente MCP externo —, então uma
-- FK para `ai_agents(id)` recusaria a escrita com 23503 justamente ali.
--
-- Idempotente e auto-curativo: colunas nullable, sem backfill (linha antiga fica
-- com autoria desconhecida, que é a verdade sobre ela). O CHECK viaja inline no
-- `add column if not exists` — em banco que já tem a coluna o comando inteiro é
-- no-op, que é o que o `update.sh` do clone precisa.

alter table public.crm_stages
  add column if not exists last_change_actor_kind text
  check (last_change_actor_kind in ('user','ai','system'));

alter table public.crm_stages
  add column if not exists last_change_at timestamptz;

alter table public.webhook_sources
  add column if not exists last_change_actor_kind text
  check (last_change_actor_kind in ('user','ai','system'));

alter table public.webhook_sources
  add column if not exists last_change_at timestamptz;

alter table public.automation_rules
  add column if not exists last_change_actor_kind text
  check (last_change_actor_kind in ('user','ai','system'));

alter table public.automation_rules
  add column if not exists last_change_at timestamptz;

comment on column public.crm_stages.last_change_actor_kind is
  'Espécie de quem fez a última mudança de configuração desta etapa: user | ai | system. NULL = anterior à 0101.';
comment on column public.webhook_sources.last_change_actor_kind is
  'Espécie de quem fez a última mudança nesta entrada automática de contatos: user | ai | system. NULL = anterior à 0101.';
comment on column public.automation_rules.last_change_actor_kind is
  'Espécie de quem ligou/desligou/editou esta regra por último: user | ai | system. NULL = anterior à 0101.';



notify pgrst, 'reload schema';

-- ---- uso das capacidades do agente (migration 0103) ----
-- Toda chamada de tool do agente já era auditada em api_audit_log
-- (action='mcp.tool_called') e NENHUMA tela lia — log invisível é log morto
-- (invariante 3 da doutrina do sistema vivo). Esta função é o leitor.
--
-- Vive no banco porque não há FK entre api_audit_log e ai_agent_runs: amarrar os
-- dois no Node exigiria mandar de volta os ids de ~9.000 runs mensais de um
-- tenant PME num in(...). O elo é api_audit_log.request_id = ai_agent_runs.id (o
-- runtime usa o id do run como requestId do McpContext); request_id é text, daí
-- o cast.
--
-- A janela é aplicada nos DOIS lados (r.started_at e a.created_at): os runs saem
-- de ai_agent_runs_agent_idx, e a data no audit deixa o planner cortar por
-- idx_audit_action_time em vez de varrer uma tabela que retém 5 anos. Medido em
-- pg17 com 708.020 linhas de audit (10,2% tool calls) e 36.000 runs, melhor de
-- 3: sem a janela no audit 345,7 ms · com a janela 224,0 ms · com um índice
-- parcial dedicado 165,0 ms — o índice NÃO foi adotado, porque api_audit_log é
-- append-only de escrita altíssima e 60 ms numa aba não pagam manutenção de
-- índice em todo INSERT.
--
-- em_teste separa o que veio de execução de teste (is_dry_run): sem isso a tela
-- diria "usada 4 vezes" quando as 4 foram o dono clicando em Testar.
--
-- security invoker: pelo service role (rota já resolve a org do cookie) a RLS não
-- se aplica; por usuário autenticado, audit_log_select continua exigindo admin.
create or replace function public.fn_agent_tool_usage(
  p_organization_id uuid,
  p_agent_id        uuid,
  p_since           timestamptz
)
returns table (
  tool_name  text,
  total      bigint,
  falhas     bigint,
  em_teste   bigint,
  ultima_vez timestamptz
)
language sql
stable
security invoker
set search_path = public
as $$
  select
    a.metadata->>'tool_name'                                          as tool_name,
    count(*)::bigint                                                  as total,
    count(*) filter (where a.metadata->>'success' = 'false')::bigint   as falhas,
    count(*) filter (where r.is_dry_run)::bigint                       as em_teste,
    max(a.created_at)                                                 as ultima_vez
  from public.ai_agent_runs r
  join public.api_audit_log a
    on  a.request_id      = r.id::text
    and a.action          = 'mcp.tool_called'
    and a.organization_id = p_organization_id
    and a.created_at     >= p_since
  where r.organization_id = p_organization_id
    and r.agent_id        = p_agent_id
    and r.started_at     >= p_since
    and a.metadata->>'tool_name' is not null
  group by 1
$$;

comment on function public.fn_agent_tool_usage(uuid, uuid, timestamptz) is
  'Uso das capacidades (tools MCP) de um agente: total, falhas, quantos vieram de execução de teste e a última vez. Elo audit<->run é api_audit_log.request_id = ai_agent_runs.id.';

grant execute on function public.fn_agent_tool_usage(uuid, uuid, timestamptz)
  to authenticated, service_role;
-- ---- retorno cancelado ≠ retorno disparado (migration 0102) ----------------
-- `cron_jobs.enabled = false` significa DUAS coisas: o one-shot disparou ou
-- alguém desmarcou. Enquanto forem a mesma linha no banco, o agente não sabe, ao
-- retomar, que o humano cancelou o retorno — o invariante 2 da doutrina
-- (continuidade humano→IA) fica pela metade — e a fila mostra "concluída" para
-- um retorno que ninguém executou.
--
-- Sem backfill: as linhas antigas ficam com `cancelled_at` nulo porque essa é a
-- verdade disponível. Não se sabe quais foram canceladas antes desta coluna
-- existir, e chutar seria gravar ficção em histórico.
alter table public.cron_jobs
  add column if not exists cancelled_at  timestamptz,
  add column if not exists cancel_reason text;

comment on column public.cron_jobs.cancelled_at is
  'Quando o retorno foi desmarcado. NULL = nunca cancelado (disparou ou ainda vai disparar). Distingue cancelado de disparado, que enabled=false sozinho não distingue.';
comment on column public.cron_jobs.cancel_reason is
  'Por que foi desmarcado, em texto curto e sem PII. Mesmo vocabulário de followup_enrollments.cancel_reason.';

create index if not exists idx_cron_jobs_retorno_vivo
  on public.cron_jobs (organization_id, contact_id, next_run_at)
  where enabled = true and job_kind = 'followup_turn';
-- ---- agent_case_events.kind ganha 'agent_noted' (migration 0100) ----
-- O agente conseguia ABRIR um chamado e nada mais: não havia valor honesto no
-- CHECK para "o agente registrou o que aconteceu depois" ('lead_provided' é a
-- informação que o LEAD deu, 'human_replied' é a pessoa). Sem esse registro, o
-- atendente seguinte que abre o chamado começa do zero.
-- Idempotente e auto-curativo: a lista só CRESCE, então nenhuma linha existente
-- viola a constraint nova e não há dado a corrigir antes de criá-la.
alter table public.agent_case_events
  drop constraint if exists agent_case_events_kind_check;

alter table public.agent_case_events
  add constraint agent_case_events_kind_check check (kind in (
    'opened',
    'human_replied',
    'lead_asked',
    'lead_provided',
    'lead_unresponsive',
    'resolved',
    'escalated',
    'cancelled',
    'agent_noted'
  ));

-- ---- catálogo de modelos atualizado (migration 0104) ----
-- O catálogo curado estava duas gerações atrás e o kit self-host aplica SÓ o
-- baseline: sem este apêndice, quem instala numa VPS continua escolhendo entre
-- modelos velhos e pagando mais caro por pior. Ids verificados no provedor
-- (GET /v1/models) para Anthropic e OpenAI; os do Google seguem a convenção e
-- NÃO foram verificados — ver o cabeçalho da migration. Idempotente por
-- `on conflict do update`.

-- ---------------------------------------------------------------------------
-- 1. catálogo curado (o que a tela oferece)
-- ---------------------------------------------------------------------------
insert into public.ai_models
  (provider, model_id, display_name, description,
   input_price_per_million_cents, output_price_per_million_cents, supports_tools)
values
  -- Anthropic
  ('anthropic', 'claude-opus-5',     'Claude Opus 5',
   'O mais capaz da Anthropic para trabalho agêntico complexo.', 500, 2500, true),
  ('anthropic', 'claude-sonnet-5',   'Claude Sonnet 5',
   'Alto desempenho para atendimento e agentes. Preço de introdução ($2/$10 por milhão) até 31/08/2026; depois volta a $3/$15 — reveja este preço nessa data.',
   200, 1000, true),
  ('anthropic', 'claude-opus-4-8',   'Claude Opus 4.8',
   'Geração anterior do Opus.', 500, 2500, true),
  -- OpenAI
  ('openai',    'gpt-5.6-sol',       'GPT-5.6 Sol',
   'O mais capaz da linha 5.6.', 500, 3000, true),
  ('openai',    'gpt-5.6-terra',     'GPT-5.6 Terra',
   'Equilíbrio de custo e capacidade da linha 5.6.', 200, 1200, true),
  ('openai',    'gpt-5.6-luna',      'GPT-5.6 Luna',
   'O mais barato da linha 5.6, para classificação e tarefas simples.', 20, 120, true),
  ('openai',    'gpt-5.5',           'GPT-5.5',              null, 500, 3000, true),
  ('openai',    'gpt-5.5-pro',       'GPT-5.5 Pro',
   'Raciocínio estendido; custo alto.', 3000, 18000, true),
  ('openai',    'gpt-5.4',           'GPT-5.4',              null, 250, 1500, true),
  ('openai',    'gpt-5.4-mini',      'GPT-5.4 Mini',         null, 75, 450, true),
  ('openai',    'gpt-5.4-nano',      'GPT-5.4 Nano',         null, 20, 125, true),
  ('openai',    'gpt-5.4-pro',       'GPT-5.4 Pro',
   'Raciocínio estendido; custo alto.', 3000, 18000, true),
  -- Google (ids NÃO verificados — ver cabeçalho)
  ('google',    'gemini-3.1-pro-preview', 'Gemini 3.1 Pro (Preview)',
   'Prévia; preço sobe para $4/$18 por milhão acima de 200 mil tokens de entrada.', 200, 1200, true),
  ('google',    'gemini-3.5-flash',  'Gemini 3.5 Flash',     null, 150, 900, true),
  ('google',    'gemini-2.5-flash-lite', 'Gemini 2.5 Flash-Lite',
   'O mais barato da linha Gemini.', 10, 40, true),
  ('google',    'gemini-2.0-flash',  'Gemini 2.0 Flash',     null, 10, 40, true)
on conflict (provider, model_id) do update set
  display_name = excluded.display_name,
  description = excluded.description,
  input_price_per_million_cents = excluded.input_price_per_million_cents,
  output_price_per_million_cents = excluded.output_price_per_million_cents,
  supports_tools = excluded.supports_tools;

-- Correção de preço nos que JÁ existiam e estavam errados: a saída do
-- gemini-2.5-pro é $10 (não $5) e a do gemini-2.5-flash é $2,50 (não $1,20).
-- Preço errado no catálogo vira orçamento errado na tela do cliente.
update public.ai_models set output_price_per_million_cents = 1000
 where provider = 'google' and model_id = 'gemini-2.5-pro';
update public.ai_models set output_price_per_million_cents = 250
 where provider = 'google' and model_id = 'gemini-2.5-flash';

-- ---------------------------------------------------------------------------
-- 2. padrão por provedor
--
-- O índice `ai_models_one_default_per_provider` é UNIQUE parcial e IMEDIATO:
-- limpar o padrão anterior tem de vir ANTES de marcar o novo, senão a migration
-- quebra no meio.
-- ---------------------------------------------------------------------------
update public.ai_models set is_default_for_provider = false
 where provider in ('anthropic', 'openai', 'google') and is_default_for_provider;

update public.ai_models set is_default_for_provider = true
 where (provider = 'anthropic' and model_id = 'claude-sonnet-5')
    or (provider = 'openai'    and model_id = 'gpt-5.6-terra')
    or (provider = 'google'    and model_id = 'gemini-3.5-flash');

-- ---------------------------------------------------------------------------
-- 3. contabilidade de custo — a MESMA lista, senão o gasto é calculado com
--    preço de outro modelo (ou não é calculado, que é pior: some do orçamento).
-- ---------------------------------------------------------------------------
insert into public.ai_pricing
  (model, prompt_cents_per_million_tokens, completion_cents_per_million_tokens, notes)
values
  ('claude-opus-5',          500,   2500,  'catálogo 0101'),
  ('claude-sonnet-5',        200,   1000,  'catálogo 0101 — introdução até 31/08/2026; depois 300/1500'),
  ('claude-opus-4-8',        500,   2500,  'catálogo 0101'),
  ('gpt-5.6-sol',            500,   3000,  'catálogo 0101'),
  ('gpt-5.6-terra',          200,   1200,  'catálogo 0101'),
  ('gpt-5.6-luna',            20,    120,  'catálogo 0101'),
  ('gpt-5.5',                500,   3000,  'catálogo 0101'),
  ('gpt-5.5-pro',           3000,  18000,  'catálogo 0101'),
  ('gpt-5.4',                250,   1500,  'catálogo 0101'),
  ('gpt-5.4-mini',            75,    450,  'catálogo 0101'),
  ('gpt-5.4-nano',            20,    125,  'catálogo 0101'),
  ('gpt-5.4-pro',           3000,  18000,  'catálogo 0101'),
  ('gemini-3.1-pro-preview', 200,   1200,  'catálogo 0101 — sobe acima de 200k tokens de entrada'),
  ('gemini-3.5-flash',       150,    900,  'catálogo 0101'),
  ('gemini-2.5-flash-lite',   10,     40,  'catálogo 0101'),
  ('gemini-2.0-flash',        10,     40,  'catálogo 0101'),
  ('gemini-2.5-pro',         125,   1000,  'catálogo 0101 — saída corrigida de 500 para 1000'),
  ('gemini-2.5-flash',        30,    250,  'catálogo 0101 — saída corrigida de 120 para 250')
on conflict (model) do update set
  prompt_cents_per_million_tokens = excluded.prompt_cents_per_million_tokens,
  completion_cents_per_million_tokens = excluded.completion_cents_per_million_tokens,
  notes = excluded.notes,
  superseded_at = null;

-- ---- agent_inbox_items.kind ganha 'capabilities_missing' (migration 0105capabilities_missing
-- Quando o turno não consegue montar as capacidades configuradas na tela, ele
-- segue sem elas (a conversa do cliente não pode morrer por uma tool extra) —
-- mas o aviso ia só para o log do worker, que numa VPS ninguém abre. Este kind
-- é o que faz o defeito aparecer na Central de avisos. Idempotente: a lista só
-- cresce, nenhuma linha existente viola a constraint nova.
--
-- ESTE É O BLOCO ÚNICO desta constraint, e a migration 0139 não acrescenta
-- outro DE PROPÓSITO. A 0129 reconstruiu a constraint na CADEIA DE MIGRATIONS
-- com 15 valores enquanto esta lista já tinha 18, apagando lá (e só lá)
-- 'contact_proposal_expired', 'promise_unfulfilled' e 'other'. Quem instala
-- pelo kit nunca viu o defeito — recebe este arquivo, que está correto —, e é
-- por isso que a 0139 é uma migration SEM apêndice: um segundo bloco aqui seria
-- exatamente o padrão da issue #159 que `baseline-constraint-reconstruida.test.ts`
-- proíbe. Quem acrescentar um `kind` mexe em DOIS lugares: esta lista e a última
-- migration que reconstrói a constraint. `kind-check-migration-x-baseline.test.ts`
-- reprova quando as duas divergem.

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
    -- (migration 0109, issue #129) Mensagem outbound nasce `sending` e, quando o
    -- envio nunca acontece, fica `sending` para sempre — o self-hoster vê uma
    -- mensagem eternamente "enviando", sinal de progresso para algo que não vai
    -- acontecer. O cron `recover-stuck-messages` marca `failed` e usa este kind
    -- para o defeito APARECER na Central de avisos.
    --
    -- Entra NESTA lista, e não num bloco novo no fim do arquivo: o #159 do @jmpo
    -- mostrou que reconstruir a mesma constraint em N blocos quebra o
    -- `update.sh` de todo clone que já tenha uma linha de vocabulário posterior
    -- — os blocos antigos rodam antes e falham em cadeia. Um bloco por
    -- constraint, vigiado por tests/unit/baseline-constraint-reconstruida.test.ts.
    'message_send_stuck',
    -- (migration 0129) O cliente manda foto/áudio e o agente age como se nada
    -- tivesse chegado. Acontece quando o modelo configurado não enxerga imagem,
    -- ou quando falta a chave de transcrição — e antes disto a derivação
    -- devolvia string vazia EM SILÊNCIO: nenhum erro, nenhum log, e o operador
    -- concluindo que o agente ignorou o cliente de propósito.
    'midia_nao_lida',
    'channel_template_review',
    'channel_number_alert',
    -- (migration 0111, spec 16 §3.2) O papel Operador declara promessa em aberto:
    -- o assistente prometeu algo ao cliente e o cumprimento não foi registrado.
    -- A invariante sagrada da spec é "nenhuma promessa deixa de ser cumprida", e
    -- uma promessa sem dono precisa aparecer onde o humano olha — não no log do
    -- worker. Entra NESTA lista pela mesma razão que a de cima.
    'promise_unfulfilled',
    -- (migration 0124, spec 17 §4b) Dado que o assistente ouviu na conversa e
    -- ninguém confirmou até o prazo. `info`, não `warn`: nada quebrou — uma
    -- informação não foi aproveitada, e tratar isso como falha ensinaria a
    -- ignorar os avisos que são falha de verdade. Entra NESTA lista pela mesma
    -- razão das de cima (bloco único por constraint, #159).
    'contact_proposal_expired',
    -- (migration 0175) Agente publicado e ativo sem responder ninguém — versão
    -- publicada sem credencial vinculada, ou tráfego real recente sem nenhuma
    -- atividade correspondente (ai_agent_runs/ai_invocations). Achado auditando
    -- o CHANGELOG do fornecedor (mesma classe de bug que eles corrigiram) e
    -- confirmado ao vivo em produção. Entra NESTA lista pela mesma razão das de
    -- cima (bloco único por constraint, #159).
    'ia_sem_resposta',
    -- (migration 0180) Meta CAPI esgotou as tentativas de reenvio
    -- (lib/event-log/drain.ts, MAX_ATTEMPTS) e a venda/sinal de qualificação
    -- ainda assim não chegou ao Meta Ads — sem este kind, o dado de
    -- otimização de campanha se perde em silêncio depois de ~31min de
    -- tentativa. Entra NESTA lista pela mesma razão das de cima (bloco único
    -- por constraint, #159).
    'meta_capi_send_exhausted',
    -- (migration 0181) Uma regra de automação (webhook/WhatsApp/mover-etapa/
    -- marcar-tag) rodou e pelo menos uma ação falhou — o motor
    -- (lib/automation/engine.ts) sempre devolvia "ok" ao dispatcher mesmo
    -- com falha real, e automation_rule_runs (onde o status fica gravado)
    -- não tem tela nenhuma que leia. Entra NESTA lista pela mesma razão das
    -- de cima (bloco único por constraint, #159).
    'automation_rule_failed',
    -- (migration 0201) O cliente respondeu à confirmação automática que NÃO vem
    -- (botão do modelo). O horário continua reservado até a recepção remarcar ou
    -- cancelar — sem este aviso, a vaga ficaria presa sem ninguém saber. Entra
    -- NESTA lista pela mesma razão das de cima (bloco único por constraint, #159).
    'appointment_declined',
    'other'
  ));



notify pgrst, 'reload schema';

-- ---- channel_sessions.archived_at (migration 0106) ----
-- Arquivar em vez de apagar: conversations/messages referenciam
-- channel_sessions com ON DELETE RESTRICT, então canal com histórico não pode
-- ser removido — some da UI e a linha fica como âncora das FKs.
alter table public.channel_sessions
  add column if not exists archived_at timestamptz;

create index if not exists channel_sessions_org_active_idx
  on public.channel_sessions (organization_id, created_at)
  where archived_at is null;



notify pgrst, 'reload schema';

-- ---- número único só entre canais ATIVOS (migration 0107) ----
-- A trava `channel_sessions_phone_per_org_unique` é do snapshot e não sabe o que
-- é arquivamento: a linha arquivada seguia ocupando o par (org, número), e
-- reparear o MESMO número estourava 23505 na linha nova. O invariante real é "um
-- número vive em UM canal ATIVO" — vira índice parcial `where archived_at is
-- null`, com o MESMO NOME (o invariante do repo cobra o nome dentro da mensagem
-- de erro). Perde o DEFERRABLE: medido, nenhum caminho escreve
-- channel_sessions.phone_number com violação transitória.
--
-- Auto-curativo: a constraint antiga é ESTRITAMENTE mais forte que o índice novo
-- (todas as linhas vs. um subconjunto), então nenhum banco que a satisfazia pode
-- violar o índice — não há dado a deduplicar antes de criá-lo.
do $$
begin
  if exists (
    select 1 from pg_constraint
     where conrelid = 'public.channel_sessions'::regclass
       and conname = 'channel_sessions_phone_per_org_unique'
  ) then
    alter table public.channel_sessions
      drop constraint channel_sessions_phone_per_org_unique;
  end if;
end $$;

create unique index if not exists channel_sessions_phone_per_org_unique
  on public.channel_sessions (organization_id, phone_number)
  where archived_at is null;

-- ---- SECURITY DEFINER exposta a anon/authenticated (migration 0108) ----
-- Issue #128. O `ALTER DEFAULT PRIVILEGES ... GRANT ALL ON FUNCTIONS TO anon`
-- (e a irmã TO authenticated) lá em cima vale para toda função criada DEPOIS
-- dele — isto é, para TODO apêndice deste arquivo, que sempre nasce no fim — e
-- concede grant DIRETO, que `revoke all ... from public` não remove. Copiar as
-- duas linhas padrão de uma função antiga produz função exposta.
--
-- Medido com o baseline da main aplicado: das 25 `security definer` de public,
-- 8 tinham EXECUTE para anon — incluindo `fn_publish_ai_agent_version`, que
-- ESCREVE e recebe o org por argumento sem checar membership.
--
-- REGRA (vigiada por tests/invariants/hardening-definer-varredura.test.ts):
--   anon          → nenhuma definer de public executável, sem exceção;
--   authenticated → definer VOLÁTIL só continua executável com call site de
--                   sessão de usuário (emit_event, fn_conversation_assign,
--                   fn_log_event). As demais só são chamadas pelo client de
--                   service role, e o grant era escrita cross-tenant à toa.
-- Idempotente e auto-curativo: revoke de privilégio ausente é no-op.

-- ---- anon: nenhuma SECURITY DEFINER de public ----
-- Duas origens de EXECUTE, e cada uma pede um revoke diferente — medir o ACL
-- real (`proacl`) foi o que mostrou isso: `{=X/postgres,...}` é grant a PUBLIC,
-- que `revoke ... from anon` NÃO remove. As duas linhas juntas cobrem os dois
-- caminhos, e o re-grant explícito devolve quem de fato precisa.
revoke execute on function public.fn_is_platform_admin() from public, anon;
revoke execute on function public.fn_user_org_ids() from public, anon;
revoke execute on function public.fn_user_role_in_org(uuid) from public, anon;
revoke execute on function public.fn_user_role_in(uuid) from public, anon;
revoke execute on function public.fn_role_at_least(uuid, text) from public, anon;
revoke execute on function public.fn_publish_ai_agent_version(uuid, uuid, uuid) from public, anon;
revoke execute on function public.fn_emit_conversation_routing() from public, anon;
revoke execute on function public.rls_auto_enable() from public, anon;

-- ---- authenticated: definer volátil sem call site de sessão de usuário ----
revoke execute on function public.fn_upsert_wa_contact(uuid, text, text, text, text, text) from authenticated;
revoke execute on function public.fn_upsert_wa_conversation(uuid, uuid, uuid) from authenticated;
revoke execute on function public.fn_mark_conversation_message(uuid, text, text, timestamptz) from authenticated;
revoke execute on function public.fn_publish_ai_agent_version(uuid, uuid, uuid) from authenticated;
revoke execute on function public.activate_kb_version(uuid, uuid) from authenticated;
-- Funções de TRIGGER: ninguém as chama por RPC, e o disparo do trigger não
-- consulta EXECUTE. O grant só existia por herança dos padrões do Postgres.
revoke execute on function public.fn_emit_conversation_routing() from authenticated;
revoke execute on function public.rls_auto_enable() from authenticated;

-- ---- re-grant explícito: quem precisa continua podendo (probe positivo) ----
grant execute on function public.fn_upsert_wa_contact(uuid, text, text, text, text, text) to service_role;
grant execute on function public.fn_upsert_wa_conversation(uuid, uuid, uuid) to service_role;
grant execute on function public.fn_mark_conversation_message(uuid, text, text, timestamptz) to service_role;
grant execute on function public.fn_publish_ai_agent_version(uuid, uuid, uuid) to service_role;
grant execute on function public.activate_kb_version(uuid, uuid) to service_role;
grant execute on function public.fn_emit_conversation_routing() to service_role;
grant execute on function public.rls_auto_enable() to service_role;
-- Helpers de RLS: as policies são avaliadas com o papel de quem consulta, então
-- `authenticated` PRECISA de EXECUTE — sem isto toda leitura logada quebra.
grant execute on function public.fn_is_platform_admin() to authenticated, service_role;
grant execute on function public.fn_user_org_ids() to authenticated, service_role;
grant execute on function public.fn_user_role_in_org(uuid) to authenticated, service_role;
grant execute on function public.fn_user_role_in(uuid) to authenticated, service_role;
grant execute on function public.fn_role_at_least(uuid, text) to authenticated, service_role;

-- ---- ai_invocations.agent_id aceita NULL (migration 0114) ----
-- Issue #160 (@jmpo, medindo a própria VPS): o classificador de sentimento roda
-- mesmo sem agente ativo — lê o agente só para o threshold e cai no default —
-- mas auditava com `agent_id: agent?.id ?? ""` numa coluna `uuid NOT NULL`. O
-- insert é fire-and-forget, então o erro só aparecia como `warn` no log do
-- contêiner: `ai_invocations` ficava VAZIA numa instalação com tráfego real, e
-- as telas de consumo e custo de IA (que leem dela) mostravam zero enquanto o
-- provider era pago. "Sem agente ativo" é o estado normal de quem ainda não
-- publicou o agente.
-- Idempotente: `drop not null` em coluna que já aceita null é no-op.

alter table public.ai_invocations
  alter column agent_id drop not null;

comment on column public.ai_invocations.agent_id is
  'Agente que originou a invocação. NULL = invocação de IA sem agente dono '
  '(ex.: classificador de sentimento numa org sem agente publicado). O custo '
  'existe e precisa aparecer nas telas de consumo — ver issue #160.';


-- ---- Índice de Atrito + DEMANDAS (migrations 0116–0120) ----
-- Spec 17 + doutrina cap. 5. `demandas` é a unidade do PROPÓSITO: contato é
-- quem pede, conversa é por onde se fala, demanda é o que precisa acabar.
-- O índice usa demandas como denominador (0137) e publica o invariante 4 como
-- número (demandas abertas sem próximo passo). Idempotente.

create index if not exists idx_conversations_org_silencio
  on public.conversations (organization_id, last_outbound_at)
  where last_outbound_at is not null;

/**
 * Jaccard de tokens entre dois textos. Tokens com 3+ caracteres (artigos e
 * preposições curtas só somam ruído), sem acento-folding: reformulação real
 * varia palavra, não acento.
 */
create or replace function public.fn_atrito_jaccard(a text, b text)
returns float8
language sql
immutable
set search_path = public
as $$
  with
  ta as (
    select distinct token from unnest(
      string_to_array(lower(regexp_replace(coalesce(a, ''), '[^[:alnum:][:space:]]', ' ', 'g')), ' ')
    ) as token
    where length(token) >= 3
  ),
  tb as (
    select distinct token from unnest(
      string_to_array(lower(regexp_replace(coalesce(b, ''), '[^[:alnum:][:space:]]', ' ', 'g')), ' ')
    ) as token
    where length(token) >= 3
  )
  select case
    when (select count(*) from ta) = 0 or (select count(*) from tb) = 0 then 0::float8
    else (select count(*) from (select token from ta intersect select token from tb) i)::float8
       / nullif((select count(*) from (select token from ta union select token from tb) u), 0)::float8
  end;
$$;

revoke all     on function public.fn_atrito_jaccard(text, text) from public;
revoke execute on function public.fn_atrito_jaccard(text, text) from anon;
grant  execute on function public.fn_atrito_jaccard(text, text) to authenticated, service_role;

create table if not exists public.demandas (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,

  -- SOLICITANTE: quem tem o problema (não necessariamente quem escreveu).
  contact_id uuid not null references public.contacts(id) on delete cascade,
  -- Vínculo com o negócio, quando houver. Uma demanda de suporte não tem lead,
  -- e isso é desfecho legítimo — não pendência.
  lead_id uuid references public.crm_leads(id) on delete set null,

  -- Ponteiro para o caso de escalada que originou a demanda, quando houve.
  -- Sem ele, as métricas de toque humano (que vivem em `agent_case_events`)
  -- perderiam a ligação com a demanda ao trocar o denominador do índice.
  agent_case_id uuid references public.agent_cases(id) on delete set null,

  aberta_em timestamptz not null default now(),
  origem text not null default 'inbound'
    check (origem in ('inbound', 'handoff', 'followup', 'manual', 'derivada')),
  assunto text,

  estado text not null default 'aberta'
    check (estado in ('aberta', 'em_atendimento', 'aguardando_cliente', 'resolvida', 'encerrada')),

  -- DONO NUNCA VAZIO (cap. 5 §5.3). Demanda sem dono é a definição operacional
  -- de "vai morrer". Se ninguém assumiu, o dono é a automação — e isso é uma
  -- decisão registrada, não um vazio que ninguém nota.
  dono_kind text not null default 'ia' check (dono_kind in ('ia', 'humano')),
  dono_user_id uuid references auth.users(id) on delete set null,

  -- PRÓXIMO PASSO é CAMPO, não derivação (cap. 5 §5.3): derivado, ele
  -- desapareceria nos casos em que a derivação falha — que são exatamente os
  -- casos em que ele importa. É aqui que o invariante 4 vira verificável.
  proximo_passo text,
  proximo_passo_em timestamptz,
  prazo_em timestamptz,

  -- Desfecho ENUMERADO e terminal. Inclui os que não são vitória: o sistema não
  -- pode ser o único a decidir que uma demanda acabou, senão fecharia por
  -- conveniência (encerrar por inatividade melhora todo número sem melhorar
  -- nada). `expirada_sem_resposta` é desfecho legítimo e RUIM — contável e
  -- vigiado; organização onde ele é zero está mal instrumentada, não saudável.
  desfecho text check (desfecho in (
    'resolvida', 'convertida', 'nao_procede',
    'encerrada_pelo_cliente', 'perdida', 'expirada_sem_resposta'
  )),
  fechada_em timestamptz,

  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  -- Desfecho e fechamento andam juntos: um sem o outro é linha meio-fechada,
  -- que nenhuma consulta de "abertas" nem de "encerradas" pegaria.
  constraint demandas_desfecho_coerente
    check ((desfecho is null) = (fechada_em is null)),
  -- Dono humano exige QUEM. `dono_kind='humano'` com user nulo seria dono vazio
  -- com aparência de dono preenchido.
  constraint demandas_dono_humano_tem_user
    check (dono_kind <> 'humano' or dono_user_id is not null)
);

-- Uma demanda atravessa VÁRIOS canais e uma conversa carrega VÁRIAS demandas
-- (cap. 5 §5.4). Resistir a este muitos-para-muitos é a fonte de metade dos
-- problemas de modelagem neste domínio: um-para-um obriga a escolher entre
-- perder o problema que muda de canal e perder o segundo problema da conversa.
create table if not exists public.demanda_conversas (
  organization_id uuid not null references public.organizations(id) on delete cascade,
  demanda_id uuid not null references public.demandas(id) on delete cascade,
  conversation_id uuid not null references public.conversations(id) on delete cascade,
  vinculada_em timestamptz not null default now(),
  primary key (demanda_id, conversation_id)
);

create index if not exists idx_demandas_org_abertas
  on public.demandas (organization_id, aberta_em)
  where fechada_em is null;
create index if not exists idx_demandas_org_fechadas
  on public.demandas (organization_id, fechada_em)
  where fechada_em is not null;
create index if not exists idx_demandas_caso
  on public.demandas (organization_id, agent_case_id)
  where agent_case_id is not null;
create index if not exists idx_demandas_contato
  on public.demandas (organization_id, contact_id);
-- O invariante 4 em forma de índice: demanda aberta SEM próximo passo é o
-- vazamento que a doutrina proíbe, e precisa ser barato de enumerar.
create index if not exists idx_demandas_sem_proximo_passo
  on public.demandas (organization_id, aberta_em)
  where fechada_em is null and proximo_passo is null;
create index if not exists idx_demanda_conversas_conv
  on public.demanda_conversas (organization_id, conversation_id);

alter table public.demandas enable row level security;
alter table public.demanda_conversas enable row level security;

drop policy if exists tenant_isolation_demandas_all on public.demandas;
create policy tenant_isolation_demandas_all on public.demandas
  for all
  using (organization_id in (select * from public.fn_user_org_ids()))
  with check (organization_id in (select * from public.fn_user_org_ids()));

drop policy if exists tenant_isolation_demanda_conversas_all on public.demanda_conversas;
create policy tenant_isolation_demanda_conversas_all on public.demanda_conversas
  for all
  using (organization_id in (select * from public.fn_user_org_ids()))
  with check (organization_id in (select * from public.fn_user_org_ids()));

-- ---------------------------------------------------------------------------
-- Passo 2 de 4: derivar o passado por REGRA EXPLÍCITA, nunca por adivinhação.
--
-- A regra fica escrita porque histórico derivado por regra é honesto e
-- histórico derivado por heurística contamina toda comparação futura — e
-- ninguém vai lembrar disso daqui a seis meses, comparando dois trimestres.
--
--   R1. Todo `agent_cases` vira uma demanda (origem 'handoff'). O mapeamento de
--       status é 1:1 e sem interpretação.
--   R2. Toda conversa SEM agent_case vira uma demanda (origem 'derivada'),
--       porque houve uma pessoa com um assunto ali. `assunto` fica NULO — não
--       inventamos o que a conversa tratava.
--
-- Idempotente por `where not exists`: re-aplicar não duplica.
-- ---------------------------------------------------------------------------

-- R1 — a partir dos casos de escalada.
insert into public.demandas
  (organization_id, contact_id, lead_id, agent_case_id, aberta_em, origem, assunto,
   estado, dono_kind, desfecho, fechada_em)
select
  c.organization_id,
  cv.contact_id,
  c.lead_id,
  c.id,
  c.opened_at,
  'handoff',
  c.title,
  case c.status
    when 'awaiting_human' then 'em_atendimento'
    when 'awaiting_lead'  then 'aguardando_cliente'
    when 'resolved'       then 'resolvida'
    when 'escalated'      then 'em_atendimento'
    when 'cancelled'      then 'encerrada'
    else 'aberta'
  end,
  'ia',
  case c.status
    when 'resolved'  then 'resolvida'
    when 'cancelled' then 'nao_procede'
    else null
  end,
  case when c.status in ('resolved', 'cancelled') then c.closed_at else null end
  from public.agent_cases c
  join public.conversations cv on cv.id = c.conversation_id
 where not exists (
   select 1 from public.demandas d
    where d.organization_id = c.organization_id
      and d.contact_id = cv.contact_id
      and d.origem = 'handoff'
      and d.aberta_em = c.opened_at
 );

-- Vínculo N:N das demandas derivadas de caso.
insert into public.demanda_conversas (organization_id, demanda_id, conversation_id)
select d.organization_id, d.id, c.conversation_id
  from public.demandas d
  join public.agent_cases c on c.id = d.agent_case_id
 where d.agent_case_id is not null
   and not exists (
     select 1 from public.demanda_conversas dc
      where dc.demanda_id = d.id and dc.conversation_id = c.conversation_id
   );

-- R2 — conversas que nunca escalaram também são demandas.
insert into public.demandas
  (organization_id, contact_id, aberta_em, origem, estado, dono_kind, desfecho, fechada_em)
select
  cv.organization_id,
  cv.contact_id,
  cv.created_at,
  'derivada',
  case cv.status when 'resolved' then 'resolvida' when 'closed' then 'encerrada' else 'aberta' end,
  'ia',
  case when cv.status in ('resolved', 'closed') then 'resolvida' else null end,
  case when cv.status in ('resolved', 'closed') then cv.status_changed_at else null end
  from public.conversations cv
 where not exists (
   select 1 from public.agent_cases c where c.conversation_id = cv.id
 )
   and not exists (
   select 1 from public.demandas d
    where d.organization_id = cv.organization_id
      and d.contact_id = cv.contact_id
      and d.origem = 'derivada'
      and d.aberta_em = cv.created_at
 );

insert into public.demanda_conversas (organization_id, demanda_id, conversation_id)
select d.organization_id, d.id, cv.id
  from public.demandas d
  join public.conversations cv
    on cv.organization_id = d.organization_id
   and cv.contact_id = d.contact_id
   and cv.created_at = d.aberta_em
 where d.origem = 'derivada'
   and not exists (
     select 1 from public.demanda_conversas dc
      where dc.demanda_id = d.id and dc.conversation_id = cv.id
   );

comment on table public.demandas is
  'A unidade do PROPÓSITO (doutrina cap. 5): uma coisa a ser resolvida. '
  'Contato é quem pede; conversa é por onde se fala; demanda é o que precisa '
  'acabar. Dono nunca vazio; próximo passo é campo, não derivação.';


drop function if exists public.fn_atrito_metrics(uuid, timestamptz, timestamptz, int, float8, int);

create or replace function public.fn_atrito_metrics(
  p_org uuid,
  p_from timestamptz,
  p_to timestamptz,
  p_abandono_horas int default 72,
  p_repeticao_min float8 default 0.7,
  p_espera_horas int default 4
) returns jsonb
language sql stable
set search_path = public
as $$
  with
  -- DENOMINADOR DEFINITIVO: demandas encerradas na janela. Não mais os casos.
  demandas_j as (
    select d.id, d.agent_case_id, d.aberta_em, d.fechada_em, d.desfecho
      from public.demandas d
     where d.organization_id = p_org
       and d.fechada_em is not null
       and d.fechada_em >= p_from
       and d.fechada_em <  p_to
  ),
  -- Turnos: mensagens de TODAS as conversas da demanda (N:N), dentro da vida
  -- dela. Uma demanda que atravessou dois canais soma os dois.
  turnos as (
    select d.id,
           (select count(*)
              from public.demanda_conversas dc
              join public.messages m
                on m.conversation_id = dc.conversation_id
               and m.organization_id = p_org
               and m.sent_at >= d.aberta_em
               and m.sent_at <  d.fechada_em
             where dc.demanda_id = d.id) as n
      from demandas_j d
  ),
  -- Insistência: só existe onde houve caso. O payload declara o denominador
  -- próprio (`demandas_com_caso`) para o número não ser lido como se fosse
  -- sobre o total.
  insistencia as (
    select avg(c.followup_attempts)::float8 as media,
           max(c.followup_attempts)         as maximo,
           count(*)                         as base
      from demandas_j d
      join public.agent_cases c on c.id = d.agent_case_id
  ),
  humano as (
    select e.case_id, count(*) as intervencoes, min(e.created_at) as primeiro_toque
      from public.agent_case_events e
      join demandas_j d on d.agent_case_id = e.case_id
     where e.organization_id = p_org and e.actor_kind = 'human'
     group by e.case_id
  ),
  espera_fila as (
    select extract(epoch from (h.primeiro_toque - d.aberta_em)) as segundos
      from demandas_j d join humano h on h.case_id = d.agent_case_id
     where h.primeiro_toque > d.aberta_em
  ),
  retrabalho as (
    select count(distinct e.case_id) as n
      from public.agent_case_events e
      join demandas_j d on d.agent_case_id = e.case_id
     where e.organization_id = p_org
       and (e.kind = 'escalated' or e.human_action = 'escalate')
  ),
  abandono as (
    select
      count(*) filter (
        where cv.last_outbound_at >= p_from and cv.last_outbound_at < p_to
          and (cv.last_inbound_at is null or cv.last_outbound_at > cv.last_inbound_at)
          and cv.last_outbound_at < now() - make_interval(hours => p_abandono_horas)
          and cv.status not in ('resolved', 'closed')
      ) as abandonadas,
      count(*) filter (
        where cv.last_outbound_at >= p_from and cv.last_outbound_at < p_to
      ) as com_fala_nossa
      from public.conversations cv
     where cv.organization_id = p_org and cv.last_outbound_at is not null
  ),
  -- INVARIANTE 4, agora VERIFICÁVEL: demanda aberta sem próximo passo é o
  -- vazamento que a doutrina proíbe. Antes da 0119 isto não era enumerável.
  sem_proximo_passo as (
    select count(*) as n
      from public.demandas d
     where d.organization_id = p_org
       and d.fechada_em is null
       and d.proximo_passo is null
  ),
  demandas_abertas as (
    select count(*) as n from public.demandas d
     where d.organization_id = p_org and d.fechada_em is null
  ),
  inbounds as (
    select m.conversation_id, m.sent_at, m.body,
           lag(m.body)    over (partition by m.conversation_id order by m.sent_at) as body_anterior,
           lag(m.sent_at) over (partition by m.conversation_id order by m.sent_at) as sent_at_anterior
      from public.messages m
     where m.organization_id = p_org and m.direction = 'inbound' and m.body is not null
       and m.sent_at >= p_from and m.sent_at < p_to
  ),
  repeticao as (
    select
      count(*) filter (
        where i.body_anterior is not null
          and exists (select 1 from public.messages o
                       where o.organization_id = p_org and o.conversation_id = i.conversation_id
                         and o.direction = 'outbound'
                         and o.sent_at > i.sent_at_anterior and o.sent_at < i.sent_at)
          and public.fn_atrito_jaccard(i.body, i.body_anterior) >= p_repeticao_min
      ) as repetidas,
      count(*) filter (
        where i.body_anterior is not null
          and exists (select 1 from public.messages o
                       where o.organization_id = p_org and o.conversation_id = i.conversation_id
                         and o.direction = 'outbound'
                         and o.sent_at > i.sent_at_anterior and o.sent_at < i.sent_at)
      ) as com_resposta_no_meio
      from inbounds i
  ),
  espera_calada as (
    select count(*) filter (where prox.espera_s > p_espera_horas * 3600) as caladas,
           count(*) as com_resposta,
           percentile_cont(0.9) within group (order by prox.espera_s) as p90_s
      from (
        select extract(epoch from (
                 (select min(o.sent_at) from public.messages o
                   where o.organization_id = p_org and o.conversation_id = m.conversation_id
                     and o.direction = 'outbound' and o.sent_at > m.sent_at) - m.sent_at)) as espera_s
          from public.messages m
         where m.organization_id = p_org and m.direction = 'inbound'
           and m.sent_at >= p_from and m.sent_at < p_to
      ) prox
     where prox.espera_s is not null
  ),
  envios as (
    select count(*) filter (where m.sent_via = 'ai')              as por_ia,
           count(*) filter (where m.sent_via = 'user')            as por_humano_no_sistema,
           count(*) filter (where m.sent_via = 'external_device') as por_humano_fora
      from public.messages m
     where m.organization_id = p_org and m.direction = 'outbound'
       and m.sent_at >= p_from and m.sent_at < p_to
  ),
  vetos as (
    select count(*) filter (where t.vetoed_gate is not null) as vetados,
           count(distinct t.job_id) as execucoes
      from public.before_send_traces t
     where t.organization_id = p_org and t.created_at >= p_from and t.created_at < p_to
  ),
  descadastros as (
    select count(*) as n from public.contacts c
     where c.organization_id = p_org and c.blocked_at is not null
       and c.blocked_at >= p_from and c.blocked_at < p_to
  ),
  pedidos_humano as (
    select count(*) as n from public.crm_lead_activities a
     where a.organization_id = p_org and a.type = 'handoff_triggered'
       and a.performed_at >= p_from and a.performed_at < p_to
  ),
  eficiencia as (
    select count(*) filter (where status = 'won')  as ganhos,
           count(*) filter (where status = 'lost') as perdidos
      from public.crm_leads
     where organization_id = p_org and status in ('won', 'lost')
       and closed_at >= p_from and closed_at < p_to
  )
  select jsonb_build_object(
    'escopo', jsonb_build_object(
      'demandas',            (select count(*) from demandas_j),
      'demandas_com_caso',   (select base from insistencia),
      'demandas_abertas',    (select n from demandas_abertas),
      'de', p_from, 'ate', p_to,
      'abandono_horas', p_abandono_horas,
      'repeticao_min',  p_repeticao_min,
      'espera_horas',   p_espera_horas,
      -- Marca a régua do denominador: quem comparar dois períodos precisa saber
      -- se foram medidos sobre casos ou sobre demandas.
      'denominador', 'demandas'
    ),
    'cliente', jsonb_build_object(
      'turnos_p50',        (select percentile_cont(0.5) within group (order by n) from turnos),
      'turnos_p90',        (select percentile_cont(0.9) within group (order by n) from turnos),
      'insistencia_media', (select media  from insistencia),
      'insistencia_max',   (select maximo from insistencia),
      'pedidos_de_humano', (select n from pedidos_humano),
      'descadastros',      (select n from descadastros),
      'abandonos',         (select abandonadas   from abandono),
      'conversas_com_fala_nossa', (select com_fala_nossa from abandono),
      'reperguntas',              (select repetidas            from repeticao),
      'perguntas_com_resposta',   (select com_resposta_no_meio from repeticao),
      'esperas_caladas',          (select caladas      from espera_calada),
      'esperas_medidas',          (select com_resposta from espera_calada),
      'espera_resposta_p90_s',    (select p90_s        from espera_calada)
    ),
    'empresa', jsonb_build_object(
      'intervencoes_por_demanda', (select avg(coalesce(h.intervencoes, 0))::float8
                                     from demandas_j d left join humano h on h.case_id = d.agent_case_id),
      'espera_humana_p50_s',      (select percentile_cont(0.5) within group (order by segundos) from espera_fila),
      'espera_humana_p90_s',      (select percentile_cont(0.9) within group (order by segundos) from espera_fila),
      'retrabalho',               (select n from retrabalho),
      'vetos',                    (select vetados  from vetos),
      'execucoes_medidas',        (select execucoes from vetos),
      'envios_por_ia',            (select por_ia                from envios),
      'envios_humano_no_sistema', (select por_humano_no_sistema from envios),
      'envios_humano_fora',       (select por_humano_fora       from envios),
      -- O invariante 4 vira NÚMERO na tela: demanda aberta sem próximo passo é
      -- vazamento, e vazamento invisível é o que a doutrina inteira combate.
      'demandas_sem_proximo_passo', (select n from sem_proximo_passo)
    ),
    'eficiencia', jsonb_build_object(
      'ganhos',   (select ganhos   from eficiencia),
      'perdidos', (select perdidos from eficiencia)
    )
  );
$$;

revoke all     on function public.fn_atrito_metrics(uuid, timestamptz, timestamptz, int, float8, int) from public;
revoke execute on function public.fn_atrito_metrics(uuid, timestamptz, timestamptz, int, float8, int) from anon;
grant  execute on function public.fn_atrito_metrics(uuid, timestamptz, timestamptz, int, float8, int)
  to authenticated, service_role;





-- ---- demanda nasce no ponto de entrada (migration 0138) ----
-- Sem isto `demandas` só teria o passado derivado: peça que só recebe é ilha
-- pelo invariante 1. Trigger SQL puro, sem I/O externo — a proibição da
-- doutrina é HTTP dentro da transação, e `trg_messages_emit_event` já usa este
-- mesmo mecanismo nesta mesma tabela.

create or replace function public.fn_demanda_abre_no_inbound()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_demanda uuid;
begin
  if new.direction <> 'inbound' then
    return new;
  end if;

  select d.id into v_demanda
    from public.demandas d
   where d.organization_id = new.organization_id
     and d.contact_id = new.contact_id
     and d.fechada_em is null
   order by d.aberta_em desc
   limit 1;

  if v_demanda is null then
    insert into public.demandas
      (organization_id, contact_id, aberta_em, origem, estado, dono_kind)
    values
      (new.organization_id, new.contact_id, new.sent_at, 'inbound', 'aberta', 'ia')
    returning id into v_demanda;
  end if;

  -- O vínculo é por conversa: a mesma demanda acumula os canais por onde a
  -- pessoa falou (cap. 5 §5.4). `on conflict do nothing` porque a chave é o par.
  insert into public.demanda_conversas (organization_id, demanda_id, conversation_id)
  values (new.organization_id, v_demanda, new.conversation_id)
  on conflict do nothing;

  return new;
end;
$$;

-- SECURITY DEFINER porque o trigger roda no INSERT do webhook (service role) e
-- também no de sessão; sem definer, a RLS de `demandas` recusaria a escrita em
-- um dos caminhos e a demanda sumiria justamente na entrada real. O
-- organization_id vem SEMPRE de `new`, nunca de parâmetro — não há superfície
-- para escolher org alheia.
revoke all     on function public.fn_demanda_abre_no_inbound() from public;
revoke execute on function public.fn_demanda_abre_no_inbound() from anon, authenticated;

drop trigger if exists trg_demanda_abre_no_inbound on public.messages;
create trigger trg_demanda_abre_no_inbound
  after insert on public.messages
  for each row execute function public.fn_demanda_abre_no_inbound();

-- ---------------------------------------------------------------------------
-- Fechamento. Sem ele a demanda nunca termina e o denominador do índice (que
-- conta FECHADAS) ficaria vazio para sempre — a métrica morreria em silêncio no
-- exato momento em que a entidade passou a crescer.
-- ---------------------------------------------------------------------------

create or replace function public.fn_demanda_fecha_com_conversa()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.status not in ('resolved', 'closed') or old.status = new.status then
    return new;
  end if;

  update public.demandas d
     set estado = 'resolvida',
         desfecho = 'resolvida',
         fechada_em = now(),
         updated_at = now()
   where d.organization_id = new.organization_id
     and d.fechada_em is null
     and exists (
       select 1 from public.demanda_conversas dc
        where dc.demanda_id = d.id and dc.conversation_id = new.id
     )
     -- Só fecha se TODAS as conversas da demanda estiverem encerradas: uma
     -- demanda que atravessou dois canais não acabou porque um deles fechou.
     and not exists (
       select 1
         from public.demanda_conversas dc2
         join public.conversations c2 on c2.id = dc2.conversation_id
        where dc2.demanda_id = d.id
          and c2.id <> new.id
          and c2.status not in ('resolved', 'closed')
     );

  return new;
end;
$$;

revoke all     on function public.fn_demanda_fecha_com_conversa() from public;
revoke execute on function public.fn_demanda_fecha_com_conversa() from anon, authenticated;

drop trigger if exists trg_demanda_fecha_com_conversa on public.conversations;
create trigger trg_demanda_fecha_com_conversa
  after update of status on public.conversations
  for each row execute function public.fn_demanda_fecha_com_conversa();


notify pgrst, 'reload schema';

-- ---- lead_checkpoints.declaracao: a fronteira FALAR/OPERAR (migration 0110) ----
-- Spec 16 §5. NULLABLE de propósito: NULL = o modelo não declarou;
-- {"nada_a_declarar":true} = avaliou e não havia nada. Colapsar os dois num
-- default apagaria o esquecimento, que é o que o invariante 4 manda mostrar.
alter table lead_checkpoints
  add column if not exists declaracao jsonb;

comment on column lead_checkpoints.declaracao is
  'Declaração do turno (spec 16 §5): {intencoes[], promessas[], nada_a_declarar}. '
  'NULL = o modelo não declarou; {"nada_a_declarar":true} = avaliou e não havia nada. '
  'Os dois estados são distintos por desenho.';

notify pgrst, 'reload schema';

-- ---- turno do OPERADOR: config por versão (migration 0111) ----
-- Spec 16 §3.2. O papel que mexe no sistema e nunca fala com o lead; disparo
-- imposto pelo runtime, por evento.
--
-- Os DOIS CHECKs de `job_queue` (kind + coerência kind⇔contato) NÃO estão aqui:
-- eles vivem no bloco único lá em cima, já com 'operator_turn'. Reconstruí-los
-- aqui criaria o segundo bloco que quebra o update.sh do clone.
alter table ai_agent_versions
  add column if not exists operator_enabled boolean not null default false;
alter table ai_agent_versions
  add column if not exists operator_model text;

-- (migration 0112) Ferramentas do papel Operador — coluna PRÓPRIA, não reuso de
-- `tool_ids`: se os dois papéis lessem a mesma lista, a seção "Operador" da tela
-- estaria configurando o que o Conversador executa. Default vazio: o papel nasce
-- sem mão, e herdar as do Conversador em silêncio daria 20 capacidades a quem
-- não escolheu nenhuma.
alter table ai_agent_versions
  add column if not exists operator_tool_ids text[] not null default '{}'::text[];

comment on column ai_agent_versions.operator_tool_ids is
  'Spec 16 §6: capacidades do papel Operador, independentes de `tool_ids` (do '
  'Conversador). Vazio = o papel roda mas não tem mão — estado legítimo: ele '
  'ainda registra promessa em aberto na Central.';

comment on column ai_agent_versions.operator_enabled is
  'Spec 16 §3.2: o papel Operador roda após o turno do Conversador. false = o '
  'registro básico segue por código determinístico (estado, follow-up prometido, '
  'timeline); o que se perde é o julgamento sobre as capacidades do catálogo.';
comment on column ai_agent_versions.operator_model is
  'Modelo do papel Operador. NULL = herda o modelo do agente.';

notify pgrst, 'reload schema';
-- 0115 — duas entidades que não se conseguia apagar.
--
-- Achados ao remover as fixtures de E2E da produção em 2026-08-06. Os dois são
-- da mesma família: uma escrita AUTOMÁTICA (trigger/FK) reagindo ao DELETE e
-- violando uma regra que vale para o estado normal, mas não para a remoção.
--
-- ═══ DEFEITO 1 · não era possível apagar uma ORGANIZAÇÃO ═══
--
--   ERROR: insert or update on table "api_audit_log" violates foreign key
--          constraint "api_audit_log_organization_id_fkey"
--   DETAIL: Key (organization_id)=(…) is not present in table "organizations".
--
-- O cascade apaga os filhos, o trigger de audit de cada um insere em
-- `api_audit_log` com o `organization_id` — e a organização já não existe. Só
-- funcionava apagando os filhos à mão ANTES, com o pai vivo.
--
-- Conserto: no DELETE, o audit é pulado quando a organização já não existe. Não
-- se perde auditoria: a linha que ele escreveria seria apagada pelo cascade da
-- própria organização um instante depois. E a checagem fica SÓ no ramo DELETE —
-- pôr um `exists` no INSERT/UPDATE cobraria um SELECT em todo hot path de
-- escrita para proteger de um caso que não acontece lá.
--
-- ═══ DEFEITO 2 · não era possível apagar um AGENTE que já atendeu ═══
--
--   ERROR: new row for relation "crm_leads" violates check constraint
--          "crm_leads_owner_kind_coherence"
--
-- `crm_leads_owner_agent_id_fkey` é ON DELETE SET NULL; o CHECK exige
-- `owner_agent_id not null` quando `owner_kind = 'ai'`. O SET NULL zera um lado
-- e deixa o outro — estado que a constraint proíbe, com razão.
--
-- Conserto: um BEFORE DELETE em `ai_agents` desfaz a atribuição INTEIRA (os dois
-- campos), antes de a FK agir. O lead fica sem dono (`owner_kind is null`, que o
-- CHECK aceita) em vez de ficar num estado meio-atribuído.
--
-- Não se enfraquece o CHECK para tolerar `'ai'` sem agente: ele descreve um
-- invariante verdadeiro, e afrouxá-lo para acomodar uma operação rara trocaria
-- um erro barulhento por dados incoerentes em silêncio.

-- ── 1 · o audit não persegue uma organização que está sendo removida ────────
create or replace function public.fn_audit_log_row() returns trigger
    language plpgsql security definer
    set search_path to 'public'
    as $$
declare
  v_action text;
  v_org    uuid;
begin
  if tg_op = 'INSERT' then
    v_action := tg_table_name || '.created';
    v_org    := new.organization_id;
  elsif tg_op = 'UPDATE' then
    v_action := tg_table_name || '.updated';
    v_org    := new.organization_id;
  elsif tg_op = 'DELETE' then
    v_action := tg_table_name || '.deleted';
    v_org    := old.organization_id;

    -- A organização está indo embora (cascade em curso). Registrar a exclusão
    -- de um filho num tenant que deixa de existir não tem consumidor: a linha
    -- seria apagada pelo cascade em seguida — e tentar escrevê-la aborta a
    -- transação inteira, que era o defeito.
    --
    -- SÓ no ramo DELETE: um `exists` no INSERT/UPDATE cobraria um SELECT em
    -- todo hot path de escrita para cobrir um caso que não ocorre lá.
    if v_org is not null and not exists (select 1 from public.organizations where id = v_org) then
      return old;
    end if;
  end if;

  insert into public.api_audit_log (organization_id, actor_user_id, action, resource_type, resource_id, metadata)
  values (
    v_org,
    auth.uid(),
    v_action,
    tg_table_name,
    coalesce(new.id, old.id),
    case when tg_op = 'UPDATE'
      then jsonb_build_object('changed_fields', '[diff suppressed in v0.1]')
      else '{}'::jsonb
    end
  );

  return coalesce(new, old);
end $$;

-- ── 2 · apagar um agente desfaz a atribuição inteira, não metade dela ───────
create or replace function public.fn_liberar_leads_do_agente() returns trigger
    language plpgsql security definer
    set search_path to 'public'
    as $$
begin
  -- ANTES de a FK aplicar seu SET NULL. Zera os DOIS campos: deixar
  -- `owner_kind = 'ai'` com o agente nulo é exatamente o estado que
  -- `crm_leads_owner_kind_coherence` proíbe.
  update public.crm_leads
     set owner_agent_id = null,
         owner_kind     = null
   where owner_agent_id = old.id;
  return old;
end $$;

-- As TRÊS origens de EXECUTE (CLAUDE.md, doutrina de migrations):
--   `public`      — o grant que o Postgres dá a toda função ao criá-la;
--   `anon`        — o ALTER DEFAULT PRIVILEGES do baseline, que alcança toda
--                   função criada depois dele;
--   `authenticated` — idem, e é o que a varredura de hardening cobra.
--
-- Revogar de todas é seguro AQUI porque o único call site é o TRIGGER, e o
-- Postgres não exige EXECUTE do usuário para invocar função de trigger. Nenhuma
-- sessão chama esta função diretamente.
revoke execute on function public.fn_liberar_leads_do_agente() from public, anon, authenticated;
grant  execute on function public.fn_liberar_leads_do_agente() to service_role;

drop trigger if exists trg_liberar_leads_do_agente on public.ai_agents;
create trigger trg_liberar_leads_do_agente
  before delete on public.ai_agents
  for each row execute function public.fn_liberar_leads_do_agente();

comment on function public.fn_liberar_leads_do_agente() is
  'Migration 0115: desfaz a atribuição de leads antes de o agente ser apagado. '
  'Sem isto o SET NULL da FK zera owner_agent_id e deixa owner_kind=''ai'', '
  'violando crm_leads_owner_kind_coherence — e um agente que já atendeu alguém '
  'não podia ser removido.';


-- ---- ai_purpose_bindings: qual modelo cada ponto usa (migration 0126) ----
-- Onde a escolha de modelo de cada ponto do sistema que usa IA passa a morar.
-- Uma linha por (organização, ponto); ausência de linha = comportamento
-- anterior preservado, então re-aplicar num clone não muda o funcionamento de
-- nada. `provider` sem CHECK de propósito: é vocabulário aberto (os três CHECKs
-- de provider que já existem são o que trava a entrada da OpenRouter, e um
-- quarto repetiria o erro). `base_url` nasce para endpoint compatível com a API
-- da OpenAI — OpenRouter hoje, modelo local depois.
create table if not exists public.ai_purpose_bindings (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  purpose text not null,
  provider text not null,
  credential_id uuid references public.ai_provider_credentials(id) on delete cascade,
  model_id text not null,
  base_url text,
  is_enabled boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Deduplicar ANTES da constraint: um clone que tenha rodado uma versão
-- intermediária desta frente pode ter duas linhas para o mesmo ponto, e aí o
-- update.sh (que roda SEM ON_ERROR_STOP) morreria aqui em silêncio. Fica a
-- mais recente, que é a última escolha do operador.
delete from public.ai_purpose_bindings a
 using public.ai_purpose_bindings b
 where a.organization_id = b.organization_id
   and a.purpose = b.purpose
   and (a.updated_at, a.id) < (b.updated_at, b.id);

do $$
begin
  if not exists (
    select 1 from pg_constraint
     where conname = 'ai_purpose_bindings_org_purpose_unique'
       and conrelid = 'public.ai_purpose_bindings'::regclass
  ) then
    alter table public.ai_purpose_bindings
      add constraint ai_purpose_bindings_org_purpose_unique unique (organization_id, purpose);
  end if;
end $$;

create index if not exists ai_purpose_bindings_org_idx
  on public.ai_purpose_bindings (organization_id);
create index if not exists ai_purpose_bindings_lookup_idx
  on public.ai_purpose_bindings (organization_id, purpose) where is_enabled;
create index if not exists ai_purpose_bindings_credential_idx
  on public.ai_purpose_bindings (credential_id) where credential_id is not null;

-- (migration 0141) A FK da credencial nasceu `on delete cascade`, e isso fazia
-- rotacionar uma chave — apagar a antiga, cadastrar a nova — APAGAR a linha
-- inteira do binding, levando junto provider, model_id e base_url. A tela
-- passava a dizer "Usando o padrão da organização", frase verdadeira sobre um
-- estado que ninguém escolheu. `set null` desvincula sem apagar: NULL já
-- significa "use a chave da instalação", que é como todo binding nasce.
-- Reescrita incondicional (drop + add) para o clone que já tem o CASCADE.
alter table public.ai_purpose_bindings
  drop constraint if exists ai_purpose_bindings_credential_id_fkey;
alter table public.ai_purpose_bindings
  add constraint ai_purpose_bindings_credential_id_fkey
  foreign key (credential_id) references public.ai_provider_credentials(id)
  on delete set null;

alter table public.ai_purpose_bindings enable row level security;

drop policy if exists tenant_isolation_ai_purpose_bindings_all on public.ai_purpose_bindings;
create policy tenant_isolation_ai_purpose_bindings_all on public.ai_purpose_bindings
  using (organization_id in (select public.fn_user_org_ids()))
  with check (organization_id in (select public.fn_user_org_ids()));

drop trigger if exists ai_purpose_bindings_updated_at on public.ai_purpose_bindings;
create trigger ai_purpose_bindings_updated_at
  before update on public.ai_purpose_bindings
  for each row execute function public.fn_set_updated_at();

comment on table public.ai_purpose_bindings is
  'Migration 0126: qual provedor/credencial/modelo cada ponto do sistema que usa IA deve usar, por organização. O catálogo dos pontos vive em lib/ai/pontos/registro.ts e o par é vigiado por tests/unit/pontos-de-ia-completude.test.ts.';



-- ---- provider vira vocabulário aberto + catálogo sincronizável (migration 0127) ----
-- Os três CHECKs de provider travavam anthropic|openai|google, o que torna
-- impossível cadastrar uma chave da OpenRouter (ou de qualquer provedor novo, ou
-- de um modelo local) — o INSERT viola constraint antes de qualquer código rodar.
-- Vocabulário ABERTO por doutrina: quem recusa provider desconhecido é o registry,
-- com erro tipado, não uma constraint que faria o update.sh do clone quebrar.
alter table public.ai_agent_versions       drop constraint if exists ai_agent_versions_provider_check;
alter table public.ai_models               drop constraint if exists ai_models_provider_check;
alter table public.ai_provider_credentials drop constraint if exists ai_provider_credentials_provider_check;

-- Aberto não é livre: string vazia seria linha que nenhum registry resolve e
-- nenhuma tela exibe.
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'ai_models_provider_nao_vazio') then
    alter table public.ai_models add constraint ai_models_provider_nao_vazio check (length(btrim(provider)) > 0);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'ai_provider_credentials_provider_nao_vazio') then
    alter table public.ai_provider_credentials add constraint ai_provider_credentials_provider_nao_vazio check (length(btrim(provider)) > 0);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'ai_agent_versions_provider_nao_vazio') then
    alter table public.ai_agent_versions add constraint ai_agent_versions_provider_nao_vazio check (length(btrim(provider)) > 0);
  end if;
end $$;

alter table public.ai_models add column if not exists source text not null default 'manual';
alter table public.ai_models add column if not exists synced_at timestamptz;
alter table public.ai_models add column if not exists supports_vision boolean not null default false;

-- Deduplicar ANTES do índice único (o update.sh roda sem ON_ERROR_STOP: índice
-- que falha é pulado em silêncio e o upsert do sincronizador volta a duplicar).
delete from public.ai_models a
 using public.ai_models b
 where a.provider = b.provider
   and a.model_id = b.model_id
   and (
     (a.input_price_per_million_cents is null and b.input_price_per_million_cents is not null)
     or (
       (a.input_price_per_million_cents is null) = (b.input_price_per_million_cents is null)
       and a.id < b.id
     )
   );

create unique index if not exists ai_models_provider_model_unique on public.ai_models (provider, model_id);
create index if not exists ai_models_source_idx on public.ai_models (source) where deprecated_at is null;

comment on column public.ai_models.source is
  'Migration 0127: ''manual'' ou o nome do sincronizador (ex.: ''openrouter''). O sincronizador só mexe nas linhas da PRÓPRIA origem — apagar o que um humano cadastrou seria perder configuração sem aviso.';
comment on column public.ai_models.synced_at is
  'Migration 0127: quando a origem confirmou este modelo pela última vez. Modelo que some recebe deprecated_at, nunca DELETE: a linha ainda é referenciada pelo histórico de custo.';



-- ---- llm_calls registra a FALHA, não só o sucesso (migration 0128) ----
-- A tabela gravava uma linha por chamada de modelo e só quando dava certo: o
-- INSERT vivia depois do generateText, sem try em volta. Provedor recusando a
-- chave, modelo inexistente, conta sem saldo — a exceção subia e nada ficava
-- gravado. A tabela que deveria explicar era justamente a que ficava vazia no
-- caso que precisa de explicação, e é a causa direta de "o agente não responde
-- e não aparece erro em lugar nenhum".
alter table public.llm_calls add column if not exists status text not null default 'ok';
alter table public.llm_calls add column if not exists error_code text;
alter table public.llm_calls add column if not exists error_message text;
alter table public.llm_calls add column if not exists http_status int;
alter table public.llm_calls add column if not exists origem_da_escolha text;

-- Corrigir os dados ANTES da constraint: o update.sh roda sem ON_ERROR_STOP, e
-- um CHECK que falhasse seria pulado em silêncio, deixando o clone sem guarda.
update public.llm_calls set status = 'ok' where status is null or status not in ('ok', 'erro');

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'llm_calls_status_check') then
    alter table public.llm_calls add constraint llm_calls_status_check check (status in ('ok', 'erro'));
  end if;
end $$;

create index if not exists llm_calls_erros_idx
  on public.llm_calls (organization_id, created_at desc) where status = 'erro';
create index if not exists llm_calls_purpose_idx
  on public.llm_calls (organization_id, purpose, created_at desc);

comment on column public.llm_calls.status is
  'Migration 0128: ''ok'' | ''erro''. Antes desta migration a tabela só registrava sucesso.';
comment on column public.llm_calls.error_message is
  'Migration 0128: texto do provedor, truncado. NUNCA prompt, resposta ou chave.';
comment on column public.llm_calls.origem_da_escolha is
  'Migration 0128: quem decidiu usar este modelo. Transforma o log de "o que aconteceu" em "por que aconteceu".';






-- ---- uma tabela de telemetria de IA, não duas (migration 0130) ----
-- `agent_id` NÃO existia em llm_calls, e sem ele a unificação jogaria fora a
-- atribuição de custo por agente — junto com o filtro por agente da tela de uso,
-- que é como o operador descobre qual agente está consumindo a conta. Perder uma
-- capacidade em nome de unificar seria trocar um problema por outro.
alter table public.llm_calls add column if not exists agent_id uuid
  references public.ai_agents(id) on delete set null;
create index if not exists llm_calls_agent_idx
  on public.llm_calls (organization_id, agent_id, created_at desc) where agent_id is not null;

alter table public.llm_calls add column if not exists legacy_invocation_id uuid;

create unique index if not exists llm_calls_legacy_invocation_unique
  on public.llm_calls (legacy_invocation_id) where legacy_invocation_id is not null;

comment on column public.llm_calls.legacy_invocation_id is
  'Migration 0130: id da linha de ai_invocations que originou esta. Existe para o backfill ser '
  'idempotente — o update.sh re-aplica o baseline a cada atualização, e sem esta marca o custo '
  'histórico cresceria sozinho a cada execução.';

-- O backfill. `on conflict do nothing` sobre o índice único faz a re-execução
-- ser inócua. `purpose` recebe o `invocation_kind` porque é o mesmo eixo com
-- nomes diferentes; o vocabulário de ambos já está no registro de pontos.
insert into public.llm_calls (
  organization_id, agent_id, contact_id, job_id, purpose, provider, model,
  input_tokens, output_tokens, cost_cents, latency_ms, created_at,
  status, error_code, legacy_invocation_id
)
select
  i.organization_id,
  i.agent_id,
  null,                       -- ai_invocations guarda conversation/message, não contato
  null,
  i.invocation_kind,
  -- O provider não era guardado; deriva-se do prefixo do modelo, e quando não
  -- dá para saber vai 'desconhecido' em vez de um chute que viraria estatística.
  case
    when i.model like 'anthropic/%' then 'anthropic'
    when i.model like 'openai/%'    then 'openai'
    when i.model like 'google/%'    then 'google'
    when i.model like 'claude%'     then 'anthropic'
    when i.model like 'gpt%'        then 'openai'
    when i.model like 'gemini%'     then 'google'
    else 'desconhecido'
  end,
  i.model,
  i.prompt_tokens,
  i.completion_tokens,
  i.cost_cents,
  i.latency_ms,
  i.created_at,
  case when i.error_payload is not null then 'erro' else 'ok' end,
  case when i.error_payload is not null then 'erro_legado' else null end,
  i.id
from public.ai_invocations i
where not exists (
  select 1 from public.llm_calls c where c.legacy_invocation_id = i.id
)
on conflict do nothing;

comment on table public.ai_invocations is
  'DEPRECIADA na migration 0130 — a telemetria de IA vive em llm_calls. Mantida como histórico '
  '(a doutrina do repo é depreciar, não deletar) e porque as linhas antigas são a prova do que foi '
  'gasto. Nada escreve mais aqui; leituras novas usam llm_calls.';

-- ---- o orçamento do mês não conta o backfill como gasto novo (migration 0140) ----
--
-- Este bloco tem de vir DEPOIS do backfill da 0130, e é por isso que ele está
-- aqui e não junto do trigger da 0095. `fn_update_budget_consumption` soma
-- `NEW.cost_cents` sem olhar a data, e o backfill é um INSERT: cada linha
-- migrada — inclusive as de meses passados — era somada ao consumo do mês
-- corrente. Medido em pg17: gasto real do mês 1600, contador em 3000 depois de
-- um `update.sh` e estabilizando em 2600, nunca em 1600. Numa organização sem
-- gasto no mês, o contador saltava de 0 para o histórico inteiro — 200% do
-- limite padrão no caso medido — e a IA do clone podia parar sem nenhuma
-- chamada nova.
--
-- A correção é dar a ÚLTIMA PALAVRA a um recomputo que ATRIBUI (não incrementa)
-- o gasto real do mês, contando cada linha uma vez só. Vale qualquer que tenha
-- sido o estado deixado pelo trigger, e a re-aplicação chega no mesmo número.
-- Racional completo em supabase/migrations/20260808050000_0140_*.sql.
insert into public.ai_budgets (organization_id, current_month_consumed_cents)
select o.id,
       coalesce((select sum(c.cost_cents) from public.llm_calls c
                 where c.organization_id = o.id
                   and c.created_at >= date_trunc('month', now())), 0)
     + coalesce((select sum(i.cost_cents) from public.ai_invocations i
                 where i.organization_id = o.id
                   and i.created_at >= date_trunc('month', now())
                   and not exists (
                     select 1 from public.llm_calls c2 where c2.legacy_invocation_id = i.id
                   )), 0)
from public.organizations o
on conflict (organization_id) do update
set current_month_consumed_cents = excluded.current_month_consumed_cents,
    updated_at = now();
-- ---- telefone do contato @lid (migration 0122) ----
-- O kit self-host aplica SÓ este arquivo — no install (banco novo, ON_ERROR_STOP)
-- e no update (banco existente, SEM a flag). Tudo abaixo é idempotente e
-- auto-curativo: a dedup por lid roda ANTES do índice único, senão o update.sh
-- de um clone com contatos duplicados quebra no meio.
--
-- Racional medido em supabase/migrations/20260807060000_0122_telefone_do_lid.sql.
-- Em uma linha: 76 de 76 payloads @lid trazem o telefone em
-- `_data.key.remoteJidAlt` e ninguém lia; e gravar esse telefone mudava a
-- `wa_identity` GERADA, quebrava o reencontro pelo `on conflict` e duplicava o
-- contato — por isso a correlação passa a ter coluna própria (`wa_lid`).

-- ---- 1 · wa_lid: a correlação que sobrevive ao telefone ----
-- Gerada, e não escrita à mão, pelo mesmo motivo de `wa_identity`: valor
-- derivado que alguém precisa lembrar de atualizar é valor que diverge. O
-- `nullif` no fim evita que contato sem lid vire string vazia e colida no índice
-- único com todos os outros contatos sem lid.
alter table public.contacts
  add column if not exists wa_lid text
  generated always as (
    nullif(regexp_replace(coalesce(source_metadata->>'waha_lid', ''), '@.*$', ''), '')
  ) stored;

-- ---- 2 · deduplicar ANTES da constraint (auto-curativo) ----
-- Um clone pode ter dois contatos com o mesmo lid — nasceram antes da 0027, ou
-- de uma janela em que o upsert ainda fazia check-then-act. Criar o índice único
-- sem tratar isso quebraria o `update.sh` do clone, que é exatamente o que a
-- doutrina de migrations proíbe.
--
-- O sobrevivente é o mais ANTIGO (é dele o histórico); os outros são marcados
-- como fundidos e suas referências repontadas — mesma mecânica do bloco B1 da
-- 0027, que já existe no baseline.
with ranked as (
  select id,
         first_value(id) over (
           partition by organization_id,
             nullif(regexp_replace(coalesce(source_metadata->>'waha_lid', ''), '@.*$', ''), '')
           order by created_at asc, id asc
         ) as canonical_id
    from public.contacts
   where is_merged_into is null
     and nullif(regexp_replace(coalesce(source_metadata->>'waha_lid', ''), '@.*$', ''), '') is not null
)
update public.contacts c
   set is_merged_into = r.canonical_id, merged_at = now()
  from ranked r
 where c.id = r.id and r.id <> r.canonical_id;

update public.conversations       t set contact_id = c.is_merged_into from public.contacts c where t.contact_id = c.id and c.is_merged_into is not null;
update public.messages            t set contact_id = c.is_merged_into from public.contacts c where t.contact_id = c.id and c.is_merged_into is not null;
update public.ai_agent_runs       t set contact_id = c.is_merged_into from public.contacts c where t.contact_id = c.id and c.is_merged_into is not null;
update public.crm_lead_activities t set contact_id = c.is_merged_into from public.contacts c where t.contact_id = c.id and c.is_merged_into is not null;
update public.crm_leads           t set contact_id = c.is_merged_into from public.contacts c where t.contact_id = c.id and c.is_merged_into is not null;
update public.lgpd_requests       t set contact_id = c.is_merged_into from public.contacts c where t.contact_id = c.id and c.is_merged_into is not null;
update public.orders              t set contact_id = c.is_merged_into from public.contacts c where t.contact_id = c.id and c.is_merged_into is not null;

create unique index if not exists uniq_contacts_org_wa_lid
  on public.contacts (organization_id, wa_lid)
  where wa_lid is not null and is_merged_into is null;

-- ---- 3 · o upsert passa a reencontrar por LID, e a completar o que falta ----
-- A versão de 6 parâmetros tinha DOIS buracos, além do telefone:
--   (a) no conflito só mexia em `display_name`, com `coalesce(existente, novo)` —
--       um nome ruim gravado uma vez congelava para sempre e nenhum dado
--       descoberto depois entrava;
--   (b) casava só por `wa_identity`, então não reencontrava o contato cuja
--       identidade mudou.
--
-- A regra nova é "completar, nunca sobrescrever": o que já está preenchido
-- vence, o que está vazio é preenchido. Assim um telefone descoberto no 5º
-- webhook entra, e um nome que o atendente corrigiu à mão não é desfeito pelo
-- pushName do WhatsApp.
create or replace function public.fn_upsert_wa_contact(
  p_org uuid, p_kind text, p_phone text, p_lid text, p_chat_id text, p_notify text
) returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_id uuid;
  v_conflito text;
  v_lid text := nullif(regexp_replace(coalesce(p_lid, ''), '@.*$', ''), '');
  v_phone text := nullif(p_phone, '');
begin
  -- ⚠️ A ASSINATURA NÃO MUDA, e não é economia de digitação.
  --
  -- A primeira versão desta migration acrescentava um 7º parâmetro
  -- (`p_phone_alt`) para o telefone vindo de `_data.key.remoteJidAlt`. Isso
  -- criava uma função nova aos olhos do Postgres, obrigava a dropar a de 6 e
  -- forçava a edição de DOIS invariantes de hardening que citam a assinatura —
  -- que o hook do repo (com razão) congela.
  --
  -- Quem sabe QUAL telefone usar é o chamador: `lib/waha/ingest.ts` já resolve o
  -- chatId e agora também lê o `remoteJidAlt`. Ele manda um telefone só, em
  -- `p_phone`. Menos superfície, mesma capacidade, e os grants existentes
  -- continuam valendo — a catraca levou ao desenho menor.

  -- 1 · pela correlação do WhatsApp, que NÃO depende do telefone.
  --     `wa_identity` é gerada com o telefone na frente do lid: um contato @lid
  --     que ganha número passa a valer `phone:+Y` e o `on conflict` antigo
  --     deixava de reencontrá-lo — nascia um contato por mensagem.
  if v_lid is not null then
    select id into v_id from public.contacts
     where organization_id = p_org and wa_lid = v_lid and is_merged_into is null
     limit 1;
  end if;

  -- 2 · pelo telefone — é aqui que a pessoa que já existia por número (import,
  --     formulário, pedido) deixa de virar um segundo contato ao escrever no
  --     WhatsApp. Sem este passo, descobrir o telefone criaria o gêmeo em vez de
  --     evitá-lo.
  if v_id is null and v_phone is not null then
    select id into v_id from public.contacts
     where organization_id = p_org and phone_number = v_phone and is_merged_into is null
     limit 1;
  end if;

  -- 3 · COMPLETA o que falta, nunca sobrescreve.
  --     A versão anterior só mexia em `display_name` no conflito, com
  --     `coalesce(existente, novo)`: um nome ruim gravado uma vez congelava para
  --     sempre, e telefone ou lid descobertos depois NUNCA entravam.
  -- O telefone descoberto só sobe para a coluna ÚNICA se ainda não for de outro
  -- contato vivo da org. Sem esta guarda o caso "contato @lid sem telefone + a
  -- mesma pessoa já cadastrada por número" (import, pedido, formulário) estoura
  -- `uniq_contacts_org_phone`; `lib/waha/ingest.ts:343` transforma a exceção em
  -- `return null` e `:459` descarta a mensagem com o webhook respondendo 200 — a
  -- mensagem do cliente some, e some de novo a cada mensagem seguinte daquele
  -- contato. Medido na triagem; não acontece na `main`, é regressão desta
  -- migration. A etapa 2 (busca por telefone) não protege: ela só roda quando a
  -- etapa 1 NÃO achou.
  --
  -- Fundir os dois contatos seria o desfecho semanticamente certo — é a mesma
  -- pessoa, e o `remoteJidAlt` é justamente quem afirma isso. Mas fusão é
  -- IRREVERSÍVEL, e a regra do tempo da doutrina proíbe consumar irreversível no
  -- tempo da máquina, dentro de um webhook. Aqui o dado não se perde: vai para
  -- `source_metadata.telefone_em_conflito`, que não é único, e a decisão de
  -- fundir fica para quem opera.
  if v_id is not null and v_phone is not null and exists (
    select 1 from public.contacts
     where organization_id = p_org and phone_number = v_phone
       and is_merged_into is null and id <> v_id
  ) then
    v_conflito := v_phone;
    v_phone := null;
  end if;

  if v_id is not null then
    update public.contacts set
      phone_number = coalesce(phone_number, v_phone),
      display_name = coalesce(display_name, nullif(p_notify, '')),
      source_metadata = source_metadata
        || case when v_lid is not null then jsonb_build_object('waha_lid', v_lid) else '{}'::jsonb end
        || case when p_chat_id is not null then jsonb_build_object('waha_chat_id', p_chat_id) else '{}'::jsonb end
        || case when nullif(p_notify, '') is not null then jsonb_build_object('notify_name', p_notify) else '{}'::jsonb end
        || case when v_conflito is not null then jsonb_build_object('telefone_em_conflito', v_conflito) else '{}'::jsonb end,
      updated_at = now()
    where id = v_id;
    return v_id;
  end if;

  insert into public.contacts (organization_id, phone_number, source, consent, tags, source_metadata, display_name)
  values (p_org, v_phone, 'whatsapp', '{}'::jsonb, '{}'::text[],
    case when v_lid is not null
      then jsonb_build_object('waha_lid', v_lid, 'waha_chat_id', p_chat_id, 'notify_name', nullif(p_notify, ''))
      else jsonb_build_object('waha_chat_id', p_chat_id, 'notify_name', nullif(p_notify, '')) end,
    nullif(p_notify, ''))
  returning id into v_id;
  return v_id;
end; $$;

-- Os grants da assinatura de 6 já existem desde a 0027 e continuam valendo — por
-- isso não há `drop function` aqui, e por isso os invariantes de hardening não
-- precisaram ser tocados.

-- ---- 4 · o rótulo técnico legado sai ----
-- Medido na produção: 3 linhas com `Contato 543134@lid` e `Contato 900928` —
-- duas formas, porque duas versões do código antigo os escreveram. Nenhum código
-- vivo produz isso hoje (o produtor morreu no commit c890b403); é resíduo, e o
-- passo seguinte da spec 17 vai LER o nome do contato para o título do card, o
-- que faria o resíduo vazar para o kanban.
--
-- ⚠️ `and is_anonymized = false` NÃO é zelo: `Contato Anonimizado #<id>` também
-- começa com "Contato " e é gravado deliberadamente pela rota de LGPD. Sem esta
-- guarda, o backfill REVERTERIA anonimizações — violação direta da regra L-04,
-- cuja exceção é "Nenhuma".
--
-- Vira NULL, e não um rótulo novo: quem decide o que mostrar quando não há nome
-- é a tela. Gravar texto de exibição no banco foi o que criou este problema.
update public.contacts
   set display_name = null, updated_at = now()
 where display_name ~ '^Contato [0-9]+(@lid)?$'
   and is_anonymized = false;


-- ---- fila de confirmação de dado do contato (migration 0123) ----
-- O Operador PROPÕE, um humano CONFIRMA — o dado que o cliente diz na conversa
-- não é gravado direto (spec 17 §4b). Forma copiada de `crm_lead_reactivations`,
-- que já é uma fila de proposta com prazo, decisão datada e idempotência por
-- índice parcial; a chave aqui é o CONTATO + campo, porque a proposta é sobre a
-- pessoa. Racional completo na migration.
--
-- Idempotente e auto-curativo: `create table if not exists`, constraints com
-- `drop ... if exists` antes, `create or replace function`.

create table if not exists public.contact_field_proposals (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  contact_id uuid not null references public.contacts(id) on delete cascade,

  -- QUAL campo. Vocabulário FECHADO por CHECK: o que entra aqui vira escrita em
  -- `contacts`, e campo livre deixaria a IA propor qualquer coluna.
  campo text not null,

  -- O valor proposto e o que existia quando a proposta nasceu. O segundo é o
  -- `from` que a regra L-06 exige — e existe ANTES da confirmação justamente
  -- para que a decisão seja tomada com os dois lados à vista.
  valor_proposto text not null,
  valor_anterior text,

  -- DE ONDE veio, para quem decide poder conferir em vez de acreditar.
  -- `trecho` é o que a pessoa escreveu; sem ele a confirmação é um ato de fé.
  conversation_id uuid references public.conversations(id) on delete set null,
  message_id uuid references public.messages(id) on delete set null,
  trecho text,
  proposed_by_agent_id uuid references public.ai_agents(id) on delete set null,

  status text not null default 'pending',

  -- Carimbados pelo BANCO, nunca pelo processo — mesma razão da 0081: instantes
  -- comparados entre si vêm do mesmo relógio.
  proposed_at timestamptz not null default now(),
  expires_at timestamptz not null,
  decided_at timestamptz,
  decided_by_user_id uuid references auth.users(id) on delete set null,
  -- Por que foi recusada. É o LAÇO DE RETORNO (invariante 7): proposta que o
  -- humano rejeita diz onde a IA erra, e sem o motivo o sinal é só um número.
  motivo_recusa text,
  updated_at timestamptz not null default now()
);

comment on table public.contact_field_proposals is
  'Dado do contato que a IA ouviu na conversa e propôs — aguardando confirmação humana (spec 17 §4b). SEMPRE com prazo: proposta que ninguém decide vira badge permanente, que simula atenção e adia a decisão. No vencimento sai da tela e vira item de caixa.';

alter table public.contact_field_proposals
  drop constraint if exists contact_field_proposals_campo_check;
alter table public.contact_field_proposals
  add constraint contact_field_proposals_campo_check check (
    campo = any (array['email', 'name', 'phone_number']::text[])
  );

alter table public.contact_field_proposals
  drop constraint if exists contact_field_proposals_status_check;
alter table public.contact_field_proposals
  add constraint contact_field_proposals_status_check check (
    status = any (array['pending', 'accepted', 'dismissed', 'expired']::text[])
  );

-- Prazo no futuro: proposta que nasce vencida vira item de caixa no primeiro
-- tick e ninguém entende de onde veio.
alter table public.contact_field_proposals
  drop constraint if exists contact_field_proposals_prazo_no_futuro;
alter table public.contact_field_proposals
  add constraint contact_field_proposals_prazo_no_futuro check (expires_at > proposed_at);

-- Decisão e decisor andam juntos. Status decidido sem `decided_at` é registro
-- que não sabe dizer quando aconteceu — e é essa a pergunta que a auditoria faz.
alter table public.contact_field_proposals
  drop constraint if exists contact_field_proposals_decisao_datada;
alter table public.contact_field_proposals
  add constraint contact_field_proposals_decisao_datada check (
    (status = 'pending' and decided_at is null)
    or (status <> 'pending' and decided_at is not null)
  );

-- ⚠️ ESTE ÍNDICE É A IDEMPOTÊNCIA — não é otimização.
--
-- A IA vai ouvir o mesmo e-mail em dez mensagens seguidas. Sem ele, dez
-- propostas idênticas viram dez linhas e a tela do humano vira uma coluna de
-- repetições. `where not exists` no código NÃO substitui: é check-then-act, e
-- dois turnos concorrentes passam pela janela — o mesmo defeito que a 0027 veio
-- matar nos contatos.
--
-- PARCIAL: propostas decididas ficam como histórico e não bloqueiam a próxima. O
-- cliente pode corrigir o e-mail que ele mesmo deu errado, e impedir isso
-- deixaria a correção sem caminho.
create unique index if not exists uq_contact_field_proposals_uma_viva
  on public.contact_field_proposals (organization_id, contact_id, campo)
  where status = 'pending';

-- O worker de vencimento varre por aqui.
create index if not exists idx_contact_field_proposals_vencendo
  on public.contact_field_proposals (organization_id, expires_at)
  where status = 'pending';

alter table public.contact_field_proposals enable row level security;

drop policy if exists tenant_isolation_contact_field_proposals_all on public.contact_field_proposals;
create policy tenant_isolation_contact_field_proposals_all on public.contact_field_proposals
  for all
  using (organization_id in (select public.fn_user_org_ids()))
  with check (organization_id in (select public.fn_user_org_ids()));

revoke all on public.contact_field_proposals from anon;

-- `proposed_at` e `updated_at` vêm do banco.
create or replace function public.fn_carimba_proposta_de_dado()
  returns trigger
  language plpgsql
  set search_path to 'public', 'pg_temp'
as $$
begin
  if tg_op = 'INSERT' then
    new.proposed_at := now();
  end if;
  new.updated_at := now();
  return new;
end$$;

revoke all on function public.fn_carimba_proposta_de_dado() from public, anon;

drop trigger if exists trg_contact_field_proposals_carimbo on public.contact_field_proposals;
create trigger trg_contact_field_proposals_carimbo
  before insert or update on public.contact_field_proposals
  for each row
  execute function public.fn_carimba_proposta_de_dado();

-- ---- LGPD: anonimizar o contato apaga as propostas dele ----
--
-- Sem isto, anonimizar um contato deixaria o e-mail dele VIVO dentro de uma
-- proposta pendente — PII sobrevivendo ao direito de esquecimento numa tabela
-- que ninguém lembraria de olhar.
--
-- ⚠️ TRIGGER NO ESTADO, não chamada dentro do cascade — e a escolha importa.
-- Há mais de um caminho que anonimiza: `fn_lgpd_cascade_redact_contact` (o
-- cascade completo) e `/api/v1/lgpd/anonymize` (a rota direta), e amanhã pode
-- haver um DBA fazendo à mão. Pendurar a limpeza em UM deles deixaria os outros
-- vazando; pendurar no FATO (`is_anonymized` virou true) cobre todos, inclusive
-- os que ainda não existem. É também a diferença entre editar uma função de 180
-- linhas vinda de dump — com o risco que isso traz — e acrescentar 10.
--
-- As propostas são APAGADAS, não redigidas: diferente da timeline, aqui não há
-- histórico a preservar (proposta não decidida nunca virou fato) e o conteúdo é
-- integralmente dado pessoal.
create or replace function public.fn_apaga_propostas_de_contato_anonimizado()
  returns trigger
  language plpgsql
  security definer
  set search_path to 'public', 'pg_temp'
as $$
begin
  delete from public.contact_field_proposals where contact_id = new.id;
  return new;
end$$;

revoke all on function public.fn_apaga_propostas_de_contato_anonimizado() from public;
revoke execute on function public.fn_apaga_propostas_de_contato_anonimizado() from anon;
revoke execute on function public.fn_apaga_propostas_de_contato_anonimizado() from authenticated;

drop trigger if exists trg_contacts_anonimizado_limpa_propostas on public.contacts;
create trigger trg_contacts_anonimizado_limpa_propostas
  after update of is_anonymized on public.contacts
  for each row
  when (new.is_anonymized = true and coalesce(old.is_anonymized, false) = false)
  execute function public.fn_apaga_propostas_de_contato_anonimizado();


-- ---- escopo de funil do agente (migration 0125) ----
-- O agente só ESCREVE nos funis marcados; vazio = NENHUM (falha fechada).
-- Medido: uma organização com 4 funis e 5 agentes de negócios diferentes, todos
-- alcançando todos. A coluna vive na VERSÃO para a permissão subir junto com o
-- resto quando alguém publica — escopo fora do ciclo rascunho→publicar muda o
-- alcance do agente sem ninguém ter publicado nada.
--
-- Traz junto o conserto do trigger de imutabilidade, que parava no `followup` e
-- ignorava as NOVE colunas posteriores: sem isso, um escopo de PERMISSÃO seria
-- editável numa versão publicada sem virar versão nova — a própria ausência de
-- escopo, com aparência de controle. Racional completo na migration.

alter table public.ai_agent_versions
  add column if not exists pipeline_ids uuid[] not null default '{}'::uuid[];

comment on column public.ai_agent_versions.pipeline_ids is
  'Funis em que ESTE agente pode escrever (mover, editar, encerrar, taguear). Vazio = NENHUM: falha fechada. Escopo de ESCRITA; leitura não é filtrada por aqui (declarado na spec 17 §5).';

-- ---- backfill: o que JÁ funcionava continua funcionando ----
--
-- "Agente novo nasce fechado" e "agente existente vira fechado retroativamente"
-- são coisas MUITO diferentes. Sem este bloco, no dia do deploy todo agente em
-- produção pararia de mexer em card — de uma vez, e em silêncio.
--
-- O escopo inicial é DERIVADO do que cada agente realmente fez: os funis onde
-- ele já registrou atividade. Isso respeita o que funcionava E fecha os funis
-- que ele nunca tocou, que é o objetivo.
--
-- Medido antes de escrever: na produção deste projeto, apenas 1 dos 8 agentes
-- tem histórico (o SDR, no funil "Pedidos"). Os outros 7 nascem fechados sem
-- quebrar nada, porque nunca moveram card nenhum.
--
-- Só para versões PUBLICADAS/rascunho que ainda estão vazias — re-aplicar não
-- reabre escopo que alguém tenha fechado à mão depois.
update public.ai_agent_versions v
   set pipeline_ids = sub.funis
  from (
    select a.actor_agent_id as agent_id,
           array_agg(distinct l.pipeline_id) as funis
      from public.crm_lead_activities a
      join public.crm_leads l on l.id = a.lead_id
     where a.actor_agent_id is not null
     group by a.actor_agent_id
  ) sub
 where v.agent_id = sub.agent_id
   and v.pipeline_ids = '{}'::uuid[];

-- ---- o trigger de imutabilidade para de ignorar metade da configuração ----
--
-- ⚠️ CONSERTO OBRIGATÓRIO NO MESMO ARQUIVO, e não uma limpeza de brinde.
--
-- `fn_ai_agent_version_content_immutable` parava no campo `followup` e não
-- conhecia NENHUMA das nove colunas acrescentadas depois dele. Numa versão já
-- PUBLICADA era possível trocar o modelo do Operador, as ferramentas dele, o
-- corte de mensagens — sem virar versão nova e sem deixar trilha.
--
-- Acrescentar `pipeline_ids` sem consertar isso seria pior que não acrescentar:
-- um escopo de PERMISSÃO editável em produção sem publicar nada é a própria
-- ausência de escopo, com aparência de controle.
create or replace function fn_ai_agent_version_content_immutable() returns trigger
language plpgsql as $fn$
begin
  if old.status <> 'draft' and (
       new.system_prompt          is distinct from old.system_prompt
    or new.provider               is distinct from old.provider
    or new.model                  is distinct from old.model
    or new.credential_id          is distinct from old.credential_id
    or new.tool_ids               is distinct from old.tool_ids
    or new.trigger_config         is distinct from old.trigger_config
    or new.channel_session_id     is distinct from old.channel_session_id
    or new.max_steps              is distinct from old.max_steps
    or new.token_budget           is distinct from old.token_budget
    or new.cost_budget_cents      is distinct from old.cost_budget_cents
    or new.history_message_window is distinct from old.history_message_window
    or new.history_token_window   is distinct from old.history_token_window
    or new.handoff_keywords       is distinct from old.handoff_keywords
    or new.handoff_tool_enabled   is distinct from old.handoff_tool_enabled
    or new.followup               is distinct from old.followup
    -- ↓ as nove que o trigger nunca cobriu, mais a desta migration
    or new.multimodal_input       is distinct from old.multimodal_input
    or new.video_frames_enabled   is distinct from old.video_frames_enabled
    or new.split_messages         is distinct from old.split_messages
    or new.split_max_chars        is distinct from old.split_max_chars
    or new.cases_enabled          is distinct from old.cases_enabled
    or new.operator_enabled       is distinct from old.operator_enabled
    or new.operator_model         is distinct from old.operator_model
    or new.operator_tool_ids      is distinct from old.operator_tool_ids
    or new.pipeline_ids           is distinct from old.pipeline_ids
    or new.version_number         is distinct from old.version_number
    or new.agent_id               is distinct from old.agent_id
    or new.organization_id        is distinct from old.organization_id
  ) then
    raise exception 'ai_agent_versions % é imutável (status=%): mudança de conteúdo = versão draft nova; rollback = revert (clona + publica)',
      old.id, old.status;
  end if;
  return new;
end;
$fn$;

drop trigger if exists trg_ai_agent_versions_content_immutable on public.ai_agent_versions;
create trigger trg_ai_agent_versions_content_immutable
  before update on public.ai_agent_versions
  for each row execute function fn_ai_agent_version_content_immutable();

notify pgrst, 'reload schema';

-- ---- camadas de segurança por organização (migration 0142) ----
--
-- As duas verificações que consultam um modelo (e por isso custam por mensagem)
-- passam a ser escolha da organização, na tela do agente, em vez de variável de
-- ambiente do worker — que é por PROCESSO e só alcançável por quem edita o .env
-- da VPS e reinicia o contêiner.
--
-- AUSÊNCIA DE LINHA NÃO É "DESLIGADO": sem linha, vale o ambiente. É o que
-- mantém intacta a instalação que já decidiu isso no .env — aplicar este bloco
-- não muda o comportamento de ninguém, só cria a porta.
--
-- `layer` sem CHECK, de propósito (vocabulário ABERTO, CLAUDE.md): um clone com
-- valor que este build não conhece quebraria o update.sh. O vocabulário vive no
-- TypeScript.
--
-- Idempotente e auto-curativo: `create table if not exists` + `drop policy if
-- exists` antes do `create policy`.
--
-- TABELA NOVA NASCE CONCEDIDA, e não só função: o `ALTER DEFAULT PRIVILEGES ...
-- GRANT ALL ON TABLES TO anon/authenticated` deste mesmo baseline vale para toda
-- tabela criada depois dele. A primeira versão deste bloco dizia "nenhuma função
-- nova, então não há grant a revogar" — leitura errada da doutrina, que fala de
-- FUNÇÃO. O efeito medido está no cabeçalho da migration 0142.

create table if not exists public.org_guardrail_layers (
  organization_id uuid not null references public.organizations(id) on delete cascade,
  layer text not null,
  enabled boolean not null,
  updated_at timestamptz not null default now(),
  primary key (organization_id, layer)
);

alter table public.org_guardrail_layers enable row level security;

-- ---- escrita de guardrail exige admin (migration 0143) ----
--
-- Leitura org-flat, escrita com gate de PAPEL no banco (forma canônica do repo:
-- ver `crm_stages_select` / `crm_stages_manager_write` acima). O `admin` da rota
-- não é fronteira — com a anon key e o próprio JWT, um `viewer` desligava a camada
-- anti-jailbreak da organização pelo PostgREST, sem auditoria. Medido: UPDATE 1 +
-- INSERT 1 num pg17 do zero.
--
-- Auto-curativo: derruba a policy da 0142 por nome antes de criar as duas novas,
-- então o `update.sh` de um clone que parou na 0142 fica correto sem passo manual.
drop policy if exists tenant_isolation_org_guardrail_layers_all on public.org_guardrail_layers;
drop policy if exists org_guardrail_layers_select on public.org_guardrail_layers;
drop policy if exists org_guardrail_layers_admin_write on public.org_guardrail_layers;

create policy org_guardrail_layers_select on public.org_guardrail_layers
  for select using (
    (organization_id in (select public.fn_user_org_ids()))
    or public.fn_is_platform_admin()
  );

create policy org_guardrail_layers_admin_write on public.org_guardrail_layers
  using (
    public.fn_is_platform_admin()
    or ((organization_id in (select public.fn_user_org_ids()))
        and public.fn_role_at_least(organization_id, 'admin'))
  )
  with check (
    public.fn_is_platform_admin()
    or ((organization_id in (select public.fn_user_org_ids()))
        and public.fn_role_at_least(organization_id, 'admin'))
  );

revoke all on public.org_guardrail_layers from anon;

-- ---- plano de tempo do follow-up (migration 0144) ----
--
-- O modo "Adaptativo (min–max)" do nó de espera existia na tela e não existia no
-- motor: o fluxo esperava SEMPRE o máximo. Esta coluna guarda o plano decidido
-- uma vez no acionamento, para todas as esperas adaptativas de uma vez.
--
-- Sem CHECK e sem NOT NULL de propósito: `null` é "ainda não planejado" e também
-- o estado de todo enrollment anterior — os dois caem no comportamento antigo, e
-- não há dado a corrigir antes de criar a coluna. Um CHECK de shape sobre jsonb
-- quebraria o `update.sh` de um clone que já tivesse gravado algo aqui; quem
-- valida é `lib/followup/timing-plan.ts`, que degrada para o máximo diante de
-- plano ilegível em vez de derrubar o tick.

alter table followup_enrollments
  add column if not exists timing_plan jsonb;

comment on column followup_enrollments.timing_plan is
  'Plano de tempo das esperas adaptativas, decidido uma vez no acionamento do fluxo. null = sem plano (cai no max_ms de cada espera). Ver lib/followup/timing-plan.ts.';

notify pgrst, 'reload schema';

-- ---- o tick do follow-up para de servir uma organização de cada vez (migration 0146) ----
--
-- O claim levava os 20 vencidos MAIS ANTIGOS globalmente. Quem acumulou fila
-- tem, por construção, os mais antigos — então uma organização atrasada ocupa o
-- lote inteiro. Medido em pg17 descartável, teto 20: com 25 vencidos na grande e
-- 1 na pequena, o tick 1 leva 20 da grande e ZERO da pequena; com 300 na grande,
-- a pequena só é atendida no TICK 16 (≈16 min, com o cron de minuto em minuto).
-- Não é inanição eterna — o lease empurra o ponteiro e ela entra em teto(K/20)
-- ticks — mas o atraso não tem limite superior e cresce com a fila do vizinho.
--
-- Passa a ser rodízio: o mais antigo de CADA organização, depois o segundo de
-- cada. Com UMA organização o resultado é idêntico ao de antes (os 20 mais
-- antigos, na mesma ordem), então a instalação de operador único não muda.
--
-- O `limit p_limit` dentro do lateral faz o custo depender do número de
-- organizações com fila, não do tamanho da fila. E `for update skip locked` vira
-- CTE própria porque o Postgres não o aceita junto de window function.
--
-- Só isso NÃO preserva "dois workers nunca pegam a mesma linha": as duas conexões
-- materializam a MESMA lista de candidatos antes de qualquer lock existir, e a
-- segunda, ao esperar o lock da primeira, reavalia apenas o WHERE do UPDATE
-- (READ COMMITTED). Medido: interseção de 5 em 5 no invariante de concorrência.
-- Por isso a condição de lease está REPETIDA no WHERE do UPDATE — é ela que faz
-- a segunda conexão enxergar o lease recém-gravado e desistir da linha.

create index if not exists idx_followup_enrollments_due_por_org
  on followup_enrollments (organization_id, next_eval_at)
  where status in ('active','waiting_reply');

create or replace function fn_claim_due_followup_enrollments(p_limit int, p_lease_seconds int)
returns setof followup_enrollments
language sql
security definer
set search_path = public
as $$
  with orgs as (
    -- Sem a condição de claim aqui de propósito: o lateral abaixo a aplica, e uma
    -- organização cujos vencidos estão todos com lease apenas devolve zero linhas.
    select distinct organization_id
      from followup_enrollments
     where status in ('active','waiting_reply')
       and next_eval_at <= now()
  ),
  fila as (
    select f.id, f.next_eval_at, f.posicao_na_org
      from orgs
      cross join lateral (
        select d.id,
               d.next_eval_at,
               row_number() over (order by d.next_eval_at) as posicao_na_org
          from followup_enrollments d
         where d.organization_id = orgs.organization_id
           and d.status in ('active','waiting_reply')
           and d.next_eval_at <= now()
           and (d.claimed_until is null or d.claimed_until < now())
         order by d.next_eval_at
         limit p_limit
      ) f
  ),
  escolhidos as (
    -- O rodízio: posição 1 de todas as organizações, depois a 2 de todas, etc.
    -- Empate na mesma posição vai para quem esperou mais.
    select id from fila order by posicao_na_org, next_eval_at limit p_limit
  ),
  travados as (
    select e.id from followup_enrollments e
     where e.id in (select id from escolhidos)
     for update skip locked
  )
  update followup_enrollments e
     set claimed_until = now() + make_interval(secs => p_lease_seconds),
         updated_at = now()
   where e.id in (select id from travados)
     -- A condição de lease É REPETIDA AQUI, e não é redundante com a CTE `fila`.
     -- Sem ela, duas conexões simultâneas reclamam as MESMAS linhas: a segunda
     -- espera o lock da primeira, e quando ele sai o Postgres (READ COMMITTED)
     -- reavalia só o WHERE do UPDATE — que não olhava `claimed_until` — e grava
     -- por cima. O `skip locked` da CTE não salva: as duas materializam a mesma
     -- lista antes de qualquer lock existir. Medido: interseção de 5 em 5 no
     -- invariante de concorrência (followup-schema.test.ts).
     and (e.claimed_until is null or e.claimed_until < now())
  returning e.*;
$$;

revoke execute on function fn_claim_due_followup_enrollments(int, int) from public, anon, authenticated;
-- ---- o dossiê do follow-up: tempo escolhido pela IA + pausa manual (migration 0145) ----
--
-- Ver o cabeçalho de `supabase/migrations/20260810120000_0145_dossie_do_followup.sql`
-- para o porquê de cada peça. Aqui vale a nota de re-aplicação: tudo é
-- auto-curativo. O CHECK só ACRESCENTA um valor ao conjunto aceito e o predicado
-- novo do índice cobre as mesmas linhas do antigo (nenhum banco tem
-- `paused_manual` antes desta migration) — nada a deduplicar antes.

-- A coluna `timing_plan` NÃO é recriada aqui: ela pertence ao apêndice da
-- migration 0144 (acima). Duas criações da mesma coluna são idempotentes, mas os
-- dois `comment on column` competem e o último vence — duplicação com dois donos
-- e nenhuma fonte da verdade. Resolvido na integração: 0144 cria e descreve; 0145
-- consome.

-- Os dois CHECKs saem pelo CATÁLOGO, não pelo nome: num clone que passou por
-- dump/restore o nome gerado pode não ser o deste repo, e dropar por nome fixo
-- falharia em silêncio — o `add constraint` tropeçaria no duplicado, o
-- `exception when duplicate_object` engoliria, e o banco ficaria com o CHECK
-- ANTIGO recusando `paused_manual` num INSERT que a aplicação considera válido.
do $$
declare
  c record;
begin
  for c in
    select con.conname
      from pg_constraint con
      join pg_class rel on rel.oid = con.conrelid
      join pg_namespace ns on ns.oid = rel.relnamespace
     where ns.nspname = 'public'
       and rel.relname = 'followup_enrollments'
       and con.contype = 'c'
       and pg_get_constraintdef(con.oid) like '%paused_handoff%'
       and pg_get_constraintdef(con.oid) not like '%paused_manual%'
  loop
    execute format('alter table public.followup_enrollments drop constraint %I', c.conname);
  end loop;
end $$;

do $$ begin
  alter table public.followup_enrollments
    add constraint followup_enrollments_status_valido
    check (status in ('active','waiting_reply','paused_handoff','paused_manual','completed','cancelled','dead'));
exception when duplicate_object then null; end $$;

do $$ begin
  alter table public.followup_enrollments
    add constraint followup_enrollments_relogio_coerente
    check (
      (status in ('active','waiting_reply') and next_eval_at is not null)
      or (status in ('paused_handoff','paused_manual','completed','cancelled','dead'))
    );
exception when duplicate_object then null; end $$;

-- ⚠️ AS COLUNAS SÃO (organization_id, contact_id), NÃO (pointer_id, contact_id).
--
-- A DDL original da tabela (bem acima neste arquivo) cria este índice por
-- `pointer_id`; o apêndice da migration 0062 o DERRUBA e recria por
-- `organization_id`, e é essa a definição em vigor: **um follow-up vivo por lead
-- na organização inteira**, não um por fluxo. É o guard anti-empilhamento — sem
-- ele o mesmo contato entra em N sequências ao mesmo tempo e leva N mensagens,
-- que é o bug de spam que a doutrina anti-banimento existe para impedir. O
-- `silence-sweep.ts` e o produtor do gatilho de etapa dependem dele: os dois
-- tratam o `23505` como skip silencioso, e é ele que garante que não há laço.
--
-- Quem precisa MEXER no predicado (como aqui, para incluir `paused_manual`) tem
-- de copiar a definição EM VIGOR, não a da DDL original — recriar a partir da
-- linha errada reverte a garantia sem conflito de merge e sem sintoma imediato.
-- Corrigido na integração; ver a nota no MANIFEST da 0145.
drop index if exists idx_followup_enrollments_one_live;
create unique index if not exists idx_followup_enrollments_one_live
  on public.followup_enrollments (organization_id, contact_id)
  where status in ('active','waiting_reply','paused_handoff','paused_manual');

create index if not exists idx_followup_events_enrollment_tempo
  on public.followup_enrollment_events (enrollment_id, created_at);

notify pgrst, 'reload schema';

-- ⚠️ ESTE BLOCO FICA ACIMA DA VARREDURA DE ANON DE PROPÓSITO, e a posição é
-- parte do conserto. O corpo do baseline traz um `alter default privileges …
-- grant all on functions to anon`, então TODA função nova nasce alcançável
-- pela chave anônima — que vai para o browser. O bloco de varredura no fim do
-- arquivo cura isso, mas só para o que veio ANTES dele: um apêndice colocado
-- depois fica exposto COM os `revoke` escritos e parecendo corretos. Defesa
-- certa na ordem errada é exposição com gate verde.
-- Vigiado por `tests/unit/varredura-anon-e-o-ultimo-bloco.test.ts`.

-- ---- relógio do banco para o agendamento do follow-up (migration 0147) ----
-- Quem AGENDA gravava `next_eval_at` com o relógio do PROCESSO; quem RECLAMA
-- compara com `now()` do POSTGRES. Medido: o banco fica 17–34 ms atrás, então o
-- "agora" do processo ainda é FUTURO para o claim — o tick seguinte não reclama
-- e o enrollment espera o tick DEPOIS (até 60 s, cron de minuto em minuto).
-- Corrigir por margem seria número mágico que envelhece; a correção é os dois
-- lados usarem o mesmo relógio.
--
-- ADITIVO E RETROCOMPATÍVEL: `default` só age na AUSÊNCIA da coluna, então todo
-- insert que já passa `next_eval_at` explicitamente continua idêntico. Nada a
-- corrigir nos dados antes — não há constraint nova.
--
-- O QUE O DEFAULT CUSTA, decidido e não descoberto depois: hoje inserir um
-- enrollment ativo SEM `next_eval_at` falha ALTO (o CHECK recusa); com o
-- default, esquecer o campo passa a ser SILENCIOSO e significa "vencido agora".
-- Troca de falha barulhenta por plausível — aceita porque os dois produtores de
-- nascimento significam "agora", quem quiser outro instante continua passando
-- valor explícito, e a regra está escrita no `comment on column` abaixo.
alter table public.followup_enrollments
  alter column next_eval_at set default now();

comment on column public.followup_enrollments.next_eval_at is
  'Quando este enrollment vence. DEFAULT now() do BANCO (migration 0147): quem agenda "para agora" deve OMITIR a coluna, porque o claim compara com now() do Postgres e o relógio do processo fica milissegundos à frente — o suficiente para o enrollment perder um tick inteiro (60s). Agendamento para o FUTURO continua passando valor explícito.';

-- Para o caso em que `default` não alcança: UPDATE. O supabase-js grava VALOR,
-- nunca EXPRESSÃO, e o PostgREST só expõe tabela e função — sem isto o worker
-- agendaria com o relógio do próprio processo.
create or replace function public.fn_agora()
returns timestamptz
language sql
stable
set search_path to 'public', 'pg_temp'
as $fn$
  select now()
$fn$;

comment on function public.fn_agora() is
  'O relógio do BANCO, para quem precisa gravar um instante que será comparado com now() (migration 0147).';

-- AS DUAS ORIGENS DE EXECUTE (CLAUDE.md, doutrina de migrations, item 9): o
-- grant direto a anon do `alter default privileges` do baseline, que
-- `revoke from public` não remove; e o grant a PUBLIC que o Postgres dá na
-- criação, que `revoke from anon` não remove.
revoke all     on function public.fn_agora() from public;
revoke execute on function public.fn_agora() from anon, authenticated;
grant  execute on function public.fn_agora() to service_role;

-- ---- o caso anuncia abertura e fechamento no barramento (migration 0148) ----
--
-- `agent_cases` é a entidade de escalação e não emitia nada no `event_log`, então
-- nenhum consumidor podia reagir a um caso. TRIGGER e não emissor em código porque
-- o FECHAMENTO tem cinco escritores: caçar emissor deixa a garantia dependendo de
-- alguém lembrar, e o próximo caminho nasce mudo. SQL puro, sem I/O externo — a
-- proibição da doutrina é HTTP dentro da transação, e `fn_emit_conversation_routing`
-- já usa este mesmo mecanismo. Idempotente: `create or replace` + `drop trigger if
-- exists`, então o `update.sh` de um clone re-aplica sem efeito duplo.
create or replace function public.fn_emit_agent_case_event()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_contact_id uuid;
  v_tipo text;
begin
  v_tipo := case when tg_op = 'INSERT' then 'ai.case_opened' else 'ai.case_closed' end;

  -- O contato viaja no PAYLOAD porque ele sempre existe por schema
  -- (`agent_cases.conversation_id` é not null e `conversations.contact_id` é
  -- not null) e porque poupa o consumidor de uma ida ao banco. O consumidor
  -- mantém o fallback de buscar, para não confiar em convenção.
  select c.contact_id into v_contact_id
    from public.conversations c
   where c.id = new.conversation_id;

  perform public.emit_event(
    v_tipo,
    'agent_case',
    new.id,
    jsonb_build_object(
      'case_id',         new.id,
      'conversation_id', new.conversation_id,
      'contact_id',      v_contact_id,
      'lead_id',         new.lead_id,
      'agent_id',        new.agent_id,
      'source',          new.source,
      'status',          new.status
    ),
    '{}'::jsonb,
    new.organization_id   -- SEMPRE de `new`, nunca de parâmetro: é o filtro de tenant
  );
  return null;            -- AFTER trigger: o retorno é ignorado
end;
$$;

alter function public.fn_emit_agent_case_event() owner to postgres;

-- ⚠️ AS DUAS ORIGENS DE EXECUTE (doutrina de migrations, item 9). Tratar só uma
-- deixa a função exposta com o gate verde: (A) o grant a PUBLIC que o Postgres
-- dá a qualquer função ao criá-la, que `revoke from anon` não remove; (B) o
-- `alter default privileges ... to anon` do baseline, que vale para toda função
-- criada depois dele e que `revoke from public` não remove.
revoke all     on function public.fn_emit_agent_case_event() from public;
revoke execute on function public.fn_emit_agent_case_event() from anon, authenticated;

-- ABERTURA: só os dois status que o código considera aberto
-- (`OPEN_STATUSES` em lib/agent-engine/agent/human-cases.ts:75).
drop trigger if exists trg_agent_case_opened on public.agent_cases;
create trigger trg_agent_case_opened
  after insert on public.agent_cases
  for each row
  when (new.status in ('awaiting_human','awaiting_lead'))
  execute function public.fn_emit_agent_case_event();

-- FECHAMENTO: os três status terminais. `escalated` entra porque o caso deixou
-- de esperar o cliente — seguir cobrando quem já foi passado adiante é o mesmo
-- defeito de cobrar quem já foi resolvido.
drop trigger if exists trg_agent_case_closed on public.agent_cases;
create trigger trg_agent_case_closed
  after update of status on public.agent_cases
  for each row
  when (old.status is distinct from new.status
        and new.status in ('resolved','escalated','cancelled'))
  execute function public.fn_emit_agent_case_event();

notify pgrst, 'reload schema';



-- ---- definer valida a organização de quem chamou (migration 0149) ----
--
-- Relatório de segurança da comunidade, auditando a tag v1.0.0. A metade sobre
-- ACL ("definer executáveis por anon") já estava fechada pela 0108/0116 — 0 de
-- 31 hoje. Mas ACL e MEMBERSHIP são defeitos independentes: `emit_event` e
-- `retrieve_top_k_chunks` continuavam usando o `p_organization_id` do ARGUMENTO
-- como único filtro de tenant, e ambas são (corretamente) executáveis por
-- `authenticated`.
--
-- Medido num pg17 com este baseline, usuário papel `viewer` membro só da org A,
-- rodando como role `authenticated` com o `sub` dele em request.jwt.claims:
--
--   INSERT direto em event_log da org B  -> permission denied   (a RLS vale)
--   SELECT direto em ai_chunks da org B  -> 0 linhas            (a RLS vale)
--   emit_event(..., org => B)            -> GRAVOU na org B     ← furo
--   retrieve_top_k_chunks(B, kbv)        -> devolveu o conteúdo ← furo
--
-- Depois deste bloco, os dois furos devolvem `caller_not_authorized_for_org`, e
-- os dois controles positivos seguem verdes: emitir na PRÓPRIA org funciona, e
-- o worker com `service_role` (sem JWT, auth.uid() null) funciona.
--
-- `fn_log_event` delega a `emit_event` e herda o guard — não ganha cópia da regra.
create or replace function public.emit_event(
  p_event_type text,
  p_entity_kind text,
  p_entity_id uuid,
  p_payload jsonb default '{}'::jsonb,
  p_metadata jsonb default '{}'::jsonb,
  p_organization_id uuid default null
) returns uuid
  language plpgsql security definer
  set search_path to 'public'
as $$
declare
  v_org_id uuid;
  v_event_id uuid;
begin
  v_org_id := p_organization_id;
  if v_org_id is null then
    select organization_id into v_org_id
      from public.user_organizations
      where user_id = auth.uid() and revoked_at is null
      limit 1;
  end if;
  if v_org_id is null then
    raise exception 'emit_event: organization_id obrigatorio';
  end if;

  if auth.uid() is not null
     and not public.fn_role_at_least(v_org_id, 'viewer') then
    raise exception 'caller_not_authorized_for_org'
      using hint = 'emit_event: caller must be an active member of the organization';
  end if;

  insert into public.event_log
    (organization_id, event_type, entity_kind, entity_id, payload, metadata)
  values
    (v_org_id, p_event_type, p_entity_kind, p_entity_id,
     coalesce(p_payload, '{}'::jsonb),
     coalesce(p_metadata, '{}'::jsonb)
       || jsonb_build_object('emitted_at', extract(epoch from now())))
  returning id into v_event_id;

  return v_event_id;
end $$;

-- Os nomes de parâmetro e das colunas de retorno abaixo são os que estão no
-- banco (`p_embedding`, `p_threshold` default 0.40, coluna `knowledge_source_id`):
-- `create or replace` recusa renomear qualquer um dos dois, e um clone que
-- receba nomes diferentes ganharia uma SOBRECARGA nova, deixando a versão sem
-- guard viva. O `do $$` no fim deste bloco avisa se isso acontecer.
create or replace function public.retrieve_top_k_chunks(
  p_organization_id uuid,
  p_kb_version_id uuid,
  p_embedding public.vector,
  p_k integer default 5,
  p_threshold real default 0.40
) returns table (
  chunk_id uuid,
  knowledge_source_id uuid,
  content text,
  similarity real,
  metadata jsonb
)
  language plpgsql stable security definer
  set search_path to 'public'
as $$
begin
  if auth.uid() is not null
     and not public.fn_role_at_least(p_organization_id, 'viewer') then
    raise exception 'caller_not_authorized_for_org'
      using hint = 'retrieve_top_k_chunks: caller must be an active member of the organization';
  end if;

  return query
  select
    c.id as chunk_id,
    c.knowledge_source_id,
    c.content,
    (1 - (c.embedding <=> p_embedding))::real as similarity,
    c.metadata
  from public.ai_chunks c
  where c.organization_id = p_organization_id
    and c.kb_version_id   = p_kb_version_id
    and (1 - (c.embedding <=> p_embedding)) >= p_threshold
  order by c.embedding <=> p_embedding asc
  limit greatest(p_k, 0);
end $$;

revoke execute on function public.emit_event(text, text, uuid, jsonb, jsonb, uuid) from public, anon;
grant  execute on function public.emit_event(text, text, uuid, jsonb, jsonb, uuid) to authenticated, service_role;

revoke execute on function public.retrieve_top_k_chunks(uuid, uuid, public.vector, integer, real) from public, anon;
grant  execute on function public.retrieve_top_k_chunks(uuid, uuid, public.vector, integer, real) to authenticated, service_role;

do $$
declare
  v_extra text;
begin
  select string_agg(p.oid::regprocedure::text, ', ') into v_extra
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public'
     and p.proname = 'retrieve_top_k_chunks'
     and p.oid::regprocedure::text <> 'retrieve_top_k_chunks(uuid,uuid,vector,integer,real)';
  if v_extra is not null then
    raise warning '0149: sobrecarga inesperada de retrieve_top_k_chunks sem o guard de membership: %', v_extra;
  end if;
end $$;

notify pgrst, 'reload schema';



-- ---- RBAC na configuração de IA e canais (migration 0150) ----
--
-- Segundo achado do relatório de segurança da comunidade, e o mais consistente
-- dele. Medido no baseline da main: das 82 policies `ALL` de `public`, **71**
-- não citam `fn_role_at_least` — só tenancy, via `fn_user_org_ids()`, que
-- devolve organizações e nada mais. `authenticated` tem
-- SELECT/INSERT/UPDATE/DELETE nessas tabelas.
--
-- Isso importa porque o `requireRole()` das rotas Next NÃO é a única porta: o
-- PostgREST do Supabase é exposto ao browser por construção (a `anon key` e a
-- URL vão no bundle), e um usuário logado fala com ele DIRETO, com o próprio
-- JWT. Provado num pg17 com este baseline, membro papel `viewer`, rodando como
-- role `authenticated` com o `sub` dele: derrubou `channel_sessions` (o canal de
-- WhatsApp), reescreveu `ai_agents.system_prompt` (o texto que o bot fala com
-- cliente real), subiu `ai_budgets.monthly_limit_cents` de 5.000 para
-- 99.999.999 e DELETOU a linha de `ai_provider_credentials` (mata a IA da org).
-- Controle no mesmo probe: o viewer NÃO alcança a organização vizinha — a
-- tenancy vale, o que falta é o papel.
--
-- ESCOPO DELIBERADO: só as tabelas de CONFIGURAÇÃO de IA e canais, onde o dano
-- é inequívoco e onde a rota Next já exige `admin` hoje (channel-sessions
-- route.ts:61, ai/agents route.ts:67, ai/budget route.ts:46) — a policy passa a
-- espelhar a API, em vez de ficar três níveis mais frouxa que ela. As outras ~63
-- ficam para depois, de propósito: `job_queue`, `llm_calls`, `send_ledger`,
-- `metrics` e afins são escritas pelo motor, e apertá-las no mesmo fôlego
-- trocaria um furo de segurança por uma parada de produção. O gate que impede a
-- lista de crescer vem em `tests/invariants/rbac-config-ia-canais.test.ts`.
--
-- FORMA: cada tabela vira PAR — SELECT só-tenancy (todo membro continua LENDO,
-- inclusive o viewer, senão a tela quebra) + escrita com `fn_role_at_least`.
-- Onde a policy atual tem `or fn_is_platform_admin()`, o par PRESERVA os dois
-- lados: sem isso o super-admin de plataforma perde acesso e o suporte cega.
--
-- O worker não entra nesta conta: usa `service_role`, que é `bypassrls`.

-- ---- canais ----
drop policy if exists channel_sessions_tenant_isolation_all on public.channel_sessions;

drop policy if exists channel_sessions_tenant_select on public.channel_sessions;
create policy channel_sessions_tenant_select on public.channel_sessions
  for select using (
    organization_id in (select public.fn_user_org_ids()) or public.fn_is_platform_admin()
  );

drop policy if exists channel_sessions_tenant_write on public.channel_sessions;
create policy channel_sessions_tenant_write on public.channel_sessions
  for all using (
    (organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'admin'))
    or public.fn_is_platform_admin()
  ) with check (
    (organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'admin'))
    or public.fn_is_platform_admin()
  );

-- ---- agentes de IA ----
drop policy if exists tenant_isolation_ai_agents_all on public.ai_agents;

drop policy if exists tenant_isolation_ai_agents_select on public.ai_agents;
create policy tenant_isolation_ai_agents_select on public.ai_agents
  for select using (
    organization_id in (select public.fn_user_org_ids()) or public.fn_is_platform_admin()
  );

drop policy if exists tenant_isolation_ai_agents_write on public.ai_agents;
create policy tenant_isolation_ai_agents_write on public.ai_agents
  for all using (
    (organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'admin'))
    or public.fn_is_platform_admin()
  ) with check (
    (organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'admin'))
    or public.fn_is_platform_admin()
  );

-- ---- versões de agente ----
drop policy if exists tenant_isolation_ai_agent_versions_all on public.ai_agent_versions;

drop policy if exists tenant_isolation_ai_agent_versions_select on public.ai_agent_versions;
create policy tenant_isolation_ai_agent_versions_select on public.ai_agent_versions
  for select using (organization_id in (select public.fn_user_org_ids()));

drop policy if exists tenant_isolation_ai_agent_versions_write on public.ai_agent_versions;
create policy tenant_isolation_ai_agent_versions_write on public.ai_agent_versions
  for all using (
    organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'admin')
  ) with check (
    organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'admin')
  );

-- ---- orçamento de IA ----
drop policy if exists tenant_isolation_ai_budgets_all on public.ai_budgets;

drop policy if exists tenant_isolation_ai_budgets_select on public.ai_budgets;
create policy tenant_isolation_ai_budgets_select on public.ai_budgets
  for select using (
    organization_id in (select public.fn_user_org_ids()) or public.fn_is_platform_admin()
  );

drop policy if exists tenant_isolation_ai_budgets_write on public.ai_budgets;
create policy tenant_isolation_ai_budgets_write on public.ai_budgets
  for all using (
    (organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'admin'))
    or public.fn_is_platform_admin()
  ) with check (
    (organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'admin'))
    or public.fn_is_platform_admin()
  );

-- ---- roteadores de IA ----
drop policy if exists tenant_isolation_ai_routers_all on public.ai_routers;

drop policy if exists tenant_isolation_ai_routers_select on public.ai_routers;
create policy tenant_isolation_ai_routers_select on public.ai_routers
  for select using (organization_id in (select public.fn_user_org_ids()));

drop policy if exists tenant_isolation_ai_routers_write on public.ai_routers;
create policy tenant_isolation_ai_routers_write on public.ai_routers
  for all using (
    organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'admin')
  ) with check (
    organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'admin')
  );

drop policy if exists tenant_isolation_ai_router_members_all on public.ai_router_members;

drop policy if exists tenant_isolation_ai_router_members_select on public.ai_router_members;
create policy tenant_isolation_ai_router_members_select on public.ai_router_members
  for select using (organization_id in (select public.fn_user_org_ids()));

drop policy if exists tenant_isolation_ai_router_members_write on public.ai_router_members;
create policy tenant_isolation_ai_router_members_write on public.ai_router_members
  for all using (
    organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'admin')
  ) with check (
    organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'admin')
  );

drop policy if exists tenant_isolation_ai_purpose_bindings_all on public.ai_purpose_bindings;

drop policy if exists tenant_isolation_ai_purpose_bindings_select on public.ai_purpose_bindings;
create policy tenant_isolation_ai_purpose_bindings_select on public.ai_purpose_bindings
  for select using (organization_id in (select public.fn_user_org_ids()));

drop policy if exists tenant_isolation_ai_purpose_bindings_write on public.ai_purpose_bindings;
create policy tenant_isolation_ai_purpose_bindings_write on public.ai_purpose_bindings
  for all using (
    organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'admin')
  ) with check (
    organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'admin')
  );

-- ---- credenciais de provedor de IA: remover a superfície, não negociá-la ----
--
-- Aqui a policy não é o remédio suficiente. NENHUM caminho de browser precisa
-- desta tabela: o servidor lê as colunas cifradas com `service_role`
-- (lib/ai/credentials.ts, lib/ai/gateway-binding.ts) e a TELA já consome a view
-- `ai_provider_credentials_safe`, que existe justamente para não expor
-- `api_key_encrypted`/`iv`/`tag`. Então o SELECT de `authenticated` sai inteiro
-- em vez de continuar ali sob a promessa de que o ciphertext basta.
--
-- (O ciphertext DE FATO protege a chave — é AES com iv+tag, e um viewer leria
-- bytes inúteis. O que ele não protege é o resto: `provider`, `label`,
-- `api_key_last4`, `validation_error`. E, sobretudo, a linha continuava
-- DELETÁVEL, que é o dano real.)
drop policy if exists tenant_isolation_ai_provider_credentials_select on public.ai_provider_credentials;
drop policy if exists tenant_isolation_ai_provider_credentials_modify on public.ai_provider_credentials;

drop policy if exists tenant_isolation_ai_provider_credentials_write on public.ai_provider_credentials;
create policy tenant_isolation_ai_provider_credentials_write on public.ai_provider_credentials
  for all using (
    organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'admin')
  ) with check (
    organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'admin')
  );

-- O SELECT sai por COLUNA, não pela tabela inteira, e a razão é a view:
-- `ai_provider_credentials_safe` é `security_invoker=true` — de propósito, para
-- que a RLS da tabela base valha para o usuário que a consulta. Revogar o SELECT
-- da tabela inteira quebraria a view (o invoker não tem privilégio para ler a
-- base) e, com ela, a tela de provedores. Torná-la `security_invoker=false` para
-- contornar isso seria trocar um furo pequeno por um grande: a RLS pararia de se
-- aplicar e a view passaria a devolver linha de qualquer organização.
--
-- Com grant por coluna, as três colunas do segredo ficam inalcançáveis pelo
-- PostgREST e a view — que só lê as outras doze — continua funcionando. Medido
-- por controle positivo em tests/invariants/rbac-config-ia-canais.test.ts: a
-- primeira versão desta migration revogava a tabela toda, e foi esse controle
-- que reprovou.
revoke select on public.ai_provider_credentials from authenticated, anon;
grant select (
  id, organization_id, provider, label, api_key_last4, validated_at,
  validation_error, models_available, is_active, created_by, created_at, updated_at
) on public.ai_provider_credentials to authenticated;
grant select on public.ai_provider_credentials_safe to authenticated;

-- O PostgREST guarda o schema em cache; sem isto as policies novas só valem no
-- próximo reload dele.
notify pgrst, 'reload schema';

-- ---- Dashboard de Vendas, Fase 1: fn_sales_dashboard (migration 0155) ----
-- KPIs + gráficos com dado que já existe em crm_leads (value_cents, closed_at,
-- created_at, status, source) — sem coluna nova. SECURITY INVOKER igual 0037/
-- 0133: a RLS de crm_leads escopa dentro da função (agent vê só os próprios
-- leads; manager+ vê a org inteira). Janela semiaberta [p_from,p_to); duas
-- métricas de data (created_at pra "criados", closed_at pra "vendas") sem
-- coorte — mesma simplificação do relatório de referência que motivou a
-- feature. Aditiva e idempotente. Fica ANTES da varredura de anon logo abaixo
-- (função criada depois dela nasceria exposta — tests/unit/varredura-anon-e-
-- -o-ultimo-bloco.test.ts reprova isso estaticamente).
create index if not exists idx_crm_leads_org_created_at
  on public.crm_leads (organization_id, created_at);

create or replace function public.fn_sales_dashboard(
  p_org uuid,
  p_from timestamptz,
  p_to timestamptz
) returns jsonb
language sql stable
set search_path = public
as $$
  with
  leads_criados_por_dia as (
    select date_trunc('day', created_at) as dia, count(*) as criados
    from public.crm_leads
    where organization_id = p_org
      and created_at >= p_from and created_at < p_to
    group by 1
  ),
  leads_convertidos_por_dia as (
    select date_trunc('day', closed_at) as dia, count(*) as convertidos
    from public.crm_leads
    where organization_id = p_org
      and status = 'won'
      and closed_at >= p_from and closed_at < p_to
    group by 1
  ),
  dias as (
    select generate_series(
      date_trunc('day', p_from),
      date_trunc('day', p_to - interval '1 microsecond'),
      interval '1 day'
    ) as dia
  ),
  base as (
    select status, value_cents, created_at, closed_at, source
    from public.crm_leads
    where organization_id = p_org
      and (
        (created_at >= p_from and created_at < p_to)
        or (status = 'won' and closed_at >= p_from and closed_at < p_to)
      )
  ),
  kpis as (
    select
      count(*) filter (where created_at >= p_from and created_at < p_to) as leads_total,
      count(*) filter (
        where status = 'won' and closed_at >= p_from and closed_at < p_to
      ) as vendas,
      coalesce(sum(value_cents) filter (
        where status = 'won' and closed_at >= p_from and closed_at < p_to
      ), 0) as receita_total_cents,
      round(avg(value_cents) filter (
        where status = 'won' and closed_at >= p_from and closed_at < p_to
      ))::bigint as valor_medio_cents,
      avg(extract(epoch from (closed_at - created_at)) / 86400) filter (
        where status = 'won' and closed_at >= p_from and closed_at < p_to
      ) as tempo_conversao_medio_dias
    from base
  ),
  origem as (
    select
      source,
      count(*) filter (where created_at >= p_from and created_at < p_to) as leads,
      count(*) filter (
        where status = 'won' and closed_at >= p_from and closed_at < p_to
      ) as vendas,
      coalesce(sum(value_cents) filter (
        where status = 'won' and closed_at >= p_from and closed_at < p_to
      ), 0) as receita_cents
    from base
    group by source
  )
  select jsonb_build_object(
    'kpis', (
      select jsonb_build_object(
        'leads_total', k.leads_total,
        'vendas', k.vendas,
        'receita_total_cents', k.receita_total_cents,
        'valor_medio_cents', k.valor_medio_cents,
        'conversao_pct', case when k.leads_total > 0
          then round((k.vendas::numeric / k.leads_total) * 100, 1)
          else null end,
        'tempo_conversao_medio_dias', round(k.tempo_conversao_medio_dias::numeric, 1)
      )
      from kpis k
    ),
    'leads_por_dia', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'dia', to_char(d.dia, 'YYYY-MM-DD'),
          'criados', coalesce(lc.criados, 0),
          'convertidos', coalesce(lv.convertidos, 0)
        ) order by d.dia
      )
      from dias d
      left join leads_criados_por_dia lc on lc.dia = d.dia
      left join leads_convertidos_por_dia lv on lv.dia = d.dia
    ), '[]'::jsonb),
    'receita_por_origem', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'origem', o.source,
          'leads', o.leads,
          'vendas', o.vendas,
          'receita_cents', o.receita_cents
        ) order by o.receita_cents desc, o.source
      )
      from origem o
    ), '[]'::jsonb)
  );
$$;

revoke all on function public.fn_sales_dashboard(uuid, timestamptz, timestamptz) from public;
revoke execute on function public.fn_sales_dashboard(uuid, timestamptz, timestamptz) from anon;
grant execute on function public.fn_sales_dashboard(uuid, timestamptz, timestamptz)
  to authenticated, service_role;

notify pgrst, 'reload schema';

-- ---- Dashboard de Vendas ganha filtro de pipeline e origem (migration 0156) ----
-- Assinatura muda (2 parâmetros novos, default null = sem filtro): drop
-- explícito da versão de 3 parâmetros antes do create, senão fica sobrecarga
-- órfã. Mesmos filtros aplicados às três consultas que já liam crm_leads.
drop function if exists public.fn_sales_dashboard(uuid, timestamptz, timestamptz);

create or replace function public.fn_sales_dashboard(
  p_org uuid,
  p_from timestamptz,
  p_to timestamptz,
  p_pipeline_id uuid default null,
  p_source text default null
) returns jsonb
language sql stable
set search_path = public
as $$
  with
  leads_criados_por_dia as (
    select date_trunc('day', created_at) as dia, count(*) as criados
    from public.crm_leads
    where organization_id = p_org
      and created_at >= p_from and created_at < p_to
      and (p_pipeline_id is null or pipeline_id = p_pipeline_id)
      and (p_source is null or source = p_source)
    group by 1
  ),
  leads_convertidos_por_dia as (
    select date_trunc('day', closed_at) as dia, count(*) as convertidos
    from public.crm_leads
    where organization_id = p_org
      and status = 'won'
      and closed_at >= p_from and closed_at < p_to
      and (p_pipeline_id is null or pipeline_id = p_pipeline_id)
      and (p_source is null or source = p_source)
    group by 1
  ),
  dias as (
    select generate_series(
      date_trunc('day', p_from),
      date_trunc('day', p_to - interval '1 microsecond'),
      interval '1 day'
    ) as dia
  ),
  base as (
    select status, value_cents, created_at, closed_at, source
    from public.crm_leads
    where organization_id = p_org
      and (p_pipeline_id is null or pipeline_id = p_pipeline_id)
      and (p_source is null or source = p_source)
      and (
        (created_at >= p_from and created_at < p_to)
        or (status = 'won' and closed_at >= p_from and closed_at < p_to)
      )
  ),
  kpis as (
    select
      count(*) filter (where created_at >= p_from and created_at < p_to) as leads_total,
      count(*) filter (
        where status = 'won' and closed_at >= p_from and closed_at < p_to
      ) as vendas,
      coalesce(sum(value_cents) filter (
        where status = 'won' and closed_at >= p_from and closed_at < p_to
      ), 0) as receita_total_cents,
      round(avg(value_cents) filter (
        where status = 'won' and closed_at >= p_from and closed_at < p_to
      ))::bigint as valor_medio_cents,
      avg(extract(epoch from (closed_at - created_at)) / 86400) filter (
        where status = 'won' and closed_at >= p_from and closed_at < p_to
      ) as tempo_conversao_medio_dias
    from base
  ),
  origem as (
    select
      source,
      count(*) filter (where created_at >= p_from and created_at < p_to) as leads,
      count(*) filter (
        where status = 'won' and closed_at >= p_from and closed_at < p_to
      ) as vendas,
      coalesce(sum(value_cents) filter (
        where status = 'won' and closed_at >= p_from and closed_at < p_to
      ), 0) as receita_cents
    from base
    group by source
  )
  select jsonb_build_object(
    'kpis', (
      select jsonb_build_object(
        'leads_total', k.leads_total,
        'vendas', k.vendas,
        'receita_total_cents', k.receita_total_cents,
        'valor_medio_cents', k.valor_medio_cents,
        'conversao_pct', case when k.leads_total > 0
          then round((k.vendas::numeric / k.leads_total) * 100, 1)
          else null end,
        'tempo_conversao_medio_dias', round(k.tempo_conversao_medio_dias::numeric, 1)
      )
      from kpis k
    ),
    'leads_por_dia', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'dia', to_char(d.dia, 'YYYY-MM-DD'),
          'criados', coalesce(lc.criados, 0),
          'convertidos', coalesce(lv.convertidos, 0)
        ) order by d.dia
      )
      from dias d
      left join leads_criados_por_dia lc on lc.dia = d.dia
      left join leads_convertidos_por_dia lv on lv.dia = d.dia
    ), '[]'::jsonb),
    'receita_por_origem', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'origem', o.source,
          'leads', o.leads,
          'vendas', o.vendas,
          'receita_cents', o.receita_cents
        ) order by o.receita_cents desc, o.source
      )
      from origem o
    ), '[]'::jsonb)
  );
$$;

revoke all on function public.fn_sales_dashboard(uuid, timestamptz, timestamptz, uuid, text) from public;
revoke execute on function public.fn_sales_dashboard(uuid, timestamptz, timestamptz, uuid, text) from anon;
grant execute on function public.fn_sales_dashboard(uuid, timestamptz, timestamptz, uuid, text)
  to authenticated, service_role;

notify pgrst, 'reload schema';

-- ---- Dashboard de Vendas, Fase 2: Receita por Serviço + Objeções (migration 0157) ----
-- Assinatura não muda — só o corpo do retorno jsonb ganha dois blocos novos,
-- create or replace puro. receita_por_servico agrupa a MESMA CTE base por
-- custom_fields->>'produto_interesse' (select configurável em
-- crm_pipelines.settings.service_options, sem coluna nova). principais_objecoes
-- lê crm_lead_activities type='objection' (vocabulário aberto, sem CHECK na
-- tabela) agrupado por payload->>'code'.
create index if not exists idx_crm_lead_activities_org_objection
  on public.crm_lead_activities (organization_id, performed_at)
  where type = 'objection';

create or replace function public.fn_sales_dashboard(
  p_org uuid,
  p_from timestamptz,
  p_to timestamptz,
  p_pipeline_id uuid default null,
  p_source text default null
) returns jsonb
language sql stable
set search_path = public
as $$
  with
  leads_criados_por_dia as (
    select date_trunc('day', created_at) as dia, count(*) as criados
    from public.crm_leads
    where organization_id = p_org
      and created_at >= p_from and created_at < p_to
      and (p_pipeline_id is null or pipeline_id = p_pipeline_id)
      and (p_source is null or source = p_source)
    group by 1
  ),
  leads_convertidos_por_dia as (
    select date_trunc('day', closed_at) as dia, count(*) as convertidos
    from public.crm_leads
    where organization_id = p_org
      and status = 'won'
      and closed_at >= p_from and closed_at < p_to
      and (p_pipeline_id is null or pipeline_id = p_pipeline_id)
      and (p_source is null or source = p_source)
    group by 1
  ),
  dias as (
    select generate_series(
      date_trunc('day', p_from),
      date_trunc('day', p_to - interval '1 microsecond'),
      interval '1 day'
    ) as dia
  ),
  base as (
    select status, value_cents, created_at, closed_at, source, custom_fields
    from public.crm_leads
    where organization_id = p_org
      and (p_pipeline_id is null or pipeline_id = p_pipeline_id)
      and (p_source is null or source = p_source)
      and (
        (created_at >= p_from and created_at < p_to)
        or (status = 'won' and closed_at >= p_from and closed_at < p_to)
      )
  ),
  kpis as (
    select
      count(*) filter (where created_at >= p_from and created_at < p_to) as leads_total,
      count(*) filter (
        where status = 'won' and closed_at >= p_from and closed_at < p_to
      ) as vendas,
      coalesce(sum(value_cents) filter (
        where status = 'won' and closed_at >= p_from and closed_at < p_to
      ), 0) as receita_total_cents,
      round(avg(value_cents) filter (
        where status = 'won' and closed_at >= p_from and closed_at < p_to
      ))::bigint as valor_medio_cents,
      avg(extract(epoch from (closed_at - created_at)) / 86400) filter (
        where status = 'won' and closed_at >= p_from and closed_at < p_to
      ) as tempo_conversao_medio_dias
    from base
  ),
  origem as (
    select
      source,
      count(*) filter (where created_at >= p_from and created_at < p_to) as leads,
      count(*) filter (
        where status = 'won' and closed_at >= p_from and closed_at < p_to
      ) as vendas,
      coalesce(sum(value_cents) filter (
        where status = 'won' and closed_at >= p_from and closed_at < p_to
      ), 0) as receita_cents
    from base
    group by source
  ),
  servico as (
    select
      custom_fields->>'produto_interesse' as servico,
      count(*) filter (where created_at >= p_from and created_at < p_to) as leads,
      count(*) filter (
        where status = 'won' and closed_at >= p_from and closed_at < p_to
      ) as vendas,
      coalesce(sum(value_cents) filter (
        where status = 'won' and closed_at >= p_from and closed_at < p_to
      ), 0) as receita_cents
    from base
    group by 1
  ),
  objecoes as (
    select
      a.payload->>'code' as motivo,
      count(*) as quantidade
    from public.crm_lead_activities a
    join public.crm_leads l on l.id = a.lead_id
    where a.organization_id = p_org
      and a.type = 'objection'
      and a.performed_at >= p_from and a.performed_at < p_to
      and (p_pipeline_id is null or l.pipeline_id = p_pipeline_id)
      and (p_source is null or l.source = p_source)
    group by 1
  )
  select jsonb_build_object(
    'kpis', (
      select jsonb_build_object(
        'leads_total', k.leads_total,
        'vendas', k.vendas,
        'receita_total_cents', k.receita_total_cents,
        'valor_medio_cents', k.valor_medio_cents,
        'conversao_pct', case when k.leads_total > 0
          then round((k.vendas::numeric / k.leads_total) * 100, 1)
          else null end,
        'tempo_conversao_medio_dias', round(k.tempo_conversao_medio_dias::numeric, 1)
      )
      from kpis k
    ),
    'leads_por_dia', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'dia', to_char(d.dia, 'YYYY-MM-DD'),
          'criados', coalesce(lc.criados, 0),
          'convertidos', coalesce(lv.convertidos, 0)
        ) order by d.dia
      )
      from dias d
      left join leads_criados_por_dia lc on lc.dia = d.dia
      left join leads_convertidos_por_dia lv on lv.dia = d.dia
    ), '[]'::jsonb),
    'receita_por_origem', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'origem', o.source,
          'leads', o.leads,
          'vendas', o.vendas,
          'receita_cents', o.receita_cents
        ) order by o.receita_cents desc, o.source
      )
      from origem o
    ), '[]'::jsonb),
    'receita_por_servico', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'servico', coalesce(s.servico, 'Não informado'),
          'leads', s.leads,
          'vendas', s.vendas,
          'receita_cents', s.receita_cents
        ) order by s.receita_cents desc, s.servico
      )
      from servico s
    ), '[]'::jsonb),
    'principais_objecoes', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'motivo', coalesce(o2.motivo, 'other'),
          'quantidade', o2.quantidade
        ) order by o2.quantidade desc, o2.motivo
      )
      from objecoes o2
    ), '[]'::jsonb)
  );
$$;

revoke all on function public.fn_sales_dashboard(uuid, timestamptz, timestamptz, uuid, text) from public;
revoke execute on function public.fn_sales_dashboard(uuid, timestamptz, timestamptz, uuid, text) from anon;
grant execute on function public.fn_sales_dashboard(uuid, timestamptz, timestamptz, uuid, text)
  to authenticated, service_role;

notify pgrst, 'reload schema';



-- ---- Dashboard de Vendas, Fase 3: Funil real — Agendamento → Presença → Conversão (migration 0158) ----
--
-- Onde won/lost não mostra o vazamento: um lead pode nunca ter sido marcado
-- como perdido e ainda assim ter sumido no meio do caminho — marcou visita e
-- não veio. `meeting_scheduled`/`meeting_outcome` são novas entradas em
-- crm_lead_activities (vocabulário aberto, sem CHECK na tabela — mesma porta
-- que `objection` abriu na Fase 2, nenhuma migration pro tipo em si).
create index if not exists idx_crm_lead_activities_org_meeting
  on public.crm_lead_activities (organization_id, performed_at)
  where type in ('meeting_scheduled', 'meeting_outcome');

create or replace function public.fn_sales_dashboard(
  p_org uuid,
  p_from timestamptz,
  p_to timestamptz,
  p_pipeline_id uuid default null,
  p_source text default null
) returns jsonb
language sql stable
set search_path = public
as $$
  with
  leads_criados_por_dia as (
    select date_trunc('day', created_at) as dia, count(*) as criados
    from public.crm_leads
    where organization_id = p_org
      and created_at >= p_from and created_at < p_to
      and (p_pipeline_id is null or pipeline_id = p_pipeline_id)
      and (p_source is null or source = p_source)
    group by 1
  ),
  leads_convertidos_por_dia as (
    select date_trunc('day', closed_at) as dia, count(*) as convertidos
    from public.crm_leads
    where organization_id = p_org
      and status = 'won'
      and closed_at >= p_from and closed_at < p_to
      and (p_pipeline_id is null or pipeline_id = p_pipeline_id)
      and (p_source is null or source = p_source)
    group by 1
  ),
  dias as (
    select generate_series(
      date_trunc('day', p_from),
      date_trunc('day', p_to - interval '1 microsecond'),
      interval '1 day'
    ) as dia
  ),
  base as (
    select status, value_cents, created_at, closed_at, source, custom_fields
    from public.crm_leads
    where organization_id = p_org
      and (p_pipeline_id is null or pipeline_id = p_pipeline_id)
      and (p_source is null or source = p_source)
      and (
        (created_at >= p_from and created_at < p_to)
        or (status = 'won' and closed_at >= p_from and closed_at < p_to)
      )
  ),
  kpis as (
    select
      count(*) filter (where created_at >= p_from and created_at < p_to) as leads_total,
      count(*) filter (
        where status = 'won' and closed_at >= p_from and closed_at < p_to
      ) as vendas,
      coalesce(sum(value_cents) filter (
        where status = 'won' and closed_at >= p_from and closed_at < p_to
      ), 0) as receita_total_cents,
      round(avg(value_cents) filter (
        where status = 'won' and closed_at >= p_from and closed_at < p_to
      ))::bigint as valor_medio_cents,
      avg(extract(epoch from (closed_at - created_at)) / 86400) filter (
        where status = 'won' and closed_at >= p_from and closed_at < p_to
      ) as tempo_conversao_medio_dias
    from base
  ),
  origem as (
    select
      source,
      count(*) filter (where created_at >= p_from and created_at < p_to) as leads,
      count(*) filter (
        where status = 'won' and closed_at >= p_from and closed_at < p_to
      ) as vendas,
      coalesce(sum(value_cents) filter (
        where status = 'won' and closed_at >= p_from and closed_at < p_to
      ), 0) as receita_cents
    from base
    group by source
  ),
  servico as (
    select
      custom_fields->>'produto_interesse' as servico,
      count(*) filter (where created_at >= p_from and created_at < p_to) as leads,
      count(*) filter (
        where status = 'won' and closed_at >= p_from and closed_at < p_to
      ) as vendas,
      coalesce(sum(value_cents) filter (
        where status = 'won' and closed_at >= p_from and closed_at < p_to
      ), 0) as receita_cents
    from base
    group by 1
  ),
  objecoes as (
    select
      a.payload->>'code' as motivo,
      count(*) as quantidade
    from public.crm_lead_activities a
    join public.crm_leads l on l.id = a.lead_id
    where a.organization_id = p_org
      and a.type = 'objection'
      and a.performed_at >= p_from and a.performed_at < p_to
      and (p_pipeline_id is null or l.pipeline_id = p_pipeline_id)
      and (p_source is null or l.source = p_source)
    group by 1
  ),
  funil_agendamento as (
    select
      count(distinct a.lead_id) filter (where a.type = 'meeting_scheduled') as agendados,
      count(distinct a.lead_id) filter (
        where a.type = 'meeting_outcome' and a.payload->>'outcome' = 'attended'
      ) as compareceram,
      count(distinct a.lead_id) filter (
        where a.type = 'meeting_outcome' and a.payload->>'outcome' = 'no_show'
      ) as nao_compareceram,
      count(distinct a.lead_id) filter (
        where a.type = 'meeting_outcome' and a.payload->>'outcome' = 'attended'
          and l.status = 'won'
      ) as compareceram_e_fecharam
    from public.crm_lead_activities a
    join public.crm_leads l on l.id = a.lead_id
    where a.organization_id = p_org
      and a.type in ('meeting_scheduled', 'meeting_outcome')
      and a.performed_at >= p_from and a.performed_at < p_to
      and (p_pipeline_id is null or l.pipeline_id = p_pipeline_id)
      and (p_source is null or l.source = p_source)
  )
  select jsonb_build_object(
    'kpis', (
      select jsonb_build_object(
        'leads_total', k.leads_total,
        'vendas', k.vendas,
        'receita_total_cents', k.receita_total_cents,
        'valor_medio_cents', k.valor_medio_cents,
        'conversao_pct', case when k.leads_total > 0
          then round((k.vendas::numeric / k.leads_total) * 100, 1)
          else null end,
        'tempo_conversao_medio_dias', round(k.tempo_conversao_medio_dias::numeric, 1)
      )
      from kpis k
    ),
    'leads_por_dia', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'dia', to_char(d.dia, 'YYYY-MM-DD'),
          'criados', coalesce(lc.criados, 0),
          'convertidos', coalesce(lv.convertidos, 0)
        ) order by d.dia
      )
      from dias d
      left join leads_criados_por_dia lc on lc.dia = d.dia
      left join leads_convertidos_por_dia lv on lv.dia = d.dia
    ), '[]'::jsonb),
    'receita_por_origem', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'origem', o.source,
          'leads', o.leads,
          'vendas', o.vendas,
          'receita_cents', o.receita_cents
        ) order by o.receita_cents desc, o.source
      )
      from origem o
    ), '[]'::jsonb),
    'receita_por_servico', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'servico', coalesce(s.servico, 'Não informado'),
          'leads', s.leads,
          'vendas', s.vendas,
          'receita_cents', s.receita_cents
        ) order by s.receita_cents desc, s.servico
      )
      from servico s
    ), '[]'::jsonb),
    'principais_objecoes', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'motivo', coalesce(o2.motivo, 'other'),
          'quantidade', o2.quantidade
        ) order by o2.quantidade desc, o2.motivo
      )
      from objecoes o2
    ), '[]'::jsonb),
    'funil_agendamento', (
      select jsonb_build_object(
        'agendados', f.agendados,
        'compareceram', f.compareceram,
        'nao_compareceram', f.nao_compareceram,
        'compareceram_e_fecharam', f.compareceram_e_fecharam,
        'taxa_comparecimento_pct', case when (f.compareceram + f.nao_compareceram) > 0
          then round((f.compareceram::numeric / (f.compareceram + f.nao_compareceram)) * 100, 1)
          else null end
      )
      from funil_agendamento f
    )
  );
$$;

revoke all on function public.fn_sales_dashboard(uuid, timestamptz, timestamptz, uuid, text) from public;
revoke execute on function public.fn_sales_dashboard(uuid, timestamptz, timestamptz, uuid, text) from anon;
grant execute on function public.fn_sales_dashboard(uuid, timestamptz, timestamptz, uuid, text)
  to authenticated, service_role;

notify pgrst, 'reload schema';



-- ---- Meta Ads, Fase C1: credenciais por tenant + log do Purchase automático (migration 0159) ----
--
-- Duas tabelas novas, sem função SECURITY DEFINER nova (RLS usa os helpers
-- já existentes fn_user_org_ids/fn_role_at_least/fn_is_platform_admin) —
-- não se aplica aqui a doutrina de "função nova nasce exposta".
--
-- tenant_meta_ads_credentials: NÃO reaproveita tenant_integrations — o
-- CHECK de provider de lá é fechado em nuvemshop/vtex/shopify, e os campos
-- obrigatórios (webhook_secret_encrypted NOT NULL, ciclo de refresh OAuth)
-- modelam integração de e-commerce com webhook inbound. Meta Conversions
-- API é outbound-only, sem refresh token automático. Token cifrado com
-- fn_encrypt_oauth (mesmo mecanismo de lib/webhooks/secrets.ts) — não o
-- AES-GCM de ai_provider_credentials, que é mecanismo separado.
--
-- meta_capi_send_log: append-only, só do envio AUTOMÁTICO de Purchase
-- (lead.won → handler novo, sem passar por automation_rules). A Fase C2
-- (ação `meta_capi` dentro de regra, pra "lead qualificado") reaproveita
-- o log que automation_rule_runs JÁ tem — não duplica aqui.
--
-- TABELA NOVA NASCE CONCEDIDA A anon, não só função: o `ALTER DEFAULT
-- PRIVILEGES ... GRANT ALL ON TABLES TO anon` do baseline vale pra toda
-- tabela (e view) criada depois dele — revogado explicitamente no fim de
-- cada bloco (mesmo padrão de `org_guardrail_layers`, migration 0143).
-- RLS sozinha não bastaria pra provar isso num teste: teste de RLS prova
-- isolamento ENTRE tenants, não que `anon` está de fora.
create table if not exists public.tenant_meta_ads_credentials (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  access_token_encrypted bytea not null,
  dataset_id text not null,
  status text not null default 'connecting',
  last_error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint tenant_meta_ads_credentials_status_check
    check (status in ('connecting', 'healthy', 'invalid', 'error')),
  constraint tenant_meta_ads_credentials_org_unique unique (organization_id)
);

create or replace trigger trg_tenant_meta_ads_credentials_updated_at
  before update on public.tenant_meta_ads_credentials
  for each row execute function public.fn_set_updated_at();

alter table public.tenant_meta_ads_credentials enable row level security;

-- `create policy` não tem IF NOT EXISTS — drop antes é o que torna o
-- bloco reaplicável pelo update.sh sem "policy already exists".
drop policy if exists tenant_meta_ads_credentials_select on public.tenant_meta_ads_credentials;
drop policy if exists tenant_meta_ads_credentials_write on public.tenant_meta_ads_credentials;

create policy tenant_meta_ads_credentials_select
  on public.tenant_meta_ads_credentials for select
  using (
    organization_id in (select public.fn_user_org_ids())
    or public.fn_is_platform_admin()
  );

create policy tenant_meta_ads_credentials_write
  on public.tenant_meta_ads_credentials
  using (
    public.fn_is_platform_admin()
    or (
      organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'admin')
    )
  )
  with check (
    public.fn_is_platform_admin()
    or (
      organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'admin')
    )
  );

revoke all on public.tenant_meta_ads_credentials from anon;

-- View segura: nunca expõe access_token_encrypted — mesmo padrão de
-- ai_provider_credentials_safe. É o que a tela de configurações lê.
create or replace view public.tenant_meta_ads_credentials_safe as
select id, organization_id, dataset_id, status, last_error, created_at, updated_at
from public.tenant_meta_ads_credentials;

revoke all on public.tenant_meta_ads_credentials_safe from anon;

create table if not exists public.meta_capi_send_log (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  lead_id uuid not null references public.crm_leads(id) on delete cascade,
  event_name text not null,
  status text not null,
  meta_error text,
  created_at timestamptz not null default now(),
  constraint meta_capi_send_log_status_check check (status in ('sent', 'failed', 'skipped'))
);

create index if not exists idx_meta_capi_send_log_org_created
  on public.meta_capi_send_log (organization_id, created_at);

alter table public.meta_capi_send_log enable row level security;

drop policy if exists meta_capi_send_log_select on public.meta_capi_send_log;

create policy meta_capi_send_log_select
  on public.meta_capi_send_log for select
  using (
    organization_id in (select public.fn_user_org_ids())
    or public.fn_is_platform_admin()
  );

-- Só o service_role escreve (o handler roda com admin client, bypassa RLS
-- de qualquer forma) — sem policy de INSERT/UPDATE/DELETE pro usuário
-- autenticado, mesmo padrão de api_audit_log (append-only só de dentro).

revoke all on public.meta_capi_send_log from anon;



-- ---- Meta Ads, Fase D: receita por anúncio no Dashboard de Vendas (migration 0160) ----
--
-- A Fase A já captura source_metadata.ad_id/ad_headline no nascimento do
-- lead — esta fase só agrupa o que já existe, mesmo padrão de `servico`
-- (migration 0157): reaproveita a MESMA CTE `base`, sem consulta nova.
-- Agrupa por ad_id (estável), mostra o headline mais recente visto e cai
-- pro próprio ad_id sem headline. Lead sem atribuição de anúncio fica de
-- fora por definição.
create or replace function public.fn_sales_dashboard(
  p_org uuid,
  p_from timestamptz,
  p_to timestamptz,
  p_pipeline_id uuid default null,
  p_source text default null
) returns jsonb
language sql stable
set search_path = public
as $$
  with
  leads_criados_por_dia as (
    select date_trunc('day', created_at) as dia, count(*) as criados
    from public.crm_leads
    where organization_id = p_org
      and created_at >= p_from and created_at < p_to
      and (p_pipeline_id is null or pipeline_id = p_pipeline_id)
      and (p_source is null or source = p_source)
    group by 1
  ),
  leads_convertidos_por_dia as (
    select date_trunc('day', closed_at) as dia, count(*) as convertidos
    from public.crm_leads
    where organization_id = p_org
      and status = 'won'
      and closed_at >= p_from and closed_at < p_to
      and (p_pipeline_id is null or pipeline_id = p_pipeline_id)
      and (p_source is null or source = p_source)
    group by 1
  ),
  dias as (
    select generate_series(
      date_trunc('day', p_from),
      date_trunc('day', p_to - interval '1 microsecond'),
      interval '1 day'
    ) as dia
  ),
  base as (
    select status, value_cents, created_at, closed_at, source, custom_fields, source_metadata
    from public.crm_leads
    where organization_id = p_org
      and (p_pipeline_id is null or pipeline_id = p_pipeline_id)
      and (p_source is null or source = p_source)
      and (
        (created_at >= p_from and created_at < p_to)
        or (status = 'won' and closed_at >= p_from and closed_at < p_to)
      )
  ),
  kpis as (
    select
      count(*) filter (where created_at >= p_from and created_at < p_to) as leads_total,
      count(*) filter (
        where status = 'won' and closed_at >= p_from and closed_at < p_to
      ) as vendas,
      coalesce(sum(value_cents) filter (
        where status = 'won' and closed_at >= p_from and closed_at < p_to
      ), 0) as receita_total_cents,
      round(avg(value_cents) filter (
        where status = 'won' and closed_at >= p_from and closed_at < p_to
      ))::bigint as valor_medio_cents,
      avg(extract(epoch from (closed_at - created_at)) / 86400) filter (
        where status = 'won' and closed_at >= p_from and closed_at < p_to
      ) as tempo_conversao_medio_dias
    from base
  ),
  origem as (
    select
      source,
      count(*) filter (where created_at >= p_from and created_at < p_to) as leads,
      count(*) filter (
        where status = 'won' and closed_at >= p_from and closed_at < p_to
      ) as vendas,
      coalesce(sum(value_cents) filter (
        where status = 'won' and closed_at >= p_from and closed_at < p_to
      ), 0) as receita_cents
    from base
    group by source
  ),
  servico as (
    select
      custom_fields->>'produto_interesse' as servico,
      count(*) filter (where created_at >= p_from and created_at < p_to) as leads,
      count(*) filter (
        where status = 'won' and closed_at >= p_from and closed_at < p_to
      ) as vendas,
      coalesce(sum(value_cents) filter (
        where status = 'won' and closed_at >= p_from and closed_at < p_to
      ), 0) as receita_cents
    from base
    group by 1
  ),
  objecoes as (
    select
      a.payload->>'code' as motivo,
      count(*) as quantidade
    from public.crm_lead_activities a
    join public.crm_leads l on l.id = a.lead_id
    where a.organization_id = p_org
      and a.type = 'objection'
      and a.performed_at >= p_from and a.performed_at < p_to
      and (p_pipeline_id is null or l.pipeline_id = p_pipeline_id)
      and (p_source is null or l.source = p_source)
    group by 1
  ),
  funil_agendamento as (
    select
      count(distinct a.lead_id) filter (where a.type = 'meeting_scheduled') as agendados,
      count(distinct a.lead_id) filter (
        where a.type = 'meeting_outcome' and a.payload->>'outcome' = 'attended'
      ) as compareceram,
      count(distinct a.lead_id) filter (
        where a.type = 'meeting_outcome' and a.payload->>'outcome' = 'no_show'
      ) as nao_compareceram,
      count(distinct a.lead_id) filter (
        where a.type = 'meeting_outcome' and a.payload->>'outcome' = 'attended'
          and l.status = 'won'
      ) as compareceram_e_fecharam
    from public.crm_lead_activities a
    join public.crm_leads l on l.id = a.lead_id
    where a.organization_id = p_org
      and a.type in ('meeting_scheduled', 'meeting_outcome')
      and a.performed_at >= p_from and a.performed_at < p_to
      and (p_pipeline_id is null or l.pipeline_id = p_pipeline_id)
      and (p_source is null or l.source = p_source)
  ),
  anuncio as (
    select
      source_metadata->>'ad_id' as ad_id,
      max(source_metadata->>'ad_headline') as ad_headline,
      count(*) filter (where created_at >= p_from and created_at < p_to) as leads,
      count(*) filter (
        where status = 'won' and closed_at >= p_from and closed_at < p_to
      ) as vendas,
      coalesce(sum(value_cents) filter (
        where status = 'won' and closed_at >= p_from and closed_at < p_to
      ), 0) as receita_cents
    from base
    where source_metadata ? 'ad_id'
    group by 1
  )
  select jsonb_build_object(
    'kpis', (
      select jsonb_build_object(
        'leads_total', k.leads_total,
        'vendas', k.vendas,
        'receita_total_cents', k.receita_total_cents,
        'valor_medio_cents', k.valor_medio_cents,
        'conversao_pct', case when k.leads_total > 0
          then round((k.vendas::numeric / k.leads_total) * 100, 1)
          else null end,
        'tempo_conversao_medio_dias', round(k.tempo_conversao_medio_dias::numeric, 1)
      )
      from kpis k
    ),
    'leads_por_dia', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'dia', to_char(d.dia, 'YYYY-MM-DD'),
          'criados', coalesce(lc.criados, 0),
          'convertidos', coalesce(lv.convertidos, 0)
        ) order by d.dia
      )
      from dias d
      left join leads_criados_por_dia lc on lc.dia = d.dia
      left join leads_convertidos_por_dia lv on lv.dia = d.dia
    ), '[]'::jsonb),
    'receita_por_origem', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'origem', o.source,
          'leads', o.leads,
          'vendas', o.vendas,
          'receita_cents', o.receita_cents
        ) order by o.receita_cents desc, o.source
      )
      from origem o
    ), '[]'::jsonb),
    'receita_por_servico', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'servico', coalesce(s.servico, 'Não informado'),
          'leads', s.leads,
          'vendas', s.vendas,
          'receita_cents', s.receita_cents
        ) order by s.receita_cents desc, s.servico
      )
      from servico s
    ), '[]'::jsonb),
    'principais_objecoes', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'motivo', coalesce(o2.motivo, 'other'),
          'quantidade', o2.quantidade
        ) order by o2.quantidade desc, o2.motivo
      )
      from objecoes o2
    ), '[]'::jsonb),
    'funil_agendamento', (
      select jsonb_build_object(
        'agendados', f.agendados,
        'compareceram', f.compareceram,
        'nao_compareceram', f.nao_compareceram,
        'compareceram_e_fecharam', f.compareceram_e_fecharam,
        'taxa_comparecimento_pct', case when (f.compareceram + f.nao_compareceram) > 0
          then round((f.compareceram::numeric / (f.compareceram + f.nao_compareceram)) * 100, 1)
          else null end
      )
      from funil_agendamento f
    ),
    'receita_por_anuncio', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'anuncio', coalesce(a.ad_headline, a.ad_id),
          'ad_id', a.ad_id,
          'leads', a.leads,
          'vendas', a.vendas,
          'receita_cents', a.receita_cents
        ) order by a.receita_cents desc, a.ad_id
      )
      from anuncio a
    ), '[]'::jsonb)
  );
$$;

revoke all on function public.fn_sales_dashboard(uuid, timestamptz, timestamptz, uuid, text) from public;
revoke execute on function public.fn_sales_dashboard(uuid, timestamptz, timestamptz, uuid, text) from anon;
grant execute on function public.fn_sales_dashboard(uuid, timestamptz, timestamptz, uuid, text)
  to authenticated, service_role;

notify pgrst, 'reload schema';



-- ---- Meta Ads, Fase E1: hierarquia de campanha/conjunto/anúncio (migration 0161) ----
--
-- Duas peças novas: `tenant_meta_ads_credentials.ads_read_token_encrypted`
-- (segundo token, INDEPENDENTE do access_token_encrypted da Fase C1 — o
-- token gerado pelo Gerenciador de Eventos só tem `read_ads_dataset_quality`,
-- não `ads_read`/`ads_management`, e reconectar arriscaria quebrar o
-- Purchase que já funciona; token novo e opcional é estritamente aditivo) e
-- `meta_ads_ad_metadata` (cache ad_id -> campanha/conjunto, resolvido em
-- segundo plano pela Fase E2, nunca no caminho do webhook).
create table if not exists public.meta_ads_ad_metadata (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  ad_id text not null,
  ad_name text,
  adset_id text,
  adset_name text,
  campaign_id text,
  campaign_name text,
  fetched_at timestamptz not null default now(),
  last_error text,
  constraint meta_ads_ad_metadata_org_ad_unique unique (organization_id, ad_id)
);

create index if not exists idx_meta_ads_ad_metadata_org
  on public.meta_ads_ad_metadata (organization_id);

alter table public.tenant_meta_ads_credentials
  add column if not exists ads_read_token_encrypted bytea;

alter table public.meta_ads_ad_metadata enable row level security;

drop policy if exists meta_ads_ad_metadata_select on public.meta_ads_ad_metadata;

create policy meta_ads_ad_metadata_select
  on public.meta_ads_ad_metadata for select
  using (
    organization_id in (select public.fn_user_org_ids())
    or public.fn_is_platform_admin()
  );

-- Só o service_role escreve (handler roda com admin client, bypassa RLS de
-- qualquer forma) — sem policy de escrita pro usuário autenticado, mesmo
-- padrão de meta_capi_send_log (migration 0159).

-- TABELA NOVA NASCE CONCEDIDA A anon, não só função — revogado explicitamente
-- (mesmo padrão de tenant_meta_ads_credentials, migration 0159).
revoke all on public.meta_ads_ad_metadata from anon;

-- View segura: mesma lista de colunas + um booleano derivado, nunca o token
-- em si.
create or replace view public.tenant_meta_ads_credentials_safe as
select
  id,
  organization_id,
  dataset_id,
  status,
  last_error,
  created_at,
  updated_at,
  (ads_read_token_encrypted is not null) as ads_read_connected
from public.tenant_meta_ads_credentials;

revoke all on public.tenant_meta_ads_credentials_safe from anon;

notify pgrst, 'reload schema';



-- ---- Meta Ads: Page ID do anúncio, pro Conversions API (migration 0165) ----
--
-- A Meta rejeita (HTTP 400, subcode 2804116) todo Purchase de CTWA
-- (`action_source: business_messaging`) sem o Facebook Page ID do anúncio —
-- confirmado ao vivo em produção. `page_id` é atributo do ANÚNCIO (mesmo
-- criativo, mesma página), por isso entra em `meta_ads_ad_metadata`
-- (resolvido junto com campanha/conjunto pela Fase E2), não numa tabela
-- nova nem no lead.
alter table public.meta_ads_ad_metadata
  add column if not exists page_id text;



-- ---- Meta Ads, Fase E3: campanha/conjunto/agendamentos por anúncio (migration 0162) ----
--
-- A Fase E1/E2 já resolve e cacheia a hierarquia (meta_ads_ad_metadata) em
-- segundo plano; esta fase só LÊ o que já está cacheado, via LEFT JOIN —
-- nenhuma chamada de rede aqui. `receita_por_anuncio` MANTÉM o nome (não
-- virou `desempenho_por_anuncio`) — aditiva, o front-end já lê essa chave.
-- `agendamentos` por anúncio usa EXISTS correlacionado (não JOIN direto) pra
-- não multiplicar linha de `base` quando um lead tem mais de um
-- `meeting_scheduled` (remarcação, doutrina da 0158).
create or replace function public.fn_sales_dashboard(
  p_org uuid,
  p_from timestamptz,
  p_to timestamptz,
  p_pipeline_id uuid default null,
  p_source text default null
) returns jsonb
language sql stable
set search_path = public
as $$
  with
  leads_criados_por_dia as (
    select date_trunc('day', created_at) as dia, count(*) as criados
    from public.crm_leads
    where organization_id = p_org
      and created_at >= p_from and created_at < p_to
      and (p_pipeline_id is null or pipeline_id = p_pipeline_id)
      and (p_source is null or source = p_source)
    group by 1
  ),
  leads_convertidos_por_dia as (
    select date_trunc('day', closed_at) as dia, count(*) as convertidos
    from public.crm_leads
    where organization_id = p_org
      and status = 'won'
      and closed_at >= p_from and closed_at < p_to
      and (p_pipeline_id is null or pipeline_id = p_pipeline_id)
      and (p_source is null or source = p_source)
    group by 1
  ),
  dias as (
    select generate_series(
      date_trunc('day', p_from),
      date_trunc('day', p_to - interval '1 microsecond'),
      interval '1 day'
    ) as dia
  ),
  base as (
    select id, status, value_cents, created_at, closed_at, source, custom_fields, source_metadata
    from public.crm_leads
    where organization_id = p_org
      and (p_pipeline_id is null or pipeline_id = p_pipeline_id)
      and (p_source is null or source = p_source)
      and (
        (created_at >= p_from and created_at < p_to)
        or (status = 'won' and closed_at >= p_from and closed_at < p_to)
      )
  ),
  kpis as (
    select
      count(*) filter (where created_at >= p_from and created_at < p_to) as leads_total,
      count(*) filter (
        where status = 'won' and closed_at >= p_from and closed_at < p_to
      ) as vendas,
      coalesce(sum(value_cents) filter (
        where status = 'won' and closed_at >= p_from and closed_at < p_to
      ), 0) as receita_total_cents,
      round(avg(value_cents) filter (
        where status = 'won' and closed_at >= p_from and closed_at < p_to
      ))::bigint as valor_medio_cents,
      avg(extract(epoch from (closed_at - created_at)) / 86400) filter (
        where status = 'won' and closed_at >= p_from and closed_at < p_to
      ) as tempo_conversao_medio_dias
    from base
  ),
  origem as (
    select
      source,
      count(*) filter (where created_at >= p_from and created_at < p_to) as leads,
      count(*) filter (
        where status = 'won' and closed_at >= p_from and closed_at < p_to
      ) as vendas,
      coalesce(sum(value_cents) filter (
        where status = 'won' and closed_at >= p_from and closed_at < p_to
      ), 0) as receita_cents
    from base
    group by source
  ),
  servico as (
    select
      custom_fields->>'produto_interesse' as servico,
      count(*) filter (where created_at >= p_from and created_at < p_to) as leads,
      count(*) filter (
        where status = 'won' and closed_at >= p_from and closed_at < p_to
      ) as vendas,
      coalesce(sum(value_cents) filter (
        where status = 'won' and closed_at >= p_from and closed_at < p_to
      ), 0) as receita_cents
    from base
    group by 1
  ),
  objecoes as (
    select
      a.payload->>'code' as motivo,
      count(*) as quantidade
    from public.crm_lead_activities a
    join public.crm_leads l on l.id = a.lead_id
    where a.organization_id = p_org
      and a.type = 'objection'
      and a.performed_at >= p_from and a.performed_at < p_to
      and (p_pipeline_id is null or l.pipeline_id = p_pipeline_id)
      and (p_source is null or l.source = p_source)
    group by 1
  ),
  funil_agendamento as (
    select
      count(distinct a.lead_id) filter (where a.type = 'meeting_scheduled') as agendados,
      count(distinct a.lead_id) filter (
        where a.type = 'meeting_outcome' and a.payload->>'outcome' = 'attended'
      ) as compareceram,
      count(distinct a.lead_id) filter (
        where a.type = 'meeting_outcome' and a.payload->>'outcome' = 'no_show'
      ) as nao_compareceram,
      count(distinct a.lead_id) filter (
        where a.type = 'meeting_outcome' and a.payload->>'outcome' = 'attended'
          and l.status = 'won'
      ) as compareceram_e_fecharam
    from public.crm_lead_activities a
    join public.crm_leads l on l.id = a.lead_id
    where a.organization_id = p_org
      and a.type in ('meeting_scheduled', 'meeting_outcome')
      and a.performed_at >= p_from and a.performed_at < p_to
      and (p_pipeline_id is null or l.pipeline_id = p_pipeline_id)
      and (p_source is null or l.source = p_source)
  ),
  anuncio as (
    select
      b.source_metadata->>'ad_id' as ad_id,
      max(b.source_metadata->>'ad_headline') as ad_headline,
      max(m.campaign_id) as campaign_id,
      max(m.campaign_name) as campaign_name,
      max(m.adset_id) as adset_id,
      max(m.adset_name) as adset_name,
      count(*) filter (where b.created_at >= p_from and b.created_at < p_to) as leads,
      count(*) filter (
        where b.status = 'won' and b.closed_at >= p_from and b.closed_at < p_to
      ) as vendas,
      coalesce(sum(b.value_cents) filter (
        where b.status = 'won' and b.closed_at >= p_from and b.closed_at < p_to
      ), 0) as receita_cents,
      count(*) filter (
        where exists (
          select 1 from public.crm_lead_activities act
          where act.lead_id = b.id
            and act.type = 'meeting_scheduled'
            and act.performed_at >= p_from and act.performed_at < p_to
        )
      ) as agendamentos
    from base b
    left join public.meta_ads_ad_metadata m
      on m.organization_id = p_org and m.ad_id = b.source_metadata->>'ad_id'
    where b.source_metadata ? 'ad_id'
    group by 1
  )
  select jsonb_build_object(
    'kpis', (
      select jsonb_build_object(
        'leads_total', k.leads_total,
        'vendas', k.vendas,
        'receita_total_cents', k.receita_total_cents,
        'valor_medio_cents', k.valor_medio_cents,
        'conversao_pct', case when k.leads_total > 0
          then round((k.vendas::numeric / k.leads_total) * 100, 1)
          else null end,
        'tempo_conversao_medio_dias', round(k.tempo_conversao_medio_dias::numeric, 1)
      )
      from kpis k
    ),
    'leads_por_dia', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'dia', to_char(d.dia, 'YYYY-MM-DD'),
          'criados', coalesce(lc.criados, 0),
          'convertidos', coalesce(lv.convertidos, 0)
        ) order by d.dia
      )
      from dias d
      left join leads_criados_por_dia lc on lc.dia = d.dia
      left join leads_convertidos_por_dia lv on lv.dia = d.dia
    ), '[]'::jsonb),
    'receita_por_origem', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'origem', o.source,
          'leads', o.leads,
          'vendas', o.vendas,
          'receita_cents', o.receita_cents
        ) order by o.receita_cents desc, o.source
      )
      from origem o
    ), '[]'::jsonb),
    'receita_por_servico', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'servico', coalesce(s.servico, 'Não informado'),
          'leads', s.leads,
          'vendas', s.vendas,
          'receita_cents', s.receita_cents
        ) order by s.receita_cents desc, s.servico
      )
      from servico s
    ), '[]'::jsonb),
    'principais_objecoes', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'motivo', coalesce(o2.motivo, 'other'),
          'quantidade', o2.quantidade
        ) order by o2.quantidade desc, o2.motivo
      )
      from objecoes o2
    ), '[]'::jsonb),
    'funil_agendamento', (
      select jsonb_build_object(
        'agendados', f.agendados,
        'compareceram', f.compareceram,
        'nao_compareceram', f.nao_compareceram,
        'compareceram_e_fecharam', f.compareceram_e_fecharam,
        'taxa_comparecimento_pct', case when (f.compareceram + f.nao_compareceram) > 0
          then round((f.compareceram::numeric / (f.compareceram + f.nao_compareceram)) * 100, 1)
          else null end
      )
      from funil_agendamento f
    ),
    'receita_por_anuncio', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'anuncio', coalesce(a.ad_headline, a.ad_id),
          'ad_id', a.ad_id,
          'campaign_id', a.campaign_id,
          'campaign_name', a.campaign_name,
          'adset_id', a.adset_id,
          'adset_name', a.adset_name,
          'leads', a.leads,
          'vendas', a.vendas,
          'agendamentos', a.agendamentos,
          'receita_cents', a.receita_cents
        ) order by a.receita_cents desc, a.ad_id
      )
      from anuncio a
    ), '[]'::jsonb)
  );
$$;

revoke all on function public.fn_sales_dashboard(uuid, timestamptz, timestamptz, uuid, text) from public;
revoke execute on function public.fn_sales_dashboard(uuid, timestamptz, timestamptz, uuid, text) from anon;
grant execute on function public.fn_sales_dashboard(uuid, timestamptz, timestamptz, uuid, text)
  to authenticated, service_role;

notify pgrst, 'reload schema';



-- ---- "Cliente já existente", Fase 5: leads_total exclui existing_customer + LTV/recompra (migration 0166) ----
--
-- Fecha o roteiro (Fase 1 schema, Fase 2 automático, Fase 3 manual, Fase 4
-- some do board). `leads_total`/`leads_por_dia`/`receita_por_origem`/
-- `servico`/`anuncio` agora EXCLUEM status='existing_customer' — o problema
-- original que motivou a feature inteira: reconhecer alguém como cliente de
-- antes não pode inflar "quantos leads entraram este mês". `status='won'`
-- nunca coincide com `existing_customer` (desfechos mutuamente exclusivos),
-- então excluir de `base` não tira nada do lado de vendas/receita.
--
-- `ltv_medio_cents`/`taxa_recompra_pct` são LIFETIME de propósito — sem
-- filtro de `p_from`/`p_to` (recorrência é pergunta sobre a vida inteira do
-- cliente, não sobre um período; presas à janela do relatório ficariam
-- idênticas a `valor_medio_cents`). Só contam quem tem `won` de verdade:
-- cliente reconhecido na mão (Fase 3) sem venda registrada aqui não tem
-- valor pra somar.
create or replace function public.fn_sales_dashboard(
  p_org uuid,
  p_from timestamptz,
  p_to timestamptz,
  p_pipeline_id uuid default null,
  p_source text default null
) returns jsonb
language sql stable
set search_path = public
as $$
  with
  leads_criados_por_dia as (
    select date_trunc('day', created_at) as dia, count(*) as criados
    from public.crm_leads
    where organization_id = p_org
      and created_at >= p_from and created_at < p_to
      and status <> 'existing_customer'
      and (p_pipeline_id is null or pipeline_id = p_pipeline_id)
      and (p_source is null or source = p_source)
    group by 1
  ),
  leads_convertidos_por_dia as (
    select date_trunc('day', closed_at) as dia, count(*) as convertidos
    from public.crm_leads
    where organization_id = p_org
      and status = 'won'
      and closed_at >= p_from and closed_at < p_to
      and (p_pipeline_id is null or pipeline_id = p_pipeline_id)
      and (p_source is null or source = p_source)
    group by 1
  ),
  dias as (
    select generate_series(
      date_trunc('day', p_from),
      date_trunc('day', p_to - interval '1 microsecond'),
      interval '1 day'
    ) as dia
  ),
  base as (
    select id, status, value_cents, created_at, closed_at, source, custom_fields, source_metadata
    from public.crm_leads
    where organization_id = p_org
      and status <> 'existing_customer'
      and (p_pipeline_id is null or pipeline_id = p_pipeline_id)
      and (p_source is null or source = p_source)
      and (
        (created_at >= p_from and created_at < p_to)
        or (status = 'won' and closed_at >= p_from and closed_at < p_to)
      )
  ),
  kpis as (
    select
      count(*) filter (where created_at >= p_from and created_at < p_to) as leads_total,
      count(*) filter (
        where status = 'won' and closed_at >= p_from and closed_at < p_to
      ) as vendas,
      coalesce(sum(value_cents) filter (
        where status = 'won' and closed_at >= p_from and closed_at < p_to
      ), 0) as receita_total_cents,
      round(avg(value_cents) filter (
        where status = 'won' and closed_at >= p_from and closed_at < p_to
      ))::bigint as valor_medio_cents,
      avg(extract(epoch from (closed_at - created_at)) / 86400) filter (
        where status = 'won' and closed_at >= p_from and closed_at < p_to
      ) as tempo_conversao_medio_dias
    from base
  ),
  origem as (
    select
      source,
      count(*) filter (where created_at >= p_from and created_at < p_to) as leads,
      count(*) filter (
        where status = 'won' and closed_at >= p_from and closed_at < p_to
      ) as vendas,
      coalesce(sum(value_cents) filter (
        where status = 'won' and closed_at >= p_from and closed_at < p_to
      ), 0) as receita_cents
    from base
    group by source
  ),
  servico as (
    select
      custom_fields->>'produto_interesse' as servico,
      count(*) filter (where created_at >= p_from and created_at < p_to) as leads,
      count(*) filter (
        where status = 'won' and closed_at >= p_from and closed_at < p_to
      ) as vendas,
      coalesce(sum(value_cents) filter (
        where status = 'won' and closed_at >= p_from and closed_at < p_to
      ), 0) as receita_cents
    from base
    group by 1
  ),
  objecoes as (
    select
      a.payload->>'code' as motivo,
      count(*) as quantidade
    from public.crm_lead_activities a
    join public.crm_leads l on l.id = a.lead_id
    where a.organization_id = p_org
      and a.type = 'objection'
      and a.performed_at >= p_from and a.performed_at < p_to
      and (p_pipeline_id is null or l.pipeline_id = p_pipeline_id)
      and (p_source is null or l.source = p_source)
    group by 1
  ),
  funil_agendamento as (
    select
      count(distinct a.lead_id) filter (where a.type = 'meeting_scheduled') as agendados,
      count(distinct a.lead_id) filter (
        where a.type = 'meeting_outcome' and a.payload->>'outcome' = 'attended'
      ) as compareceram,
      count(distinct a.lead_id) filter (
        where a.type = 'meeting_outcome' and a.payload->>'outcome' = 'no_show'
      ) as nao_compareceram,
      count(distinct a.lead_id) filter (
        where a.type = 'meeting_outcome' and a.payload->>'outcome' = 'attended'
          and l.status = 'won'
      ) as compareceram_e_fecharam
    from public.crm_lead_activities a
    join public.crm_leads l on l.id = a.lead_id
    where a.organization_id = p_org
      and a.type in ('meeting_scheduled', 'meeting_outcome')
      and a.performed_at >= p_from and a.performed_at < p_to
      and (p_pipeline_id is null or l.pipeline_id = p_pipeline_id)
      and (p_source is null or l.source = p_source)
  ),
  anuncio as (
    select
      b.source_metadata->>'ad_id' as ad_id,
      max(b.source_metadata->>'ad_headline') as ad_headline,
      max(m.campaign_id) as campaign_id,
      max(m.campaign_name) as campaign_name,
      max(m.adset_id) as adset_id,
      max(m.adset_name) as adset_name,
      count(*) filter (where b.created_at >= p_from and b.created_at < p_to) as leads,
      count(*) filter (
        where b.status = 'won' and b.closed_at >= p_from and b.closed_at < p_to
      ) as vendas,
      coalesce(sum(b.value_cents) filter (
        where b.status = 'won' and b.closed_at >= p_from and b.closed_at < p_to
      ), 0) as receita_cents,
      count(*) filter (
        where exists (
          select 1 from public.crm_lead_activities act
          where act.lead_id = b.id
            and act.type = 'meeting_scheduled'
            and act.performed_at >= p_from and act.performed_at < p_to
        )
      ) as agendamentos
    from base b
    left join public.meta_ads_ad_metadata m
      on m.organization_id = p_org and m.ad_id = b.source_metadata->>'ad_id'
    where b.source_metadata ? 'ad_id'
    group by 1
  ),
  clientes as (
    select
      l.contact_id,
      count(*) as vendas_do_cliente,
      sum(l.value_cents) as ltv_cents
    from public.crm_leads l
    where l.organization_id = p_org
      and l.status = 'won'
      and l.contact_id is not null
      and (p_pipeline_id is null or l.pipeline_id = p_pipeline_id)
      and (p_source is null or l.source = p_source)
    group by l.contact_id
  )
  select jsonb_build_object(
    'kpis', (
      select jsonb_build_object(
        'leads_total', k.leads_total,
        'vendas', k.vendas,
        'receita_total_cents', k.receita_total_cents,
        'valor_medio_cents', k.valor_medio_cents,
        'conversao_pct', case when k.leads_total > 0
          then round((k.vendas::numeric / k.leads_total) * 100, 1)
          else null end,
        'tempo_conversao_medio_dias', round(k.tempo_conversao_medio_dias::numeric, 1),
        'ltv_medio_cents', (select round(avg(c.ltv_cents))::bigint from clientes c),
        'taxa_recompra_pct', (
          select case when count(*) > 0
            then round((count(*) filter (where c.vendas_do_cliente > 1)::numeric / count(*)) * 100, 1)
            else null end
          from clientes c
        )
      )
      from kpis k
    ),
    'leads_por_dia', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'dia', to_char(d.dia, 'YYYY-MM-DD'),
          'criados', coalesce(lc.criados, 0),
          'convertidos', coalesce(lv.convertidos, 0)
        ) order by d.dia
      )
      from dias d
      left join leads_criados_por_dia lc on lc.dia = d.dia
      left join leads_convertidos_por_dia lv on lv.dia = d.dia
    ), '[]'::jsonb),
    'receita_por_origem', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'origem', o.source,
          'leads', o.leads,
          'vendas', o.vendas,
          'receita_cents', o.receita_cents
        ) order by o.receita_cents desc, o.source
      )
      from origem o
    ), '[]'::jsonb),
    'receita_por_servico', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'servico', coalesce(s.servico, 'Não informado'),
          'leads', s.leads,
          'vendas', s.vendas,
          'receita_cents', s.receita_cents
        ) order by s.receita_cents desc, s.servico
      )
      from servico s
    ), '[]'::jsonb),
    'principais_objecoes', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'motivo', coalesce(o2.motivo, 'other'),
          'quantidade', o2.quantidade
        ) order by o2.quantidade desc, o2.motivo
      )
      from objecoes o2
    ), '[]'::jsonb),
    'funil_agendamento', (
      select jsonb_build_object(
        'agendados', f.agendados,
        'compareceram', f.compareceram,
        'nao_compareceram', f.nao_compareceram,
        'compareceram_e_fecharam', f.compareceram_e_fecharam,
        'taxa_comparecimento_pct', case when (f.compareceram + f.nao_compareceram) > 0
          then round((f.compareceram::numeric / (f.compareceram + f.nao_compareceram)) * 100, 1)
          else null end
      )
      from funil_agendamento f
    ),
    'receita_por_anuncio', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'anuncio', coalesce(a.ad_headline, a.ad_id),
          'ad_id', a.ad_id,
          'campaign_id', a.campaign_id,
          'campaign_name', a.campaign_name,
          'adset_id', a.adset_id,
          'adset_name', a.adset_name,
          'leads', a.leads,
          'vendas', a.vendas,
          'agendamentos', a.agendamentos,
          'receita_cents', a.receita_cents
        ) order by a.receita_cents desc, a.ad_id
      )
      from anuncio a
    ), '[]'::jsonb)
  );
$$;

revoke all on function public.fn_sales_dashboard(uuid, timestamptz, timestamptz, uuid, text) from public;
revoke execute on function public.fn_sales_dashboard(uuid, timestamptz, timestamptz, uuid, text) from anon;
grant execute on function public.fn_sales_dashboard(uuid, timestamptz, timestamptz, uuid, text)
  to authenticated, service_role;

notify pgrst, 'reload schema';

-- ---- fn_sales_dashboard: nome real do anúncio, não o headline genérico do clique (migration 0171) ----
-- Ver o cabeçalho da migration 0171: `ad_headline` (source_metadata) é igual
-- pra vários anúncios que compartilham a mesma copy — o rótulo "Anúncio" do
-- relatório precisa do nome real (`meta_ads_ad_metadata.ad_name`, já
-- resolvido pela Fase E), com o headline como fallback só quando a leitura
-- de campanha não está conectada.
create or replace function public.fn_sales_dashboard(
  p_org uuid,
  p_from timestamptz,
  p_to timestamptz,
  p_pipeline_id uuid default null,
  p_source text default null
) returns jsonb
language sql stable
set search_path = public
as $$
  with
  leads_criados_por_dia as (
    select date_trunc('day', created_at) as dia, count(*) as criados
    from public.crm_leads
    where organization_id = p_org
      and created_at >= p_from and created_at < p_to
      and status <> 'existing_customer'
      and (p_pipeline_id is null or pipeline_id = p_pipeline_id)
      and (p_source is null or source = p_source)
    group by 1
  ),
  leads_convertidos_por_dia as (
    select date_trunc('day', closed_at) as dia, count(*) as convertidos
    from public.crm_leads
    where organization_id = p_org
      and status = 'won'
      and closed_at >= p_from and closed_at < p_to
      and (p_pipeline_id is null or pipeline_id = p_pipeline_id)
      and (p_source is null or source = p_source)
    group by 1
  ),
  dias as (
    select generate_series(
      date_trunc('day', p_from),
      date_trunc('day', p_to - interval '1 microsecond'),
      interval '1 day'
    ) as dia
  ),
  base as (
    select id, status, value_cents, created_at, closed_at, source, custom_fields, source_metadata
    from public.crm_leads
    where organization_id = p_org
      and status <> 'existing_customer'
      and (p_pipeline_id is null or pipeline_id = p_pipeline_id)
      and (p_source is null or source = p_source)
      and (
        (created_at >= p_from and created_at < p_to)
        or (status = 'won' and closed_at >= p_from and closed_at < p_to)
      )
  ),
  kpis as (
    select
      count(*) filter (where created_at >= p_from and created_at < p_to) as leads_total,
      count(*) filter (
        where status = 'won' and closed_at >= p_from and closed_at < p_to
      ) as vendas,
      coalesce(sum(value_cents) filter (
        where status = 'won' and closed_at >= p_from and closed_at < p_to
      ), 0) as receita_total_cents,
      round(avg(value_cents) filter (
        where status = 'won' and closed_at >= p_from and closed_at < p_to
      ))::bigint as valor_medio_cents,
      avg(extract(epoch from (closed_at - created_at)) / 86400) filter (
        where status = 'won' and closed_at >= p_from and closed_at < p_to
      ) as tempo_conversao_medio_dias
    from base
  ),
  origem as (
    select
      source,
      count(*) filter (where created_at >= p_from and created_at < p_to) as leads,
      count(*) filter (
        where status = 'won' and closed_at >= p_from and closed_at < p_to
      ) as vendas,
      coalesce(sum(value_cents) filter (
        where status = 'won' and closed_at >= p_from and closed_at < p_to
      ), 0) as receita_cents
    from base
    group by source
  ),
  servico as (
    select
      custom_fields->>'produto_interesse' as servico,
      count(*) filter (where created_at >= p_from and created_at < p_to) as leads,
      count(*) filter (
        where status = 'won' and closed_at >= p_from and closed_at < p_to
      ) as vendas,
      coalesce(sum(value_cents) filter (
        where status = 'won' and closed_at >= p_from and closed_at < p_to
      ), 0) as receita_cents
    from base
    group by 1
  ),
  objecoes as (
    select
      a.payload->>'code' as motivo,
      count(*) as quantidade
    from public.crm_lead_activities a
    join public.crm_leads l on l.id = a.lead_id
    where a.organization_id = p_org
      and a.type = 'objection'
      and a.performed_at >= p_from and a.performed_at < p_to
      and (p_pipeline_id is null or l.pipeline_id = p_pipeline_id)
      and (p_source is null or l.source = p_source)
    group by 1
  ),
  funil_agendamento as (
    select
      count(distinct a.lead_id) filter (where a.type = 'meeting_scheduled') as agendados,
      count(distinct a.lead_id) filter (
        where a.type = 'meeting_outcome' and a.payload->>'outcome' = 'attended'
      ) as compareceram,
      count(distinct a.lead_id) filter (
        where a.type = 'meeting_outcome' and a.payload->>'outcome' = 'no_show'
      ) as nao_compareceram,
      count(distinct a.lead_id) filter (
        where a.type = 'meeting_outcome' and a.payload->>'outcome' = 'attended'
          and l.status = 'won'
      ) as compareceram_e_fecharam
    from public.crm_lead_activities a
    join public.crm_leads l on l.id = a.lead_id
    where a.organization_id = p_org
      and a.type in ('meeting_scheduled', 'meeting_outcome')
      and a.performed_at >= p_from and a.performed_at < p_to
      and (p_pipeline_id is null or l.pipeline_id = p_pipeline_id)
      and (p_source is null or l.source = p_source)
  ),
  anuncio as (
    select
      b.source_metadata->>'ad_id' as ad_id,
      max(b.source_metadata->>'ad_headline') as ad_headline,
      max(m.ad_name) as ad_name,
      max(m.campaign_id) as campaign_id,
      max(m.campaign_name) as campaign_name,
      max(m.adset_id) as adset_id,
      max(m.adset_name) as adset_name,
      count(*) filter (where b.created_at >= p_from and b.created_at < p_to) as leads,
      count(*) filter (
        where b.status = 'won' and b.closed_at >= p_from and b.closed_at < p_to
      ) as vendas,
      coalesce(sum(b.value_cents) filter (
        where b.status = 'won' and b.closed_at >= p_from and b.closed_at < p_to
      ), 0) as receita_cents,
      count(*) filter (
        where exists (
          select 1 from public.crm_lead_activities act
          where act.lead_id = b.id
            and act.type = 'meeting_scheduled'
            and act.performed_at >= p_from and act.performed_at < p_to
        )
      ) as agendamentos
    from base b
    left join public.meta_ads_ad_metadata m
      on m.organization_id = p_org and m.ad_id = b.source_metadata->>'ad_id'
    where b.source_metadata ? 'ad_id'
    group by 1
  ),
  clientes as (
    select
      l.contact_id,
      count(*) as vendas_do_cliente,
      sum(l.value_cents) as ltv_cents
    from public.crm_leads l
    where l.organization_id = p_org
      and l.status = 'won'
      and l.contact_id is not null
      and (p_pipeline_id is null or l.pipeline_id = p_pipeline_id)
      and (p_source is null or l.source = p_source)
    group by l.contact_id
  )
  select jsonb_build_object(
    'kpis', (
      select jsonb_build_object(
        'leads_total', k.leads_total,
        'vendas', k.vendas,
        'receita_total_cents', k.receita_total_cents,
        'valor_medio_cents', k.valor_medio_cents,
        'conversao_pct', case when k.leads_total > 0
          then round((k.vendas::numeric / k.leads_total) * 100, 1)
          else null end,
        'tempo_conversao_medio_dias', round(k.tempo_conversao_medio_dias::numeric, 1),
        'ltv_medio_cents', (select round(avg(c.ltv_cents))::bigint from clientes c),
        'taxa_recompra_pct', (
          select case when count(*) > 0
            then round((count(*) filter (where c.vendas_do_cliente > 1)::numeric / count(*)) * 100, 1)
            else null end
          from clientes c
        )
      )
      from kpis k
    ),
    'leads_por_dia', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'dia', to_char(d.dia, 'YYYY-MM-DD'),
          'criados', coalesce(lc.criados, 0),
          'convertidos', coalesce(lv.convertidos, 0)
        ) order by d.dia
      )
      from dias d
      left join leads_criados_por_dia lc on lc.dia = d.dia
      left join leads_convertidos_por_dia lv on lv.dia = d.dia
    ), '[]'::jsonb),
    'receita_por_origem', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'origem', o.source,
          'leads', o.leads,
          'vendas', o.vendas,
          'receita_cents', o.receita_cents
        ) order by o.receita_cents desc, o.source
      )
      from origem o
    ), '[]'::jsonb),
    'receita_por_servico', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'servico', coalesce(s.servico, 'Não informado'),
          'leads', s.leads,
          'vendas', s.vendas,
          'receita_cents', s.receita_cents
        ) order by s.receita_cents desc, s.servico
      )
      from servico s
    ), '[]'::jsonb),
    'principais_objecoes', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'motivo', coalesce(o2.motivo, 'other'),
          'quantidade', o2.quantidade
        ) order by o2.quantidade desc, o2.motivo
      )
      from objecoes o2
    ), '[]'::jsonb),
    'funil_agendamento', (
      select jsonb_build_object(
        'agendados', f.agendados,
        'compareceram', f.compareceram,
        'nao_compareceram', f.nao_compareceram,
        'compareceram_e_fecharam', f.compareceram_e_fecharam,
        'taxa_comparecimento_pct', case when (f.compareceram + f.nao_compareceram) > 0
          then round((f.compareceram::numeric / (f.compareceram + f.nao_compareceram)) * 100, 1)
          else null end
      )
      from funil_agendamento f
    ),
    'receita_por_anuncio', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'anuncio', coalesce(a.ad_name, a.ad_headline, a.ad_id),
          'ad_id', a.ad_id,
          'campaign_id', a.campaign_id,
          'campaign_name', a.campaign_name,
          'adset_id', a.adset_id,
          'adset_name', a.adset_name,
          'leads', a.leads,
          'vendas', a.vendas,
          'agendamentos', a.agendamentos,
          'receita_cents', a.receita_cents
        ) order by a.receita_cents desc, a.ad_id
      )
      from anuncio a
    ), '[]'::jsonb)
  );
$$;

revoke all on function public.fn_sales_dashboard(uuid, timestamptz, timestamptz, uuid, text) from public;
revoke execute on function public.fn_sales_dashboard(uuid, timestamptz, timestamptz, uuid, text) from anon;
grant execute on function public.fn_sales_dashboard(uuid, timestamptz, timestamptz, uuid, text)
  to authenticated, service_role;

notify pgrst, 'reload schema';

-- ---- fn_sales_dashboard: lista de vendas do período, com nome do lead (migration 0173) ----
-- Ver o cabeçalho da migration 0173: o Dashboard de Vendas só tinha
-- agregado (KPIs, gráficos) — pedido ao vivo por uma LISTA com o nome de
-- cada lead vendido no período, respeitando os mesmos filtros do
-- cabeçalho do relatório. "Valor Orçado" não entra: o schema só guarda um
-- valor por negócio, não um "orçado" histórico distinto do final.
create or replace function public.fn_sales_dashboard(
  p_org uuid,
  p_from timestamptz,
  p_to timestamptz,
  p_pipeline_id uuid default null,
  p_source text default null
) returns jsonb
language sql stable
set search_path = public
as $$
  with
  leads_criados_por_dia as (
    select date_trunc('day', created_at) as dia, count(*) as criados
    from public.crm_leads
    where organization_id = p_org
      and created_at >= p_from and created_at < p_to
      and status <> 'existing_customer'
      and (p_pipeline_id is null or pipeline_id = p_pipeline_id)
      and (p_source is null or source = p_source)
    group by 1
  ),
  leads_convertidos_por_dia as (
    select date_trunc('day', closed_at) as dia, count(*) as convertidos
    from public.crm_leads
    where organization_id = p_org
      and status = 'won'
      and closed_at >= p_from and closed_at < p_to
      and (p_pipeline_id is null or pipeline_id = p_pipeline_id)
      and (p_source is null or source = p_source)
    group by 1
  ),
  dias as (
    select generate_series(
      date_trunc('day', p_from),
      date_trunc('day', p_to - interval '1 microsecond'),
      interval '1 day'
    ) as dia
  ),
  base as (
    select id, title, status, value_cents, created_at, closed_at, source, custom_fields, source_metadata
    from public.crm_leads
    where organization_id = p_org
      and status <> 'existing_customer'
      and (p_pipeline_id is null or pipeline_id = p_pipeline_id)
      and (p_source is null or source = p_source)
      and (
        (created_at >= p_from and created_at < p_to)
        or (status = 'won' and closed_at >= p_from and closed_at < p_to)
      )
  ),
  kpis as (
    select
      count(*) filter (where created_at >= p_from and created_at < p_to) as leads_total,
      count(*) filter (
        where status = 'won' and closed_at >= p_from and closed_at < p_to
      ) as vendas,
      coalesce(sum(value_cents) filter (
        where status = 'won' and closed_at >= p_from and closed_at < p_to
      ), 0) as receita_total_cents,
      round(avg(value_cents) filter (
        where status = 'won' and closed_at >= p_from and closed_at < p_to
      ))::bigint as valor_medio_cents,
      avg(extract(epoch from (closed_at - created_at)) / 86400) filter (
        where status = 'won' and closed_at >= p_from and closed_at < p_to
      ) as tempo_conversao_medio_dias
    from base
  ),
  origem as (
    select
      source,
      count(*) filter (where created_at >= p_from and created_at < p_to) as leads,
      count(*) filter (
        where status = 'won' and closed_at >= p_from and closed_at < p_to
      ) as vendas,
      coalesce(sum(value_cents) filter (
        where status = 'won' and closed_at >= p_from and closed_at < p_to
      ), 0) as receita_cents
    from base
    group by source
  ),
  servico as (
    select
      custom_fields->>'produto_interesse' as servico,
      count(*) filter (where created_at >= p_from and created_at < p_to) as leads,
      count(*) filter (
        where status = 'won' and closed_at >= p_from and closed_at < p_to
      ) as vendas,
      coalesce(sum(value_cents) filter (
        where status = 'won' and closed_at >= p_from and closed_at < p_to
      ), 0) as receita_cents
    from base
    group by 1
  ),
  objecoes as (
    select
      a.payload->>'code' as motivo,
      count(*) as quantidade
    from public.crm_lead_activities a
    join public.crm_leads l on l.id = a.lead_id
    where a.organization_id = p_org
      and a.type = 'objection'
      and a.performed_at >= p_from and a.performed_at < p_to
      and (p_pipeline_id is null or l.pipeline_id = p_pipeline_id)
      and (p_source is null or l.source = p_source)
    group by 1
  ),
  funil_agendamento as (
    select
      count(distinct a.lead_id) filter (where a.type = 'meeting_scheduled') as agendados,
      count(distinct a.lead_id) filter (
        where a.type = 'meeting_outcome' and a.payload->>'outcome' = 'attended'
      ) as compareceram,
      count(distinct a.lead_id) filter (
        where a.type = 'meeting_outcome' and a.payload->>'outcome' = 'no_show'
      ) as nao_compareceram,
      count(distinct a.lead_id) filter (
        where a.type = 'meeting_outcome' and a.payload->>'outcome' = 'attended'
          and l.status = 'won'
      ) as compareceram_e_fecharam
    from public.crm_lead_activities a
    join public.crm_leads l on l.id = a.lead_id
    where a.organization_id = p_org
      and a.type in ('meeting_scheduled', 'meeting_outcome')
      and a.performed_at >= p_from and a.performed_at < p_to
      and (p_pipeline_id is null or l.pipeline_id = p_pipeline_id)
      and (p_source is null or l.source = p_source)
  ),
  anuncio as (
    select
      b.source_metadata->>'ad_id' as ad_id,
      max(b.source_metadata->>'ad_headline') as ad_headline,
      max(m.ad_name) as ad_name,
      max(m.campaign_id) as campaign_id,
      max(m.campaign_name) as campaign_name,
      max(m.adset_id) as adset_id,
      max(m.adset_name) as adset_name,
      count(*) filter (where b.created_at >= p_from and b.created_at < p_to) as leads,
      count(*) filter (
        where b.status = 'won' and b.closed_at >= p_from and b.closed_at < p_to
      ) as vendas,
      coalesce(sum(b.value_cents) filter (
        where b.status = 'won' and b.closed_at >= p_from and b.closed_at < p_to
      ), 0) as receita_cents,
      count(*) filter (
        where exists (
          select 1 from public.crm_lead_activities act
          where act.lead_id = b.id
            and act.type = 'meeting_scheduled'
            and act.performed_at >= p_from and act.performed_at < p_to
        )
      ) as agendamentos
    from base b
    left join public.meta_ads_ad_metadata m
      on m.organization_id = p_org and m.ad_id = b.source_metadata->>'ad_id'
    where b.source_metadata ? 'ad_id'
    group by 1
  ),
  vendas_lista as (
    select
      b.id,
      b.title,
      b.value_cents,
      b.custom_fields->>'produto_interesse' as servico,
      b.created_at,
      b.closed_at
    from base b
    where b.status = 'won' and b.closed_at >= p_from and b.closed_at < p_to
  ),
  clientes as (
    select
      l.contact_id,
      count(*) as vendas_do_cliente,
      sum(l.value_cents) as ltv_cents
    from public.crm_leads l
    where l.organization_id = p_org
      and l.status = 'won'
      and l.contact_id is not null
      and (p_pipeline_id is null or l.pipeline_id = p_pipeline_id)
      and (p_source is null or l.source = p_source)
    group by l.contact_id
  )
  select jsonb_build_object(
    'kpis', (
      select jsonb_build_object(
        'leads_total', k.leads_total,
        'vendas', k.vendas,
        'receita_total_cents', k.receita_total_cents,
        'valor_medio_cents', k.valor_medio_cents,
        'conversao_pct', case when k.leads_total > 0
          then round((k.vendas::numeric / k.leads_total) * 100, 1)
          else null end,
        'tempo_conversao_medio_dias', round(k.tempo_conversao_medio_dias::numeric, 1),
        'ltv_medio_cents', (select round(avg(c.ltv_cents))::bigint from clientes c),
        'taxa_recompra_pct', (
          select case when count(*) > 0
            then round((count(*) filter (where c.vendas_do_cliente > 1)::numeric / count(*)) * 100, 1)
            else null end
          from clientes c
        )
      )
      from kpis k
    ),
    'leads_por_dia', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'dia', to_char(d.dia, 'YYYY-MM-DD'),
          'criados', coalesce(lc.criados, 0),
          'convertidos', coalesce(lv.convertidos, 0)
        ) order by d.dia
      )
      from dias d
      left join leads_criados_por_dia lc on lc.dia = d.dia
      left join leads_convertidos_por_dia lv on lv.dia = d.dia
    ), '[]'::jsonb),
    'receita_por_origem', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'origem', o.source,
          'leads', o.leads,
          'vendas', o.vendas,
          'receita_cents', o.receita_cents
        ) order by o.receita_cents desc, o.source
      )
      from origem o
    ), '[]'::jsonb),
    'receita_por_servico', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'servico', coalesce(s.servico, 'Não informado'),
          'leads', s.leads,
          'vendas', s.vendas,
          'receita_cents', s.receita_cents
        ) order by s.receita_cents desc, s.servico
      )
      from servico s
    ), '[]'::jsonb),
    'principais_objecoes', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'motivo', coalesce(o2.motivo, 'other'),
          'quantidade', o2.quantidade
        ) order by o2.quantidade desc, o2.motivo
      )
      from objecoes o2
    ), '[]'::jsonb),
    'funil_agendamento', (
      select jsonb_build_object(
        'agendados', f.agendados,
        'compareceram', f.compareceram,
        'nao_compareceram', f.nao_compareceram,
        'compareceram_e_fecharam', f.compareceram_e_fecharam,
        'taxa_comparecimento_pct', case when (f.compareceram + f.nao_compareceram) > 0
          then round((f.compareceram::numeric / (f.compareceram + f.nao_compareceram)) * 100, 1)
          else null end
      )
      from funil_agendamento f
    ),
    'receita_por_anuncio', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'anuncio', coalesce(a.ad_name, a.ad_headline, a.ad_id),
          'ad_id', a.ad_id,
          'campaign_id', a.campaign_id,
          'campaign_name', a.campaign_name,
          'adset_id', a.adset_id,
          'adset_name', a.adset_name,
          'leads', a.leads,
          'vendas', a.vendas,
          'agendamentos', a.agendamentos,
          'receita_cents', a.receita_cents
        ) order by a.receita_cents desc, a.ad_id
      )
      from anuncio a
    ), '[]'::jsonb),
    'vendas_lista', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'lead_id', v.id,
          'nome', v.title,
          'servico', coalesce(v.servico, 'Não informado'),
          'valor_cents', v.value_cents,
          'data', to_char(v.created_at, 'YYYY-MM-DD'),
          'data_conversao', to_char(v.closed_at, 'YYYY-MM-DD'),
          'tempo_decisao_dias', round(extract(epoch from (v.closed_at - v.created_at)) / 86400)
        ) order by v.closed_at desc
      )
      from vendas_lista v
    ), '[]'::jsonb)
  );
$$;

revoke all on function public.fn_sales_dashboard(uuid, timestamptz, timestamptz, uuid, text) from public;
revoke execute on function public.fn_sales_dashboard(uuid, timestamptz, timestamptz, uuid, text) from anon;
grant execute on function public.fn_sales_dashboard(uuid, timestamptz, timestamptz, uuid, text)
  to authenticated, service_role;

notify pgrst, 'reload schema';



-- ---- impersonate (S-11.07): bypass faltando em 3 funções + 7 políticas de RLS (migration 0163) ----
--
-- Achado ao vivo: admin de plataforma impersonando um tenant tentou trocar o
-- "Atendente" de um lead e levou "Erro interno". Causa raiz NÃO era RLS (a
-- política de crm_leads já tem `fn_is_platform_admin()`) — era o TRIGGER
-- `fn_emit_event_on_lead_change`, que chama `emit_event(...)`, e essa função
-- tem seu PRÓPRIO gate de autorização, separado da RLS, sem bypass nenhum
-- pra admin de plataforma (ele nunca é membro real de `user_organizations`
-- do tenant — impersonate é aditivo, não cria linha lá). Varredura completa
-- achou o mesmo anti-padrão em mais TRÊS funções `security definer` e em 7
-- conjuntos de política de RLS que nunca tiveram o bypass (a 0150 só
-- *preservava* `fn_is_platform_admin()` onde já existia, não adicionava
-- onde faltava). `fn_member_role_in_org` foi achada TESTANDO o fix de
-- `fn_conversation_assign`: sem ela, o admin de plataforma atribuindo a um
-- agent+ ELEGÍVEL DE VERDADE levava 'assignee_not_eligible_member' — mentira
-- atrás da mentira (só responde o papel do destinatário se o CHAMADOR
-- também for membro). `fn_conversation_assign` mantém o gate do
-- DESTINATÁRIO (`assignee_not_eligible_member`) sem bypass de propósito —
-- é sobre o dado, não sobre quem pede.
create or replace function public.emit_event(
  p_event_type text,
  p_entity_kind text,
  p_entity_id uuid,
  p_payload jsonb default '{}'::jsonb,
  p_metadata jsonb default '{}'::jsonb,
  p_organization_id uuid default null
) returns uuid
  language plpgsql security definer
  set search_path to 'public'
as $$
declare
  v_org_id uuid;
  v_event_id uuid;
begin
  v_org_id := p_organization_id;
  if v_org_id is null then
    select organization_id into v_org_id
      from public.user_organizations
      where user_id = auth.uid() and revoked_at is null
      limit 1;
  end if;
  if v_org_id is null then
    raise exception 'emit_event: organization_id obrigatorio';
  end if;

  if auth.uid() is not null
     and not public.fn_is_platform_admin()
     and not public.fn_role_at_least(v_org_id, 'viewer') then
    raise exception 'caller_not_authorized_for_org'
      using hint = 'emit_event: caller must be an active member of the organization';
  end if;

  insert into public.event_log
    (organization_id, event_type, entity_kind, entity_id, payload, metadata)
  values
    (v_org_id, p_event_type, p_entity_kind, p_entity_id,
     coalesce(p_payload, '{}'::jsonb),
     coalesce(p_metadata, '{}'::jsonb)
       || jsonb_build_object('emitted_at', extract(epoch from now())))
  returning id into v_event_id;

  return v_event_id;
end $$;

create or replace function public.fn_member_role_in_org(p_user uuid, p_org uuid)
returns text
language sql stable security definer
set search_path = public
as $$
  select uo.role
    from public.user_organizations uo
   where uo.user_id = p_user
     and uo.organization_id = p_org
     and uo.revoked_at is null
     and (
       auth.uid() is null
       or public.fn_is_platform_admin()
       or exists (
         select 1 from public.user_organizations me
          where me.user_id = auth.uid()
            and me.organization_id = p_org
            and me.revoked_at is null
       )
     )
   limit 1;
$$;

create or replace function public.retrieve_top_k_chunks(
  p_organization_id uuid,
  p_kb_version_id uuid,
  p_embedding public.vector,
  p_k integer default 5,
  p_threshold real default 0.40
) returns table (
  chunk_id uuid,
  knowledge_source_id uuid,
  content text,
  similarity real,
  metadata jsonb
)
  language plpgsql stable security definer
  set search_path to 'public'
as $$
begin
  if auth.uid() is not null
     and not public.fn_is_platform_admin()
     and not public.fn_role_at_least(p_organization_id, 'viewer') then
    raise exception 'caller_not_authorized_for_org'
      using hint = 'retrieve_top_k_chunks: caller must be an active member of the organization';
  end if;

  return query
  select
    c.id as chunk_id,
    c.knowledge_source_id,
    c.content,
    (1 - (c.embedding <=> p_embedding))::real as similarity,
    c.metadata
  from public.ai_chunks c
  where c.organization_id = p_organization_id
    and c.kb_version_id   = p_kb_version_id
    and (1 - (c.embedding <=> p_embedding)) >= p_threshold
  order by c.embedding <=> p_embedding asc
  limit greatest(p_k, 0);
end $$;

create or replace function public.fn_conversation_assign(
  p_organization_id uuid,
  p_conversation_id uuid,
  p_to_user_id uuid,
  p_reason text,
  p_expected_assignee uuid default null,
  p_enforce_expected boolean default false
) returns setof public.conversations
language plpgsql security definer
set search_path = public
as $$
declare
  v_from uuid;
  v_conv public.conversations%rowtype;
begin
  if auth.uid() is not null
     and not public.fn_is_platform_admin()
     and not public.fn_role_at_least(p_organization_id, 'agent') then
    raise exception 'caller_not_authorized_for_org'
      using hint = 'caller must be an active agent+ member of the organization';
  end if;

  -- Gate do DESTINATÁRIO, sem bypass de propósito: atribuir a alguém que não
  -- é agent+ de verdade continua errado mesmo em impersonate — é sobre o
  -- dado, não sobre quem pede.
  if p_to_user_id is not null then
    if coalesce(public.fn_member_role_in_org(p_to_user_id, p_organization_id), 'none')
         not in ('agent','manager','admin') then
      raise exception 'assignee_not_eligible_member'
        using hint = 'target must be an active agent+ member of the organization';
    end if;
  end if;

  select assigned_to_user_id into v_from
    from public.conversations
   where id = p_conversation_id
     and organization_id = p_organization_id
   for update;

  if not found then
    return;
  end if;

  if p_enforce_expected and v_from is distinct from p_expected_assignee then
    return;
  end if;

  update public.conversations
     set assigned_to_user_id = p_to_user_id,
         assigned_at = case when p_to_user_id is null then null else now() end,
         assignee_kind = case when p_to_user_id is null then null else 'user' end,
         status = case when p_to_user_id is null then 'open' else 'claimed' end,
         status_changed_at = now(),
         unread_count_for_assignee = 0,
         updated_at = now()
   where id = p_conversation_id
   returning * into v_conv;

  insert into public.conversation_assignment_events
    (organization_id, conversation_id, from_user_id, to_user_id, changed_by, reason)
  values
    (p_organization_id, p_conversation_id, v_from, p_to_user_id, auth.uid(), p_reason);

  return next v_conv;
end;
$$;

-- ---- políticas de RLS sem o bypass (nunca tiveram, não é regressão da 0150) ----

drop policy if exists "message_templates_write" on message_templates;
create policy "message_templates_write" on message_templates
  for all using (
    fn_is_platform_admin()
    or (
      organization_id in (select fn_user_org_ids())
      and (
        (owner_user_id = auth.uid() and fn_role_at_least(organization_id, 'agent'))
        or (owner_user_id is null and fn_role_at_least(organization_id, 'manager'))
      )
    )
  )
  with check (
    fn_is_platform_admin()
    or (
      organization_id in (select fn_user_org_ids())
      and (
        (owner_user_id = auth.uid() and fn_role_at_least(organization_id, 'agent'))
        or (owner_user_id is null and fn_role_at_least(organization_id, 'manager'))
      )
    )
  );

drop policy if exists "conversation_notes_write" on conversation_notes;
create policy "conversation_notes_write" on conversation_notes
  for all using (
    fn_is_platform_admin()
    or (organization_id in (select fn_user_org_ids()) and fn_role_at_least(organization_id, 'agent'))
  )
  with check (
    fn_is_platform_admin()
    or (organization_id in (select fn_user_org_ids()) and fn_role_at_least(organization_id, 'agent'))
  );

drop policy if exists tenant_isolation_ai_agent_versions_select on public.ai_agent_versions;
create policy tenant_isolation_ai_agent_versions_select on public.ai_agent_versions
  for select using (
    organization_id in (select public.fn_user_org_ids()) or public.fn_is_platform_admin()
  );

drop policy if exists tenant_isolation_ai_agent_versions_write on public.ai_agent_versions;
create policy tenant_isolation_ai_agent_versions_write on public.ai_agent_versions
  for all using (
    public.fn_is_platform_admin()
    or (organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'admin'))
  ) with check (
    public.fn_is_platform_admin()
    or (organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'admin'))
  );

drop policy if exists tenant_isolation_ai_routers_select on public.ai_routers;
create policy tenant_isolation_ai_routers_select on public.ai_routers
  for select using (
    organization_id in (select public.fn_user_org_ids()) or public.fn_is_platform_admin()
  );

drop policy if exists tenant_isolation_ai_routers_write on public.ai_routers;
create policy tenant_isolation_ai_routers_write on public.ai_routers
  for all using (
    public.fn_is_platform_admin()
    or (organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'admin'))
  ) with check (
    public.fn_is_platform_admin()
    or (organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'admin'))
  );

drop policy if exists tenant_isolation_ai_router_members_select on public.ai_router_members;
create policy tenant_isolation_ai_router_members_select on public.ai_router_members
  for select using (
    organization_id in (select public.fn_user_org_ids()) or public.fn_is_platform_admin()
  );

drop policy if exists tenant_isolation_ai_router_members_write on public.ai_router_members;
create policy tenant_isolation_ai_router_members_write on public.ai_router_members
  for all using (
    public.fn_is_platform_admin()
    or (organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'admin'))
  ) with check (
    public.fn_is_platform_admin()
    or (organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'admin'))
  );

drop policy if exists tenant_isolation_ai_purpose_bindings_select on public.ai_purpose_bindings;
create policy tenant_isolation_ai_purpose_bindings_select on public.ai_purpose_bindings
  for select using (
    organization_id in (select public.fn_user_org_ids()) or public.fn_is_platform_admin()
  );

drop policy if exists tenant_isolation_ai_purpose_bindings_write on public.ai_purpose_bindings;
create policy tenant_isolation_ai_purpose_bindings_write on public.ai_purpose_bindings
  for all using (
    public.fn_is_platform_admin()
    or (organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'admin'))
  ) with check (
    public.fn_is_platform_admin()
    or (organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'admin'))
  );

drop policy if exists tenant_isolation_ai_provider_credentials_write on public.ai_provider_credentials;
create policy tenant_isolation_ai_provider_credentials_write on public.ai_provider_credentials
  for all using (
    public.fn_is_platform_admin()
    or (organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'admin'))
  ) with check (
    public.fn_is_platform_admin()
    or (organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'admin'))
  );

notify pgrst, 'reload schema';



-- ---- "cliente já existente" — lifecycle stage no contato (migration 0164) ----
--
-- Problema real: toda mensagem nova no WhatsApp cria um lead, mesmo quando o
-- contato já é cliente (de antes do CRM, ou por já ter comprado antes DENTRO
-- do CRM) — infla "quantos leads foram gerados no mês" com quem já era base,
-- não aquisição nova. Padrão Lifecycle Stage (HubSpot/Close.com): a marca de
-- "é cliente" vive no CONTATO, não no card.
--
-- `contacts.became_customer_at` (timestamptz, nulo até a 1ª venda/
-- reconhecimento) — UM campo, não booleano + data separada: o valor já
-- responde "é cliente?" (`is not null`) e "desde quando?" (LTV e coorte de
-- recompra precisam disso). Preenchido automático quando um lead fecha
-- `won` pela primeira vez (Fase 2), ou manual quando a comercial reconhece
-- alguém que já é cliente de antes do CRM (Fase 3, "Marcar como cliente
-- existente" no menu do card).
--
-- `crm_leads.status` ganha `existing_customer` — MESMO slot conceitual que
-- `won`/`lost` (desfecho TERMINAL do card, só que o motivo é "já era
-- cliente", não venda nem perda) — por isso entra nas MESMAS duas
-- constraints que já modelam esse conceito, não numa coluna nova. Esta é a
-- PRIMEIRA vez que este vocabulário cresce; a próxima adição edita ESTE
-- bloco (regra "constraint reconstruída", issue #159), não cria um segundo.
alter table public.contacts
  add column if not exists became_customer_at timestamptz;

alter table public.crm_leads
  drop constraint if exists crm_leads_status_enum;
alter table public.crm_leads
  add constraint crm_leads_status_enum
  check (status = any (array['open', 'won', 'lost', 'existing_customer']));

alter table public.crm_leads
  drop constraint if exists crm_leads_closed_at_consistency;
alter table public.crm_leads
  add constraint crm_leads_closed_at_consistency
  check (
    (status = 'open' and closed_at is null)
    or (status = any (array['won', 'lost', 'existing_customer']) and closed_at is not null)
  );



-- ---- automações de template: lembrete de agendamento (migration 0169) ----
-- POSICIONADO ANTES DA VARREDURA DE ANON (migration 0116, logo abaixo) DE
-- PROPÓSITO: este apêndice cria `fn_due_appointment_reminders`, função
-- nova — e função criada DEPOIS da varredura nasceria exposta a `anon`
-- sem nada pra tirar esse acesso depois (regra vigiada por
-- `tests/unit/varredura-anon-e-o-ultimo-bloco.test.ts`). 0167/0168, que só
-- criam tabela e fazem UPDATE (nenhuma função), continuam depois da
-- varredura sem problema — só quem cria função precisa vir antes.
--
-- Ver o cabeçalho da migration 0169 pra contexto completo. Duas tabelas:
-- `whatsapp_template_automations` (a config — canal, template, gatilho) e
-- `whatsapp_template_automation_sends` (dedup por OCORRÊNCIA, não por
-- data — reagendar emite uma linha nova em `crm_lead_activities`, então
-- `activity_id` novo = ocorrência nova, sem comparar timestamp).
create table if not exists public.whatsapp_template_automations (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  name text not null,
  trigger_kind text not null,
  channel_session_id uuid not null references public.channel_sessions(id),
  template_name text not null,
  template_language text not null,
  variable_mapping jsonb not null default '{}'::jsonb,
  status text not null default 'draft',
  created_by uuid references auth.users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint whatsapp_template_automations_status_check
    check (status in ('draft', 'active', 'paused'))
);

create or replace trigger trg_whatsapp_template_automations_updated_at
  before update on public.whatsapp_template_automations
  for each row execute function public.fn_set_updated_at();

create index if not exists whatsapp_template_automations_org_status_idx
  on public.whatsapp_template_automations (organization_id, status);

alter table public.whatsapp_template_automations enable row level security;

drop policy if exists whatsapp_template_automations_select on public.whatsapp_template_automations;
drop policy if exists whatsapp_template_automations_write on public.whatsapp_template_automations;

create policy whatsapp_template_automations_select
  on public.whatsapp_template_automations for select
  using (
    organization_id in (select public.fn_user_org_ids())
    or public.fn_is_platform_admin()
  );

create policy whatsapp_template_automations_write
  on public.whatsapp_template_automations
  using (
    public.fn_is_platform_admin()
    or (
      organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'manager')
    )
  )
  with check (
    public.fn_is_platform_admin()
    or (
      organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'manager')
    )
  );

revoke all on public.whatsapp_template_automations from anon;

create table if not exists public.whatsapp_template_automation_sends (
  id uuid primary key default gen_random_uuid(),
  automation_id uuid not null references public.whatsapp_template_automations(id) on delete cascade,
  organization_id uuid not null references public.organizations(id) on delete cascade,
  lead_id uuid references public.crm_leads(id),
  contact_id uuid not null references public.contacts(id),
  occurrence_key text not null,
  external_id text,
  status text not null default 'sent',
  error_message text,
  sent_at timestamptz not null default now(),
  constraint whatsapp_template_automation_sends_status_check
    check (status in ('sent', 'failed'))
);

create unique index if not exists whatsapp_template_automation_sends_occurrence_uidx
  on public.whatsapp_template_automation_sends (automation_id, occurrence_key);

alter table public.whatsapp_template_automation_sends enable row level security;

drop policy if exists whatsapp_template_automation_sends_select on public.whatsapp_template_automation_sends;
drop policy if exists whatsapp_template_automation_sends_write on public.whatsapp_template_automation_sends;

create policy whatsapp_template_automation_sends_select
  on public.whatsapp_template_automation_sends for select
  using (
    organization_id in (select public.fn_user_org_ids())
    or public.fn_is_platform_admin()
  );

create policy whatsapp_template_automation_sends_write
  on public.whatsapp_template_automation_sends
  using (
    public.fn_is_platform_admin()
    or (
      organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'manager')
    )
  )
  with check (
    public.fn_is_platform_admin()
    or (
      organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'manager')
    )
  );

revoke all on public.whatsapp_template_automation_sends from anon;

-- Um índice funcional pra "data do agendamento" foi tentado aqui e
-- recusado pelo Postgres: `(payload->>'scheduled_at')::date` não é
-- IMMUTABLE quando o texto carrega hora e fuso. A travessia principal já
-- é coberta por `idx_crm_lead_activities_org_meeting` (partial index da
-- Fase 3, mesmo par de tipos); o filtro de data roda depois da
-- deduplicação por lead, sobre conjunto já pequeno. Ver o comentário
-- completo na migration 0169.
create or replace function public.fn_due_appointment_reminders(
  p_organization_id uuid,
  p_automation_id uuid,
  p_now timestamptz default now()
)
returns table (
  lead_id uuid,
  contact_id uuid,
  activity_id uuid,
  scheduled_at timestamptz,
  display_name text
)
language sql
stable
security definer
set search_path to 'public'
as $$
  with ultima_por_lead as (
    select distinct on (a.lead_id)
      a.lead_id,
      a.contact_id,
      a.id as activity_id,
      a.type,
      (a.payload->>'scheduled_at')::timestamptz as scheduled_at
    from public.crm_lead_activities a
    where a.organization_id = p_organization_id
      and a.type in ('meeting_scheduled', 'meeting_outcome')
    order by a.lead_id, a.performed_at desc
  )
  select
    u.lead_id,
    u.contact_id,
    u.activity_id,
    u.scheduled_at,
    coalesce(c.display_name, c.name, c.phone_number, 'Sem nome') as display_name
  from ultima_por_lead u
  join public.contacts c on c.id = u.contact_id
  where u.type = 'meeting_scheduled'
    and (u.scheduled_at at time zone 'America/Sao_Paulo')::date
      = (p_now at time zone 'America/Sao_Paulo')::date
    and not exists (
      select 1 from public.whatsapp_template_automation_sends s
      where s.automation_id = p_automation_id
        and s.occurrence_key = u.activity_id::text
    );
$$;

revoke all on function public.fn_due_appointment_reminders(uuid, uuid, timestamptz) from public;
revoke execute on function public.fn_due_appointment_reminders(uuid, uuid, timestamptz) from anon;
grant execute on function public.fn_due_appointment_reminders(uuid, uuid, timestamptz) to service_role;

notify pgrst, 'reload schema';

-- ---- fn_ia_organizacoes_silenciosas (migration 0175) ----
-- Ver o cabeçalho da migration 0175: resolve "quem precisa de alerta agora"
-- pro watcher de IA silenciosa — agente publicado/ativo sem credencial na
-- versão publicada, ou com tráfego real recente e nenhuma atividade
-- correspondente (ai_agent_runs/ai_invocations) na mesma janela.
--
-- Entra ANTES da VARREDURA anon (migration 0116, logo abaixo) de propósito:
-- é `security definer`, e um bloco colado depois dela nasceria exposto pra
-- `anon` em quem ATUALIZA, sem mais nada no arquivo pra corrigir isso.
create or replace function public.fn_ia_organizacoes_silenciosas(p_janela_minutos int default 60)
returns table(organization_id uuid, motivo text, agent_id uuid)
language sql
stable
security definer
set search_path = public
as $$
  with agentes_publicados as (
    select a.id as agent_id, a.organization_id, av.credential_id
    from public.ai_agents a
    join public.ai_agent_versions av on av.id = a.published_version_id
    where a.is_active = true
      and a.published_version_id is not null
      and a.archived_at is null
  ),
  sem_credencial as (
    select organization_id, 'sem_credencial'::text as motivo, agent_id
    from agentes_publicados
    where credential_id is null
  ),
  trafego_recente as (
    select distinct organization_id
    from public.messages
    where direction = 'inbound'
      and created_at >= now() - (p_janela_minutos || ' minutes')::interval
      and created_at <= now() - interval '5 minutes'
  ),
  atividade_recente as (
    select organization_id from public.ai_agent_runs
      where created_at >= now() - (p_janela_minutos || ' minutes')::interval
        and is_dry_run = false
    union
    select organization_id from public.ai_invocations
      where created_at >= now() - (p_janela_minutos || ' minutes')::interval
  ),
  sem_atividade as (
    select ap.organization_id, 'sem_atividade'::text as motivo, ap.agent_id
    from agentes_publicados ap
    join trafego_recente t on t.organization_id = ap.organization_id
    where ap.credential_id is not null
      and ap.organization_id not in (select organization_id from atividade_recente)
  )
  select * from sem_credencial
  union all
  select * from sem_atividade;
$$;

revoke execute on function public.fn_ia_organizacoes_silenciosas(int) from public, anon;
grant execute on function public.fn_ia_organizacoes_silenciosas(int) to service_role;

notify pgrst, 'reload schema';

-- ---- fn_conversas_para_devolver_ao_agente (migration 0176) ----
-- Ver o cabeçalho da migration 0176: resolve "quem está devida" pro watcher
-- de devolução automática — conversa com humano, prazo ligado na org
-- (settings.routing.human_handoff_timeout_minutes), último sinal da equipe
-- vencido, e só onde existe agente publicado pro canal daquela conversa.
-- Mesma razão de entrar ANTES da VARREDURA anon logo abaixo.
create or replace function public.fn_conversas_para_devolver_ao_agente()
returns table(conversation_id uuid, organization_id uuid)
language sql
stable
security definer
set search_path = public
as $$
  with orgs_com_prazo as (
    select o.id as organization_id,
           ((o.settings #>> '{routing,human_handoff_timeout_minutes}')::int) as prazo_minutos
    from public.organizations o
    where (o.settings #>> '{routing,human_handoff_timeout_minutes}') is not null
      and ((o.settings #>> '{routing,human_handoff_timeout_minutes}')::int) > 0
  ),
  candidatas as (
    select c.id as conversation_id, c.organization_id, c.channel_session_id,
           c.assigned_at, p.prazo_minutos
    from public.conversations c
    join orgs_com_prazo p on p.organization_id = c.organization_id
    where c.assignee_kind = 'user'
      and c.status not in ('closed', 'archived')
      and c.assigned_at is not null
  ),
  ultimo_sinal as (
    select cd.conversation_id, cd.organization_id, cd.channel_session_id, cd.prazo_minutos,
           greatest(
             cd.assigned_at,
             coalesce(
               (select max(m.created_at) from public.messages m
                 where m.organization_id = cd.organization_id
                   and m.conversation_id = cd.conversation_id
                   and m.direction = 'outbound'
                   and m.sent_via in ('user', 'external_device')),
               cd.assigned_at
             )
           ) as sinal_em
    from candidatas cd
  )
  select us.conversation_id, us.organization_id
  from ultimo_sinal us
  where us.sinal_em <= now() - (us.prazo_minutos || ' minutes')::interval
    and exists (
      select 1
      from public.ai_agents a
      join public.ai_agent_versions v on v.id = a.published_version_id
      where a.organization_id = us.organization_id
        and a.is_active = true
        and a.archived_at is null
        and v.channel_session_id = us.channel_session_id
    );
$$;

revoke execute on function public.fn_conversas_para_devolver_ao_agente() from public, anon;
grant execute on function public.fn_conversas_para_devolver_ao_agente() to service_role;

notify pgrst, 'reload schema';

-- ---- fn_conversas_ia_ativa (migration 0177) ----
-- Ver o cabeçalho da migration 0177: a aba "IA" do Inbox filtrava por um
-- status legado que nada escreve mais, e `assignee_kind='ai'` sozinho
-- também não basta — o motor que de fato atende hoje
-- (lib/agent-engine/agent/inbound-turn.ts) nunca toca essa coluna. Resolve
-- pela ÚLTIMA mensagem outbound de cada conversa (sent_via='ai'), não por
-- um campo de estado que só um dos dois motores mantém.
create or replace function public.fn_conversas_ia_ativa(p_organization_id uuid)
returns table(conversation_id uuid)
language sql
stable
security definer
set search_path = public
as $$
  select c.id
  from public.conversations c
  where c.organization_id = p_organization_id
    and p_organization_id in (select public.fn_user_org_ids())
    and c.status not in ('closed', 'archived')
    and coalesce(c.assignee_kind, '') <> 'user'
    and (
      select m.sent_via
      from public.messages m
      where m.conversation_id = c.id
        and m.direction = 'outbound'
      order by m.sent_at desc
      limit 1
    ) = 'ai';
$$;

revoke execute on function public.fn_conversas_ia_ativa(uuid) from public, anon;
grant execute on function public.fn_conversas_ia_ativa(uuid) to authenticated, service_role;

notify pgrst, 'reload schema';

-- ---- IA visível no Modo Impersonate (migration 0178) ----
-- Ver o cabeçalho da migration 0178: quem opera via impersonate é PLATFORM
-- ADMIN, não membro de verdade em `user_organizations` — `fn_conversas_ia_ativa`
-- (0177) e a RLS de `llm_calls` (preexistente) checavam só `fn_user_org_ids()`,
-- sem o fallback `fn_is_platform_admin()` que o resto do produto já usa
-- (ver `fn_can_view_conversation`).
create or replace function public.fn_conversas_ia_ativa(p_organization_id uuid)
returns table(conversation_id uuid)
language sql
stable
security definer
set search_path = public
as $$
  select c.id
  from public.conversations c
  where c.organization_id = p_organization_id
    and (public.fn_is_platform_admin() or p_organization_id in (select public.fn_user_org_ids()))
    and c.status not in ('closed', 'archived')
    and coalesce(c.assignee_kind, '') <> 'user'
    and (
      select m.sent_via
      from public.messages m
      where m.conversation_id = c.id
        and m.direction = 'outbound'
      order by m.sent_at desc
      limit 1
    ) = 'ai';
$$;

drop policy if exists "tenant_isolation_llm_calls_all" on "public"."llm_calls";

create policy "tenant_isolation_llm_calls_all" on "public"."llm_calls"
  for all
  using (
    public.fn_is_platform_admin()
    or (organization_id in (select public.fn_user_org_ids()))
  )
  with check (
    public.fn_is_platform_admin()
    or (organization_id in (select public.fn_user_org_ids()))
  );

notify pgrst, 'reload schema';

-- ---- crm_tasks (migration 0179) ----
-- Ver o cabeçalho da migration 0179: lembrete de trabalho INTERNO, distinto de
-- compromisso agendado com o cliente. Entra ANTES da VARREDURA anon de
-- propósito, pela mesma razão dos blocos acima.
create table if not exists public.crm_tasks (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  title text not null,
  description text,
  due_date timestamptz,
  priority text not null default 'medium',
  status text not null default 'pending',
  lead_id uuid references public.crm_leads(id) on delete set null,
  contact_id uuid references public.contacts(id) on delete set null,
  assigned_to uuid references auth.users(id) on delete set null,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint crm_tasks_titulo_nao_vazio check (length(btrim(title)) > 0),
  constraint crm_tasks_priority_check check (priority in ('low','medium','high','urgent')),
  constraint crm_tasks_status_check check (status in ('pending','in_progress','done','cancelled'))
);

create index if not exists crm_tasks_org_due_idx on public.crm_tasks (organization_id, due_date);
create index if not exists crm_tasks_org_status_idx on public.crm_tasks (organization_id, status);
create index if not exists crm_tasks_lead_idx on public.crm_tasks (lead_id) where lead_id is not null;

alter table public.crm_tasks enable row level security;

drop policy if exists crm_tasks_select on public.crm_tasks;
create policy crm_tasks_select on public.crm_tasks
  for select using (
    (organization_id in (select public.fn_user_org_ids())) or public.fn_is_platform_admin()
  );

drop policy if exists crm_tasks_write on public.crm_tasks;
create policy crm_tasks_write on public.crm_tasks
  using (
    public.fn_is_platform_admin()
    or ((organization_id in (select public.fn_user_org_ids()))
        and public.fn_role_at_least(organization_id, 'agent'))
  )
  with check (
    public.fn_is_platform_admin()
    or ((organization_id in (select public.fn_user_org_ids()))
        and public.fn_role_at_least(organization_id, 'agent'))
  );

revoke all on public.crm_tasks from anon;
grant select, insert, update, delete on public.crm_tasks to authenticated;
grant all on public.crm_tasks to service_role;

drop trigger if exists trg_crm_tasks_updated_at on public.crm_tasks;
create trigger trg_crm_tasks_updated_at
  before update on public.crm_tasks
  for each row execute function public.fn_set_updated_at();

create or replace function public.fn_redigir_tarefas_do_contato_anonimizado()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  update public.crm_tasks
     set title       = 'Tarefa anonimizada',
         description = null
   where organization_id = new.organization_id
     and contact_id = new.id;
  return new;
end;
$$;

revoke execute on function public.fn_redigir_tarefas_do_contato_anonimizado() from public, anon, authenticated;
grant  execute on function public.fn_redigir_tarefas_do_contato_anonimizado() to service_role;

drop trigger if exists trg_redigir_tarefas_ao_anonimizar on public.contacts;
create trigger trg_redigir_tarefas_ao_anonimizar
  after update of is_anonymized on public.contacts
  for each row
  when (new.is_anonymized is true and old.is_anonymized is distinct from true)
  execute function public.fn_redigir_tarefas_do_contato_anonimizado();

notify pgrst, 'reload schema';

-- ---- crm_stages.meta_capi_event_name (migration 0180) ----
-- Qual evento padrão do Meta CAPI disparar quando um lead ENTRA nesta etapa
-- (lead.stage_changed → to_stage_id). Vocabulário FECHADO de propósito — ao
-- contrário de crm_lead_activities.type, são nomes de evento padrão do Meta
-- (lista pequena e estável); um erro de digitação aqui vira evento que o
-- Meta rejeita silenciosamente lá na ponta. `null` = etapa não dispara nada
-- (a maioria). Entra ANTES da VARREDURA anon de propósito, mesma razão do
-- crm_tasks logo acima.
alter table public.crm_stages
  add column if not exists meta_capi_event_name text;

alter table public.crm_stages
  drop constraint if exists crm_stages_meta_capi_event_name_check;

alter table public.crm_stages
  add constraint crm_stages_meta_capi_event_name_check check (
    meta_capi_event_name is null or meta_capi_event_name in (
      'Schedule', 'Lead', 'CompleteRegistration', 'InitiateCheckout', 'Contact'
    )
  );

notify pgrst, 'reload schema';

-- ---- agenda núcleo (migration 0182) ----
-- Espelho idempotente da migration 0182. Racional completo no arquivo da
-- migration; aqui fica só o que o install.sh/update.sh precisa executar.
-- Fase 1, sem Google Calendar — ver o cabeçalho da 0182 pro que ficou de
-- fora de propósito (cliente pela agenda, toggle de colegas, locais, crons
-- de confirmação/no-show).

create table if not exists public.calendar_event_types (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  name text not null,
  slug text not null,
  duration_minutes integer not null default 30 check (duration_minutes > 0),
  buffer_before_minutes integer not null default 0 check (buffer_before_minutes >= 0),
  buffer_after_minutes integer not null default 0 check (buffer_after_minutes >= 0),
  minimum_notice_minutes integer not null default 60 check (minimum_notice_minutes >= 0),
  booking_window_days integer not null default 30 check (booking_window_days > 0),
  slot_interval_minutes integer check (slot_interval_minutes is null or slot_interval_minutes > 0),
  location_kind text not null default 'in_person'
    check (location_kind in ('in_person', 'phone', 'video', 'other')),
  location_detail text,
  default_owner_user_id uuid references auth.users(id) on delete set null,
  is_active boolean not null default true,
  position numeric not null default 1000,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, slug)
);

create index if not exists calendar_event_types_org_ativos_idx
  on public.calendar_event_types (organization_id)
  where is_active;

alter table public.calendar_event_types enable row level security;

drop policy if exists calendar_event_types_select on public.calendar_event_types;
create policy calendar_event_types_select on public.calendar_event_types
  for select using (
    public.fn_is_platform_admin()
    or organization_id in (select public.fn_user_org_ids())
  );

drop policy if exists calendar_event_types_write on public.calendar_event_types;
create policy calendar_event_types_write on public.calendar_event_types
  using (
    public.fn_is_platform_admin()
    or (organization_id in (select public.fn_user_org_ids())
        and public.fn_role_at_least(organization_id, 'manager'))
  )
  with check (
    public.fn_is_platform_admin()
    or (organization_id in (select public.fn_user_org_ids())
        and public.fn_role_at_least(organization_id, 'manager'))
  );

revoke all on public.calendar_event_types from anon;
grant select, insert, update, delete on public.calendar_event_types to authenticated;
grant all on public.calendar_event_types to service_role;

drop trigger if exists trg_calendar_event_types_updated_at on public.calendar_event_types;
create trigger trg_calendar_event_types_updated_at
  before update on public.calendar_event_types
  for each row execute function public.fn_set_updated_at();

create table if not exists public.calendar_appointments (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  event_type_id uuid references public.calendar_event_types(id) on delete set null,
  title text not null,
  description text,
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  time_zone text not null default 'America/Sao_Paulo',
  status text not null default 'confirmed'
    check (status in ('pending', 'confirmed', 'cancelled', 'completed', 'no_show')),
  owner_user_id uuid references auth.users(id) on delete set null,
  contact_id uuid not null references public.contacts(id) on delete restrict,
  conversation_id uuid references public.conversations(id) on delete set null,
  location_kind text not null default 'in_person'
    check (location_kind in ('in_person', 'phone', 'video', 'other')),
  location_detail text,
  notes text,
  cancelled_at timestamptz,
  cancellation_reason text,
  rescheduled_from_id uuid references public.calendar_appointments(id) on delete set null,
  created_by_kind text not null default 'user' check (created_by_kind in ('user', 'ai_agent')),
  created_by_user_id uuid references auth.users(id) on delete set null,
  created_by_agent_id uuid,
  source text not null default 'manual',
  revision integer not null default 1,
  reminder_sent_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint calendar_appointments_periodo_valido check (ends_at > starts_at),
  constraint calendar_appointments_cancelamento_consistente check (
    (status = 'cancelled' and cancelled_at is not null and cancellation_reason is not null)
    or (status <> 'cancelled' and cancelled_at is null)
  )
);

create index if not exists calendar_appointments_org_periodo_idx
  on public.calendar_appointments (organization_id, starts_at);

create index if not exists calendar_appointments_contato_idx
  on public.calendar_appointments (contact_id);

create index if not exists calendar_appointments_org_vivos_idx
  on public.calendar_appointments (organization_id, owner_user_id, starts_at)
  where status not in ('cancelled', 'no_show');

alter table public.calendar_appointments enable row level security;

drop policy if exists calendar_appointments_select on public.calendar_appointments;
create policy calendar_appointments_select on public.calendar_appointments
  for select using (
    public.fn_is_platform_admin()
    or organization_id in (select public.fn_user_org_ids())
  );

drop policy if exists calendar_appointments_write on public.calendar_appointments;
create policy calendar_appointments_write on public.calendar_appointments
  using (
    public.fn_is_platform_admin()
    or auth.uid() is null
    or (organization_id in (select public.fn_user_org_ids())
        and public.fn_role_at_least(organization_id, 'agent')
        and (owner_user_id = auth.uid()
             or public.fn_role_at_least(organization_id, 'manager')))
  )
  with check (
    public.fn_is_platform_admin()
    or auth.uid() is null
    or (organization_id in (select public.fn_user_org_ids())
        and public.fn_role_at_least(organization_id, 'agent')
        and (owner_user_id = auth.uid()
             or public.fn_role_at_least(organization_id, 'manager')))
  );

revoke all on public.calendar_appointments from anon;
grant select, insert, update, delete on public.calendar_appointments to authenticated;
grant all on public.calendar_appointments to service_role;

drop trigger if exists trg_calendar_appointments_updated_at on public.calendar_appointments;
create trigger trg_calendar_appointments_updated_at
  before update on public.calendar_appointments
  for each row execute function public.fn_set_updated_at();

do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'calendar_appointments'
  ) then
    alter publication supabase_realtime add table public.calendar_appointments;
  end if;
end $$;

create table if not exists public.calendar_availability_exceptions (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  date date not null,
  kind text not null check (kind in ('unavailable', 'available')),
  start_time time,
  end_time time,
  reason text,
  created_at timestamptz not null default now(),
  constraint calendar_exceptions_horario_consistente check (
    (start_time is null and end_time is null)
    or (start_time is not null and end_time is not null and end_time > start_time)
  )
);

create index if not exists calendar_exceptions_org_dia_idx
  on public.calendar_availability_exceptions (organization_id, user_id, date);

alter table public.calendar_availability_exceptions enable row level security;

drop policy if exists calendar_availability_exceptions_select on public.calendar_availability_exceptions;
create policy calendar_availability_exceptions_select on public.calendar_availability_exceptions
  for select using (
    public.fn_is_platform_admin()
    or organization_id in (select public.fn_user_org_ids())
  );

drop policy if exists calendar_availability_exceptions_write on public.calendar_availability_exceptions;
create policy calendar_availability_exceptions_write on public.calendar_availability_exceptions
  using (
    public.fn_is_platform_admin()
    or (organization_id in (select public.fn_user_org_ids())
        and (user_id = auth.uid()
             or public.fn_role_at_least(organization_id, 'manager')))
  )
  with check (
    public.fn_is_platform_admin()
    or (organization_id in (select public.fn_user_org_ids())
        and (user_id = auth.uid()
             or public.fn_role_at_least(organization_id, 'manager')))
  );

revoke all on public.calendar_availability_exceptions from anon;
grant select, insert, update, delete on public.calendar_availability_exceptions to authenticated;
grant all on public.calendar_availability_exceptions to service_role;

alter table public.user_organizations
  add column if not exists calendar_color text;

comment on column public.user_organizations.calendar_color is
  'Cor da pessoa na grade da Agenda (paleta fixa de 8, ver components/agenda/paleta.ts). Nula = derivada por hash do user_id no cliente, nunca da posição na lista — pra não mudar quando alguém entra/sai da equipe.';

create or replace function public.fn_limpar_vinculos_do_agendamento()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  delete from public.crm_lead_links
   where target_kind = 'appointment'
     and target_id = old.id;
  return old;
end;
$$;

revoke execute on function public.fn_limpar_vinculos_do_agendamento() from public, anon, authenticated;
grant  execute on function public.fn_limpar_vinculos_do_agendamento() to service_role;

drop trigger if exists trg_limpar_vinculos_do_agendamento on public.calendar_appointments;
create trigger trg_limpar_vinculos_do_agendamento
  after delete on public.calendar_appointments
  for each row execute function public.fn_limpar_vinculos_do_agendamento();

create or replace function public.fn_redigir_agenda_do_contato_anonimizado()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  update public.calendar_appointments
     set title       = 'Compromisso anonimizado',
         description = null,
         notes       = null,
         location_detail = null
   where organization_id = new.organization_id
     and contact_id = new.id;
  return new;
end;
$$;

revoke execute on function public.fn_redigir_agenda_do_contato_anonimizado() from public, anon, authenticated;
grant  execute on function public.fn_redigir_agenda_do_contato_anonimizado() to service_role;

drop trigger if exists trg_redigir_agenda_ao_anonimizar on public.contacts;
create trigger trg_redigir_agenda_ao_anonimizar
  after update of is_anonymized on public.contacts
  for each row
  when (new.is_anonymized is true and old.is_anonymized is distinct from true)
  execute function public.fn_redigir_agenda_do_contato_anonimizado();

comment on table public.calendar_event_types is
  'O "molde" de um tipo de compromisso (duração, buffers, janela de agendamento). Núcleo da Agenda (Fase 1, sem Google Calendar).';
comment on table public.calendar_appointments is
  'Compromisso marcado com um contato. Vínculo com negócio em aberto é polimórfico via crm_lead_links (target_kind=''appointment''), nunca lead_id direto — um compromisso pode existir sem negócio aberto.';
comment on column public.calendar_appointments.revision is
  'Concorrência otimista resolvida em TypeScript (update ... where revision = $1), não stored procedure — mesmo padrão de trava otimista já usado em lib/leads/stage-operations.ts.';
comment on table public.calendar_availability_exceptions is
  'Exceção pontual (feriado, plantão extra) por cima de attendant_availability.schedule — não duplica a jornada semanal, só sobrepõe um dia.';

notify pgrst, 'reload schema';

-- ---- eventos "fato" nascem `done`, não `pending` (migration 0183) ----
--
-- Achado investigando lentidão relatada pela RevitaFio Mossoró: `event_log`
-- tinha 25.155 linhas `pending`, a mais antiga de 48 dias — quase tudo
-- (20.071 linhas) era `message.sent`/`whatsapp.chat_id_not_recognized`, que
-- por doutrina (issue #129, `workers/media-derive-worker.handler.ts`) são
-- "fato" sem consumidor por design (realtime/auditoria, nunca trabalho
-- assíncrono). `emit_event()` sempre inseria com o default `pending`, e o
-- drain só reclama `event_type`s com handler registrado — essas linhas
-- ficavam `pending` PARA SEMPRE, inflando o índice parcial que o drain
-- escaneia globalmente e causando `statement timeout` nele, atrasando o
-- processamento real de TODAS as organizações. Fix no chokepoint único de
-- emissão (cobre TS direto e o trigger `fn_emit_message_event`, que delega
-- via `fn_log_event`): esses 2 tipos nascem `done` — `event_log_status_check`
-- já aceita, sem mudança de schema. Idempotente (create or replace +
-- UPDATE filtrado por `status='pending'`, seguro reaplicar).
create or replace function public.emit_event(
  p_event_type text,
  p_entity_kind text,
  p_entity_id uuid,
  p_payload jsonb default '{}'::jsonb,
  p_metadata jsonb default '{}'::jsonb,
  p_organization_id uuid default null
) returns uuid
  language plpgsql security definer
  set search_path to 'public'
as $$
declare
  v_org_id uuid;
  v_event_id uuid;
  v_status text;
begin
  v_org_id := p_organization_id;
  if v_org_id is null then
    select organization_id into v_org_id
      from public.user_organizations
      where user_id = auth.uid() and revoked_at is null
      limit 1;
  end if;
  if v_org_id is null then
    raise exception 'emit_event: organization_id obrigatorio';
  end if;

  if auth.uid() is not null
     and not public.fn_is_platform_admin()
     and not public.fn_role_at_least(v_org_id, 'viewer') then
    raise exception 'caller_not_authorized_for_org'
      using hint = 'emit_event: caller must be an active member of the organization';
  end if;

  v_status := case
    when p_event_type in ('message.sent', 'whatsapp.chat_id_not_recognized') then 'done'
    else 'pending'
  end;

  insert into public.event_log
    (organization_id, event_type, entity_kind, entity_id, payload, metadata, status)
  values
    (v_org_id, p_event_type, p_entity_kind, p_entity_id,
     coalesce(p_payload, '{}'::jsonb),
     coalesce(p_metadata, '{}'::jsonb)
       || jsonb_build_object('emitted_at', extract(epoch from now())),
     v_status)
  returning id into v_event_id;

  return v_event_id;
end $$;

revoke execute on function public.emit_event(text, text, uuid, jsonb, jsonb, uuid) from public, anon;
grant  execute on function public.emit_event(text, text, uuid, jsonb, jsonb, uuid) to authenticated, service_role;

update public.event_log
  set status = 'done', updated_at = now()
  where status = 'pending'
    and event_type in ('message.sent', 'whatsapp.chat_id_not_recognized');

notify pgrst, 'reload schema';

-- ---- índice de suporte pra retenção de event_log (migration 0184) ----
--
-- Prepara o terreno pro worker de retenção (`lib/event-log/retention.ts` +
-- `api/v1/cron/event-log-retention`): sem este índice parcial, o DELETE em
-- lote varreria a tabela inteira a cada execução — o mesmo tipo de IO
-- desnecessário que causou o incidente que motivou esta correção (painel do
-- Supabase em Compute/Disk IO 100%). Parcial (só `done`/`dead`) e por
-- `updated_at` (idade desde que o status virou terminal, não desde que a
-- linha nasceu). Idempotente.
create index if not exists event_log_retention_idx
  on public.event_log (updated_at)
  where status in ('done', 'dead');

-- ---- índice de pendentes POR TIPO (migration 0185) ----
--
-- Suporte ao rodízio por organização nos dois drenadores de fila: ambos buscam
-- "pendentes de certos tipos, mais antigo primeiro", SEM filtrar organização —
-- formato que nenhum índice existente servia (`event_log_pending_idx` e
-- `event_log_org_type_idx` têm `organization_id` como coluna líder, que estas
-- consultas não filtram). Com o rodízio lendo uma janela 4× maior, a falta de
-- apoio viraria IO desperdiçado — o recurso exato que o incidente de Disk IO
-- em 100% mandou economizar. Parcial em `pending`: a menor fatia da tabela.
-- Idempotente.
create index if not exists event_log_pendente_por_tipo_idx
  on public.event_log (event_type, created_at)
  where status = 'pending';

-- ---- fn_saude_das_clinicas: saúde de TODAS as organizações (migration 0186) ----
--
-- Preparação para 50 clínicas. A rota por tenant (`admin/tenants/[id]/health`)
-- gasta 4 consultas por organização — descobrir qual das 50 quebrou exigiria 50
-- telas e 200 consultas, então na prática ninguém descobre: a clínica liga. Esta
-- função devolve uma linha por organização numa ida só, cada agregado apoiado
-- num índice parcial que já existe. Devolve FATO, não julgamento: os limiares
-- moram em `lib/admin/saude-das-clinicas.ts`, testados como função pura (régua
-- em duas linguagens divergiria no primeiro ajuste). `left join lateral` para
-- que organização sem canal/agente/mensagem apareça com zero em vez de sumir —
-- a que some do painel é a que ninguém socorre. Idempotente.
-- 0187: a assinatura ganhou `p_tipos_acionaveis` — "fila parada" só conta
-- evento que ALGUÉM consome. Evento de FATO (message.outbound, lead.lost,
-- channel_session.status_changed…) fica `pending` para sempre por desenho, e
-- contá-lo abriu alarme falso para 5 de 7 clínicas no primeiro ciclo real.
-- Quem sabe o que tem consumidor é o registro de handlers em TypeScript, então
-- a lista VEM de quem chama; cópia aqui divergiria no primeiro handler novo.
drop function if exists public.fn_saude_das_clinicas();

create or replace function public.fn_saude_das_clinicas(
  p_tipos_acionaveis text[] default '{}'
)
returns table (
  organization_id uuid,
  display_name text,
  slug text,
  status text,
  suspended_at timestamptz,
  canais_total int,
  canais_working int,
  agentes_publicados int,
  credenciais_ia_ativas int,
  mensagens_falhas_24h int,
  fila_pendente_desde timestamptz,
  eventos_mortos_7d int,
  avisos_abertos int,
  ultima_mensagem_at timestamptz
)
language sql
stable
security definer
set search_path = public
as $$
  select
    o.id,
    o.display_name,
    o.slug::text,
    o.status,
    o.suspended_at,
    coalesce(canais.total, 0)::int,
    coalesce(canais.working, 0)::int,
    coalesce(agentes.publicados, 0)::int,
    coalesce(cred.ativas, 0)::int,
    coalesce(msgs.falhas, 0)::int,
    fila.mais_antiga,
    coalesce(mortos.total, 0)::int,
    coalesce(avisos.abertos, 0)::int,
    conv.ultima
  from public.organizations o
  left join lateral (
    select count(*) as total,
           count(*) filter (where cs.status = 'WORKING') as working
    from public.channel_sessions cs
    where cs.organization_id = o.id
  ) canais on true
  left join lateral (
    select count(*) as publicados
    from public.ai_agents a
    where a.organization_id = o.id
      and a.published_version_id is not null
  ) agentes on true
  left join lateral (
    select count(*) as ativas
    from public.ai_provider_credentials c
    where c.organization_id = o.id
      and c.is_active
      and c.validated_at is not null
  ) cred on true
  left join lateral (
    select count(*) as falhas
    from public.messages m
    where m.organization_id = o.id
      and m.status = 'failed'
      and m.created_at > now() - interval '24 hours'
  ) msgs on true
  left join lateral (
    -- SÓ tipo com consumidor: fato pendente não é trabalho atrasado (0187).
    select min(e.created_at) as mais_antiga
    from public.event_log e
    where e.organization_id = o.id
      and e.status = 'pending'
      and e.event_type = any (p_tipos_acionaveis)
  ) fila on true
  left join lateral (
    select count(*) as total
    from public.event_log e
    where e.organization_id = o.id
      and e.status = 'dead'
      and e.created_at > now() - interval '7 days'
  ) mortos on true
  left join lateral (
    select count(*) as abertos
    from public.agent_inbox_items i
    where i.organization_id = o.id
      and i.status = 'open'
  ) avisos on true
  left join lateral (
    select max(c.last_message_at) as ultima
    from public.conversations c
    where c.organization_id = o.id
  ) conv on true
  where o.redacted_at is null
  order by o.display_name;
$$;

-- `authenticated` no revoke por necessidade, não por zelo: o próprio baseline
-- tem `ALTER DEFAULT PRIVILEGES ... GRANT ALL ON FUNCTIONS TO authenticated`,
-- e sem esta linha qualquer usuário logado de qualquer clínica chamaria esta
-- RPC pelo PostgREST e enumeraria as outras 49.
revoke execute on function public.fn_saude_das_clinicas(text[]) from public, anon, authenticated;
grant  execute on function public.fn_saude_das_clinicas(text[]) to service_role;

notify pgrst, 'reload schema';

-- ---- fn_email_tem_conta: a tela do convite para de fazer adivinhar (migration 0188) ----
--
-- Incidente real (B'Laser Gravatá): a tela do convite oferecia "Fazer login" E
-- "Ainda não tenho conta", e quem escolhia errado ficava preso PARA SEMPRE — o
-- GoTrue não atualiza `user_metadata` de conta existente, então o convite novo
-- era descartado e o token velho (expirado) sobrevivia, convite após convite.
-- O conserto é tirar a escolha: o servidor sabe se o e-mail tem conta, a pessoa
-- não tem como saber. Só `service_role` executa — exposta a `anon`/`authenticated`
-- viraria oráculo de enumeração; o único chamador exige token HMAC válido
-- contendo aquele e-mail, então nada novo é revelado a quem já o tinha.
-- Idempotente.
create or replace function public.fn_email_tem_conta(p_email text)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from auth.users u
    where lower(u.email) = lower(trim(p_email))
  );
$$;

revoke execute on function public.fn_email_tem_conta(text) from public, anon, authenticated;
grant  execute on function public.fn_email_tem_conta(text) to service_role;

notify pgrst, 'reload schema';

-- ---- fn_saude_das_clinicas ganha onboarded_at (migration 0189) ----
--
-- Fecha a cegueira do vigia pra clínica já ATIVA sem nenhum canal: zero canal
-- é "atenção" tolerável durante o onboarding, mas é operacionalmente idêntico
-- a "canal caiu" (hoje crítico) pra quem já terminou de configurar há meses.
-- `onboarded_at` entra como FATO cru (doutrina da 0186); `classificaCanal`,
-- em TypeScript, é quem decide. Idempotente.
drop function if exists public.fn_saude_das_clinicas(text[]);

create or replace function public.fn_saude_das_clinicas(
  p_tipos_acionaveis text[] default '{}'
)
returns table (
  organization_id uuid,
  display_name text,
  slug text,
  status text,
  suspended_at timestamptz,
  onboarded_at timestamptz,
  canais_total int,
  canais_working int,
  agentes_publicados int,
  credenciais_ia_ativas int,
  mensagens_falhas_24h int,
  fila_pendente_desde timestamptz,
  eventos_mortos_7d int,
  avisos_abertos int,
  ultima_mensagem_at timestamptz
)
language sql
stable
security definer
set search_path = public
as $$
  select
    o.id,
    o.display_name,
    o.slug::text,
    o.status,
    o.suspended_at,
    o.onboarded_at,
    coalesce(canais.total, 0)::int,
    coalesce(canais.working, 0)::int,
    coalesce(agentes.publicados, 0)::int,
    coalesce(cred.ativas, 0)::int,
    coalesce(msgs.falhas, 0)::int,
    fila.mais_antiga,
    coalesce(mortos.total, 0)::int,
    coalesce(avisos.abertos, 0)::int,
    conv.ultima
  from public.organizations o
  left join lateral (
    select count(*) as total,
           count(*) filter (where cs.status = 'WORKING') as working
    from public.channel_sessions cs
    where cs.organization_id = o.id
  ) canais on true
  left join lateral (
    select count(*) as publicados
    from public.ai_agents a
    where a.organization_id = o.id
      and a.published_version_id is not null
  ) agentes on true
  left join lateral (
    select count(*) as ativas
    from public.ai_provider_credentials c
    where c.organization_id = o.id
      and c.is_active
      and c.validated_at is not null
  ) cred on true
  left join lateral (
    select count(*) as falhas
    from public.messages m
    where m.organization_id = o.id
      and m.status = 'failed'
      and m.created_at > now() - interval '24 hours'
  ) msgs on true
  left join lateral (
    select min(e.created_at) as mais_antiga
    from public.event_log e
    where e.organization_id = o.id
      and e.status = 'pending'
      and e.event_type = any (p_tipos_acionaveis)
  ) fila on true
  left join lateral (
    select count(*) as total
    from public.event_log e
    where e.organization_id = o.id
      and e.status = 'dead'
      and e.created_at > now() - interval '7 days'
  ) mortos on true
  left join lateral (
    select count(*) as abertos
    from public.agent_inbox_items i
    where i.organization_id = o.id
      and i.status = 'open'
  ) avisos on true
  left join lateral (
    select max(c.last_message_at) as ultima
    from public.conversations c
    where c.organization_id = o.id
  ) conv on true
  where o.redacted_at is null
  order by o.display_name;
$$;

revoke execute on function public.fn_saude_das_clinicas(text[]) from public, anon, authenticated;
grant  execute on function public.fn_saude_das_clinicas(text[]) to service_role;

notify pgrst, 'reload schema';

-- ---- funil padrão genérico no onboarding (migration 0190) ----
-- `fn_seed_default_pipeline_for_org` nasceu no pg_dump original (migration
-- 0003) semeando um funil de e-commerce ("Pedidos") pra TODA organização
-- nova. Troca pelo funil genérico de vendas (Novo → Contato Realizado →
-- Avaliação Agendada → Avaliação Realizada → Negociação → Fechou/Ganho →
-- Perdido, pipeline "Padrão"). Não retroage em organização já existente — só
-- vale pra quem nasce daqui pra frente. Entra ANTES da VARREDURA anon de
-- propósito, mesma razão dos blocos acima: a função já existia exposta a
-- anon/authenticated desde o dump original (gap anterior à doutrina de
-- hardening), e o `create or replace` abaixo já sai com os dois revokes
-- corretos — sem a varredura de novo depois, a correção não alcançaria quem
-- atualiza.

create or replace function "public"."fn_seed_default_pipeline_for_org"() returns "trigger"
    language "plpgsql"
    set "search_path" to 'public', 'pg_temp'
    as $$
declare
  v_pipeline_id uuid;
  v_position numeric := 1000;
  r record;
begin
  insert into public.crm_pipelines (organization_id, name, slug, is_default, position, vocabulary)
  values (
    new.id, 'Padrão', 'padrao', true, 1000,
    jsonb_build_object(
      'lead', 'Lead', 'lead_plural', 'Leads',
      'deal', 'Negócio', 'deal_plural', 'Negócios',
      'won', 'Ganho', 'lost', 'Perdido',
      'stage', 'Etapa', 'stage_plural', 'Etapas'
    )
  )
  returning id into v_pipeline_id;

  for r in
    select * from (values
      ('Novo',                 'novo',                 false, false),
      ('Contato Realizado',    'contato_realizado',    false, false),
      ('Avaliação Agendada',   'avaliacao_agendada',   false, false),
      ('Avaliação Realizada',  'avaliacao_realizada',  false, false),
      ('Negociação',           'negociacao',           false, false),
      ('Fechou/Ganho',         'fechou_ganho',         true,  false),
      ('Perdido',              'perdido',              false, true)
    ) as t(stage_name, stage_slug, won, lost)
  loop
    insert into public.crm_stages (organization_id, pipeline_id, name, slug, position, is_won, is_lost)
    values (new.id, v_pipeline_id, r.stage_name, r.stage_slug, v_position, r.won, r.lost);
    v_position := v_position + 1000;
  end loop;

  return new;
end$$;

revoke execute on function public.fn_seed_default_pipeline_for_org() from public, anon, authenticated;
grant execute on function public.fn_seed_default_pipeline_for_org() to service_role;

notify pgrst, 'reload schema';

-- ---- valor obrigatório no ganho (migration 0191) ----
-- Espelha `crm_leads_lost_reason_required`, do lado do GANHO: nenhum negócio
-- marcado `won` pode ficar sem `value_cents` positivo. NOT VALID de
-- propósito — existem negócios já ganhos sem valor gravado em clones
-- antigos; inventar um número no update.sh seria pior que não ter. A regra
-- passa a valer pra toda escrita NOVA a partir de agora; linhas antigas só
-- precisam do valor quando forem tocadas de novo.
do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'crm_leads_value_cents_required_won'
      and conrelid = 'public.crm_leads'::regclass
  ) then
    alter table public.crm_leads
      add constraint crm_leads_value_cents_required_won check (
        (status <> 'won'::text) or (value_cents is not null and value_cents > 0)
      ) not valid;
  end if;
end $$;

-- ---- fechamento previsto vira conversão (migration 0192) ----
-- "Fechamento previsto" (expected_close_date) era só previsão manual de
-- negócio aberto, sem ligação com o fechamento real. Ao ganhar, o campo
-- passa a herdar `closed_at` automaticamente (vira "data de conversão"),
-- continuando editável pra corrigir erro — `closed_at` em si nunca muda,
-- continua o registro de auditoria imutável. Os relatórios
-- (fn_sales_dashboard) passam a filtrar/bucketizar por essa data corrigida;
-- duração do ciclo de venda continua usando `closed_at` preciso, de
-- propósito (ver comentário dentro da função).
update public.crm_leads
set expected_close_date = closed_at::date
where status = 'won' and expected_close_date is null;

create or replace function "public"."fn_crm_lead_close_on_stage"() returns "trigger"
    language "plpgsql"
    set "search_path" to 'public', 'pg_temp'
    as $$
declare
  v_is_won  boolean;
  v_is_lost boolean;
begin
  if tg_op = 'UPDATE'
     and new.stage_id is not distinct from old.stage_id
     and new.status   is not distinct from old.status then
    return new;
  end if;

  select is_won, is_lost into v_is_won, v_is_lost
    from public.crm_stages where id = new.stage_id;

  if v_is_won then
    new.status := 'won';
    new.closed_at := coalesce(new.closed_at, now());
    new.expected_close_date := new.closed_at::date;
  elsif v_is_lost then
    new.status := 'lost';
    new.closed_at := coalesce(new.closed_at, now());
  else
    if tg_op = 'UPDATE' and old.status in ('won','lost') then
      new.status := 'open';
      new.closed_at := null;
    end if;
  end if;
  return new;
end$$;

create or replace function "public"."fn_sales_dashboard"("p_org" "uuid", "p_from" timestamp with time zone, "p_to" timestamp with time zone, "p_pipeline_id" "uuid" DEFAULT NULL::"uuid", "p_source" "text" DEFAULT NULL::"text") returns "jsonb"
    language "sql" stable
    set "search_path" to 'public'
    as $_$
  with
  leads_criados_por_dia as (
    select date_trunc('day', created_at) as dia, count(*) as criados
    from public.crm_leads
    where organization_id = p_org
      and created_at >= p_from and created_at < p_to
      and status <> 'existing_customer'
      and (p_pipeline_id is null or pipeline_id = p_pipeline_id)
      and (p_source is null or source = p_source)
    group by 1
  ),
  leads_convertidos_por_dia as (
    select date_trunc('day', coalesce(expected_close_date::timestamptz, closed_at)) as dia, count(*) as convertidos
    from public.crm_leads
    where organization_id = p_org
      and status = 'won'
      and coalesce(expected_close_date::timestamptz, closed_at) >= p_from
      and coalesce(expected_close_date::timestamptz, closed_at) < p_to
      and (p_pipeline_id is null or pipeline_id = p_pipeline_id)
      and (p_source is null or source = p_source)
    group by 1
  ),
  dias as (
    select generate_series(
      date_trunc('day', p_from),
      date_trunc('day', p_to - interval '1 microsecond'),
      interval '1 day'
    ) as dia
  ),
  base as (
    select
      id, title, status, value_cents, created_at, closed_at, source, custom_fields, source_metadata,
      case when status = 'won' then coalesce(expected_close_date::timestamptz, closed_at) else null end as data_conversao
    from public.crm_leads
    where organization_id = p_org
      and status <> 'existing_customer'
      and (p_pipeline_id is null or pipeline_id = p_pipeline_id)
      and (p_source is null or source = p_source)
      and (
        (created_at >= p_from and created_at < p_to)
        or (status = 'won' and coalesce(expected_close_date::timestamptz, closed_at) >= p_from and coalesce(expected_close_date::timestamptz, closed_at) < p_to)
      )
  ),
  kpis as (
    select
      count(*) filter (where created_at >= p_from and created_at < p_to) as leads_total,
      count(*) filter (
        where status = 'won' and data_conversao >= p_from and data_conversao < p_to
      ) as vendas,
      coalesce(sum(value_cents) filter (
        where status = 'won' and data_conversao >= p_from and data_conversao < p_to
      ), 0) as receita_total_cents,
      round(avg(value_cents) filter (
        where status = 'won' and data_conversao >= p_from and data_conversao < p_to
      ))::bigint as valor_medio_cents,
      avg(extract(epoch from (closed_at - created_at)) / 86400) filter (
        where status = 'won' and data_conversao >= p_from and data_conversao < p_to
      ) as tempo_conversao_medio_dias
    from base
  ),
  origem as (
    select
      source,
      count(*) filter (where created_at >= p_from and created_at < p_to) as leads,
      count(*) filter (
        where status = 'won' and data_conversao >= p_from and data_conversao < p_to
      ) as vendas,
      coalesce(sum(value_cents) filter (
        where status = 'won' and data_conversao >= p_from and data_conversao < p_to
      ), 0) as receita_cents
    from base
    group by source
  ),
  servico as (
    select
      custom_fields->>'produto_interesse' as servico,
      count(*) filter (where created_at >= p_from and created_at < p_to) as leads,
      count(*) filter (
        where status = 'won' and data_conversao >= p_from and data_conversao < p_to
      ) as vendas,
      coalesce(sum(value_cents) filter (
        where status = 'won' and data_conversao >= p_from and data_conversao < p_to
      ), 0) as receita_cents
    from base
    group by 1
  ),
  objecoes as (
    select
      a.payload->>'code' as motivo,
      count(*) as quantidade
    from public.crm_lead_activities a
    join public.crm_leads l on l.id = a.lead_id
    where a.organization_id = p_org
      and a.type = 'objection'
      and a.performed_at >= p_from and a.performed_at < p_to
      and (p_pipeline_id is null or l.pipeline_id = p_pipeline_id)
      and (p_source is null or l.source = p_source)
    group by 1
  ),
  funil_agendamento as (
    select
      count(distinct a.lead_id) filter (where a.type = 'meeting_scheduled') as agendados,
      count(distinct a.lead_id) filter (
        where a.type = 'meeting_outcome' and a.payload->>'outcome' = 'attended'
      ) as compareceram,
      count(distinct a.lead_id) filter (
        where a.type = 'meeting_outcome' and a.payload->>'outcome' = 'no_show'
      ) as nao_compareceram,
      count(distinct a.lead_id) filter (
        where a.type = 'meeting_outcome' and a.payload->>'outcome' = 'attended'
          and l.status = 'won'
      ) as compareceram_e_fecharam
    from public.crm_lead_activities a
    join public.crm_leads l on l.id = a.lead_id
    where a.organization_id = p_org
      and a.type in ('meeting_scheduled', 'meeting_outcome')
      and a.performed_at >= p_from and a.performed_at < p_to
      and (p_pipeline_id is null or l.pipeline_id = p_pipeline_id)
      and (p_source is null or l.source = p_source)
  ),
  anuncio as (
    select
      b.source_metadata->>'ad_id' as ad_id,
      max(b.source_metadata->>'ad_headline') as ad_headline,
      max(m.ad_name) as ad_name,
      max(m.campaign_id) as campaign_id,
      max(m.campaign_name) as campaign_name,
      max(m.adset_id) as adset_id,
      max(m.adset_name) as adset_name,
      count(*) filter (where b.created_at >= p_from and b.created_at < p_to) as leads,
      count(*) filter (
        where b.status = 'won' and b.data_conversao >= p_from and b.data_conversao < p_to
      ) as vendas,
      coalesce(sum(b.value_cents) filter (
        where b.status = 'won' and b.data_conversao >= p_from and b.data_conversao < p_to
      ), 0) as receita_cents,
      count(*) filter (
        where exists (
          select 1 from public.crm_lead_activities act
          where act.lead_id = b.id
            and act.type = 'meeting_scheduled'
            and act.performed_at >= p_from and act.performed_at < p_to
        )
      ) as agendamentos
    from base b
    left join public.meta_ads_ad_metadata m
      on m.organization_id = p_org and m.ad_id = b.source_metadata->>'ad_id'
    where b.source_metadata ? 'ad_id'
    group by 1
  ),
  vendas_lista as (
    select
      b.id,
      b.title,
      b.value_cents,
      b.custom_fields->>'produto_interesse' as servico,
      b.created_at,
      b.closed_at,
      b.data_conversao
    from base b
    where b.status = 'won' and b.data_conversao >= p_from and b.data_conversao < p_to
  ),
  clientes as (
    select
      l.contact_id,
      count(*) as vendas_do_cliente,
      sum(l.value_cents) as ltv_cents
    from public.crm_leads l
    where l.organization_id = p_org
      and l.status = 'won'
      and l.contact_id is not null
      and (p_pipeline_id is null or l.pipeline_id = p_pipeline_id)
      and (p_source is null or l.source = p_source)
    group by l.contact_id
  )
  select jsonb_build_object(
    'kpis', (
      select jsonb_build_object(
        'leads_total', k.leads_total,
        'vendas', k.vendas,
        'receita_total_cents', k.receita_total_cents,
        'valor_medio_cents', k.valor_medio_cents,
        'conversao_pct', case when k.leads_total > 0
          then round((k.vendas::numeric / k.leads_total) * 100, 1)
          else null end,
        'tempo_conversao_medio_dias', round(k.tempo_conversao_medio_dias::numeric, 1),
        'ltv_medio_cents', (select round(avg(c.ltv_cents))::bigint from clientes c),
        'taxa_recompra_pct', (
          select case when count(*) > 0
            then round((count(*) filter (where c.vendas_do_cliente > 1)::numeric / count(*)) * 100, 1)
            else null end
          from clientes c
        )
      )
      from kpis k
    ),
    'leads_por_dia', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'dia', to_char(d.dia, 'YYYY-MM-DD'),
          'criados', coalesce(lc.criados, 0),
          'convertidos', coalesce(lv.convertidos, 0)
        ) order by d.dia
      )
      from dias d
      left join leads_criados_por_dia lc on lc.dia = d.dia
      left join leads_convertidos_por_dia lv on lv.dia = d.dia
    ), '[]'::jsonb),
    'receita_por_origem', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'origem', o.source,
          'leads', o.leads,
          'vendas', o.vendas,
          'receita_cents', o.receita_cents
        ) order by o.receita_cents desc, o.source
      )
      from origem o
    ), '[]'::jsonb),
    'receita_por_servico', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'servico', coalesce(s.servico, 'Não informado'),
          'leads', s.leads,
          'vendas', s.vendas,
          'receita_cents', s.receita_cents
        ) order by s.receita_cents desc, s.servico
      )
      from servico s
    ), '[]'::jsonb),
    'principais_objecoes', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'motivo', coalesce(o2.motivo, 'other'),
          'quantidade', o2.quantidade
        ) order by o2.quantidade desc, o2.motivo
      )
      from objecoes o2
    ), '[]'::jsonb),
    'funil_agendamento', (
      select jsonb_build_object(
        'agendados', f.agendados,
        'compareceram', f.compareceram,
        'nao_compareceram', f.nao_compareceram,
        'compareceram_e_fecharam', f.compareceram_e_fecharam,
        'taxa_comparecimento_pct', case when (f.compareceram + f.nao_compareceram) > 0
          then round((f.compareceram::numeric / (f.compareceram + f.nao_compareceram)) * 100, 1)
          else null end
      )
      from funil_agendamento f
    ),
    'receita_por_anuncio', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'anuncio', coalesce(a.ad_name, a.ad_headline, a.ad_id),
          'ad_id', a.ad_id,
          'campaign_id', a.campaign_id,
          'campaign_name', a.campaign_name,
          'adset_id', a.adset_id,
          'adset_name', a.adset_name,
          'leads', a.leads,
          'vendas', a.vendas,
          'agendamentos', a.agendamentos,
          'receita_cents', a.receita_cents
        ) order by a.receita_cents desc, a.ad_id
      )
      from anuncio a
    ), '[]'::jsonb),
    'vendas_lista', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'lead_id', v.id,
          'nome', v.title,
          'servico', coalesce(v.servico, 'Não informado'),
          'valor_cents', v.value_cents,
          'data', to_char(v.created_at, 'YYYY-MM-DD'),
          'data_conversao', to_char(v.data_conversao, 'YYYY-MM-DD'),
          'tempo_decisao_dias', round(extract(epoch from (v.closed_at - v.created_at)) / 86400)
        ) order by v.data_conversao desc
      )
      from vendas_lista v
    ), '[]'::jsonb)
  );
$_$;

-- ---- um número da Meta, uma sessão ATIVA (migration 0194) ----
-- Índice único parcial em `meta_phone_number_id` (só sessões não arquivadas). O
-- racional completo está na migration. Num clone que já tenha duas sessões ativas
-- com o mesmo número o índice NÃO é criado — e o aviso abaixo é ALTO de propósito:
-- escolher qual das duas sessões morre é decisão do operador, não do update.sh,
-- então não há dedup automático (diferente das outras constraints deste arquivo,
-- onde o dado a corrigir é inequívoco). O app segue correto sem o índice: a busca
-- de credencial já filtra `archived_at`.
do $$
begin
  if exists (
    select 1 from public.channel_sessions
    where archived_at is null and meta_phone_number_id is not null
    group by meta_phone_number_id having count(*) > 1
  ) then
    raise warning 'channel_sessions_meta_phone_active_uidx NÃO criado: existem sessões ATIVAS com o mesmo meta_phone_number_id. Arquive as duplicadas e reaplique o baseline.';
  else
    create unique index if not exists channel_sessions_meta_phone_active_uidx
      on public.channel_sessions (meta_phone_number_id)
      where archived_at is null and meta_phone_number_id is not null;
  end if;
end $$;

-- ---- modo de conexão da sessão Meta (migration 0195) ----
-- Fase 1 do Embedded Signup / Coexistência. Aditivo: o default 'byo' preserva toda
-- linha existente. Racional completo na migration.
alter table public.channel_sessions
  add column if not exists meta_connection_mode text not null default 'byo',
  add column if not exists meta_onboarded_at timestamptz;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.channel_sessions'::regclass
      and conname = 'channel_sessions_meta_connection_mode_check'
  ) then
    alter table public.channel_sessions
      add constraint channel_sessions_meta_connection_mode_check
      check (meta_connection_mode in ('byo', 'embedded_coexistence'));
  end if;
end $$;

-- ---- histórico importado não emite evento de mensagem (migration 0196) ----
-- Racional na migration. `create or replace` não muda grants nem o gatilho.
create or replace function public.fn_emit_message_event() returns trigger
    language plpgsql
    set search_path to 'public', 'pg_temp'
    as $$
declare
  v_event text;
begin
  -- Linha importada do histórico da coexistência: é PASSADO, não evento. Os
  -- consumidores de `message.received` (sentimento pago, automações do usuário,
  -- follow-up, agente) tratariam seis meses de conversa como mensagem nova.
  if new.metadata ->> 'origem' = 'historico_importado' then
    return new;
  end if;

  if new.direction = 'inbound' then
    v_event := 'message.received';
  else
    v_event := case new.status
                 when 'sending' then 'message.sending'
                 when 'sent' then 'message.sent'
                 when 'failed' then 'message.failed'
                 else 'message.outbound'
               end;
  end if;

  perform public.fn_log_event(
    new.organization_id, v_event,
    jsonb_build_object(
      'message_id', new.id, 'conversation_id', new.conversation_id,
      'contact_id', new.contact_id, 'direction', new.direction,
      'type', new.type, 'status', new.status, 'external_id', new.external_id,
      'channel_session_id', new.channel_session_id,
      'body_preview', left(new.body, 280)
    )
  );
  return new;
end$$;

-- ---- conversa importada: fechada e reabre ao falar (migration 0197) ----
-- Racional na migration. Funções novas: as DUAS origens de EXECUTE revogadas no fim.
create or replace function public.fn_upsert_wa_conversation_historica(
  p_org uuid, p_contact uuid, p_session uuid
) returns uuid
  language plpgsql
  security definer
  set search_path = public
as $$
declare
  v_id uuid;
begin
  -- Já existe conversa (viva ou não): não mexe nela, só devolve o id.
  select id into v_id
    from public.conversations
   where organization_id = p_org and contact_id = p_contact
     and channel_session_id = p_session and is_group = false
   limit 1;
  if v_id is not null then
    return v_id;
  end if;

  insert into public.conversations
    (organization_id, contact_id, channel_session_id, channel, status, is_group,
     unread_count_for_assignee, metadata)
  values
    (p_org, p_contact, p_session, 'whatsapp', 'closed', false, 0,
     jsonb_build_object('origem', 'historico_importado'))
  on conflict (organization_id, contact_id, channel_session_id) where is_group = false
  do nothing
  returning id into v_id;

  -- Perdeu a corrida para outra inserção: devolve a que ganhou.
  if v_id is null then
    select id into v_id
      from public.conversations
     where organization_id = p_org and contact_id = p_contact
       and channel_session_id = p_session and is_group = false
     limit 1;
  end if;
  return v_id;
end;
$$;

create or replace function public.fn_reabrir_conversa_importada(p_conv uuid)
returns boolean
  language plpgsql
  security definer
  set search_path = public
as $$
declare
  v_org uuid;
begin
  update public.conversations
     set status = 'open',
         status_changed_at = now(),
         updated_at = now(),
         metadata = metadata - 'origem'
   where id = p_conv
     and status = 'closed'
     and metadata ->> 'origem' = 'historico_importado'
  returning organization_id into v_org;

  if v_org is null then
    return false;
  end if;

  -- O gatilho de roteamento só vê INSERT; ao reabrir, a conversa volta à fila e
  -- precisa pedir atribuição como qualquer conversa nova.
  perform public.emit_event(
    'conversation.routing_requested',
    'conversation',
    p_conv,
    jsonb_build_object('conversation_id', p_conv, 'organization_id', v_org),
    '{}'::jsonb,
    v_org
  );
  return true;
end;
$$;

revoke execute on function public.fn_upsert_wa_conversation_historica(uuid, uuid, uuid)
  from public, anon, authenticated;
grant execute on function public.fn_upsert_wa_conversation_historica(uuid, uuid, uuid)
  to service_role;

revoke execute on function public.fn_reabrir_conversa_importada(uuid)
  from public, anon, authenticated;
grant execute on function public.fn_reabrir_conversa_importada(uuid)
  to service_role;

-- ---- contato identificado só pelo BSUID da Meta (migration 0198) ----
-- Racional na migration. Mesmo desenho da 0122 (wa_lid); a função nova revoga as DUAS origens de EXECUTE.
-- 1 · a chave de correlação (gerada, pelo mesmo motivo de `wa_identity`/`wa_lid`)
alter table public.contacts
  add column if not exists wa_bsuid text
  generated always as (nullif(source_metadata->>'wa_bsuid', '')) stored;

-- 2 · único por organização entre contatos vivos. Coluna nova: nenhum dado a deduplicar
-- antes do índice (todos nascem nulos), então o `update.sh` do clone não quebra.
create unique index if not exists uniq_contacts_org_wa_bsuid
  on public.contacts (organization_id, wa_bsuid)
  where wa_bsuid is not null and is_merged_into is null;

-- 3 · achar ou criar o contato por BSUID, vinculando ao telefone quando ele aparece
create or replace function public.fn_upsert_wa_contact_bsuid(
  p_org uuid, p_bsuid text, p_phone text, p_notify text
) returns uuid
  language plpgsql
  security definer
  set search_path = public
as $$
declare
  v_id uuid;
  v_por_telefone uuid;
begin
  if p_bsuid is null or btrim(p_bsuid) = '' then
    raise exception 'fn_upsert_wa_contact_bsuid: bsuid obrigatorio';
  end if;

  -- (a) já conhecemos este BSUID
  select id into v_id
    from public.contacts
   where organization_id = p_org and wa_bsuid = p_bsuid and is_merged_into is null
   limit 1;
  if v_id is not null then
    -- Ganhou telefone? Só preenche se o contato ainda não tem E o número não é de OUTRO
    -- contato (nesse caso a unicidade da identidade quebraria o upsert).
    if p_phone is not null then
      update public.contacts c
         set phone_number = p_phone, updated_at = now()
       where c.id = v_id
         and c.phone_number is null
         and not exists (
           select 1 from public.contacts o
            where o.organization_id = p_org and o.phone_number = p_phone
              and o.is_merged_into is null and o.id <> v_id
         );
    end if;
    return v_id;
  end if;

  -- (b) não conhecemos o BSUID, mas conhecemos o telefone: é o mesmo contato — guarda o
  -- BSUID nele em vez de criar uma segunda pessoa.
  if p_phone is not null then
    select id into v_por_telefone
      from public.contacts
     where organization_id = p_org and phone_number = p_phone and is_merged_into is null
     limit 1;
    if v_por_telefone is not null then
      update public.contacts
         set source_metadata = coalesce(source_metadata, '{}'::jsonb)
                               || jsonb_build_object('wa_bsuid', p_bsuid),
             updated_at = now()
       where id = v_por_telefone;
      return v_por_telefone;
    end if;
  end if;

  -- (c) pessoa nova (com ou sem telefone)
  begin
    insert into public.contacts
      (organization_id, phone_number, source, consent, tags, source_metadata, display_name)
    values
      (p_org, p_phone, 'whatsapp', '{}'::jsonb, '{}'::text[],
       jsonb_build_object('wa_bsuid', p_bsuid, 'notify_name', nullif(p_notify, '')),
       nullif(p_notify, ''))
    returning id into v_id;
  exception when unique_violation then
    -- Perdeu a corrida para outra inserção da mesma pessoa: devolve a que ganhou.
    select id into v_id
      from public.contacts
     where organization_id = p_org and is_merged_into is null
       and (wa_bsuid = p_bsuid or (p_phone is not null and phone_number = p_phone))
     limit 1;
  end;
  return v_id;
end;
$$;

revoke execute on function public.fn_upsert_wa_contact_bsuid(uuid, text, text, text)
  from public, anon, authenticated;
grant execute on function public.fn_upsert_wa_contact_bsuid(uuid, text, text, text)
  to service_role;

-- ---- lembrete de agendamento por serviço (migration 0199) ----
-- Racional na migration. Auto-curativo: pausa duplicatas ativas ANTES da trava; `create or replace` da função (mesma assinatura da 0169).
alter table public.whatsapp_template_automations
  add column if not exists event_type_id uuid
  references public.calendar_event_types (id) on delete restrict;

-- Auto-curativo ANTES da trava (doutrina de migrations): um clone com duas automações
-- ativas do mesmo gatilho e serviço manteria a mais antiga e pausaria as outras — que já
-- mandavam mensagem em dobro. Produção medida antes de escrever: nenhuma duplicata.
--
-- Guardado pela 0201: depois dela a trava é por serviço E momento (confirmação 1 dia
-- antes + lembrete no dia do mesmo serviço é legítimo). Re-aplicar este bloco num banco
-- que já passou pela 0201 PAUSARIA a segunda automação e recriaria a trava antiga — por
-- isso ele só roda enquanto `timing_kind` ainda não existe.
do $$
begin
  if not exists (
    select 1 from information_schema.columns
     where table_schema = 'public' and table_name = 'whatsapp_template_automations'
       and column_name = 'timing_kind'
  ) then
    with classificadas as (
      select id,
             row_number() over (
               partition by organization_id, trigger_kind,
                            coalesce(event_type_id, '00000000-0000-0000-0000-000000000000'::uuid)
               order by created_at asc, id asc
             ) as posicao
        from public.whatsapp_template_automations
       where status = 'active'
    )
    update public.whatsapp_template_automations a
       set status = 'paused'
      from classificadas c
     where a.id = c.id and c.posicao > 1;

    create unique index if not exists uniq_automacao_ativa_por_servico
      on public.whatsapp_template_automations (
        organization_id, trigger_kind,
        coalesce(event_type_id, '00000000-0000-0000-0000-000000000000'::uuid)
      )
      where status = 'active';
  end if;
end $$;

create or replace function public.fn_due_appointment_reminders(
  p_organization_id uuid,
  p_automation_id uuid,
  p_now timestamptz default now()
)
returns table (
  lead_id uuid,
  contact_id uuid,
  activity_id uuid,
  scheduled_at timestamptz,
  display_name text
)
language sql
stable
security definer
set search_path to 'public'
as $$
  with minha as (
    select a.event_type_id
      from public.whatsapp_template_automations a
     where a.id = p_automation_id and a.organization_id = p_organization_id
  ),
  ultima_por_lead as (
    select distinct on (a.lead_id)
      a.lead_id,
      a.contact_id,
      a.id as activity_id,
      a.type,
      a.source_module,
      a.source_id,
      (a.payload->>'scheduled_at')::timestamptz as scheduled_at
    from public.crm_lead_activities a
    where a.organization_id = p_organization_id
      and a.type in ('meeting_scheduled', 'meeting_outcome')
    order by a.lead_id, a.performed_at desc
  ),
  do_dia as (
    -- O compromisso da Agenda, quando a atividade veio dela: é dele que sai o SERVIÇO e se
    -- foi cancelado. Atividade do antigo diálogo do Kanban não tem compromisso (LEFT JOIN).
    select u.*, c.event_type_id as servico_do_agendamento, c.status as status_na_agenda
      from ultima_por_lead u
      left join public.calendar_appointments c
        on u.source_module = 'agenda.agendamentos'
       and c.id::text = u.source_id::text
       and c.organization_id = p_organization_id
     where u.type = 'meeting_scheduled'
       and (u.scheduled_at at time zone 'America/Sao_Paulo')::date
         = (p_now at time zone 'America/Sao_Paulo')::date
  )
  select
    d.lead_id,
    d.contact_id,
    d.activity_id,
    d.scheduled_at,
    coalesce(c.display_name, c.name, c.phone_number, 'Sem nome') as display_name
  from do_dia d
  join public.contacts c on c.id = d.contact_id
  where exists (select 1 from minha)
    -- cancelado na Agenda não recebe lembrete
    and d.status_na_agenda is distinct from 'cancelled'
    and (
      -- automação de UM serviço: só agendamentos desse serviço
      (
        (select m.event_type_id from minha m) is not null
        and d.servico_do_agendamento = (select m.event_type_id from minha m)
      )
      or
      -- automação de TODOS os serviços: tudo, menos o serviço que tem automação própria
      -- ativa (o específico vence — senão o cliente receberia as duas mensagens)
      (
        (select m.event_type_id from minha m) is null
        and not exists (
          select 1 from public.whatsapp_template_automations o
           where o.organization_id = p_organization_id
             and o.trigger_kind = 'appointment_reminder'
             and o.status = 'active'
             and o.event_type_id is not null
             and o.event_type_id = d.servico_do_agendamento
        )
      )
    )
    and not exists (
      select 1 from public.whatsapp_template_automation_sends s
      where s.automation_id = p_automation_id
        and s.occurrence_key = d.activity_id::text
    );
$$;

revoke all on function public.fn_due_appointment_reminders(uuid, uuid, timestamptz) from public;
revoke execute on function public.fn_due_appointment_reminders(uuid, uuid, timestamptz) from anon, authenticated;
grant execute on function public.fn_due_appointment_reminders(uuid, uuid, timestamptz) to service_role;

-- A listagem de automações embute o serviço (relacionamento novo): recarrega o esquema.
notify pgrst, 'reload schema';

-- ---- agenda por sala (migration 0200) ----
-- Espelho idempotente da migration 0200; racional completo no arquivo da migration.
-- Auto-curativo: distribui compromissos existentes em salas sem sobreposição ANTES da constraint de exclusão.
create schema if not exists extensions;
create extension if not exists btree_gist with schema extensions;

-- ---------------------------------------------------------------------------
-- 1. calendar_settings — horário padrão da clínica
-- ---------------------------------------------------------------------------
create table if not exists public.calendar_settings (
  organization_id uuid primary key references public.organizations(id) on delete cascade,
  -- Mesmo formato de `attendant_availability.schedule` (lib/schemas/routing.ts,
  -- `availabilityScheduleSchema`): {timezone, windows:[{dow,start,end}]}.
  default_schedule jsonb not null default
    '{"timezone":"America/Sao_Paulo","windows":[{"dow":1,"start":"08:00","end":"20:00"},{"dow":2,"start":"08:00","end":"20:00"},{"dow":3,"start":"08:00","end":"20:00"},{"dow":4,"start":"08:00","end":"20:00"},{"dow":5,"start":"08:00","end":"20:00"},{"dow":6,"start":"08:00","end":"14:00"}]}'::jsonb,
  updated_at timestamptz not null default now()
);

alter table public.calendar_settings enable row level security;

drop policy if exists calendar_settings_select on public.calendar_settings;
create policy calendar_settings_select on public.calendar_settings
  for select using (
    public.fn_is_platform_admin()
    or organization_id in (select public.fn_user_org_ids())
  );

drop policy if exists calendar_settings_write on public.calendar_settings;
create policy calendar_settings_write on public.calendar_settings
  using (
    public.fn_is_platform_admin()
    or (organization_id in (select public.fn_user_org_ids())
        and public.fn_role_at_least(organization_id, 'manager'))
  )
  with check (
    public.fn_is_platform_admin()
    or (organization_id in (select public.fn_user_org_ids())
        and public.fn_role_at_least(organization_id, 'manager'))
  );

revoke all on public.calendar_settings from anon;
grant select, insert, update, delete on public.calendar_settings to authenticated;
grant all on public.calendar_settings to service_role;

drop trigger if exists trg_calendar_settings_updated_at on public.calendar_settings;
create trigger trg_calendar_settings_updated_at
  before update on public.calendar_settings
  for each row execute function public.fn_set_updated_at();

-- ---------------------------------------------------------------------------
-- 2. calendar_rooms — as salas da clínica
-- ---------------------------------------------------------------------------
create table if not exists public.calendar_rooms (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  name text not null check (char_length(name) between 1 and 60),
  color text,
  position numeric not null default 1000,
  -- NULO = herda `calendar_settings.default_schedule`.
  schedule jsonb,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists calendar_rooms_nome_ativo_uniq
  on public.calendar_rooms (organization_id, lower(name))
  where is_active;

create index if not exists calendar_rooms_org_idx
  on public.calendar_rooms (organization_id, position);

alter table public.calendar_rooms enable row level security;

drop policy if exists calendar_rooms_select on public.calendar_rooms;
create policy calendar_rooms_select on public.calendar_rooms
  for select using (
    public.fn_is_platform_admin()
    or organization_id in (select public.fn_user_org_ids())
  );

drop policy if exists calendar_rooms_write on public.calendar_rooms;
create policy calendar_rooms_write on public.calendar_rooms
  using (
    public.fn_is_platform_admin()
    or (organization_id in (select public.fn_user_org_ids())
        and public.fn_role_at_least(organization_id, 'manager'))
  )
  with check (
    public.fn_is_platform_admin()
    or (organization_id in (select public.fn_user_org_ids())
        and public.fn_role_at_least(organization_id, 'manager'))
  );

revoke all on public.calendar_rooms from anon;
grant select, insert, update, delete on public.calendar_rooms to authenticated;
grant all on public.calendar_rooms to service_role;

drop trigger if exists trg_calendar_rooms_updated_at on public.calendar_rooms;
create trigger trg_calendar_rooms_updated_at
  before update on public.calendar_rooms
  for each row execute function public.fn_set_updated_at();

-- ---------------------------------------------------------------------------
-- 3. calendar_event_type_rooms — em quais salas cada serviço pode ser feito
-- ---------------------------------------------------------------------------
create table if not exists public.calendar_event_type_rooms (
  organization_id uuid not null references public.organizations(id) on delete cascade,
  event_type_id uuid not null references public.calendar_event_types(id) on delete cascade,
  room_id uuid not null references public.calendar_rooms(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (event_type_id, room_id)
);

create index if not exists calendar_event_type_rooms_sala_idx
  on public.calendar_event_type_rooms (room_id);

alter table public.calendar_event_type_rooms enable row level security;

drop policy if exists calendar_event_type_rooms_select on public.calendar_event_type_rooms;
create policy calendar_event_type_rooms_select on public.calendar_event_type_rooms
  for select using (
    public.fn_is_platform_admin()
    or organization_id in (select public.fn_user_org_ids())
  );

drop policy if exists calendar_event_type_rooms_write on public.calendar_event_type_rooms;
create policy calendar_event_type_rooms_write on public.calendar_event_type_rooms
  using (
    public.fn_is_platform_admin()
    or (organization_id in (select public.fn_user_org_ids())
        and public.fn_role_at_least(organization_id, 'manager'))
  )
  with check (
    public.fn_is_platform_admin()
    or (organization_id in (select public.fn_user_org_ids())
        and public.fn_role_at_least(organization_id, 'manager'))
  );

revoke all on public.calendar_event_type_rooms from anon;
grant select, insert, update, delete on public.calendar_event_type_rooms to authenticated;
grant all on public.calendar_event_type_rooms to service_role;

-- ---------------------------------------------------------------------------
-- 4. Exceções por sala / clínica inteira
-- ---------------------------------------------------------------------------
alter table public.calendar_availability_exceptions
  add column if not exists room_id uuid references public.calendar_rooms(id) on delete cascade;
alter table public.calendar_availability_exceptions
  alter column user_id drop not null;

create index if not exists calendar_exceptions_sala_dia_idx
  on public.calendar_availability_exceptions (organization_id, room_id, date);

comment on column public.calendar_availability_exceptions.room_id is
  'Exceção de UMA sala (manutenção, bloqueio). user_id e room_id nulos = vale para a clínica inteira (feriado).';

-- ---------------------------------------------------------------------------
-- 5. Status `declined` + `pending` volta a significar "aguardando confirmação"
-- ---------------------------------------------------------------------------
alter table public.calendar_appointments
  drop constraint if exists calendar_appointments_status_check;
alter table public.calendar_appointments
  add constraint calendar_appointments_status_check
  check (status in ('pending', 'confirmed', 'declined', 'cancelled', 'completed', 'no_show'));

alter table public.calendar_appointments
  alter column status set default 'pending';

-- Futuro em `confirmed` foi gravado na CRIAÇÃO, não por resposta do cliente
-- (ver cabeçalho, item 7). Idempotente: depois da primeira vez, um
-- `confirmed` futuro só existe porque alguém confirmou — e o critério abaixo
-- não o distingue. Por isso a migration marca o que já converteu.
do $$
begin
  if not exists (
    select 1 from pg_attribute
     where attrelid = 'public.calendar_appointments'::regclass
       and attname = 'room_id' and not attisdropped
  ) then
    update public.calendar_appointments
       set status = 'pending'
     where status = 'confirmed'
       and starts_at >= now();
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- 6. calendar_appointments.room_id + backfill guloso
-- ---------------------------------------------------------------------------
alter table public.calendar_appointments
  add column if not exists room_id uuid references public.calendar_rooms(id) on delete restrict;

create index if not exists calendar_appointments_sala_vivos_idx
  on public.calendar_appointments (organization_id, room_id, starts_at)
  where status in ('pending', 'confirmed', 'declined', 'completed');

do $$
declare
  r record;
  v_sala uuid;
  v_n integer;
  v_nome text;
begin
  for r in
    select a.id, a.organization_id, a.starts_at, a.ends_at, a.status
      from public.calendar_appointments a
     where a.room_id is null
     order by a.organization_id,
              (a.status in ('pending', 'confirmed', 'declined', 'completed')) desc,
              a.starts_at, a.created_at, a.id
  loop
    v_sala := null;

    if r.status in ('pending', 'confirmed', 'declined', 'completed') then
      select s.id into v_sala
        from public.calendar_rooms s
       where s.organization_id = r.organization_id
         and s.is_active
         and not exists (
           select 1 from public.calendar_appointments o
            where o.room_id = s.id
              and o.id <> r.id
              and o.status in ('pending', 'confirmed', 'declined', 'completed')
              and o.starts_at < r.ends_at
              and r.starts_at < o.ends_at
         )
       order by s.position, s.created_at, s.id
       limit 1;
    else
      -- cancelado/não compareceu não ocupa: qualquer sala serve.
      select s.id into v_sala
        from public.calendar_rooms s
       where s.organization_id = r.organization_id and s.is_active
       order by s.position, s.created_at, s.id
       limit 1;
    end if;

    if v_sala is null then
      select count(*) into v_n from public.calendar_rooms where organization_id = r.organization_id;
      loop
        v_n := v_n + 1;
        v_nome := 'Sala ' || v_n;
        exit when not exists (
          select 1 from public.calendar_rooms
           where organization_id = r.organization_id and is_active and lower(name) = lower(v_nome)
        );
      end loop;
      insert into public.calendar_rooms (organization_id, name, position)
      values (r.organization_id, v_nome, v_n * 1000)
      returning id into v_sala;
    end if;

    update public.calendar_appointments set room_id = v_sala where id = r.id;
  end loop;
end $$;

-- ---------------------------------------------------------------------------
-- 7. Trava no banco: uma sala, um compromisso por vez
-- ---------------------------------------------------------------------------
-- VERSÃO FINAL (migration 0205): a trava vale só entre os compromissos marcados
-- no CRM — o importado de um sistema externo (Belle) entra mesmo com encaixe.
-- Bloco ÚNICO desta constraint (tests/unit/baseline-constraint-reconstruida.test.ts):
-- quem atualiza com a versão da 0200 tem a antiga trocada aqui. A coluna usada no
-- `where` é criada antes, porque o bloco da 0205 vem depois no arquivo.
alter table public.calendar_appointments add column if not exists external_provider text;

do $$
begin
  if exists (
    select 1 from pg_constraint
     where conrelid = 'public.calendar_appointments'::regclass
       and conname = 'calendar_appointments_sala_sem_sobreposicao'
       and pg_get_constraintdef(oid) not like '%external_provider%'
  ) then
    alter table public.calendar_appointments drop constraint calendar_appointments_sala_sem_sobreposicao;
  end if;
  if not exists (
    select 1 from pg_constraint
     where conrelid = 'public.calendar_appointments'::regclass
       and conname = 'calendar_appointments_sala_sem_sobreposicao'
  ) then
    alter table public.calendar_appointments
      add constraint calendar_appointments_sala_sem_sobreposicao
      exclude using gist (
        room_id with =,
        tstzrange(starts_at, ends_at, '[)') with &&
      ) where (status in ('pending', 'confirmed', 'declined', 'completed') and external_provider is null);
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- 8. RLS de escrita: qualquer agent+ da organização (ver cabeçalho, item 9)
-- ---------------------------------------------------------------------------
drop policy if exists calendar_appointments_write on public.calendar_appointments;
create policy calendar_appointments_write on public.calendar_appointments
  using (
    public.fn_is_platform_admin()
    or auth.uid() is null
    or (organization_id in (select public.fn_user_org_ids())
        and public.fn_role_at_least(organization_id, 'agent'))
  )
  with check (
    public.fn_is_platform_admin()
    or auth.uid() is null
    or (organization_id in (select public.fn_user_org_ids())
        and public.fn_role_at_least(organization_id, 'agent'))
  );

-- Realtime da grade: a sala nova precisa aparecer em outra aba sem recarregar.
do $$
begin
  if not exists (
    select 1 from pg_publication_tables
     where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'calendar_rooms'
  ) and exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    alter publication supabase_realtime add table public.calendar_rooms;
  end if;
end $$;

comment on table public.calendar_rooms is
  'Sala da clínica — o recurso que um compromisso ocupa (migration 0200). schedule nulo = herda calendar_settings.default_schedule.';
comment on table public.calendar_settings is
  'Configuração da Agenda por organização (migration 0200): horário de funcionamento padrão que as salas herdam.';
comment on table public.calendar_event_type_rooms is
  'Em quais salas cada serviço pode ser feito. Nenhuma linha para o serviço = qualquer sala.';
comment on column public.calendar_appointments.room_id is
  'Sala ocupada (migration 0200). Nulável só por compatibilidade com a imagem antiga do app durante o deploy; o app sempre grava.';
comment on column public.calendar_appointments.owner_user_id is
  'Profissional que atende — OPCIONAL e informativo desde a 0200 (a sala é quem trava o horário).';

notify pgrst, 'reload schema';

-- ---- confirmação automática de agendamento (migration 0201) ----
-- Espelho idempotente da migration 0201; racional completo no arquivo da migration.
-- O kind `appointment_declined` entrou no bloco ÚNICO de agent_inbox_items_kind_check acima (#159), não aqui.
alter table public.whatsapp_template_automations
  add column if not exists timing_kind text not null default 'day_of_8am',
  add column if not exists timing_value integer,
  add column if not exists confirm_button_text text,
  add column if not exists decline_button_text text;

alter table public.whatsapp_template_automations
  drop constraint if exists whatsapp_template_automations_timing_check;
alter table public.whatsapp_template_automations
  add constraint whatsapp_template_automations_timing_check check (
    (timing_kind = 'day_of_8am' and timing_value is null)
    or (timing_kind = 'days_before' and timing_value between 1 and 7)
    or (timing_kind = 'hours_before' and timing_value between 1 and 72)
  );

comment on column public.whatsapp_template_automations.timing_kind is
  'Quando enviar em relação ao compromisso: day_of_8am (no dia, 8h), days_before (N dias antes, 8h), hours_before (N horas antes). Migration 0201.';
comment on column public.whatsapp_template_automations.confirm_button_text is
  'Texto do botão de resposta rápida do modelo que CONFIRMA presença. Preenchido (ou decline) = automação de confirmação.';

-- ---------------------------------------------------------------------------
-- 3. Uma automação ativa por (gatilho, serviço, momento)
-- ---------------------------------------------------------------------------
-- Afrouxa a trava da 0199 (acrescenta colunas à chave): nenhum dado existente
-- a viola, então não há auto-cura a fazer antes.
drop index if exists public.uniq_automacao_ativa_por_servico;
create unique index if not exists uniq_automacao_ativa_por_servico_e_momento
  on public.whatsapp_template_automations (
    organization_id, trigger_kind,
    coalesce(event_type_id, '00000000-0000-0000-0000-000000000000'::uuid),
    timing_kind, coalesce(timing_value, 0)
  )
  where status = 'active';

-- ---------------------------------------------------------------------------
-- 4. O envio sabe qual compromisso e é achado pela mensagem respondida
-- ---------------------------------------------------------------------------
alter table public.whatsapp_template_automation_sends
  add column if not exists appointment_id uuid references public.calendar_appointments(id) on delete set null;

create index if not exists whatsapp_template_automation_sends_external_idx
  on public.whatsapp_template_automation_sends (organization_id, external_id)
  where external_id is not null;

-- ---------------------------------------------------------------------------
-- 6. Quando o cliente respondeu
-- ---------------------------------------------------------------------------
alter table public.calendar_appointments
  add column if not exists client_responded_at timestamptz;

comment on column public.calendar_appointments.client_responded_at is
  'Quando o CLIENTE respondeu à confirmação automática (botão do modelo). Nulo = status mudado pela equipe ou ainda sem resposta. Migration 0201.';

-- ---------------------------------------------------------------------------
-- 5. fn_due_appointment_reminders lê a Agenda (mesma assinatura/saída)
-- ---------------------------------------------------------------------------
create or replace function public.fn_due_appointment_reminders(
  p_organization_id uuid,
  p_automation_id uuid,
  p_now timestamptz default now()
)
returns table (
  lead_id uuid,
  contact_id uuid,
  activity_id uuid,
  scheduled_at timestamptz,
  display_name text
)
language sql
stable
security definer
set search_path to 'public'
as $$
  with minha as (
    select a.event_type_id,
           a.timing_kind,
           coalesce(a.timing_value, 0) as timing_value,
           (a.confirm_button_text is not null or a.decline_button_text is not null) as pede_confirmacao
      from public.whatsapp_template_automations a
     where a.id = p_automation_id and a.organization_id = p_organization_id
  ),
  fuso as (
    select coalesce(
      (select s.default_schedule->>'timezone' from public.calendar_settings s where s.organization_id = p_organization_id),
      'America/Sao_Paulo'
    ) as tz
  ),
  candidatos as (
    -- Só o que ainda vai acontecer, numa janela que cobre o maior "antes" (7 dias).
    select c.id, c.contact_id, c.starts_at, c.event_type_id
      from public.calendar_appointments c
      cross join minha m
     where c.organization_id = p_organization_id
       and c.starts_at > p_now
       and c.starts_at <= p_now + interval '8 days'
       and c.status in ('pending', 'confirmed')
       -- confirmação só faz sentido para quem ainda não confirmou
       and (not m.pede_confirmacao or c.status = 'pending')
  ),
  devidos as (
    select k.*,
           case m.timing_kind
             when 'hours_before' then k.starts_at - make_interval(hours => m.timing_value)
             when 'days_before' then
               (((k.starts_at at time zone f.tz)::date - m.timing_value) + time '08:00') at time zone f.tz
             else
               ((k.starts_at at time zone f.tz)::date + time '08:00') at time zone f.tz
           end as enviar_em
      from candidatos k
      cross join minha m
      cross join fuso f
  )
  select
    (select l.id
       from public.crm_leads l
      where l.organization_id = p_organization_id
        and l.contact_id = d.contact_id
        and l.status = 'open'
      order by l.last_activity_at desc nulls last, l.created_at desc
      limit 1) as lead_id,
    d.contact_id,
    d.id as activity_id,
    d.starts_at as scheduled_at,
    coalesce(ct.display_name, ct.name, ct.phone_number, 'Sem nome') as display_name
  from devidos d
  join public.contacts ct on ct.id = d.contact_id
  where p_now >= d.enviar_em
    and (
      -- automação de UM serviço: só compromissos desse serviço
      (
        (select m.event_type_id from minha m) is not null
        and d.event_type_id = (select m.event_type_id from minha m)
      )
      or
      -- automação de TODOS os serviços: tudo, menos o serviço que tem automação
      -- própria ativa NO MESMO MOMENTO (o específico vence — senão o cliente
      -- receberia as duas mensagens)
      (
        (select m.event_type_id from minha m) is null
        and not exists (
          select 1 from public.whatsapp_template_automations o, minha m
           where o.organization_id = p_organization_id
             and o.trigger_kind = 'appointment_reminder'
             and o.status = 'active'
             and o.event_type_id is not null
             and o.event_type_id = d.event_type_id
             and o.timing_kind = m.timing_kind
             and coalesce(o.timing_value, 0) = m.timing_value
        )
      )
    )
    and not exists (
      select 1 from public.whatsapp_template_automation_sends s
       where s.automation_id = p_automation_id
         and (
           s.occurrence_key = d.id::text
           -- chave antiga (0169/0199): id da atividade `meeting_scheduled` deste compromisso
           or s.occurrence_key in (
             select act.id::text
               from public.crm_lead_activities act
              where act.organization_id = p_organization_id
                and act.source_module = 'agenda.agendamentos'
                and act.source_id::text = d.id::text
           )
         )
    );
$$;

revoke all on function public.fn_due_appointment_reminders(uuid, uuid, timestamptz) from public;
revoke execute on function public.fn_due_appointment_reminders(uuid, uuid, timestamptz) from anon, authenticated;
grant execute on function public.fn_due_appointment_reminders(uuid, uuid, timestamptz) to service_role;


notify pgrst, 'reload schema';

-- ---- pontos de contato do lead: atribuição estruturada (migration 0202) ----
-- Espelho idempotente da migration 0202; racional completo no arquivo da migration.
--
-- Medido em produção (2026-10-27, 90 dias): 611 de 630 leads de anúncio do WhatsApp
-- tinham o anúncio identificado; os 19 leads de landing page não tinham NENHUM dado
-- de origem. E a origem que existia morava em `crm_leads.source_metadata` (JSON solto,
-- sobrescrito quando um clique novo reabre o lead).
--
-- Cada ponto de contato vira uma linha: canal, identificador de clique, UTMs e os IDs
-- de campanha / conjunto / anúncio. Um lead pode ter vários (primeiro e último toque).
-- Os NOMES de campanha/conjunto/anúncio da Meta continuam vindo de
-- `meta_ads_ad_metadata` (resolvidos pela API a partir do ad_id); aqui ficam os nomes
-- que vieram na própria URL (o caminho do Google e de quem não conectou a leitura).
--
-- `canal` e `via` são vocabulário ABERTO (sem CHECK) — vivem em
-- `lib/atribuicao/ponto-de-contato.ts` (constantes CANAL e VIA).
--
-- `crm_leads.source_metadata` continua sendo gravado como antes: o envio ao Meta
-- Conversions API, o dashboard por anúncio e a resolução de hierarquia o leem hoje.

create table if not exists public.lead_touchpoints (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  lead_id uuid not null references public.crm_leads(id) on delete cascade,
  contact_id uuid references public.contacts(id) on delete set null,
  canal text not null,
  via text not null,
  click_id_type text,
  click_id text,
  fbc text,
  fbp text,
  utm_source text,
  utm_medium text,
  utm_campaign text,
  utm_content text,
  utm_term text,
  campaign_id text,
  adset_id text,
  ad_id text,
  campaign_name text,
  adset_name text,
  ad_name text,
  keyword text,
  landing_url text,
  referrer text,
  client_user_agent text,
  extras jsonb not null default '{}'::jsonb,
  occurred_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);

create index if not exists idx_lead_touchpoints_lead
  on public.lead_touchpoints (organization_id, lead_id, occurred_at);
create index if not exists idx_lead_touchpoints_campanha
  on public.lead_touchpoints (organization_id, canal, campaign_id);
create index if not exists idx_lead_touchpoints_anuncio
  on public.lead_touchpoints (organization_id, ad_id);

alter table public.lead_touchpoints enable row level security;

-- Leitura: membros da organização (e o admin de plataforma, como nas demais tabelas
-- de leitura do Meta Ads). Escrita: só o servidor (service_role), sem policy de
-- escrita para usuário — atribuição não é editada à mão.
drop policy if exists tenant_isolation_lead_touchpoints_select on public.lead_touchpoints;
create policy tenant_isolation_lead_touchpoints_select
  on public.lead_touchpoints for select
  using (
    organization_id in (select public.fn_user_org_ids())
    or public.fn_is_platform_admin()
  );

-- Tabela nova nasce concedida a anon pelos default privileges do baseline.
revoke all on public.lead_touchpoints from anon;

-- Histórico: o que já estava em source_metadata vira o primeiro ponto de contato do
-- lead. Idempotente — só lead que ainda não tem nenhum ponto de contato.
insert into public.lead_touchpoints (
  organization_id, lead_id, contact_id, canal, via, click_id_type, click_id,
  fbc, fbp, utm_source, utm_medium, utm_campaign, utm_content, utm_term,
  campaign_id, adset_id, ad_id, keyword, landing_url, extras, occurred_at
)
select
  l.organization_id,
  l.id,
  l.contact_id,
  case
    when m ? 'ad_click_id' or (m ? 'ad_id' and m ? 'ad_headline') then 'meta_ads'
    when m ? 'gclid' or m ? 'gbraid' or m ? 'wbraid' then 'google_ads'
    when m ? 'fbclid' or m ? 'fbc' then 'meta_ads'
    when lower(coalesce(m->>'utm_source', '')) in ('google', 'googleads', 'google_ads', 'adwords', 'gads', 'youtube') then 'google_ads'
    when lower(coalesce(m->>'utm_source', '')) in ('facebook', 'fb', 'meta', 'instagram', 'ig', 'facebook_ads', 'meta_ads') then 'meta_ads'
    when lower(coalesce(m->>'utm_source', '')) in ('tiktok', 'tiktok_ads', 'tt') then 'tiktok_ads'
    else 'outro'
  end,
  case when m ? 'ad_click_id' or (m ? 'ad_id' and m ? 'ad_headline') then 'anuncio_whatsapp' else 'historico' end,
  case
    when m->>'ad_click_id_type' = 'ctwa_clid' then 'ctwa_clid'
    when m ? 'gclid' then 'gclid'
    when m ? 'gbraid' then 'gbraid'
    when m ? 'wbraid' then 'wbraid'
    when m ? 'fbclid' then 'fbclid'
  end,
  coalesce(m->>'ad_click_id', m->>'gclid', m->>'gbraid', m->>'wbraid', m->>'fbclid'),
  m->>'fbc',
  m->>'fbp',
  m->>'utm_source',
  m->>'utm_medium',
  m->>'utm_campaign',
  m->>'utm_content',
  m->>'utm_term',
  m->>'campaign_id',
  coalesce(m->>'adset_id', m->>'adgroup_id'),
  coalesce(m->>'ad_id', m->>'creative'),
  m->>'keyword',
  coalesce(m->>'ad_source_url', m->>'landing_url', m->>'page_url'),
  case when m ? 'ad_headline' then jsonb_build_object('ad_headline', m->>'ad_headline') else '{}'::jsonb end,
  l.created_at
from public.crm_leads l
cross join lateral (select l.source_metadata as m) s
where (
    m ? 'ad_id' or m ? 'ad_click_id' or m ? 'gclid' or m ? 'gbraid' or m ? 'wbraid'
    or m ? 'fbclid' or m ? 'fbc' or m ? 'utm_source' or m ? 'campaign_id'
  )
  and not exists (select 1 from public.lead_touchpoints t where t.lead_id = l.id);

notify pgrst, 'reload schema';

-- ---- cliques no WhatsApp da landing page (migration 0203) ----
-- Espelho idempotente da migration 0203; racional completo no arquivo da migration.
-- Código curto no link do WhatsApp + parâmetros do anúncio, para ligar a conversa ao clique.
-- Escrita só pelo servidor; leitura por membro da organização. Entra ANTES da VARREDURA anon.

create table if not exists public.rastreio_cliques (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  codigo text not null check (codigo ~ '^[A-HJ-NP-Z2-9]{6}$'),
  parametros jsonb not null default '{}'::jsonb,
  landing_url text,
  client_user_agent text,
  created_at timestamptz not null default now(),
  usado_em timestamptz,
  lead_id uuid references public.crm_leads(id) on delete set null,
  constraint rastreio_cliques_codigo_unico unique (organization_id, codigo)
);

create index if not exists idx_rastreio_cliques_org_data
  on public.rastreio_cliques (organization_id, created_at desc);

alter table public.rastreio_cliques enable row level security;

drop policy if exists tenant_isolation_rastreio_cliques_select on public.rastreio_cliques;
create policy tenant_isolation_rastreio_cliques_select
  on public.rastreio_cliques for select
  using (
    organization_id in (select public.fn_user_org_ids())
    or public.fn_is_platform_admin()
  );

revoke all on public.rastreio_cliques from anon;

notify pgrst, 'reload schema';

-- ---- funil de entrada por número conectado (migration 0204) ----
-- Espelho idempotente da migration 0204; racional completo no arquivo da migration.
-- Coluna opcional: NULL = funil padrão da organização. Entra ANTES da VARREDURA anon.

alter table public.channel_sessions
  add column if not exists entry_pipeline_id uuid
    references public.crm_pipelines(id) on delete set null;

notify pgrst, 'reload schema';

-- ---- agenda externa: importação do Belle (migration 0205) ----
-- Espelho idempotente da migration 0205; racional completo no arquivo da migration.
-- Entra ANTES da VARREDURA anon.

-- ---------------------------------------------------------------------------
-- 1. A conexão
-- ---------------------------------------------------------------------------
create table if not exists public.calendar_integrations (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  provider text not null,
  credential_encrypted bytea not null,
  credential_last4 text not null,
  external_account_id text not null,
  external_account_name text,
  default_area_code text,
  status text not null default 'healthy',
  last_error text,
  last_sync_at timestamptz,
  last_sync_stats jsonb not null default '{}'::jsonb,
  initial_sync_done_at timestamptz,
  far_window_index integer not null default 0,
  created_by_user_id uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint calendar_integrations_provider_check check (provider in ('belle')),
  constraint calendar_integrations_status_check check (status in ('healthy', 'invalid', 'error')),
  constraint calendar_integrations_org_provider_unique unique (organization_id, provider)
);

comment on table public.calendar_integrations is
  'Conexão com a agenda de um sistema externo (Belle). Uma por organização e provedor. Migration 0205.';
comment on column public.calendar_integrations.initial_sync_done_at is
  'Fim da primeira importação. Antes disso nada vai para a timeline do negócio: o histórico entra em silêncio.';
comment on column public.calendar_integrations.far_window_index is
  'Rodízio das janelas distantes (a próxima semana é relida a toda rodada; o resto, uma fatia por vez).';

create or replace trigger trg_calendar_integrations_updated_at
  before update on public.calendar_integrations
  for each row execute function public.fn_set_updated_at();

alter table public.calendar_integrations enable row level security;

drop policy if exists calendar_integrations_select on public.calendar_integrations;
drop policy if exists calendar_integrations_write on public.calendar_integrations;

create policy calendar_integrations_select
  on public.calendar_integrations for select
  using (
    organization_id in (select public.fn_user_org_ids())
    or public.fn_is_platform_admin()
  );

create policy calendar_integrations_write
  on public.calendar_integrations
  using (
    public.fn_is_platform_admin()
    or (
      organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'admin')
    )
  )
  with check (
    public.fn_is_platform_admin()
    or (
      organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'admin')
    )
  );

revoke all on public.calendar_integrations from anon;

create or replace view public.calendar_integrations_safe
with (security_invoker = true) as
select id, organization_id, provider, credential_last4, external_account_id, external_account_name,
       default_area_code, status, last_error, last_sync_at, last_sync_stats, initial_sync_done_at,
       created_at, updated_at
  from public.calendar_integrations;

revoke all on public.calendar_integrations_safe from anon;

-- ---------------------------------------------------------------------------
-- 2. De onde veio o compromisso
-- ---------------------------------------------------------------------------
alter table public.calendar_appointments add column if not exists external_provider text;
alter table public.calendar_appointments add column if not exists external_id text;
alter table public.calendar_appointments add column if not exists external_status text;

-- Bloco ÚNICO desta constraint (ver tests/unit/baseline-constraint-reconstruida.test.ts),
-- com o vocabulário final: 'belle' (0205) + 'uno', 'zandu' (0224). Drop + add sempre:
-- o banco que já tem a versão só-'belle' precisa da nova, e a lista nova contém a velha.
alter table public.calendar_appointments drop constraint if exists calendar_appointments_external_provider_check;
alter table public.calendar_appointments
  add constraint calendar_appointments_external_provider_check
  check (external_provider is null or external_provider in ('belle', 'uno', 'zandu'));

create unique index if not exists uniq_calendar_appointments_external
  on public.calendar_appointments (organization_id, external_provider, external_id)
  where external_id is not null;

comment on column public.calendar_appointments.external_provider is
  'Sistema de onde o compromisso foi importado (NULL = marcado no CRM). Importado é somente leitura no CRM. Migration 0205.';
comment on column public.calendar_appointments.external_status is
  'Status como o sistema de origem o nomeia (ex.: "Em Andamento"), além do `status` normalizado.';

-- ---------------------------------------------------------------------------
-- 3. A sala do sistema externo
-- ---------------------------------------------------------------------------
alter table public.calendar_rooms add column if not exists external_provider text;
alter table public.calendar_rooms add column if not exists external_id text;

create unique index if not exists uniq_calendar_rooms_external
  on public.calendar_rooms (organization_id, external_provider, external_id)
  where external_id is not null;

-- 4. A trava de sala (só entre os marcados no CRM) mora no bloco único da migration 0200,
--    acima — uma constraint, um bloco.

notify pgrst, 'reload schema';

-- ---- agenda externa: tipo de serviço do Belle → serviço da Agenda (migration 0206) ----
-- Espelho idempotente da migration 0206; racional completo no arquivo da migration.
-- Entra ANTES da VARREDURA anon.

create table if not exists public.calendar_integration_service_links (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  integration_id uuid not null references public.calendar_integrations(id) on delete cascade,
  external_key text not null,
  external_label text not null,
  event_type_id uuid references public.calendar_event_types(id) on delete set null,
  last_seen_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint calendar_integration_service_links_unique unique (integration_id, external_key)
);

comment on table public.calendar_integration_service_links is
  'Tipo de serviço do sistema externo (Belle) → serviço da Agenda. Linha criada pela sincronização; a ligação, pela tela. Migration 0206.';

create index if not exists idx_calendar_integration_service_links_org
  on public.calendar_integration_service_links (organization_id);

create or replace trigger trg_calendar_integration_service_links_updated_at
  before update on public.calendar_integration_service_links
  for each row execute function public.fn_set_updated_at();

alter table public.calendar_integration_service_links enable row level security;

drop policy if exists calendar_integration_service_links_select on public.calendar_integration_service_links;
drop policy if exists calendar_integration_service_links_write on public.calendar_integration_service_links;

create policy calendar_integration_service_links_select
  on public.calendar_integration_service_links for select
  using (
    organization_id in (select public.fn_user_org_ids())
    or public.fn_is_platform_admin()
  );

create policy calendar_integration_service_links_write
  on public.calendar_integration_service_links
  using (
    public.fn_is_platform_admin()
    or (
      organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'admin')
    )
  )
  with check (
    public.fn_is_platform_admin()
    or (
      organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'admin')
    )
  );

revoke all on public.calendar_integration_service_links from anon;

alter table public.calendar_appointments add column if not exists external_service_key text;

comment on column public.calendar_appointments.external_service_key is
  'Chave do tipo de serviço no sistema de origem (ver calendar_integration_service_links). Migration 0206.';

create index if not exists idx_calendar_appointments_external_service_key
  on public.calendar_appointments (organization_id, external_provider, external_service_key)
  where external_service_key is not null;

notify pgrst, 'reload schema';

-- ---- inbox: leitura de conversas sem função por linha (migration 0207) ----
-- Espelho idempotente da migration 0207; racional completo no arquivo da migration.
-- Entra ANTES da VARREDURA anon.

create or replace function public.fn_user_conv_scopes()
returns table (organization_id uuid, role text, visibility text)
language sql
stable
security definer
set search_path to 'public'
as $$
  select uo.organization_id,
         uo.role,
         coalesce(o.settings->>'visibility_mode', 'own_and_unassigned')
    from public.user_organizations uo
    join public.organizations o on o.id = uo.organization_id
   where uo.user_id = auth.uid()
     and uo.revoked_at is null;
$$;

revoke execute on function public.fn_user_conv_scopes() from public, anon;
grant  execute on function public.fn_user_conv_scopes() to authenticated, service_role;

drop policy if exists "conversations_select" on public.conversations;
create policy "conversations_select" on public.conversations
  for select using (
    (select public.fn_is_platform_admin())
    or organization_id in (
      select s.organization_id from public.fn_user_conv_scopes() s
       where s.role in ('viewer', 'manager', 'admin') or s.visibility = 'all'
    )
    or (
      assigned_to_user_id = (select auth.uid())
      and organization_id in (select s.organization_id from public.fn_user_conv_scopes() s)
    )
    or (
      assigned_to_user_id is null
      and organization_id in (
        select s.organization_id from public.fn_user_conv_scopes() s
         where s.visibility = 'own_and_unassigned'
      )
    )
  );

create index if not exists idx_conversations_org_assignee_last_msg
  on public.conversations (organization_id, assigned_to_user_id, last_message_at desc nulls last)
  where assigned_to_user_id is not null;

notify pgrst, 'reload schema';


-- ---- Kanban e contagens do inbox sem função por linha (migration 0208) ----
-- Espelho idempotente da migration 0208; racional completo no arquivo da migration.
-- Depende de fn_user_conv_scopes() (0207), definida no bloco acima. Entra ANTES da VARREDURA anon.

drop policy if exists "crm_leads_select" on public.crm_leads;
create policy "crm_leads_select" on public.crm_leads
  for select using (
    (select public.fn_is_platform_admin())
    or organization_id in (
      select s.organization_id from public.fn_user_conv_scopes() s
       where s.role in ('viewer', 'manager', 'admin') or s.visibility = 'all'
    )
    or (
      owner_user_id = (select auth.uid())
      and organization_id in (select s.organization_id from public.fn_user_conv_scopes() s)
    )
    or (
      owner_user_id is null
      and organization_id in (
        select s.organization_id from public.fn_user_conv_scopes() s
         where s.visibility = 'own_and_unassigned'
      )
    )
  );

create or replace function public.fn_conversation_counts(
  p_org uuid,
  p_channel_session_id uuid,
  p_terminal_statuses text[]
)
returns table (unassigned bigint, mine bigint, total bigint)
language sql
stable
security invoker
set search_path to 'public'
as $$
  select
    count(*) filter (where c.assigned_to_user_id is null and c.status = 'open'),
    count(*) filter (where c.assigned_to_user_id = auth.uid()
                       and not (c.status = any (p_terminal_statuses))),
    count(*)
  from public.conversations c
  where c.organization_id = p_org
    and (p_channel_session_id is null or c.channel_session_id = p_channel_session_id);
$$;

revoke execute on function public.fn_conversation_counts(uuid, uuid, text[]) from public, anon;
grant  execute on function public.fn_conversation_counts(uuid, uuid, text[]) to authenticated, service_role;

notify pgrst, 'reload schema';


-- ---- Importação de contatos + tags dos contatos (migration 0210) ----
-- Espelho idempotente da migration 0210 (create or replace); racional completo no arquivo da migration.
-- Entra ANTES da VARREDURA anon.
-- 0210 — Importação de contatos por planilha + lista de tags dos contatos.
--
-- POR QUÊ: campanhas pela API oficial para clientes da base que ainda não estão
-- no CRM (B'Laser, 2026-11-02). A campanha por tag já lê `contacts.tags`
-- (`lib/campaigns/audience.ts`), então o que falta é pôr a base no CRM com tag —
-- SEM criar lead no Kanban: importar contato não é abrir demanda.
--
-- ─── fn_importar_contatos ────────────────────────────────────────────────────
-- Uma leitura+escrita por lote (até 500 linhas), em vez de 500 idas ao banco.
-- `security invoker`: roda com o JWT de quem importa, e a RLS de `contacts`
-- (tenant_isolation_contacts_all) continua barrando outra organização mesmo que
-- `p_org` viesse errado. O papel mínimo (manager) é conferido na rota.
--
-- Regras, todas no sentido de NÃO estragar dado existente:
--   - a pessoa é achada pelo telefone em QUALQUER variante do 9º dígito
--     (`variantes`, calculadas por `phoneLookupVariants` no TypeScript) — o
--     WhatsApp grava muito celular sem o 9, e sem isto a base viraria duplicata;
--   - contato existente: tags SOMADAS (nunca trocadas); nome só preenchido se
--     vazio (ou igual ao telefone, que é o que o CRM grava sem nome); e-mail só
--     se vazio e livre; `is_blocked` NUNCA mexido — quem pediu para sair continua
--     fora de toda campanha (`audience.ts` exclui bloqueado);
--   - consentimento de marketing só é gravado onde não há registro (nem concedido,
--     nem revogado) — um "não" anterior nunca vira "sim" por importação;
--   - contato anonimizado (LGPD) é ignorado: não volta a ter dado;
--   - e-mail que já pertence a outro contato é descartado da linha (o contato
--     entra sem ele) em vez de derrubar o lote no índice único.
--
-- Nenhum evento por contato de propósito: `contact.tag_added` alimenta o motor de
-- automações e os webhooks de saída, e uma importação de 5.000 linhas viraria
-- 5.000 disparos. O registro é o audit `contacts.imported`, um por lote.

create or replace function public.fn_importar_contatos(
  p_org uuid,
  p_linhas jsonb,
  p_tags text[],
  p_consentir boolean,
  p_origem jsonb
)
returns table (linha int, resultado text, motivo text, contact_id uuid)
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
declare
  r jsonb;
  v_agora timestamptz := now();
  v_tags text[];
  v_variantes text[];
  v_nome text;
  v_email text;
  v_existente record;
  v_consent_marketing jsonb := jsonb_build_object(
    'granted_at', v_agora, 'source', 'import', 'version', null
  );
begin
  for r in select value from jsonb_array_elements(coalesce(p_linhas, '[]'::jsonb)) loop
    linha := (r->>'linha')::int;
    resultado := null;
    motivo := null;
    contact_id := null;

    v_variantes := array(select jsonb_array_elements_text(coalesce(r->'variantes', '[]'::jsonb)));
    v_nome := nullif(btrim(coalesce(r->>'nome', '')), '');
    v_email := nullif(btrim(coalesce(r->>'email', '')), '');
    v_tags := array(
      select distinct t
        from unnest(
          coalesce(p_tags, '{}'::text[])
          || array(select jsonb_array_elements_text(coalesce(r->'tags', '[]'::jsonb)))
        ) as t
       where btrim(t) <> ''
    );

    if r->>'telefone' is null or cardinality(v_variantes) = 0 then
      resultado := 'ignorado';
      motivo := 'telefone_invalido';
      return next;
      continue;
    end if;

    -- E-mail de outra pessoa não entra: o índice único derrubaria a linha.
    if v_email is not null and exists (
      select 1 from public.contacts c
       where c.organization_id = p_org
         and c.is_merged_into is null
         and c.email_normalized = lower(v_email)
         and not (c.phone_number = any (v_variantes))
    ) then
      v_email := null;
    end if;

    select c.id, c.is_anonymized, c.is_blocked, c.phone_number, c.name, c.display_name, c.email, c.consent
      into v_existente
      from public.contacts c
     where c.organization_id = p_org
       and c.is_merged_into is null
       and c.phone_number = any (v_variantes)
     order by (c.phone_number = r->>'telefone') desc, c.created_at
     limit 1;

    if found then
      contact_id := v_existente.id;
      if coalesce(v_existente.is_anonymized, false) then
        resultado := 'ignorado';
        motivo := 'anonimizado';
        return next;
        continue;
      end if;

      update public.contacts c
         set tags = array(select distinct t from unnest(coalesce(c.tags, '{}'::text[]) || v_tags) as t),
             display_name = case
               when nullif(btrim(coalesce(c.display_name, '')), '') is null then coalesce(v_nome, c.display_name)
               else c.display_name end,
             name = case
               when nullif(btrim(coalesce(c.name, '')), '') is null or c.name = c.phone_number then coalesce(v_nome, c.name)
               else c.name end,
             email = case when c.email is null then v_email else c.email end,
             consent = case
               when p_consentir
                and coalesce(c.consent->'marketing'->>'granted_at', '') = ''
                and coalesce(c.consent->'marketing'->>'revoked_at', '') = ''
               then coalesce(c.consent, '{}'::jsonb) || jsonb_build_object('marketing', v_consent_marketing)
               else c.consent end,
             updated_at = v_agora
       where c.id = v_existente.id;

      resultado := 'atualizado';
      -- Avisado à tela: está no CRM com a tag, mas campanha nenhuma chega nele.
      if coalesce(v_existente.is_blocked, false) then motivo := 'bloqueado'; end if;
      return next;
      continue;
    end if;

    begin
      insert into public.contacts (
        organization_id, phone_number, name, display_name, email, tags,
        source, source_metadata, consent, created_by_user_id
      ) values (
        p_org, r->>'telefone', v_nome, v_nome, v_email, v_tags,
        'import', coalesce(p_origem, '{}'::jsonb),
        case when p_consentir then jsonb_build_object('marketing', v_consent_marketing) else '{}'::jsonb end,
        auth.uid()
      )
      returning id into contact_id;
      resultado := 'criado';
    exception when unique_violation then
      -- Outra importação (ou o WhatsApp) criou o mesmo telefone no meio deste lote.
      resultado := 'ignorado';
      motivo := 'duplicado';
    end;
    return next;
  end loop;
end;
$$;

revoke execute on function public.fn_importar_contatos(uuid, jsonb, text[], boolean, jsonb) from public, anon;
grant  execute on function public.fn_importar_contatos(uuid, jsonb, text[], boolean, jsonb) to authenticated, service_role;

-- ─── fn_tags_dos_contatos ────────────────────────────────────────────────────
-- Todas as tags da organização com quantos contatos têm cada uma. Antes, o filtro
-- de Contatos montava a lista só com os 50 contatos carregados na tela — tag de
-- uma base importada não aparecia — e a campanha pedia a tag digitada à mão,
-- onde "VIP" e "vip" são públicos diferentes. `security invoker`: RLS do chamador.
create or replace function public.fn_tags_dos_contatos(p_org uuid)
returns table (tag text, total bigint)
language sql
stable
security invoker
set search_path = public, pg_temp
as $$
  select t as tag, count(*) as total
    from public.contacts c
    cross join lateral unnest(c.tags) as t
   where c.organization_id = p_org
     and c.is_merged_into is null
   group by t
   order by count(*) desc, t;
$$;

revoke execute on function public.fn_tags_dos_contatos(uuid) from public, anon;
grant  execute on function public.fn_tags_dos_contatos(uuid) to authenticated, service_role;

notify pgrst, 'reload schema';


-- ---- um aviso por paciente e dia (migration 0211) ----
-- Espelho idempotente da migration 0211; racional completo no arquivo da migration.
-- Fica ACIMA do bloco VARREDURA anon (cria funções; a varredura só cura o que vem antes dela).
create or replace function public.fn_grupo_do_agendamento(
  p_organization_id uuid,
  p_automation_id uuid,
  p_appointment_id uuid
)
returns table (
  id uuid,
  starts_at timestamptz,
  status text
)
language sql
stable
security definer
set search_path to 'public'
as $$
  with minha as (
    select a.event_type_id,
           a.timing_kind,
           coalesce(a.timing_value, 0) as timing_value
      from public.whatsapp_template_automations a
     where a.id = p_automation_id and a.organization_id = p_organization_id
  ),
  fuso as (
    select coalesce(
      (select s.default_schedule->>'timezone' from public.calendar_settings s where s.organization_id = p_organization_id),
      'America/Sao_Paulo'
    ) as tz
  ),
  base as (
    select c.contact_id, (c.starts_at at time zone f.tz)::date as dia
      from public.calendar_appointments c
      cross join fuso f
     where c.organization_id = p_organization_id and c.id = p_appointment_id
  )
  select c.id, c.starts_at, c.status
    from public.calendar_appointments c
    cross join fuso f
    cross join base b
    cross join minha m
   where c.organization_id = p_organization_id
     and c.contact_id = b.contact_id
     and (c.starts_at at time zone f.tz)::date = b.dia
     and c.status <> 'cancelled'
     and (
       -- automação de UM serviço: só os desse serviço
       (m.event_type_id is not null and c.event_type_id = m.event_type_id)
       or
       -- automação de TODOS os serviços: tudo, menos o serviço que tem automação
       -- própria ativa no MESMO momento (o específico vence)
       (
         m.event_type_id is null
         and not exists (
           select 1 from public.whatsapp_template_automations o
            where o.organization_id = p_organization_id
              and o.trigger_kind = 'appointment_reminder'
              and o.status = 'active'
              and o.event_type_id is not null
              and o.event_type_id = c.event_type_id
              and o.timing_kind = m.timing_kind
              and coalesce(o.timing_value, 0) = m.timing_value
         )
       )
     )
   order by c.starts_at, c.id;
$$;

revoke all on function public.fn_grupo_do_agendamento(uuid, uuid, uuid) from public;
revoke execute on function public.fn_grupo_do_agendamento(uuid, uuid, uuid) from anon, authenticated;
grant execute on function public.fn_grupo_do_agendamento(uuid, uuid, uuid) to service_role;

-- ---------------------------------------------------------------------------
-- 2. fn_due_appointment_reminders — só o líder de cada grupo
-- ---------------------------------------------------------------------------
create or replace function public.fn_due_appointment_reminders(
  p_organization_id uuid,
  p_automation_id uuid,
  p_now timestamptz default now()
)
returns table (
  lead_id uuid,
  contact_id uuid,
  activity_id uuid,
  scheduled_at timestamptz,
  display_name text
)
language sql
stable
security definer
set search_path to 'public'
as $$
  with minha as (
    select a.event_type_id,
           a.timing_kind,
           coalesce(a.timing_value, 0) as timing_value,
           (a.confirm_button_text is not null or a.decline_button_text is not null) as pede_confirmacao
      from public.whatsapp_template_automations a
     where a.id = p_automation_id and a.organization_id = p_organization_id
  ),
  fuso as (
    select coalesce(
      (select s.default_schedule->>'timezone' from public.calendar_settings s where s.organization_id = p_organization_id),
      'America/Sao_Paulo'
    ) as tz
  ),
  janela as (
    -- Os agendamentos NÃO cancelados do escopo desta automação, a partir de 1 dia
    -- atrás (para enxergar o irmão que já começou) até o maior "antes" (7 dias).
    select c.id, c.contact_id, c.starts_at, c.event_type_id, c.status,
           (c.starts_at at time zone f.tz)::date as dia
      from public.calendar_appointments c
      cross join fuso f
      cross join minha m
     where c.organization_id = p_organization_id
       and c.status <> 'cancelled'
       and c.starts_at > p_now - interval '1 day'
       and c.starts_at <= p_now + interval '8 days'
       and (
         (m.event_type_id is not null and c.event_type_id = m.event_type_id)
         or
         (
           m.event_type_id is null
           and not exists (
             select 1 from public.whatsapp_template_automations o
              where o.organization_id = p_organization_id
                and o.trigger_kind = 'appointment_reminder'
                and o.status = 'active'
                and o.event_type_id is not null
                and o.event_type_id = c.event_type_id
                and o.timing_kind = m.timing_kind
                and coalesce(o.timing_value, 0) = m.timing_value
           )
         )
       )
  ),
  lideres as (
    -- O líder é o primeiro do dia do paciente. Os outros nunca geram mensagem.
    select j.*,
           row_number() over (partition by j.contact_id, j.dia order by j.starts_at, j.id) as posicao
      from janela j
  ),
  candidatos as (
    select l.id, l.contact_id, l.starts_at
      from lideres l
      cross join minha m
     where l.posicao = 1
       and l.starts_at > p_now
       and l.status in ('pending', 'confirmed')
       -- confirmação só faz sentido para quem ainda não confirmou
       and (not m.pede_confirmacao or l.status = 'pending')
  ),
  devidos as (
    select k.*,
           case m.timing_kind
             when 'hours_before' then k.starts_at - make_interval(hours => m.timing_value)
             when 'days_before' then
               (((k.starts_at at time zone f.tz)::date - m.timing_value) + time '08:00') at time zone f.tz
             else
               ((k.starts_at at time zone f.tz)::date + time '08:00') at time zone f.tz
           end as enviar_em
      from candidatos k
      cross join minha m
      cross join fuso f
  )
  select
    (select l.id
       from public.crm_leads l
      where l.organization_id = p_organization_id
        and l.contact_id = d.contact_id
        and l.status = 'open'
      order by l.last_activity_at desc nulls last, l.created_at desc
      limit 1) as lead_id,
    d.contact_id,
    d.id as activity_id,
    d.starts_at as scheduled_at,
    coalesce(ct.display_name, ct.name, ct.phone_number, 'Sem nome') as display_name
  from devidos d
  join public.contacts ct on ct.id = d.contact_id
  where p_now >= d.enviar_em
    and not exists (
      select 1 from public.whatsapp_template_automation_sends s
       where s.automation_id = p_automation_id
         and (
           s.occurrence_key = d.id::text
           -- chave antiga (0169/0199): id da atividade `meeting_scheduled` deste compromisso
           or s.occurrence_key in (
             select act.id::text
               from public.crm_lead_activities act
              where act.organization_id = p_organization_id
                and act.source_module = 'agenda.agendamentos'
                and act.source_id::text = d.id::text
           )
         )
    );
$$;

revoke all on function public.fn_due_appointment_reminders(uuid, uuid, timestamptz) from public;
revoke execute on function public.fn_due_appointment_reminders(uuid, uuid, timestamptz) from anon, authenticated;
grant execute on function public.fn_due_appointment_reminders(uuid, uuid, timestamptz) to service_role;

notify pgrst, 'reload schema';

-- ---- fn_due_appointment_reminders sem varredura por envio (migration 0212) ----
-- Espelho idempotente da migration 0212; racional (timeout de 8 s do PostgREST) no arquivo dela.
create or replace function public.fn_due_appointment_reminders(
  p_organization_id uuid,
  p_automation_id uuid,
  p_now timestamptz default now()
)
returns table (
  lead_id uuid,
  contact_id uuid,
  activity_id uuid,
  scheduled_at timestamptz,
  display_name text
)
language sql
stable
security definer
set search_path to 'public'
as $$
  with minha as (
    select a.event_type_id,
           a.timing_kind,
           coalesce(a.timing_value, 0) as timing_value,
           (a.confirm_button_text is not null or a.decline_button_text is not null) as pede_confirmacao
      from public.whatsapp_template_automations a
     where a.id = p_automation_id and a.organization_id = p_organization_id
  ),
  fuso as (
    select coalesce(
      (select s.default_schedule->>'timezone' from public.calendar_settings s where s.organization_id = p_organization_id),
      'America/Sao_Paulo'
    ) as tz
  ),
  janela as (
    -- Os agendamentos NÃO cancelados do escopo desta automação, a partir de 1 dia
    -- atrás (para enxergar o irmão que já começou) até o maior "antes" (7 dias).
    select c.id, c.contact_id, c.starts_at, c.event_type_id, c.status,
           (c.starts_at at time zone f.tz)::date as dia
      from public.calendar_appointments c
      cross join fuso f
      cross join minha m
     where c.organization_id = p_organization_id
       and c.status <> 'cancelled'
       and c.starts_at > p_now - interval '1 day'
       and c.starts_at <= p_now + interval '8 days'
       and (
         (m.event_type_id is not null and c.event_type_id = m.event_type_id)
         or
         (
           m.event_type_id is null
           and not exists (
             select 1 from public.whatsapp_template_automations o
              where o.organization_id = p_organization_id
                and o.trigger_kind = 'appointment_reminder'
                and o.status = 'active'
                and o.event_type_id is not null
                and o.event_type_id = c.event_type_id
                and o.timing_kind = m.timing_kind
                and coalesce(o.timing_value, 0) = m.timing_value
           )
         )
       )
  ),
  lideres as (
    -- O líder é o primeiro do dia do paciente. Os outros nunca geram mensagem.
    select j.*,
           row_number() over (partition by j.contact_id, j.dia order by j.starts_at, j.id) as posicao
      from janela j
  ),
  candidatos as (
    select l.id, l.contact_id, l.starts_at
      from lideres l
      cross join minha m
     where l.posicao = 1
       and l.starts_at > p_now
       and l.status in ('pending', 'confirmed')
       -- confirmação só faz sentido para quem ainda não confirmou
       and (not m.pede_confirmacao or l.status = 'pending')
  ),
  devidos as (
    select k.*,
           case m.timing_kind
             when 'hours_before' then k.starts_at - make_interval(hours => m.timing_value)
             when 'days_before' then
               (((k.starts_at at time zone f.tz)::date - m.timing_value) + time '08:00') at time zone f.tz
             else
               ((k.starts_at at time zone f.tz)::date + time '08:00') at time zone f.tz
           end as enviar_em
      from candidatos k
      cross join minha m
      cross join fuso f
  ),
  chaves_enviadas as (
    -- Tudo o que esta automação já mandou (chave nova: id do compromisso).
    select s.occurrence_key as chave
      from public.whatsapp_template_automation_sends s
     where s.automation_id = p_automation_id
  ),
  chaves_antigas as (
    -- Chave antiga (0169/0199): o envio gravou o id da atividade `meeting_scheduled`;
    -- o compromisso correspondente é `source_id`. Calculado uma vez, só para os
    -- envios que existem — não uma vez por candidato.
    select act.source_id::text as chave
      from public.crm_lead_activities act
      join chaves_enviadas e on e.chave = act.id::text
     where act.organization_id = p_organization_id
       and act.source_module = 'agenda.agendamentos'
  )
  select
    (select l.id
       from public.crm_leads l
      where l.organization_id = p_organization_id
        and l.contact_id = d.contact_id
        and l.status = 'open'
      order by l.last_activity_at desc nulls last, l.created_at desc
      limit 1) as lead_id,
    d.contact_id,
    d.id as activity_id,
    d.starts_at as scheduled_at,
    coalesce(ct.display_name, ct.name, ct.phone_number, 'Sem nome') as display_name
  from devidos d
  join public.contacts ct on ct.id = d.contact_id
  where p_now >= d.enviar_em
    and not exists (select 1 from chaves_enviadas e where e.chave = d.id::text)
    and not exists (select 1 from chaves_antigas a where a.chave = d.id::text);
$$;

revoke all on function public.fn_due_appointment_reminders(uuid, uuid, timestamptz) from public;
revoke execute on function public.fn_due_appointment_reminders(uuid, uuid, timestamptz) from anon, authenticated;
grant execute on function public.fn_due_appointment_reminders(uuid, uuid, timestamptz) to service_role;

notify pgrst, 'reload schema';

-- ---- aviso "dias antes" nunca no domingo (migration 0213) ----
-- Espelho idempotente da migration 0213; racional (agenda de segunda confirmada no sábado) no arquivo dela.
create or replace function public.fn_due_appointment_reminders(
  p_organization_id uuid,
  p_automation_id uuid,
  p_now timestamptz default now()
)
returns table (
  lead_id uuid,
  contact_id uuid,
  activity_id uuid,
  scheduled_at timestamptz,
  display_name text
)
language sql
stable
security definer
set search_path to 'public'
as $$
  with minha as (
    select a.event_type_id,
           a.timing_kind,
           coalesce(a.timing_value, 0) as timing_value,
           (a.confirm_button_text is not null or a.decline_button_text is not null) as pede_confirmacao
      from public.whatsapp_template_automations a
     where a.id = p_automation_id and a.organization_id = p_organization_id
  ),
  fuso as (
    select coalesce(
      (select s.default_schedule->>'timezone' from public.calendar_settings s where s.organization_id = p_organization_id),
      'America/Sao_Paulo'
    ) as tz
  ),
  janela as (
    -- Os agendamentos NÃO cancelados do escopo desta automação, a partir de 1 dia
    -- atrás (para enxergar o irmão que já começou) até o maior "antes" (7 dias).
    select c.id, c.contact_id, c.starts_at, c.event_type_id, c.status,
           (c.starts_at at time zone f.tz)::date as dia
      from public.calendar_appointments c
      cross join fuso f
      cross join minha m
     where c.organization_id = p_organization_id
       and c.status <> 'cancelled'
       and c.starts_at > p_now - interval '1 day'
       and c.starts_at <= p_now + interval '8 days'
       and (
         (m.event_type_id is not null and c.event_type_id = m.event_type_id)
         or
         (
           m.event_type_id is null
           and not exists (
             select 1 from public.whatsapp_template_automations o
              where o.organization_id = p_organization_id
                and o.trigger_kind = 'appointment_reminder'
                and o.status = 'active'
                and o.event_type_id is not null
                and o.event_type_id = c.event_type_id
                and o.timing_kind = m.timing_kind
                and coalesce(o.timing_value, 0) = m.timing_value
           )
         )
       )
  ),
  lideres as (
    -- O líder é o primeiro do dia do paciente. Os outros nunca geram mensagem.
    select j.*,
           row_number() over (partition by j.contact_id, j.dia order by j.starts_at, j.id) as posicao
      from janela j
  ),
  candidatos as (
    select l.id, l.contact_id, l.starts_at
      from lideres l
      cross join minha m
     where l.posicao = 1
       and l.starts_at > p_now
       and l.status in ('pending', 'confirmed')
       -- confirmação só faz sentido para quem ainda não confirmou
       and (not m.pede_confirmacao or l.status = 'pending')
  ),
  devidos as (
    select k.*,
           case m.timing_kind
             when 'hours_before' then k.starts_at - make_interval(hours => m.timing_value)
             when 'days_before' then
               -- Nunca no domingo: se o dia do aviso cair num domingo, vai para o sábado
               -- (agenda de segunda confirmada no sábado). Domingo = dow 0.
               (((k.starts_at at time zone f.tz)::date - m.timing_value
                 - case when extract(dow from ((k.starts_at at time zone f.tz)::date - m.timing_value)) = 0
                        then 1 else 0 end)
                 + time '08:00') at time zone f.tz
             else
               ((k.starts_at at time zone f.tz)::date + time '08:00') at time zone f.tz
           end as enviar_em
      from candidatos k
      cross join minha m
      cross join fuso f
  ),
  chaves_enviadas as (
    -- Tudo o que esta automação já mandou (chave nova: id do compromisso).
    select s.occurrence_key as chave
      from public.whatsapp_template_automation_sends s
     where s.automation_id = p_automation_id
  ),
  chaves_antigas as (
    -- Chave antiga (0169/0199): o envio gravou o id da atividade `meeting_scheduled`;
    -- o compromisso correspondente é `source_id`. Calculado uma vez, só para os
    -- envios que existem — não uma vez por candidato.
    select act.source_id::text as chave
      from public.crm_lead_activities act
      join chaves_enviadas e on e.chave = act.id::text
     where act.organization_id = p_organization_id
       and act.source_module = 'agenda.agendamentos'
  )
  select
    (select l.id
       from public.crm_leads l
      where l.organization_id = p_organization_id
        and l.contact_id = d.contact_id
        and l.status = 'open'
      order by l.last_activity_at desc nulls last, l.created_at desc
      limit 1) as lead_id,
    d.contact_id,
    d.id as activity_id,
    d.starts_at as scheduled_at,
    coalesce(ct.display_name, ct.name, ct.phone_number, 'Sem nome') as display_name
  from devidos d
  join public.contacts ct on ct.id = d.contact_id
  where p_now >= d.enviar_em
    and not exists (select 1 from chaves_enviadas e where e.chave = d.id::text)
    and not exists (select 1 from chaves_antigas a where a.chave = d.id::text);
$$;

revoke all on function public.fn_due_appointment_reminders(uuid, uuid, timestamptz) from public;
revoke execute on function public.fn_due_appointment_reminders(uuid, uuid, timestamptz) from anon, authenticated;
grant execute on function public.fn_due_appointment_reminders(uuid, uuid, timestamptz) to service_role;

notify pgrst, 'reload schema';

-- ---- link da campanha: função do clique (migration 0216) ----
-- Espelho idempotente da migration 0216. Fica ANTES da varredura de anon (é função);
-- a tabela vem no fim do apêndice, depois de whatsapp_campaigns (0167).
-- Conta o clique e devolve o destino, numa ida só e sem corrida entre cliques.
-- `null` = código desconhecido. plpgsql (não sql) porque o corpo só é resolvido na
-- execução: no baseline a função vem antes da tabela (precisa ficar antes da
-- varredura de anon, e a tabela depende de whatsapp_campaigns, criada depois dela).
create or replace function public.fn_registrar_clique_do_link(p_codigo text)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_destino text;
begin
  update public.whatsapp_campaign_links
     set cliques = cliques + 1,
         ultimo_clique_at = now()
   where codigo = p_codigo
  returning destino into v_destino;
  return v_destino;
end;
$$;

revoke execute on function public.fn_registrar_clique_do_link(text) from public, anon;
revoke execute on function public.fn_registrar_clique_do_link(text) from authenticated;
grant execute on function public.fn_registrar_clique_do_link(text) to service_role;

-- ---- resultado da campanha: função do painel (migration 0218) ----
-- Espelho idempotente da migration 0218. Fica ANTES da varredura de anon (é função);
-- as colunas vêm no fim do apêndice, depois de whatsapp_campaigns (0167). plpgsql: o
-- corpo só é resolvido na execução, e as tabelas de campanha são criadas depois daqui.
create or replace function public.fn_resultado_da_campanha(
  p_org uuid,
  p_campaign uuid,
  p_desde timestamptz default null
)
returns jsonb
language plpgsql
stable
set search_path = public
as $$
declare
  v_resultado jsonb;
begin
  with env as (
    select r.status as r_status,
           r.error_message,
           r.sent_at,
           r.contact_id,
           m.status as m_status,
           m.conversation_id,
           m.metadata
      from public.whatsapp_campaign_recipients r
      left join public.messages m
        on m.organization_id = r.organization_id
       and m.external_id = r.external_id
     where r.campaign_id = p_campaign
       and r.organization_id = p_org
       and (p_desde is null or r.sent_at >= p_desde)
  ),
  marcado as (
    select e.*,
           case
             when e.r_status = 'failed' then
               coalesce(
                 substring(e.error_message from '^meta_([0-9]+)'),
                 case when e.error_message like 'template_not_approved%' then 'modelo_nao_aprovado' end,
                 'outro'
               )
             when e.r_status = 'sent' and e.m_status = 'failed' then
               coalesce(e.metadata->>'failure_code', 'outro')
           end as codigo_falha,
           (e.r_status = 'sent' and exists (
              select 1 from public.messages i
               where i.conversation_id = e.conversation_id
                 and i.direction = 'inbound'
                 and i.sent_at >= e.sent_at
                 and i.sent_at < e.sent_at + interval '72 hours'
           )) as respondeu,
           (e.r_status = 'sent' and exists (
              select 1 from public.contacts c
               where c.id = e.contact_id
                 and c.is_blocked
                 and c.blocked_reason = 'stop_keyword'
                 and c.blocked_at >= e.sent_at
                 and c.blocked_at < e.sent_at + interval '72 hours'
           )) as saiu
      from env e
  )
  select jsonb_build_object(
           'total', count(*),
           'pendentes', count(*) filter (where r_status in ('pending', 'sending')),
           'aceitas', count(*) filter (where r_status = 'sent'),
           'entregues', count(*) filter (where r_status = 'sent' and m_status in ('delivered', 'read')),
           'lidas', count(*) filter (where r_status = 'sent' and m_status = 'read'),
           'respostas', count(*) filter (where respondeu),
           'saidas', count(*) filter (where saiu),
           'falhas', count(*) filter (where codigo_falha is not null),
           'falhas_por_codigo', coalesce(
             (select jsonb_object_agg(codigo_falha, n)
                from (select codigo_falha, count(*) as n
                        from marcado
                       where codigo_falha is not null
                       group by codigo_falha) f),
             '{}'::jsonb)
         )
    into v_resultado
    from marcado;
  return v_resultado;
end;
$$;

revoke execute on function public.fn_resultado_da_campanha(uuid, uuid, timestamptz) from public, anon;
revoke execute on function public.fn_resultado_da_campanha(uuid, uuid, timestamptz) from authenticated;
grant execute on function public.fn_resultado_da_campanha(uuid, uuid, timestamptz) to service_role;

-- ---- confirmação de agendamento: dedup só pelo envio (migrations 0219 + 0221) ----
-- Espelho idempotente. Fica ANTES da varredura de anon (são funções). A 0219 (CTEs
-- `materialized`, ainda lendo crm_lead_activities) foi substituída pela 0221 no
-- mesmo dia, então o baseline leva só a versão final: a consulta de devidos olha
-- SÓ whatsapp_template_automation_sends, e os envios de chave antiga ganham o
-- appointment_id pelo vínculo abaixo (chamado no fim do apêndice, depois do índice).
create or replace function public.fn_vincular_envios_antigos_ao_compromisso()
returns integer
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_a integer;
  v_b integer;
begin
  update public.whatsapp_template_automation_sends s
     set appointment_id = act.source_id
    from public.crm_lead_activities act
   where s.appointment_id is null
     and s.occurrence_key ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
     and act.id = s.occurrence_key::uuid
     and act.organization_id = s.organization_id
     and act.source_module = 'agenda.agendamentos'
     and act.source_id is not null
     and exists (select 1 from public.calendar_appointments c where c.id = act.source_id);
  get diagnostics v_a = row_count;

  update public.whatsapp_template_automation_sends s
     set appointment_id = c.id
    from public.calendar_appointments c
   where s.appointment_id is null
     and s.occurrence_key ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
     and c.id = s.occurrence_key::uuid
     and c.organization_id = s.organization_id;
  get diagnostics v_b = row_count;

  return v_a + v_b;
end;
$$;

revoke all on function public.fn_vincular_envios_antigos_ao_compromisso() from public;
revoke execute on function public.fn_vincular_envios_antigos_ao_compromisso() from anon, authenticated;
grant execute on function public.fn_vincular_envios_antigos_ao_compromisso() to service_role;

create or replace function public.fn_due_appointment_reminders(
  p_organization_id uuid,
  p_automation_id uuid,
  p_now timestamptz default now()
)
returns table (
  lead_id uuid,
  contact_id uuid,
  activity_id uuid,
  scheduled_at timestamptz,
  display_name text
)
language sql
stable
security definer
set search_path to 'public'
as $$
  with minha as (
    select a.event_type_id,
           a.timing_kind,
           coalesce(a.timing_value, 0) as timing_value,
           (a.confirm_button_text is not null or a.decline_button_text is not null) as pede_confirmacao
      from public.whatsapp_template_automations a
     where a.id = p_automation_id and a.organization_id = p_organization_id
  ),
  fuso as (
    select coalesce(
      (select s.default_schedule->>'timezone' from public.calendar_settings s where s.organization_id = p_organization_id),
      'America/Sao_Paulo'
    ) as tz
  ),
  janela as (
    -- Os agendamentos NÃO cancelados do escopo desta automação, a partir de 1 dia
    -- atrás (para enxergar o irmão que já começou) até o maior "antes" (7 dias).
    select c.id, c.contact_id, c.starts_at, c.event_type_id, c.status,
           (c.starts_at at time zone f.tz)::date as dia
      from public.calendar_appointments c
      cross join fuso f
      cross join minha m
     where c.organization_id = p_organization_id
       and c.status <> 'cancelled'
       and c.starts_at > p_now - interval '1 day'
       and c.starts_at <= p_now + interval '8 days'
       and (
         (m.event_type_id is not null and c.event_type_id = m.event_type_id)
         or
         (
           m.event_type_id is null
           and not exists (
             select 1 from public.whatsapp_template_automations o
              where o.organization_id = p_organization_id
                and o.trigger_kind = 'appointment_reminder'
                and o.status = 'active'
                and o.event_type_id is not null
                and o.event_type_id = c.event_type_id
                and o.timing_kind = m.timing_kind
                and coalesce(o.timing_value, 0) = m.timing_value
           )
         )
       )
  ),
  lideres as (
    -- O líder é o primeiro do dia do paciente. Os outros nunca geram mensagem.
    select j.*,
           row_number() over (partition by j.contact_id, j.dia order by j.starts_at, j.id) as posicao
      from janela j
  ),
  candidatos as (
    select l.id, l.contact_id, l.starts_at
      from lideres l
      cross join minha m
      cross join fuso f
     where l.posicao = 1
       -- "N dias antes" só vale para consulta em dia FUTURO. Agendamento feito (ou remarcado)
       -- para hoje já é conversa direta com a paciente: "confirme sua consulta" não faz sentido
       -- e antes saía na hora, porque o horário de envio (08:00 de ontem) já tinha passado.
       and (m.timing_kind <> 'days_before'
            or (l.starts_at at time zone f.tz)::date > (p_now at time zone f.tz)::date)
       and l.starts_at > p_now
       and l.status in ('pending', 'confirmed')
       -- confirmação só faz sentido para quem ainda não confirmou
       and (not m.pede_confirmacao or l.status = 'pending')
  ),
  devidos as (
    select k.*,
           case m.timing_kind
             when 'hours_before' then k.starts_at - make_interval(hours => m.timing_value)
             when 'days_before' then
               -- Nunca no domingo: se o dia do aviso cair num domingo, vai para o sábado
               -- (agenda de segunda confirmada no sábado). Domingo = dow 0.
               (((k.starts_at at time zone f.tz)::date - m.timing_value
                 - case when extract(dow from ((k.starts_at at time zone f.tz)::date - m.timing_value)) = 0
                        then 1 else 0 end)
                 + time '08:00') at time zone f.tz
             else
               ((k.starts_at at time zone f.tz)::date + time '08:00') at time zone f.tz
           end as enviar_em
      from candidatos k
      cross join minha m
      cross join fuso f
  )
  select
    (select l.id
       from public.crm_leads l
      where l.organization_id = p_organization_id
        and l.contact_id = d.contact_id
        and l.status = 'open'
      order by l.last_activity_at desc nulls last, l.created_at desc
      limit 1) as lead_id,
    d.contact_id,
    d.id as activity_id,
    d.starts_at as scheduled_at,
    coalesce(ct.display_name, ct.name, ct.phone_number, 'Sem nome') as display_name
  from devidos d
  join public.contacts ct on ct.id = d.contact_id
  where p_now >= d.enviar_em
    -- Qualquer linha desta automação para este compromisso encerra a ocorrência:
    -- 'sending' (reservada), 'sent', 'failed' (não reenvia), 'skipped' (dispensada).
    -- Duas buscas, cada uma no seu índice; nenhuma lê `crm_lead_activities`.
    and not exists (
      select 1 from public.whatsapp_template_automation_sends s
       where s.automation_id = p_automation_id and s.occurrence_key = d.id::text
    )
    and not exists (
      select 1 from public.whatsapp_template_automation_sends s
       where s.automation_id = p_automation_id and s.appointment_id = d.id
    );
$$;

revoke all on function public.fn_due_appointment_reminders(uuid, uuid, timestamptz) from public;
revoke execute on function public.fn_due_appointment_reminders(uuid, uuid, timestamptz) from anon, authenticated;
grant execute on function public.fn_due_appointment_reminders(uuid, uuid, timestamptz) to service_role;

-- ---- módulos contratados por organização (migration 0226) ----
-- Módulos Clínica vendidos à parte (ADR-0003). Só acrescenta; sem linha, nada muda.

create table if not exists public.organization_modules (
  organization_id uuid not null references public.organizations(id) on delete cascade,
  module text not null,
  status text not null default 'active',
  activated_at timestamptz not null default now(),
  activated_by uuid references auth.users(id) on delete set null,
  suspended_at timestamptz,
  suspended_by uuid references auth.users(id) on delete set null,
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (organization_id, module),
  constraint organization_modules_module_check
    check (module in ('clinica_pacotes', 'clinica_estoque')),
  constraint organization_modules_status_check
    check (status in ('active', 'suspended')),
  constraint organization_modules_suspenso_tem_data
    check (status <> 'suspended' or suspended_at is not null)
);

comment on table public.organization_modules is
  'Módulos contratados por organização (ADR-0003). Escrita só pelo servidor, via rota do admin da plataforma. Migration 0226.';

alter table public.organization_modules enable row level security;

drop policy if exists organization_modules_select on public.organization_modules;
create policy organization_modules_select
  on public.organization_modules for select
  using (
    public.fn_is_platform_admin()
    or organization_id in (select public.fn_user_org_ids())
  );

-- Escrita só pelo servidor (service role, que ignora RLS).
revoke all on public.organization_modules from anon;
revoke insert, update, delete on public.organization_modules from authenticated;

-- A trava do banco. `stable` + busca por PK: barata dentro de policy.
create or replace function public.fn_org_has_module(p_org uuid, p_module text)
returns boolean
language sql
stable
security definer
set search_path to 'public'
as $$
  select exists (
    select 1
    from public.organization_modules m
    where m.organization_id = p_org
      and m.module = p_module
      and m.status = 'active'
  )
  and (
    public.fn_is_platform_admin()
    or p_org in (select public.fn_user_org_ids())
  );
$$;

comment on function public.fn_org_has_module(uuid, text) is
  'true se a org tem o módulo ativo E o chamador é membro dela (ou admin da plataforma). Usada nas policies das tabelas de módulo. Migration 0226.';

-- Policies rodam com o papel de quem consulta: `authenticated` precisa executar.
revoke execute on function public.fn_org_has_module(uuid, text) from public, anon;
grant execute on function public.fn_org_has_module(uuid, text) to authenticated, service_role;

-- ---- catálogo e regras da clínica (migration 0228) ----
-- Módulos Clínica, Fase 2a. Só acrescenta; sem módulo ativo a org não vê nem grava nada aqui.

-- ---------------------------------------------------------------------------
-- Conjunto de orgs com módulo (para policies)
-- ---------------------------------------------------------------------------
create or replace function public.fn_orgs_com_modulo(p_module text)
returns setof uuid
language sql
stable
security definer
set search_path to 'public'
as $$
  select m.organization_id
    from public.organization_modules m
   where m.module = p_module
     and m.status = 'active'
     and (
       public.fn_is_platform_admin()
       or m.organization_id in (select public.fn_user_org_ids())
     );
$$;

comment on function public.fn_orgs_com_modulo(text) is
  'Orgs com o módulo ativo de que o chamador é membro (todas, para admin da plataforma). Para policies: avaliada uma vez por consulta. Migration 0228.';

revoke execute on function public.fn_orgs_com_modulo(text) from public, anon;
grant execute on function public.fn_orgs_com_modulo(text) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Regras da clínica
-- ---------------------------------------------------------------------------
create table if not exists public.clinica_configuracoes (
  organization_id uuid primary key references public.organizations(id) on delete cascade,
  desconto_max_pct_atendente numeric(5,2) not null default 10
    check (desconto_max_pct_atendente between 0 and 100),
  desconto_max_pct_gerente numeric(5,2) not null default 20
    check (desconto_max_pct_gerente between 0 and 100),
  validade_pacote_dias_padrao integer not null default 365
    check (validade_pacote_dias_padrao between 1 and 3650),
  inativo_apos_dias integer not null default 90
    check (inativo_apos_dias between 1 and 3650),
  noshow_consome_sessao boolean not null default false,
  contrato_link_validade_horas integer not null default 72
    check (contrato_link_validade_horas between 1 and 720),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users(id) on delete set null,
  constraint clinica_configuracoes_gerente_ge_atendente
    check (desconto_max_pct_gerente >= desconto_max_pct_atendente)
);

comment on table public.clinica_configuracoes is
  'Regras da clínica (Módulos Clínica). Sem linha = padrão de CONFIG_PADRAO (lib/clinica/catalogo). Migration 0228.';

alter table public.clinica_configuracoes enable row level security;

drop policy if exists clinica_configuracoes_select on public.clinica_configuracoes;
create policy clinica_configuracoes_select on public.clinica_configuracoes for select
  using (organization_id in (select public.fn_orgs_com_modulo('clinica_pacotes')));

drop policy if exists clinica_configuracoes_insert on public.clinica_configuracoes;
create policy clinica_configuracoes_insert on public.clinica_configuracoes for insert
  with check (
    organization_id in (select public.fn_orgs_com_modulo('clinica_pacotes'))
    and (public.fn_is_platform_admin() or public.fn_role_at_least(organization_id, 'admin'))
  );

drop policy if exists clinica_configuracoes_update on public.clinica_configuracoes;
create policy clinica_configuracoes_update on public.clinica_configuracoes for update
  using (
    organization_id in (select public.fn_orgs_com_modulo('clinica_pacotes'))
    and (public.fn_is_platform_admin() or public.fn_role_at_least(organization_id, 'admin'))
  )
  with check (
    organization_id in (select public.fn_orgs_com_modulo('clinica_pacotes'))
    and (public.fn_is_platform_admin() or public.fn_role_at_least(organization_id, 'admin'))
  );

revoke all on public.clinica_configuracoes from anon;
revoke delete on public.clinica_configuracoes from authenticated;

-- ---------------------------------------------------------------------------
-- Produtos (revenda e insumo)
-- ---------------------------------------------------------------------------
create table if not exists public.clinica_produtos (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  nome text not null check (char_length(btrim(nome)) between 1 and 120),
  sku text check (sku is null or char_length(btrim(sku)) between 1 and 60),
  ean text check (ean is null or ean ~ '^[0-9]{8,14}$'),
  unidade text not null default 'un'
    check (unidade in ('un', 'ml', 'l', 'g', 'kg', 'cx', 'fr', 'amp', 'par', 'kit')),
  revenda boolean not null default false,
  insumo boolean not null default false,
  controla_lote boolean not null default false,
  preco_venda_cents bigint check (preco_venda_cents is null or preco_venda_cents >= 0),
  arquivado_em timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  created_by uuid references auth.users(id) on delete set null,
  constraint clinica_produtos_revenda_ou_insumo check (revenda or insumo),
  constraint clinica_produtos_revenda_tem_preco check (not revenda or preco_venda_cents is not null)
);

comment on table public.clinica_produtos is
  'Produtos de revenda e insumos da clínica. Lido pelos módulos Pacotes e Estoque. Migration 0228.';

create unique index if not exists uq_clinica_produtos_sku
  on public.clinica_produtos (organization_id, lower(sku))
  where sku is not null and arquivado_em is null;

create unique index if not exists uq_clinica_produtos_nome
  on public.clinica_produtos (organization_id, lower(nome))
  where arquivado_em is null;

alter table public.clinica_produtos enable row level security;

drop policy if exists clinica_produtos_select on public.clinica_produtos;
create policy clinica_produtos_select on public.clinica_produtos for select
  using (
    organization_id in (select public.fn_orgs_com_modulo('clinica_pacotes'))
    or organization_id in (select public.fn_orgs_com_modulo('clinica_estoque'))
  );

drop policy if exists clinica_produtos_insert on public.clinica_produtos;
create policy clinica_produtos_insert on public.clinica_produtos for insert
  with check (
    (organization_id in (select public.fn_orgs_com_modulo('clinica_pacotes'))
      or organization_id in (select public.fn_orgs_com_modulo('clinica_estoque')))
    and (public.fn_is_platform_admin() or public.fn_role_at_least(organization_id, 'manager'))
  );

drop policy if exists clinica_produtos_update on public.clinica_produtos;
create policy clinica_produtos_update on public.clinica_produtos for update
  using (
    (organization_id in (select public.fn_orgs_com_modulo('clinica_pacotes'))
      or organization_id in (select public.fn_orgs_com_modulo('clinica_estoque')))
    and (public.fn_is_platform_admin() or public.fn_role_at_least(organization_id, 'manager'))
  )
  with check (
    (organization_id in (select public.fn_orgs_com_modulo('clinica_pacotes'))
      or organization_id in (select public.fn_orgs_com_modulo('clinica_estoque')))
    and (public.fn_is_platform_admin() or public.fn_role_at_least(organization_id, 'manager'))
  );

revoke all on public.clinica_produtos from anon;
revoke delete on public.clinica_produtos from authenticated;

-- ---------------------------------------------------------------------------
-- Modelos de pacote
-- ---------------------------------------------------------------------------
create table if not exists public.clinica_pacote_modelos (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  nome text not null check (char_length(btrim(nome)) between 1 and 120),
  descricao text check (descricao is null or char_length(descricao) <= 1000),
  validade_dias integer not null check (validade_dias between 1 and 3650),
  congelavel boolean not null default false,
  max_congelamento_dias integer
    check (max_congelamento_dias is null or max_congelamento_dias between 1 and 365),
  arquivado_em timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  created_by uuid references auth.users(id) on delete set null,
  constraint clinica_pacote_modelos_congelamento
    check (congelavel or max_congelamento_dias is null)
);

comment on table public.clinica_pacote_modelos is
  'Modelos de pacote (N sessões de cada serviço). Total calculado dos itens; a venda guarda snapshot. Migration 0228.';

create unique index if not exists uq_clinica_pacote_modelos_nome
  on public.clinica_pacote_modelos (organization_id, lower(nome))
  where arquivado_em is null;

alter table public.clinica_pacote_modelos enable row level security;

drop policy if exists clinica_pacote_modelos_select on public.clinica_pacote_modelos;
create policy clinica_pacote_modelos_select on public.clinica_pacote_modelos for select
  using (organization_id in (select public.fn_orgs_com_modulo('clinica_pacotes')));

drop policy if exists clinica_pacote_modelos_insert on public.clinica_pacote_modelos;
create policy clinica_pacote_modelos_insert on public.clinica_pacote_modelos for insert
  with check (
    organization_id in (select public.fn_orgs_com_modulo('clinica_pacotes'))
    and (public.fn_is_platform_admin() or public.fn_role_at_least(organization_id, 'manager'))
  );

drop policy if exists clinica_pacote_modelos_update on public.clinica_pacote_modelos;
create policy clinica_pacote_modelos_update on public.clinica_pacote_modelos for update
  using (
    organization_id in (select public.fn_orgs_com_modulo('clinica_pacotes'))
    and (public.fn_is_platform_admin() or public.fn_role_at_least(organization_id, 'manager'))
  )
  with check (
    organization_id in (select public.fn_orgs_com_modulo('clinica_pacotes'))
    and (public.fn_is_platform_admin() or public.fn_role_at_least(organization_id, 'manager'))
  );

revoke all on public.clinica_pacote_modelos from anon;
revoke delete on public.clinica_pacote_modelos from authenticated;

create table if not exists public.clinica_pacote_modelo_itens (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  modelo_id uuid not null references public.clinica_pacote_modelos(id) on delete cascade,
  event_type_id uuid not null references public.calendar_event_types(id) on delete restrict,
  quantidade integer not null check (quantidade between 1 and 1000),
  preco_unitario_cents bigint not null check (preco_unitario_cents >= 0),
  posicao integer not null default 0,
  created_at timestamptz not null default now(),
  constraint uq_clinica_pacote_modelo_itens_servico unique (modelo_id, event_type_id)
);

comment on table public.clinica_pacote_modelo_itens is
  'Itens do modelo de pacote: serviço (calendar_event_types), quantidade de sessões e preço unitário. Migration 0228.';

create index if not exists idx_clinica_pacote_modelo_itens_modelo
  on public.clinica_pacote_modelo_itens (modelo_id, posicao);

-- O item, o modelo e o serviço são da MESMA org. A RLS não garante isso sozinha
-- (o service role a ignora, e a FK não olha a org): a trava fica no banco.
create or replace function public.fn_clinica_item_mesma_org()
returns trigger
language plpgsql
set search_path to 'public'
as $$
begin
  if not exists (
    select 1 from public.clinica_pacote_modelos m
     where m.id = new.modelo_id and m.organization_id = new.organization_id
  ) then
    raise exception 'clinica_item_modelo_de_outra_org' using errcode = '23514';
  end if;
  if not exists (
    select 1 from public.calendar_event_types e
     where e.id = new.event_type_id and e.organization_id = new.organization_id
  ) then
    raise exception 'clinica_item_servico_de_outra_org' using errcode = '23514';
  end if;
  return new;
end;
$$;

revoke execute on function public.fn_clinica_item_mesma_org() from public, anon;

drop trigger if exists trg_clinica_item_mesma_org on public.clinica_pacote_modelo_itens;
create trigger trg_clinica_item_mesma_org
  before insert or update on public.clinica_pacote_modelo_itens
  for each row execute function public.fn_clinica_item_mesma_org();

alter table public.clinica_pacote_modelo_itens enable row level security;

drop policy if exists clinica_pacote_modelo_itens_select on public.clinica_pacote_modelo_itens;
create policy clinica_pacote_modelo_itens_select on public.clinica_pacote_modelo_itens for select
  using (organization_id in (select public.fn_orgs_com_modulo('clinica_pacotes')));

-- Itens são substituídos em bloco ao salvar o modelo: insert e delete de gerente+.
drop policy if exists clinica_pacote_modelo_itens_insert on public.clinica_pacote_modelo_itens;
create policy clinica_pacote_modelo_itens_insert on public.clinica_pacote_modelo_itens for insert
  with check (
    organization_id in (select public.fn_orgs_com_modulo('clinica_pacotes'))
    and (public.fn_is_platform_admin() or public.fn_role_at_least(organization_id, 'manager'))
  );

drop policy if exists clinica_pacote_modelo_itens_delete on public.clinica_pacote_modelo_itens;
create policy clinica_pacote_modelo_itens_delete on public.clinica_pacote_modelo_itens for delete
  using (
    organization_id in (select public.fn_orgs_com_modulo('clinica_pacotes'))
    and (public.fn_is_platform_admin() or public.fn_role_at_least(organization_id, 'manager'))
  );

revoke all on public.clinica_pacote_modelo_itens from anon;
revoke update on public.clinica_pacote_modelo_itens from authenticated;

-- ---------------------------------------------------------------------------
-- Salvar modelo + itens numa transação (RLS de quem chama: security invoker)
-- ---------------------------------------------------------------------------
-- p_dados: { nome, descricao, validade_dias, congelavel, max_congelamento_dias,
--            itens: [{ event_type_id, quantidade, preco_unitario_cents }] }
-- Validado por Zod na rota (pacoteModeloInputSchema) antes de chegar aqui; as
-- constraints das tabelas são a segunda linha. Devolve o id do modelo.
create or replace function public.fn_clinica_salvar_pacote_modelo(
  p_org uuid,
  p_id uuid,
  p_dados jsonb
)
returns uuid
language plpgsql
security invoker
set search_path to 'public'
as $$
declare
  v_id uuid := p_id;
begin
  if jsonb_typeof(p_dados -> 'itens') is distinct from 'array'
     or jsonb_array_length(p_dados -> 'itens') = 0 then
    raise exception 'clinica_pacote_sem_itens' using errcode = '23514';
  end if;

  if v_id is null then
    insert into public.clinica_pacote_modelos
      (organization_id, nome, descricao, validade_dias, congelavel, max_congelamento_dias, created_by)
    values (
      p_org,
      btrim(p_dados ->> 'nome'),
      nullif(p_dados ->> 'descricao', ''),
      (p_dados ->> 'validade_dias')::integer,
      coalesce((p_dados ->> 'congelavel')::boolean, false),
      (p_dados ->> 'max_congelamento_dias')::integer,
      auth.uid()
    )
    returning id into v_id;
  else
    update public.clinica_pacote_modelos
       set nome = btrim(p_dados ->> 'nome'),
           descricao = nullif(p_dados ->> 'descricao', ''),
           validade_dias = (p_dados ->> 'validade_dias')::integer,
           congelavel = coalesce((p_dados ->> 'congelavel')::boolean, false),
           max_congelamento_dias = (p_dados ->> 'max_congelamento_dias')::integer,
           updated_at = now()
     where id = v_id and organization_id = p_org and arquivado_em is null;
    if not found then
      raise exception 'clinica_pacote_modelo_nao_encontrado' using errcode = 'P0002';
    end if;
    delete from public.clinica_pacote_modelo_itens where modelo_id = v_id;
  end if;

  insert into public.clinica_pacote_modelo_itens
    (organization_id, modelo_id, event_type_id, quantidade, preco_unitario_cents, posicao)
  select p_org,
         v_id,
         (item ->> 'event_type_id')::uuid,
         (item ->> 'quantidade')::integer,
         (item ->> 'preco_unitario_cents')::bigint,
         (ord - 1)::integer
    from jsonb_array_elements(p_dados -> 'itens') with ordinality as t(item, ord);

  return v_id;
end;
$$;

revoke execute on function public.fn_clinica_salvar_pacote_modelo(uuid, uuid, jsonb) from public, anon;
grant execute on function public.fn_clinica_salvar_pacote_modelo(uuid, uuid, jsonb) to authenticated, service_role;

-- ---- venda da clínica (migration 0229) ----
-- Vendas, itens (cópia do catálogo) e pagamentos registrados. Escrita SÓ pelas
-- funções fn_clinica_criar_venda/aprovar_desconto_venda/cancelar_venda (SECURITY
-- DEFINER com checagem de sessão, módulo, papel e org). Entra ANTES da VARREDURA anon.

-- ---------------------------------------------------------------------------
-- Tabelas
-- ---------------------------------------------------------------------------
create table if not exists public.clinica_vendas (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  contact_id uuid not null references public.contacts(id),
  lead_id uuid references public.crm_leads(id) on delete set null,
  vendedor_user_id uuid references auth.users(id) on delete set null,
  -- Cópia da origem do lead no momento da venda (relatório "vendas por origem"
  -- sobrevive a lead apagado/editado). DIRC: duplicação com fonte declarada.
  origem jsonb not null default '{}'::jsonb,
  status text not null
    check (status in ('aguardando_aprovacao', 'aguardando_contrato', 'confirmada', 'cancelada')),
  subtotal_cents bigint not null check (subtotal_cents >= 0),
  desconto_cents bigint not null default 0 check (desconto_cents >= 0),
  total_cents bigint not null check (total_cents >= 0),
  currency text not null default 'BRL' check (currency ~ '^[A-Z]{3}$'),
  observacoes text check (observacoes is null or char_length(observacoes) <= 1000),
  idempotency_key uuid not null,
  desconto_aprovado_por uuid references auth.users(id) on delete set null,
  desconto_aprovado_em timestamptz,
  desconto_motivo text,
  confirmada_em timestamptz,
  cancelada_em timestamptz,
  cancelada_por uuid references auth.users(id) on delete set null,
  cancelamento_motivo text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint clinica_vendas_total_fecha check (total_cents = subtotal_cents - desconto_cents),
  constraint clinica_vendas_confirmada_tem_data check (status <> 'confirmada' or confirmada_em is not null),
  constraint clinica_vendas_cancelada_tem_motivo
    check (status <> 'cancelada' or (cancelada_em is not null and char_length(btrim(coalesce(cancelamento_motivo, ''))) >= 5)),
  constraint clinica_vendas_aprovacao_tem_motivo
    check (desconto_aprovado_em is null or char_length(btrim(coalesce(desconto_motivo, ''))) >= 5)
);

comment on table public.clinica_vendas is
  'Vendas da clínica (Módulos Clínica). Escrita só por fn_clinica_criar_venda/aprovar/cancelar. Migration 0229.';

create unique index if not exists uq_clinica_vendas_idempotency
  on public.clinica_vendas (organization_id, idempotency_key);
create index if not exists idx_clinica_vendas_org_criada
  on public.clinica_vendas (organization_id, created_at desc);
create index if not exists idx_clinica_vendas_contato
  on public.clinica_vendas (organization_id, contact_id);
create index if not exists idx_clinica_vendas_lead
  on public.clinica_vendas (lead_id) where lead_id is not null;

create table if not exists public.clinica_venda_itens (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  venda_id uuid not null references public.clinica_vendas(id) on delete cascade,
  tipo text not null check (tipo in ('pacote', 'produto')),
  pacote_modelo_id uuid references public.clinica_pacote_modelos(id),
  produto_id uuid references public.clinica_produtos(id),
  descricao text not null,
  quantidade integer not null check (quantidade between 1 and 100),
  preco_unitario_cents bigint not null check (preco_unitario_cents >= 0),
  subtotal_cents bigint not null check (subtotal_cents >= 0),
  desconto_cents bigint not null default 0 check (desconto_cents >= 0),
  total_cents bigint not null check (total_cents >= 0),
  snapshot jsonb not null,
  posicao integer not null default 0,
  created_at timestamptz not null default now(),
  constraint clinica_venda_itens_ref check (
    (tipo = 'pacote' and pacote_modelo_id is not null and produto_id is null)
    or (tipo = 'produto' and produto_id is not null and pacote_modelo_id is null)
  ),
  constraint clinica_venda_itens_subtotal check (subtotal_cents = quantidade * preco_unitario_cents),
  constraint clinica_venda_itens_total check (total_cents = subtotal_cents - desconto_cents)
);

comment on table public.clinica_venda_itens is
  'Itens da venda com cópia do catálogo (snapshot, R-PAC-10). Imutáveis. Migration 0229.';

create index if not exists idx_clinica_venda_itens_venda
  on public.clinica_venda_itens (venda_id, posicao);

create table if not exists public.clinica_venda_pagamentos (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  venda_id uuid not null references public.clinica_vendas(id) on delete cascade,
  forma text not null
    check (forma in ('pix', 'cartao_credito', 'cartao_debito', 'dinheiro', 'boleto', 'outro')),
  valor_cents bigint not null check (valor_cents > 0),
  parcelas integer not null default 1 check (parcelas between 1 and 24),
  primeiro_vencimento date,
  observacao text check (observacao is null or char_length(observacao) <= 200),
  posicao integer not null default 0,
  created_at timestamptz not null default now(),
  constraint clinica_venda_pagamentos_parcelado
    check (parcelas = 1 or forma in ('cartao_credito', 'boleto', 'outro'))
);

comment on table public.clinica_venda_pagamentos is
  'Formas de pagamento registradas na venda (nada é cobrado). Imutáveis. Migration 0229.';

create index if not exists idx_clinica_venda_pagamentos_venda
  on public.clinica_venda_pagamentos (venda_id, posicao);

-- ---------------------------------------------------------------------------
-- RLS: só leitura, para quem é da org e tem o módulo. Escrita = funções.
-- ---------------------------------------------------------------------------
alter table public.clinica_vendas enable row level security;
alter table public.clinica_venda_itens enable row level security;
alter table public.clinica_venda_pagamentos enable row level security;

drop policy if exists clinica_vendas_select on public.clinica_vendas;
create policy clinica_vendas_select on public.clinica_vendas for select
  using (organization_id in (select public.fn_orgs_com_modulo('clinica_pacotes')));

drop policy if exists clinica_venda_itens_select on public.clinica_venda_itens;
create policy clinica_venda_itens_select on public.clinica_venda_itens for select
  using (organization_id in (select public.fn_orgs_com_modulo('clinica_pacotes')));

drop policy if exists clinica_venda_pagamentos_select on public.clinica_venda_pagamentos;
create policy clinica_venda_pagamentos_select on public.clinica_venda_pagamentos for select
  using (organization_id in (select public.fn_orgs_com_modulo('clinica_pacotes')));

revoke all on public.clinica_vendas from anon;
revoke all on public.clinica_venda_itens from anon;
revoke all on public.clinica_venda_pagamentos from anon;
revoke insert, update, delete on public.clinica_vendas from authenticated;
revoke insert, update, delete on public.clinica_venda_itens from authenticated;
revoke insert, update, delete on public.clinica_venda_pagamentos from authenticated;

-- ---------------------------------------------------------------------------
-- Imutabilidade (vale até para o service role)
-- ---------------------------------------------------------------------------
-- Itens e pagamentos: nunca mudam depois de gravados.
create or replace function public.fn_clinica_venda_filho_imutavel()
returns trigger
language plpgsql
set search_path to 'public'
as $$
begin
  raise exception 'clinica_venda_imutavel' using errcode = '55000';
end;
$$;

revoke execute on function public.fn_clinica_venda_filho_imutavel() from public, anon;

drop trigger if exists trg_clinica_venda_itens_imutavel on public.clinica_venda_itens;
create trigger trg_clinica_venda_itens_imutavel
  before update on public.clinica_venda_itens
  for each row execute function public.fn_clinica_venda_filho_imutavel();

drop trigger if exists trg_clinica_venda_pagamentos_imutavel on public.clinica_venda_pagamentos;
create trigger trg_clinica_venda_pagamentos_imutavel
  before update on public.clinica_venda_pagamentos
  for each row execute function public.fn_clinica_venda_filho_imutavel();

-- Cabeçalho: valores, contato e chave nunca mudam; lead só pode virar nulo (FK
-- set null); estado só anda pelas transições da máquina (§5).
create or replace function public.fn_clinica_venda_guarda()
returns trigger
language plpgsql
set search_path to 'public'
as $$
begin
  if new.organization_id is distinct from old.organization_id
     or new.contact_id is distinct from old.contact_id
     or new.subtotal_cents is distinct from old.subtotal_cents
     or new.desconto_cents is distinct from old.desconto_cents
     or new.total_cents is distinct from old.total_cents
     or new.currency is distinct from old.currency
     or new.idempotency_key is distinct from old.idempotency_key
     or new.vendedor_user_id is distinct from old.vendedor_user_id and new.vendedor_user_id is not null
     or new.origem is distinct from old.origem
     or new.created_at is distinct from old.created_at
     or (new.lead_id is distinct from old.lead_id and new.lead_id is not null) then
    raise exception 'clinica_venda_imutavel' using errcode = '55000';
  end if;

  if new.status is distinct from old.status and not (
       (old.status = 'aguardando_aprovacao' and new.status in ('aguardando_contrato', 'confirmada', 'cancelada'))
    or (old.status = 'aguardando_contrato' and new.status in ('confirmada', 'cancelada'))
  ) then
    raise exception 'clinica_venda_transicao_invalida' using errcode = '55000';
  end if;

  return new;
end;
$$;

revoke execute on function public.fn_clinica_venda_guarda() from public, anon;

drop trigger if exists trg_clinica_venda_guarda on public.clinica_vendas;
create trigger trg_clinica_venda_guarda
  before update on public.clinica_vendas
  for each row execute function public.fn_clinica_venda_guarda();

-- ---------------------------------------------------------------------------
-- Evento: venda confirmada → event_log (o handler marca o lead como ganho)
-- ---------------------------------------------------------------------------
create or replace function public.fn_clinica_venda_emite_confirmada()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $$
begin
  if new.status = 'confirmada' and (tg_op = 'INSERT' or old.status is distinct from 'confirmada') then
    insert into public.event_log (organization_id, event_type, entity_kind, entity_id, payload)
    values (
      new.organization_id,
      'clinica_venda.confirmada',
      'clinica_venda',
      new.id,
      jsonb_build_object(
        'venda_id', new.id,
        'contact_id', new.contact_id,
        'lead_id', new.lead_id,
        'vendedor_user_id', new.vendedor_user_id,
        'total_cents', new.total_cents,
        'currency', new.currency
      )
    );
  end if;
  return new;
end;
$$;

revoke execute on function public.fn_clinica_venda_emite_confirmada() from public, anon, authenticated;

drop trigger if exists trg_clinica_venda_emite_confirmada on public.clinica_vendas;
create trigger trg_clinica_venda_emite_confirmada
  after insert or update of status on public.clinica_vendas
  for each row execute function public.fn_clinica_venda_emite_confirmada();

-- ---------------------------------------------------------------------------
-- Acesso: sessão + módulo + papel. Devolve o papel efetivo.
-- ---------------------------------------------------------------------------
-- Admin da plataforma conta como dono (suporte/impersonate) — mas o MÓDULO
-- continua obrigatório, como no requireModule da API. ai_operator não vende.
create or replace function public.fn_clinica_exigir_acesso(p_org uuid, p_min text)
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
    raise exception 'clinica_sem_sessao' using errcode = '42501';
  end if;
  if not exists (
    select 1 from public.organization_modules
     where organization_id = p_org and module = 'clinica_pacotes' and status = 'active'
  ) then
    raise exception 'clinica_modulo_inativo' using errcode = 'P0002';
  end if;

  if public.fn_is_platform_admin() then
    v_papel := 'admin';
  else
    v_papel := public.fn_user_role_in_org(p_org);
  end if;

  v_nivel := case v_papel when 'agent' then 2 when 'manager' then 3 when 'admin' then 4 else 0 end;
  v_min := case p_min when 'agent' then 2 when 'manager' then 3 when 'admin' then 4 else 99 end;
  if v_nivel < v_min then
    raise exception 'clinica_sem_permissao' using errcode = '42501';
  end if;
  return v_papel;
end;
$$;

revoke execute on function public.fn_clinica_exigir_acesso(uuid, text) from public, anon, authenticated;

-- Limite de desconto (%) do papel. NULL = sem limite (dono). Sem linha de
-- configuração = padrões (os mesmos de CONFIG_PADRAO; invariante compara).
create or replace function public.fn_clinica_limite_desconto(p_org uuid, p_papel text)
returns numeric
language sql
stable
security definer
set search_path to 'public'
as $$
  select case p_papel
           when 'admin' then null
           when 'manager' then coalesce(c.desconto_max_pct_gerente, 20)
           else coalesce(c.desconto_max_pct_atendente, 10)
         end
    from (select 1) as um
    left join public.clinica_configuracoes c on c.organization_id = p_org;
$$;

revoke execute on function public.fn_clinica_limite_desconto(uuid, text) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Criar venda
-- ---------------------------------------------------------------------------
-- p_dados: {
--   idempotency_key, contact_id, lead_id?, observacoes?,
--   documento?: { cpf_hash, cpf_cifrado_hex, nascimento },   -- se o contato não tem
--   itens: [{ tipo: 'pacote'|'produto', ref_id, quantidade }],
--   desconto?: { tipo: 'pct'|'valor', valor },               -- valor em % ou centavos
--   pagamentos: [{ forma, valor_cents, parcelas, primeiro_vencimento? }]
-- }
-- Devolve { id, status, ja_existia }. Mesma idempotency_key → mesma venda.
create or replace function public.fn_clinica_criar_venda(p_org uuid, p_dados jsonb)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_papel text;
  v_uid uuid := auth.uid();
  v_chave uuid;
  v_existente record;
  v_contato record;
  v_lead record;
  v_lead_id uuid;
  v_origem jsonb := '{}'::jsonb;
  v_cpf_hash text;
  v_cpf_cifrado bytea;
  v_nasc date;
  v_item jsonb;
  v_qtd integer;
  v_preco bigint;
  v_linha jsonb;
  v_linhas jsonb := '[]'::jsonb;
  v_reg record;
  v_subtotal bigint := 0;
  v_desconto bigint := 0;
  v_total bigint;
  v_desc_tipo text;
  v_desc_valor numeric;
  v_limite numeric;
  v_tem_pacote boolean := false;
  v_status text;
  v_venda_id uuid;
  v_pag jsonb;
  v_soma_pag bigint := 0;
  v_constraint text;
begin
  v_papel := public.fn_clinica_exigir_acesso(p_org, 'agent');

  begin
    v_chave := (p_dados ->> 'idempotency_key')::uuid;
  exception when others then
    v_chave := null;
  end;
  if v_chave is null then
    raise exception 'clinica_venda_sem_chave' using errcode = '22023';
  end if;

  select id, status into v_existente
    from public.clinica_vendas
   where organization_id = p_org and idempotency_key = v_chave;
  if found then
    return jsonb_build_object('id', v_existente.id, 'status', v_existente.status, 'ja_existia', true);
  end if;

  -- Contato (trava a linha: duas vendas simultâneas não gravam CPF em corrida)
  select id, cpf_hash, birthdate, is_anonymized, is_merged_into
    into v_contato
    from public.contacts
   where id = (p_dados ->> 'contact_id')::uuid and organization_id = p_org
   for update;
  if not found or v_contato.is_anonymized or v_contato.is_merged_into is not null then
    raise exception 'clinica_venda_contato_invalido' using errcode = 'P0002';
  end if;

  -- Documento: CPF e nascimento são obrigatórios na venda; grava no contato
  -- só o que ele ainda não tem — nunca sobrescreve.
  v_cpf_hash := nullif(p_dados #>> '{documento,cpf_hash}', '');
  v_cpf_cifrado := decode(nullif(p_dados #>> '{documento,cpf_cifrado_hex}', ''), 'hex');
  v_nasc := nullif(p_dados #>> '{documento,nascimento}', '')::date;

  if (v_cpf_hash is null) <> (v_cpf_cifrado is null) then
    raise exception 'clinica_venda_documento_incompleto' using errcode = '22023';
  end if;
  if v_cpf_hash is not null and v_contato.cpf_hash is not null and v_cpf_hash <> v_contato.cpf_hash then
    raise exception 'clinica_venda_cpf_divergente' using errcode = '23514';
  end if;
  if v_nasc is not null and v_contato.birthdate is not null and v_nasc <> v_contato.birthdate then
    raise exception 'clinica_venda_nascimento_divergente' using errcode = '23514';
  end if;
  if v_nasc is not null and (v_nasc > current_date or v_nasc < date '1900-01-01') then
    raise exception 'clinica_venda_nascimento_invalido' using errcode = '23514';
  end if;

  if (v_contato.cpf_hash is null and v_cpf_hash is not null)
     or (v_contato.birthdate is null and v_nasc is not null) then
    update public.contacts
       set cpf_hash = coalesce(cpf_hash, v_cpf_hash),
           cpf_encrypted = case when cpf_hash is null then v_cpf_cifrado else cpf_encrypted end,
           birthdate = coalesce(birthdate, v_nasc),
           updated_at = now()
     where id = v_contato.id and organization_id = p_org;
  end if;

  if coalesce(v_contato.cpf_hash, v_cpf_hash) is null or coalesce(v_contato.birthdate, v_nasc) is null then
    raise exception 'clinica_venda_sem_documento' using errcode = '23514';
  end if;

  -- Lead: o informado (do mesmo contato) ou o aberto mais recente do contato.
  v_lead_id := nullif(p_dados ->> 'lead_id', '')::uuid;
  if v_lead_id is not null then
    select id, source, source_metadata into v_lead
      from public.crm_leads
     where id = v_lead_id and organization_id = p_org and contact_id = v_contato.id;
    if not found then
      raise exception 'clinica_venda_lead_invalido' using errcode = '23514';
    end if;
  else
    select id, source, source_metadata into v_lead
      from public.crm_leads
     where organization_id = p_org and contact_id = v_contato.id and status = 'open'
     order by updated_at desc
     limit 1;
  end if;
  if v_lead.id is not null then
    v_lead_id := v_lead.id;
    v_origem := jsonb_build_object('lead_source', v_lead.source, 'source_metadata', v_lead.source_metadata);
  end if;

  -- Itens: preço e cópia saem do catálogo, nunca do pedido.
  if jsonb_typeof(p_dados -> 'itens') is distinct from 'array'
     or jsonb_array_length(p_dados -> 'itens') = 0 then
    raise exception 'clinica_venda_sem_itens' using errcode = '23514';
  end if;
  if jsonb_array_length(p_dados -> 'itens') > 50 then
    raise exception 'clinica_venda_itens_demais' using errcode = '23514';
  end if;

  for v_item in select value from jsonb_array_elements(p_dados -> 'itens') loop
    v_qtd := coalesce((v_item ->> 'quantidade')::integer, 1);
    if v_qtd < 1 or v_qtd > 100 then
      raise exception 'clinica_venda_quantidade_invalida' using errcode = '23514';
    end if;

    if v_item ->> 'tipo' = 'pacote' then
      select m.id, m.nome, m.validade_dias, m.congelavel, m.max_congelamento_dias,
             coalesce((select sum(i.quantidade * i.preco_unitario_cents)
                         from public.clinica_pacote_modelo_itens i where i.modelo_id = m.id), 0)::bigint as preco,
             (select jsonb_agg(jsonb_build_object(
                        'event_type_id', i.event_type_id,
                        'servico', e.name,
                        'quantidade', i.quantidade,
                        'preco_unitario_cents', i.preco_unitario_cents) order by i.posicao)
                from public.clinica_pacote_modelo_itens i
                join public.calendar_event_types e on e.id = i.event_type_id
               where i.modelo_id = m.id) as itens
        into v_reg
        from public.clinica_pacote_modelos m
       where m.id = (v_item ->> 'ref_id')::uuid and m.organization_id = p_org and m.arquivado_em is null;
      if not found or v_reg.itens is null then
        raise exception 'clinica_venda_item_indisponivel' using errcode = 'P0002';
      end if;
      v_tem_pacote := true;
      v_preco := v_reg.preco;
      v_linha := jsonb_build_object(
        'tipo', 'pacote', 'pacote_modelo_id', v_reg.id, 'produto_id', null,
        'descricao', v_reg.nome, 'quantidade', v_qtd, 'preco', v_preco,
        'snapshot', jsonb_build_object(
          'modelo_id', v_reg.id, 'nome', v_reg.nome, 'validade_dias', v_reg.validade_dias,
          'congelavel', v_reg.congelavel, 'max_congelamento_dias', v_reg.max_congelamento_dias,
          'itens', v_reg.itens, 'preco_cents', v_preco));
    elsif v_item ->> 'tipo' = 'produto' then
      select p.id, p.nome, p.sku, p.ean, p.unidade, p.preco_venda_cents
        into v_reg
        from public.clinica_produtos p
       where p.id = (v_item ->> 'ref_id')::uuid and p.organization_id = p_org
         and p.arquivado_em is null and p.revenda and p.preco_venda_cents is not null;
      if not found then
        raise exception 'clinica_venda_item_indisponivel' using errcode = 'P0002';
      end if;
      v_preco := v_reg.preco_venda_cents;
      v_linha := jsonb_build_object(
        'tipo', 'produto', 'pacote_modelo_id', null, 'produto_id', v_reg.id,
        'descricao', v_reg.nome, 'quantidade', v_qtd, 'preco', v_preco,
        'snapshot', jsonb_build_object(
          'produto_id', v_reg.id, 'nome', v_reg.nome, 'sku', v_reg.sku, 'ean', v_reg.ean,
          'unidade', v_reg.unidade, 'preco_cents', v_preco));
    else
      raise exception 'clinica_venda_item_tipo_invalido' using errcode = '23514';
    end if;

    v_subtotal := v_subtotal + v_qtd * v_preco;
    v_linhas := v_linhas || jsonb_build_array(v_linha);
  end loop;

  -- Desconto (arredondamento: ver cabeçalho)
  v_desc_tipo := coalesce(p_dados #>> '{desconto,tipo}', 'valor');
  v_desc_valor := coalesce((p_dados #>> '{desconto,valor}')::numeric, 0);
  if v_desc_valor < 0 then
    raise exception 'clinica_venda_desconto_invalido' using errcode = '23514';
  end if;
  if v_desc_tipo = 'pct' then
    if v_desc_valor > 100 then
      raise exception 'clinica_venda_desconto_invalido' using errcode = '23514';
    end if;
    v_desconto := round(v_subtotal * v_desc_valor / 100)::bigint;
  elsif v_desc_tipo = 'valor' then
    if v_desc_valor <> trunc(v_desc_valor) then
      raise exception 'clinica_venda_desconto_invalido' using errcode = '23514';
    end if;
    v_desconto := v_desc_valor::bigint;
  else
    raise exception 'clinica_venda_desconto_invalido' using errcode = '23514';
  end if;
  if v_desconto > v_subtotal then
    raise exception 'clinica_venda_desconto_maior_que_total' using errcode = '23514';
  end if;
  v_total := v_subtotal - v_desconto;

  -- Limite do papel (R-DES-01): acima dele, a venda espera aprovação.
  v_limite := public.fn_clinica_limite_desconto(p_org, v_papel);

  -- Pagamentos: registrados; a soma fecha com o total.
  if v_total > 0 and (jsonb_typeof(p_dados -> 'pagamentos') is distinct from 'array'
                      or jsonb_array_length(p_dados -> 'pagamentos') = 0) then
    raise exception 'clinica_venda_sem_pagamento' using errcode = '23514';
  end if;
  if jsonb_typeof(p_dados -> 'pagamentos') = 'array' then
    if jsonb_array_length(p_dados -> 'pagamentos') > 10 then
      raise exception 'clinica_venda_pagamentos_demais' using errcode = '23514';
    end if;
    for v_pag in select value from jsonb_array_elements(p_dados -> 'pagamentos') loop
      v_soma_pag := v_soma_pag + coalesce((v_pag ->> 'valor_cents')::bigint, 0);
    end loop;
  end if;
  if v_soma_pag <> v_total then
    raise exception 'clinica_venda_pagamento_nao_fecha' using errcode = '23514';
  end if;

  v_status := case
    when v_limite is not null and v_desconto > round(v_subtotal * v_limite / 100) then 'aguardando_aprovacao'
    when v_tem_pacote then 'aguardando_contrato'
    else 'confirmada'
  end;

  begin
    insert into public.clinica_vendas (
      organization_id, contact_id, lead_id, vendedor_user_id, origem, status,
      subtotal_cents, desconto_cents, total_cents, observacoes, idempotency_key, confirmada_em
    ) values (
      p_org, v_contato.id, v_lead_id, v_uid, v_origem, v_status,
      v_subtotal, v_desconto, v_total, nullif(btrim(coalesce(p_dados ->> 'observacoes', '')), ''), v_chave,
      case when v_status = 'confirmada' then now() end
    )
    returning id into v_venda_id;
  exception when unique_violation then
    get stacked diagnostics v_constraint = constraint_name;
    if v_constraint = 'uq_clinica_vendas_idempotency' then
      select id, status into v_existente
        from public.clinica_vendas
       where organization_id = p_org and idempotency_key = v_chave;
      return jsonb_build_object('id', v_existente.id, 'status', v_existente.status, 'ja_existia', true);
    end if;
    raise;
  end;

  -- Itens, com o desconto rateado por maiores restos.
  insert into public.clinica_venda_itens (
    organization_id, venda_id, tipo, pacote_modelo_id, produto_id, descricao,
    quantidade, preco_unitario_cents, subtotal_cents, desconto_cents, total_cents, snapshot, posicao
  )
  with linhas as (
    select l, (ord - 1)::integer as posicao,
           (l ->> 'quantidade')::bigint * (l ->> 'preco')::bigint as subtotal
      from jsonb_array_elements(v_linhas) with ordinality as t(l, ord)
  ),
  base as (
    select linhas.*,
           case when v_subtotal = 0 then 0
                else floor(subtotal::numeric * v_desconto / v_subtotal)::bigint end as desc_base,
           case when v_subtotal = 0 then 0
                else mod(subtotal::numeric * v_desconto, v_subtotal) end as resto
      from linhas
  ),
  ordenado as (
    select base.*, row_number() over (order by resto desc, posicao) as rk,
           v_desconto - sum(desc_base) over () as sobra
      from base
  )
  select p_org, v_venda_id, l ->> 'tipo',
         nullif(l ->> 'pacote_modelo_id', '')::uuid, nullif(l ->> 'produto_id', '')::uuid,
         l ->> 'descricao', (l ->> 'quantidade')::integer, (l ->> 'preco')::bigint,
         subtotal,
         desc_base + case when rk <= sobra then 1 else 0 end,
         subtotal - (desc_base + case when rk <= sobra then 1 else 0 end),
         l -> 'snapshot', posicao
    from ordenado;

  if jsonb_typeof(p_dados -> 'pagamentos') = 'array' then
    insert into public.clinica_venda_pagamentos (
      organization_id, venda_id, forma, valor_cents, parcelas, primeiro_vencimento, observacao, posicao
    )
    select p_org, v_venda_id, p ->> 'forma', (p ->> 'valor_cents')::bigint,
           coalesce((p ->> 'parcelas')::integer, 1),
           nullif(p ->> 'primeiro_vencimento', '')::date,
           nullif(btrim(coalesce(p ->> 'observacao', '')), ''),
           (ord - 1)::integer
      from jsonb_array_elements(p_dados -> 'pagamentos') with ordinality as t(p, ord);
  end if;

  return jsonb_build_object('id', v_venda_id, 'status', v_status, 'ja_existia', false);
end;
$$;

revoke execute on function public.fn_clinica_criar_venda(uuid, jsonb) from public, anon;
grant execute on function public.fn_clinica_criar_venda(uuid, jsonb) to authenticated;

-- ---------------------------------------------------------------------------
-- Aprovar desconto acima do limite (R-DES-01)
-- ---------------------------------------------------------------------------
-- Gerente aprova até o limite DELE; acima disso, só o dono.
create or replace function public.fn_clinica_aprovar_desconto_venda(p_org uuid, p_venda uuid, p_motivo text)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_papel text;
  v_venda record;
  v_limite numeric;
  v_tem_pacote boolean;
  v_status text;
begin
  v_papel := public.fn_clinica_exigir_acesso(p_org, 'manager');
  if char_length(btrim(coalesce(p_motivo, ''))) < 5 then
    raise exception 'clinica_motivo_obrigatorio' using errcode = '23514';
  end if;

  select * into v_venda from public.clinica_vendas
   where id = p_venda and organization_id = p_org
   for update;
  if not found then
    raise exception 'clinica_venda_nao_encontrada' using errcode = 'P0002';
  end if;
  if v_venda.status <> 'aguardando_aprovacao' then
    raise exception 'clinica_venda_estado_invalido' using errcode = '55000';
  end if;

  v_limite := public.fn_clinica_limite_desconto(p_org, v_papel);
  if v_limite is not null and v_venda.desconto_cents > round(v_venda.subtotal_cents * v_limite / 100) then
    raise exception 'clinica_desconto_acima_do_seu_limite' using errcode = '42501';
  end if;

  select exists (select 1 from public.clinica_venda_itens where venda_id = p_venda and tipo = 'pacote')
    into v_tem_pacote;
  v_status := case when v_tem_pacote then 'aguardando_contrato' else 'confirmada' end;

  update public.clinica_vendas
     set status = v_status,
         desconto_aprovado_por = auth.uid(),
         desconto_aprovado_em = now(),
         desconto_motivo = btrim(p_motivo),
         confirmada_em = case when v_status = 'confirmada' then now() else confirmada_em end,
         updated_at = now()
   where id = p_venda and organization_id = p_org;

  return jsonb_build_object('id', p_venda, 'status', v_status);
end;
$$;

revoke execute on function public.fn_clinica_aprovar_desconto_venda(uuid, uuid, text) from public, anon;
grant execute on function public.fn_clinica_aprovar_desconto_venda(uuid, uuid, text) to authenticated;

-- ---------------------------------------------------------------------------
-- Cancelar venda ainda não confirmada (confirmada → distrato, fase futura)
-- ---------------------------------------------------------------------------
create or replace function public.fn_clinica_cancelar_venda(p_org uuid, p_venda uuid, p_motivo text)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_status text;
begin
  perform public.fn_clinica_exigir_acesso(p_org, 'manager');
  if char_length(btrim(coalesce(p_motivo, ''))) < 5 then
    raise exception 'clinica_motivo_obrigatorio' using errcode = '23514';
  end if;

  select status into v_status from public.clinica_vendas
   where id = p_venda and organization_id = p_org
   for update;
  if not found then
    raise exception 'clinica_venda_nao_encontrada' using errcode = 'P0002';
  end if;
  if v_status not in ('aguardando_aprovacao', 'aguardando_contrato') then
    raise exception 'clinica_venda_estado_invalido' using errcode = '55000';
  end if;

  update public.clinica_vendas
     set status = 'cancelada',
         cancelada_em = now(),
         cancelada_por = auth.uid(),
         cancelamento_motivo = btrim(p_motivo),
         updated_at = now()
   where id = p_venda and organization_id = p_org;

  return jsonb_build_object('id', p_venda, 'status', 'cancelada');
end;
$$;

revoke execute on function public.fn_clinica_cancelar_venda(uuid, uuid, text) from public, anon;
grant execute on function public.fn_clinica_cancelar_venda(uuid, uuid, text) to authenticated;

-- ---- contrato da clínica: modelos versionados, contratos e bucket (migration 0230) ----
-- Versão publicada imutável, eventos append-only, bucket privado `contratos` (só o
-- servidor lê/escreve). Entra ANTES da VARREDURA anon.

-- ---------------------------------------------------------------------------
-- Modelos
-- ---------------------------------------------------------------------------
create table if not exists public.clinica_contrato_modelos (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  nome text not null check (char_length(btrim(nome)) between 1 and 120),
  tipo text not null default 'contrato' check (tipo in ('contrato', 'distrato')),
  arquivado_em timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  created_by uuid references auth.users(id) on delete set null
);

comment on table public.clinica_contrato_modelos is
  'Modelos de contrato da clínica (o texto fica em clinica_contrato_modelo_versoes). Migration 0230.';

create unique index if not exists uq_clinica_contrato_modelos_nome
  on public.clinica_contrato_modelos (organization_id, lower(nome))
  where arquivado_em is null;

alter table public.clinica_contrato_modelos enable row level security;

drop policy if exists clinica_contrato_modelos_select on public.clinica_contrato_modelos;
create policy clinica_contrato_modelos_select on public.clinica_contrato_modelos for select
  using (organization_id in (select public.fn_orgs_com_modulo('clinica_pacotes')));

drop policy if exists clinica_contrato_modelos_insert on public.clinica_contrato_modelos;
create policy clinica_contrato_modelos_insert on public.clinica_contrato_modelos for insert
  with check (
    organization_id in (select public.fn_orgs_com_modulo('clinica_pacotes'))
    and (public.fn_is_platform_admin() or public.fn_role_at_least(organization_id, 'manager'))
  );

drop policy if exists clinica_contrato_modelos_update on public.clinica_contrato_modelos;
create policy clinica_contrato_modelos_update on public.clinica_contrato_modelos for update
  using (
    organization_id in (select public.fn_orgs_com_modulo('clinica_pacotes'))
    and (public.fn_is_platform_admin() or public.fn_role_at_least(organization_id, 'manager'))
  )
  with check (
    organization_id in (select public.fn_orgs_com_modulo('clinica_pacotes'))
    and (public.fn_is_platform_admin() or public.fn_role_at_least(organization_id, 'manager'))
  );

revoke all on public.clinica_contrato_modelos from anon;
revoke delete on public.clinica_contrato_modelos from authenticated;

-- ---------------------------------------------------------------------------
-- Versões (o texto)
-- ---------------------------------------------------------------------------
create table if not exists public.clinica_contrato_modelo_versoes (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  modelo_id uuid not null references public.clinica_contrato_modelos(id) on delete cascade,
  versao integer not null check (versao >= 1),
  corpo text not null check (char_length(corpo) between 1 and 100000),
  clausula_aceite text not null check (char_length(btrim(clausula_aceite)) between 10 and 4000),
  status text not null default 'rascunho' check (status in ('rascunho', 'publicada')),
  publicada_em timestamptz,
  publicada_por uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  created_by uuid references auth.users(id) on delete set null,
  constraint uq_clinica_contrato_modelo_versoes unique (modelo_id, versao),
  constraint clinica_contrato_modelo_versoes_publicada_tem_data
    check ((status = 'publicada') = (publicada_em is not null))
);

comment on table public.clinica_contrato_modelo_versoes is
  'Texto versionado do modelo de contrato. Publicada = imutável (trigger). 1 rascunho por modelo. Migration 0230.';

create unique index if not exists uq_clinica_contrato_modelo_um_rascunho
  on public.clinica_contrato_modelo_versoes (modelo_id)
  where status = 'rascunho';

-- Versão e modelo da MESMA org; publicada não muda nem some.
create or replace function public.fn_clinica_versao_contrato_guarda()
returns trigger
language plpgsql
set search_path to 'public'
as $$
begin
  if tg_op = 'DELETE' then
    -- Exceção única: a org inteira está sendo apagada (cascata) — ela já não existe.
    if old.status = 'publicada'
       and exists (select 1 from public.organizations o where o.id = old.organization_id) then
      raise exception 'clinica_versao_publicada_imutavel' using errcode = '55000';
    end if;
    return old;
  end if;

  if not exists (
    select 1 from public.clinica_contrato_modelos m
     where m.id = new.modelo_id and m.organization_id = new.organization_id
  ) then
    raise exception 'clinica_versao_de_outra_org' using errcode = '23514';
  end if;

  if tg_op = 'UPDATE' then
    if old.status = 'publicada' then
      raise exception 'clinica_versao_publicada_imutavel' using errcode = '55000';
    end if;
    if new.modelo_id is distinct from old.modelo_id
       or new.organization_id is distinct from old.organization_id
       or new.versao is distinct from old.versao then
      raise exception 'clinica_versao_publicada_imutavel' using errcode = '55000';
    end if;
  end if;
  return new;
end;
$$;

revoke execute on function public.fn_clinica_versao_contrato_guarda() from public, anon;

drop trigger if exists trg_clinica_versao_contrato_guarda on public.clinica_contrato_modelo_versoes;
create trigger trg_clinica_versao_contrato_guarda
  before insert or update or delete on public.clinica_contrato_modelo_versoes
  for each row execute function public.fn_clinica_versao_contrato_guarda();

alter table public.clinica_contrato_modelo_versoes enable row level security;

drop policy if exists clinica_contrato_modelo_versoes_select on public.clinica_contrato_modelo_versoes;
create policy clinica_contrato_modelo_versoes_select on public.clinica_contrato_modelo_versoes for select
  using (organization_id in (select public.fn_orgs_com_modulo('clinica_pacotes')));

-- Gerente escreve RASCUNHO; publicar é pela função do dono (with check barra status publicada).
drop policy if exists clinica_contrato_modelo_versoes_insert on public.clinica_contrato_modelo_versoes;
create policy clinica_contrato_modelo_versoes_insert on public.clinica_contrato_modelo_versoes for insert
  with check (
    status = 'rascunho'
    and organization_id in (select public.fn_orgs_com_modulo('clinica_pacotes'))
    and (public.fn_is_platform_admin() or public.fn_role_at_least(organization_id, 'manager'))
  );

drop policy if exists clinica_contrato_modelo_versoes_update on public.clinica_contrato_modelo_versoes;
create policy clinica_contrato_modelo_versoes_update on public.clinica_contrato_modelo_versoes for update
  using (
    status = 'rascunho'
    and organization_id in (select public.fn_orgs_com_modulo('clinica_pacotes'))
    and (public.fn_is_platform_admin() or public.fn_role_at_least(organization_id, 'manager'))
  )
  with check (
    status = 'rascunho'
    and organization_id in (select public.fn_orgs_com_modulo('clinica_pacotes'))
    and (public.fn_is_platform_admin() or public.fn_role_at_least(organization_id, 'manager'))
  );

drop policy if exists clinica_contrato_modelo_versoes_delete on public.clinica_contrato_modelo_versoes;
create policy clinica_contrato_modelo_versoes_delete on public.clinica_contrato_modelo_versoes for delete
  using (
    status = 'rascunho'
    and organization_id in (select public.fn_orgs_com_modulo('clinica_pacotes'))
    and (public.fn_is_platform_admin() or public.fn_role_at_least(organization_id, 'manager'))
  );

revoke all on public.clinica_contrato_modelo_versoes from anon;

-- ---------------------------------------------------------------------------
-- Contratos
-- ---------------------------------------------------------------------------
create table if not exists public.clinica_contratos (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  venda_id uuid not null references public.clinica_vendas(id),
  contact_id uuid not null references public.contacts(id),
  modelo_versao_id uuid not null references public.clinica_contrato_modelo_versoes(id),
  tipo text not null default 'contrato' check (tipo in ('contrato', 'distrato')),
  status text not null default 'gerado'
    check (status in ('gerado', 'enviado', 'visualizado', 'assinado', 'expirado', 'cancelado')),
  pdf_path text not null,
  pdf_sha256 text not null check (pdf_sha256 ~ '^[0-9a-f]{64}$'),
  pdf_bytes integer not null check (pdf_bytes > 0),
  cancelado_em timestamptz,
  cancelado_motivo text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  created_by uuid references auth.users(id) on delete set null,
  constraint clinica_contratos_cancelado_tem_motivo
    check (status <> 'cancelado' or (cancelado_em is not null and cancelado_motivo is not null))
);

comment on table public.clinica_contratos is
  'Contrato de uma venda: versão do modelo, PDF no bucket `contratos` e SHA-256. Escrita só por função. Migration 0230.';

-- Um contrato VIVO por venda (cancelado/expirado não contam: gerar de novo é permitido).
create unique index if not exists uq_clinica_contratos_vivo_por_venda
  on public.clinica_contratos (venda_id)
  where status in ('gerado', 'enviado', 'visualizado', 'assinado');
create index if not exists idx_clinica_contratos_org_criado
  on public.clinica_contratos (organization_id, created_at desc);

create or replace function public.fn_clinica_contrato_guarda()
returns trigger
language plpgsql
set search_path to 'public'
as $$
begin
  if new.organization_id is distinct from old.organization_id
     or new.venda_id is distinct from old.venda_id
     or new.contact_id is distinct from old.contact_id
     or new.modelo_versao_id is distinct from old.modelo_versao_id
     or new.tipo is distinct from old.tipo
     or new.pdf_path is distinct from old.pdf_path
     or new.pdf_sha256 is distinct from old.pdf_sha256
     or new.pdf_bytes is distinct from old.pdf_bytes
     or new.created_at is distinct from old.created_at then
    raise exception 'clinica_contrato_imutavel' using errcode = '55000';
  end if;
  if new.status is distinct from old.status and not (
       (old.status = 'gerado' and new.status in ('enviado', 'cancelado'))
    or (old.status = 'enviado' and new.status in ('visualizado', 'assinado', 'expirado', 'cancelado'))
    or (old.status = 'visualizado' and new.status in ('assinado', 'expirado', 'cancelado'))
  ) then
    raise exception 'clinica_contrato_transicao_invalida' using errcode = '55000';
  end if;
  return new;
end;
$$;

revoke execute on function public.fn_clinica_contrato_guarda() from public, anon;

drop trigger if exists trg_clinica_contrato_guarda on public.clinica_contratos;
create trigger trg_clinica_contrato_guarda
  before update on public.clinica_contratos
  for each row execute function public.fn_clinica_contrato_guarda();

alter table public.clinica_contratos enable row level security;

drop policy if exists clinica_contratos_select on public.clinica_contratos;
create policy clinica_contratos_select on public.clinica_contratos for select
  using (organization_id in (select public.fn_orgs_com_modulo('clinica_pacotes')));

revoke all on public.clinica_contratos from anon;
revoke insert, update, delete on public.clinica_contratos from authenticated;

-- ---------------------------------------------------------------------------
-- Eventos do contrato (append-only)
-- ---------------------------------------------------------------------------
create table if not exists public.clinica_contrato_eventos (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  contrato_id uuid not null references public.clinica_contratos(id),
  tipo text not null
    check (tipo in ('gerado', 'cancelado', 'enviado', 'visualizado', 'codigo_enviado', 'assinado', 'expirado')),
  payload jsonb not null default '{}'::jsonb,
  ator_user_id uuid references auth.users(id) on delete set null,
  ocorrido_em timestamptz not null default now()
);

comment on table public.clinica_contrato_eventos is
  'Trilha do contrato (spec contract_events). Append-only: UPDATE/DELETE barrados por grant e trigger. Migration 0230.';

create index if not exists idx_clinica_contrato_eventos_contrato
  on public.clinica_contrato_eventos (contrato_id, ocorrido_em);

create or replace function public.fn_clinica_contrato_evento_imutavel()
returns trigger
language plpgsql
set search_path to 'public'
as $$
begin
  -- Exceção única: DELETE em cascata da org inteira (a org já não existe).
  if tg_op = 'DELETE'
     and not exists (select 1 from public.organizations o where o.id = old.organization_id) then
    return old;
  end if;
  raise exception 'clinica_contrato_evento_imutavel' using errcode = '55000';
end;
$$;

revoke execute on function public.fn_clinica_contrato_evento_imutavel() from public, anon;

drop trigger if exists trg_clinica_contrato_evento_imutavel on public.clinica_contrato_eventos;
create trigger trg_clinica_contrato_evento_imutavel
  before update or delete on public.clinica_contrato_eventos
  for each row execute function public.fn_clinica_contrato_evento_imutavel();

alter table public.clinica_contrato_eventos enable row level security;

drop policy if exists clinica_contrato_eventos_select on public.clinica_contrato_eventos;
create policy clinica_contrato_eventos_select on public.clinica_contrato_eventos for select
  using (organization_id in (select public.fn_orgs_com_modulo('clinica_pacotes')));

revoke all on public.clinica_contrato_eventos from anon;
revoke insert, update, delete on public.clinica_contrato_eventos from authenticated;

-- ---------------------------------------------------------------------------
-- Bucket privado `contratos` (sem policy para authenticated: só o servidor)
-- ---------------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('contratos', 'contratos', false, 10485760, array['application/pdf'])
on conflict (id) do nothing;

-- ---------------------------------------------------------------------------
-- Salvar rascunho (gerente+; security invoker: roda com a RLS de quem chama)
-- ---------------------------------------------------------------------------
-- p_modelo NULL cria o modelo e a versão 1. Com modelo: atualiza o rascunho, ou
-- abre o próximo número de versão se só houver publicadas. Devolve
-- { modelo_id, versao_id, versao }.
create or replace function public.fn_clinica_salvar_rascunho_contrato(p_org uuid, p_modelo uuid, p_dados jsonb)
returns jsonb
language plpgsql
security invoker
set search_path to 'public'
as $$
declare
  v_modelo uuid := p_modelo;
  v_versao_id uuid;
  v_versao integer;
begin
  if v_modelo is null then
    insert into public.clinica_contrato_modelos (organization_id, nome, tipo, created_by)
    values (p_org, btrim(p_dados ->> 'nome'), coalesce(p_dados ->> 'tipo', 'contrato'), auth.uid())
    returning id into v_modelo;
  else
    update public.clinica_contrato_modelos
       set nome = btrim(p_dados ->> 'nome'), updated_at = now()
     where id = v_modelo and organization_id = p_org and arquivado_em is null;
    if not found then
      raise exception 'clinica_contrato_modelo_nao_encontrado' using errcode = 'P0002';
    end if;
  end if;

  update public.clinica_contrato_modelo_versoes
     set corpo = p_dados ->> 'corpo',
         clausula_aceite = btrim(p_dados ->> 'clausula_aceite'),
         updated_at = now()
   where modelo_id = v_modelo and organization_id = p_org and status = 'rascunho'
  returning id, versao into v_versao_id, v_versao;

  if v_versao_id is null then
    select coalesce(max(versao), 0) + 1 into v_versao
      from public.clinica_contrato_modelo_versoes where modelo_id = v_modelo;
    insert into public.clinica_contrato_modelo_versoes
      (organization_id, modelo_id, versao, corpo, clausula_aceite, status, created_by)
    values (p_org, v_modelo, v_versao, p_dados ->> 'corpo', btrim(p_dados ->> 'clausula_aceite'), 'rascunho', auth.uid())
    returning id into v_versao_id;
  end if;

  return jsonb_build_object('modelo_id', v_modelo, 'versao_id', v_versao_id, 'versao', v_versao);
end;
$$;

revoke execute on function public.fn_clinica_salvar_rascunho_contrato(uuid, uuid, jsonb) from public, anon;
grant execute on function public.fn_clinica_salvar_rascunho_contrato(uuid, uuid, jsonb) to authenticated;

-- ---------------------------------------------------------------------------
-- Publicar o rascunho (só dono)
-- ---------------------------------------------------------------------------
create or replace function public.fn_clinica_publicar_modelo_contrato(p_org uuid, p_modelo uuid)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_versao_id uuid;
  v_versao integer;
begin
  perform public.fn_clinica_exigir_acesso(p_org, 'admin');

  select v.id, v.versao into v_versao_id, v_versao
    from public.clinica_contrato_modelo_versoes v
    join public.clinica_contrato_modelos m on m.id = v.modelo_id
   where v.modelo_id = p_modelo and v.organization_id = p_org and v.status = 'rascunho'
     and m.arquivado_em is null
   for update of v;
  if v_versao_id is null then
    raise exception 'clinica_contrato_sem_rascunho' using errcode = 'P0002';
  end if;

  update public.clinica_contrato_modelo_versoes
     set status = 'publicada', publicada_em = now(), publicada_por = auth.uid(), updated_at = now()
   where id = v_versao_id;

  return jsonb_build_object('versao_id', v_versao_id, 'versao', v_versao);
end;
$$;

revoke execute on function public.fn_clinica_publicar_modelo_contrato(uuid, uuid) from public, anon;
grant execute on function public.fn_clinica_publicar_modelo_contrato(uuid, uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- Registrar o contrato gerado (atendente+)
-- ---------------------------------------------------------------------------
-- O servidor já gerou o PDF e o subiu no bucket. Aqui o banco confere: venda
-- aguardando contrato, versão PUBLICADA da org, e o objeto existe no bucket com
-- o nome que o hash exige (<org>/<venda>/<sha256>.pdf). Contrato anterior ainda
-- não enviado é cancelado (fica na trilha); já enviado bloqueia — cancelar envio
-- é outra decisão (2d). Devolve { id }.
create or replace function public.fn_clinica_registrar_contrato(
  p_org uuid,
  p_venda uuid,
  p_contrato uuid,
  p_versao uuid,
  p_sha256 text,
  p_bytes integer
)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_venda record;
  v_path text;
  v_anterior record;
begin
  perform public.fn_clinica_exigir_acesso(p_org, 'agent');

  select id, contact_id, status into v_venda
    from public.clinica_vendas
   where id = p_venda and organization_id = p_org
   for update;
  if not found then
    raise exception 'clinica_venda_nao_encontrada' using errcode = 'P0002';
  end if;
  if v_venda.status <> 'aguardando_contrato' then
    raise exception 'clinica_venda_estado_invalido' using errcode = '55000';
  end if;

  if not exists (
    select 1 from public.clinica_contrato_modelo_versoes
     where id = p_versao and organization_id = p_org and status = 'publicada'
  ) then
    raise exception 'clinica_contrato_versao_invalida' using errcode = '23514';
  end if;

  if p_sha256 is null or p_sha256 !~ '^[0-9a-f]{64}$' then
    raise exception 'clinica_contrato_hash_invalido' using errcode = '22023';
  end if;
  v_path := p_org::text || '/' || p_venda::text || '/' || p_sha256 || '.pdf';
  if not exists (select 1 from storage.objects where bucket_id = 'contratos' and name = v_path) then
    raise exception 'clinica_contrato_pdf_ausente' using errcode = '23514';
  end if;

  for v_anterior in
    select id, status from public.clinica_contratos
     where venda_id = p_venda and organization_id = p_org
       and status in ('gerado', 'enviado', 'visualizado', 'assinado')
     for update
  loop
    if v_anterior.status <> 'gerado' then
      raise exception 'clinica_contrato_ja_enviado' using errcode = '55000';
    end if;
    update public.clinica_contratos
       set status = 'cancelado', cancelado_em = now(),
           cancelado_motivo = 'Substituído por um contrato gerado de novo', updated_at = now()
     where id = v_anterior.id;
    insert into public.clinica_contrato_eventos (organization_id, contrato_id, tipo, payload, ator_user_id)
    values (p_org, v_anterior.id, 'cancelado', jsonb_build_object('motivo', 'substituido', 'por', p_contrato), auth.uid());
  end loop;

  insert into public.clinica_contratos (
    id, organization_id, venda_id, contact_id, modelo_versao_id, status, pdf_path, pdf_sha256, pdf_bytes, created_by
  ) values (
    p_contrato, p_org, p_venda, v_venda.contact_id, p_versao, 'gerado', v_path, p_sha256, p_bytes, auth.uid()
  );

  insert into public.clinica_contrato_eventos (organization_id, contrato_id, tipo, payload, ator_user_id)
  values (p_org, p_contrato, 'gerado', jsonb_build_object('sha256', p_sha256, 'bytes', p_bytes, 'versao_id', p_versao), auth.uid());

  return jsonb_build_object('id', p_contrato);
end;
$$;

revoke execute on function public.fn_clinica_registrar_contrato(uuid, uuid, uuid, uuid, text, integer) from public, anon;
grant execute on function public.fn_clinica_registrar_contrato(uuid, uuid, uuid, uuid, text, integer) to authenticated;

-- ---- assinatura do contrato: pedidos, segredos e funções da página pública (migration 0231) ----
-- Prova de autoria = mensagem RECEBIDA do WhatsApp do cliente com o código (o banco procura).
-- Segredos em tabela sem policy nem grant. Entra ANTES da VARREDURA anon.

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

-- ---- pacote do cliente e saldo de sessões: livro-razão e ativação na venda confirmada (migration 0232) ----
-- Saldo = soma dos movimentos (imutáveis). Ativação por trigger em clinica_vendas.
-- Entra ANTES da VARREDURA anon.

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

-- ---- baixa de sessão e confirmação pelo cliente (migration 0233) ----
-- Débito no registro; confirmação pela RESPOSTA do cliente (inbound) ou presencial; gerência com motivo.
-- Entra ANTES da VARREDURA anon.

-- ---------------------------------------------------------------------------
-- Sessões
-- ---------------------------------------------------------------------------
create table if not exists public.clinica_sessoes (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  pacote_id uuid not null references public.clinica_pacotes_cliente(id),
  saldo_id uuid not null references public.clinica_pacote_saldos(id),
  contact_id uuid not null references public.contacts(id),
  appointment_id uuid references public.calendar_appointments(id) on delete set null,
  tipo text not null default 'realizada' check (tipo in ('realizada', 'falta')),
  consome boolean not null,
  status text not null default 'pendente' check (status in ('pendente', 'confirmada', 'contestada', 'estornada')),
  realizada_em timestamptz not null default now(),
  profissional_user_id uuid references auth.users(id) on delete set null,
  registrado_por uuid references auth.users(id) on delete set null,
  idempotency_key uuid not null,
  pedido_canal_id uuid references public.channel_sessions(id) on delete set null,
  pedido_conversation_id uuid references public.conversations(id) on delete set null,
  pedido_enviado_em timestamptz,
  pedido_mensagem_id uuid,
  pedido_erro text,
  confirmacao_metodo text check (confirmacao_metodo is null or confirmacao_metodo in ('whatsapp', 'presencial', 'gerencia')),
  confirmada_em timestamptz,
  confirmacao_evidencia jsonb,
  contestada_em timestamptz,
  estornada_em timestamptz,
  estornada_por uuid references auth.users(id) on delete set null,
  estorno_motivo text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint clinica_sessoes_confirmada_completa
    check (status <> 'confirmada' or (confirmada_em is not null and confirmacao_metodo is not null and confirmacao_evidencia is not null)),
  constraint clinica_sessoes_estornada_completa
    check (status <> 'estornada' or (estornada_em is not null and char_length(btrim(coalesce(estorno_motivo, ''))) >= 5))
);

comment on table public.clinica_sessoes is
  'Sessão registrada contra o saldo de um pacote. Débito no registro; confirmação do cliente (WhatsApp/presencial) ou override. Escrita só por função. Migration 0233.';

create unique index if not exists uq_clinica_sessoes_idempotency on public.clinica_sessoes (organization_id, idempotency_key);
-- R-PAC-03: o mesmo agendamento nunca baixa duas vezes (a estornada libera).
create unique index if not exists uq_clinica_sessoes_agendamento
  on public.clinica_sessoes (appointment_id) where appointment_id is not null and status <> 'estornada';
create index if not exists idx_clinica_sessoes_pacote on public.clinica_sessoes (pacote_id, realizada_em desc);
create index if not exists idx_clinica_sessoes_fila on public.clinica_sessoes (organization_id, status, created_at)
  where status in ('pendente', 'contestada');
create index if not exists idx_clinica_sessoes_conversa_pendente on public.clinica_sessoes (pedido_conversation_id)
  where status = 'pendente' and pedido_conversation_id is not null;

-- Livro-razão aponta para a sessão (a coluna nasceu na 0232 sem FK).
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'clinica_pacote_movimentos_sessao_fk') then
    alter table public.clinica_pacote_movimentos
      add constraint clinica_pacote_movimentos_sessao_fk foreign key (sessao_id) references public.clinica_sessoes(id);
  end if;
end;
$$;

-- Identidade e evidência imutáveis; estado só pela máquina (§5).
create or replace function public.fn_clinica_sessao_guarda()
returns trigger
language plpgsql
set search_path to 'public'
as $$
begin
  if new.organization_id is distinct from old.organization_id
     or new.pacote_id is distinct from old.pacote_id
     or new.saldo_id is distinct from old.saldo_id
     or new.contact_id is distinct from old.contact_id
     or new.tipo is distinct from old.tipo
     or new.consome is distinct from old.consome
     or new.realizada_em is distinct from old.realizada_em
     or new.idempotency_key is distinct from old.idempotency_key
     or new.created_at is distinct from old.created_at
     or (new.appointment_id is distinct from old.appointment_id and new.appointment_id is not null)
     or (old.confirmada_em is not null and new.confirmada_em is distinct from old.confirmada_em)
     -- Evidência gravada não muda — exceto quando o gerente decide uma contestada
     -- (a nova evidência guarda a resposta anterior dentro dela).
     or (old.confirmacao_evidencia is not null and new.confirmacao_evidencia is distinct from old.confirmacao_evidencia
         and not (old.status = 'contestada' and new.status = 'confirmada'))
     or (old.estornada_em is not null and new.estornada_em is distinct from old.estornada_em) then
    raise exception 'clinica_sessao_imutavel' using errcode = '55000';
  end if;
  if new.status is distinct from old.status and not (
       (old.status = 'pendente' and new.status in ('confirmada', 'contestada', 'estornada'))
    or (old.status = 'contestada' and new.status in ('confirmada', 'estornada'))
    or (old.status = 'confirmada' and new.status = 'estornada')
  ) then
    raise exception 'clinica_sessao_transicao_invalida' using errcode = '55000';
  end if;
  return new;
end;
$$;

revoke execute on function public.fn_clinica_sessao_guarda() from public, anon;

drop trigger if exists trg_clinica_sessao_guarda on public.clinica_sessoes;
create trigger trg_clinica_sessao_guarda
  before update on public.clinica_sessoes
  for each row execute function public.fn_clinica_sessao_guarda();

alter table public.clinica_sessoes enable row level security;

drop policy if exists clinica_sessoes_select on public.clinica_sessoes;
create policy clinica_sessoes_select on public.clinica_sessoes for select
  using (organization_id in (select public.fn_orgs_com_modulo('clinica_pacotes')));

revoke all on public.clinica_sessoes from anon;
revoke insert, update, delete on public.clinica_sessoes from authenticated;

-- Bucket privado da assinatura presencial (imagem). Sem policy: só o servidor.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('clinica-evidencias', 'clinica-evidencias', false, 1048576, array['image/png'])
on conflict (id) do nothing;

-- ---------------------------------------------------------------------------
-- Registrar sessão (atendente+)
-- ---------------------------------------------------------------------------
-- p_dados: { idempotency_key, saldo_id, tipo: 'realizada'|'falta', appointment_id?,
--            profissional_user_id? }. Devolve { id, status, consome, saldo, ja_existia }.
create or replace function public.fn_clinica_sessao_registrar(p_org uuid, p_dados jsonb)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_chave uuid;
  v_existente record;
  v_saldo record;
  v_ag record;
  v_ag_id uuid;
  v_tipo text := coalesce(p_dados ->> 'tipo', 'realizada');
  v_consome boolean;
  v_atual integer;
  v_id uuid;
  v_realizada timestamptz := now();
  v_constraint text;
begin
  perform public.fn_clinica_exigir_acesso(p_org, 'agent');

  begin
    v_chave := (p_dados ->> 'idempotency_key')::uuid;
  exception when others then
    v_chave := null;
  end;
  if v_chave is null then
    raise exception 'clinica_sessao_sem_chave' using errcode = '22023';
  end if;
  if v_tipo not in ('realizada', 'falta') then
    raise exception 'clinica_sessao_tipo_invalido' using errcode = '22023';
  end if;

  select id, status into v_existente from public.clinica_sessoes where organization_id = p_org and idempotency_key = v_chave;
  if found then
    return jsonb_build_object('id', v_existente.id, 'status', v_existente.status, 'ja_existia', true);
  end if;

  -- Trava a linha do PACOTE: duas baixas simultâneas não usam o mesmo saldo.
  select s.id, s.pacote_id, s.event_type_id, p.contact_id, p.status as pacote_status, p.expira_em
    into v_saldo
    from public.clinica_pacote_saldos s
    join public.clinica_pacotes_cliente p on p.id = s.pacote_id
   where s.id = (p_dados ->> 'saldo_id')::uuid and s.organization_id = p_org
   for update of p;
  if not found then
    raise exception 'clinica_sessao_saldo_invalido' using errcode = 'P0002';
  end if;
  if v_saldo.pacote_status = 'congelado' then
    raise exception 'clinica_sessao_pacote_congelado' using errcode = '55000';     -- R-PAC-06
  end if;
  if v_saldo.pacote_status <> 'ativo' then
    raise exception 'clinica_sessao_pacote_inativo' using errcode = '55000';
  end if;
  if v_saldo.expira_em <= now() then
    raise exception 'clinica_sessao_pacote_vencido' using errcode = '55000';       -- R-PAC-05
  end if;

  if nullif(p_dados ->> 'appointment_id', '') is not null then
    select id, contact_id, event_type_id, status, starts_at into v_ag
      from public.calendar_appointments
     where id = (p_dados ->> 'appointment_id')::uuid and organization_id = p_org;
    if not found or v_ag.contact_id <> v_saldo.contact_id then
      raise exception 'clinica_sessao_agendamento_invalido' using errcode = '23514';
    end if;
    if v_ag.status = 'cancelled' then
      raise exception 'clinica_sessao_agendamento_cancelado' using errcode = '55000';
    end if;
    if v_ag.event_type_id is not null and v_saldo.event_type_id is not null and v_ag.event_type_id <> v_saldo.event_type_id then
      raise exception 'clinica_sessao_servico_diferente' using errcode = '23514';
    end if;
    v_realizada := v_ag.starts_at;
    v_ag_id := v_ag.id;
  end if;

  -- R-PAC-11: falta só consome se a regra da clínica mandar.
  v_consome := v_tipo = 'realizada' or coalesce(
    (select noshow_consome_sessao from public.clinica_configuracoes where organization_id = p_org), false);

  if v_consome then
    select coalesce(sum(quantidade), 0) into v_atual from public.clinica_pacote_movimentos where saldo_id = v_saldo.id;
    if v_atual <= 0 then
      raise exception 'clinica_sessao_sem_saldo' using errcode = '55000';          -- R-PAC-04
    end if;
  end if;

  begin
    insert into public.clinica_sessoes (
      organization_id, pacote_id, saldo_id, contact_id, appointment_id, tipo, consome, realizada_em,
      profissional_user_id, registrado_por, idempotency_key
    ) values (
      p_org, v_saldo.pacote_id, v_saldo.id, v_saldo.contact_id, v_ag_id, v_tipo, v_consome, v_realizada,
      nullif(p_dados ->> 'profissional_user_id', '')::uuid, auth.uid(), v_chave
    )
    returning id into v_id;
  exception when unique_violation then
    get stacked diagnostics v_constraint = constraint_name;
    if v_constraint = 'uq_clinica_sessoes_idempotency' then
      select id, status into v_existente from public.clinica_sessoes where organization_id = p_org and idempotency_key = v_chave;
      return jsonb_build_object('id', v_existente.id, 'status', v_existente.status, 'ja_existia', true);
    end if;
    if v_constraint = 'uq_clinica_sessoes_agendamento' then
      raise exception 'clinica_sessao_agendamento_ja_baixado' using errcode = '23505';   -- R-PAC-03
    end if;
    raise;
  end;

  if v_consome then
    insert into public.clinica_pacote_movimentos (organization_id, pacote_id, saldo_id, tipo, quantidade, sessao_id, criado_por)
    values (p_org, v_saldo.pacote_id, v_saldo.id, 'consumo', -1, v_id, auth.uid());
  end if;

  select coalesce(sum(quantidade), 0) into v_atual from public.clinica_pacote_movimentos where saldo_id = v_saldo.id;
  return jsonb_build_object('id', v_id, 'status', 'pendente', 'consome', v_consome, 'saldo', v_atual, 'ja_existia', false);
end;
$$;

revoke execute on function public.fn_clinica_sessao_registrar(uuid, jsonb) from public, anon;
grant execute on function public.fn_clinica_sessao_registrar(uuid, jsonb) to authenticated;

-- Registra o pedido de confirmação enviado pelo WhatsApp (ou a falha do envio).
create or replace function public.fn_clinica_sessao_marcar_pedido(
  p_org uuid, p_sessao uuid, p_canal uuid, p_conversa uuid, p_mensagem uuid, p_erro text
)
returns void
language plpgsql
security definer
set search_path to 'public'
as $$
begin
  perform public.fn_clinica_exigir_acesso(p_org, 'agent');
  if not exists (
    select 1 from public.conversations c
      join public.clinica_sessoes s on s.contact_id = c.contact_id
     where c.id = p_conversa and c.organization_id = p_org and c.channel_session_id = p_canal
       and s.id = p_sessao and s.organization_id = p_org
  ) then
    raise exception 'clinica_conversa_invalida' using errcode = '23514';
  end if;
  update public.clinica_sessoes
     set pedido_canal_id = p_canal, pedido_conversation_id = p_conversa,
         pedido_enviado_em = case when p_mensagem is not null then now() else pedido_enviado_em end,
         pedido_mensagem_id = coalesce(p_mensagem, pedido_mensagem_id),
         pedido_erro = case when p_mensagem is null then left(coalesce(p_erro, 'falha no envio'), 500) else null end,
         updated_at = now()
   where id = p_sessao and organization_id = p_org and status = 'pendente';
  if not found then
    raise exception 'clinica_sessao_estado_invalido' using errcode = '55000';
  end if;
end;
$$;

revoke execute on function public.fn_clinica_sessao_marcar_pedido(uuid, uuid, uuid, uuid, uuid, text) from public, anon;
grant execute on function public.fn_clinica_sessao_marcar_pedido(uuid, uuid, uuid, uuid, uuid, text) to authenticated;

-- ---------------------------------------------------------------------------
-- Resposta do cliente pelo WhatsApp (SÓ service role; chamada pelo handler)
-- ---------------------------------------------------------------------------
-- Lê a mensagem NO BANCO: precisa ser recebida (inbound), na conversa de um
-- pedido pendente e depois do pedido (7 dias no máximo). "SIM" confirma, "NÃO"
-- contesta (vai para a fila da gerência e devolve o saldo); outra coisa é
-- ignorada. Devolve as sessões afetadas, para a resposta com o saldo.
create or replace function public.fn_clinica_sessoes_processar_resposta(p_mensagem uuid)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_msg record;
  v_texto text;
  v_decisao text;
  v_s record;
  v_afetadas jsonb := '[]'::jsonb;
begin
  select id, organization_id, conversation_id, direction, body, sent_at into v_msg
    from public.messages where id = p_mensagem;
  if not found or v_msg.direction <> 'inbound' or v_msg.body is null then
    return jsonb_build_object('decisao', null, 'sessoes', v_afetadas);
  end if;
  if not exists (
    select 1 from public.organization_modules
     where organization_id = v_msg.organization_id and module = 'clinica_pacotes' and status = 'active'
  ) then
    return jsonb_build_object('decisao', null, 'sessoes', v_afetadas);
  end if;

  v_texto := lower(btrim(regexp_replace(v_msg.body, '[[:punct:]]', ' ', 'g')));
  v_decisao := case
    when v_texto ~ '^(sim|s|1|confirmo|confirmado|ok|isso)( |$)' then 'confirmar'
    when v_texto ~ '^(nao|não|n|2)( |$)' then 'contestar'
    else null
  end;
  if v_decisao is null then
    return jsonb_build_object('decisao', null, 'sessoes', v_afetadas);
  end if;

  for v_s in
    select s.id, s.pacote_id, s.saldo_id, s.consome
      from public.clinica_sessoes s
     where s.organization_id = v_msg.organization_id
       and s.pedido_conversation_id = v_msg.conversation_id
       and s.status = 'pendente'
       and s.pedido_enviado_em is not null
       and s.pedido_enviado_em <= v_msg.sent_at
       and s.pedido_enviado_em >= v_msg.sent_at - interval '7 days'
     for update
  loop
    if v_decisao = 'confirmar' then
      update public.clinica_sessoes
         set status = 'confirmada', confirmacao_metodo = 'whatsapp', confirmada_em = now(),
             confirmacao_evidencia = jsonb_build_object('mensagem_id', v_msg.id, 'texto', left(v_msg.body, 200)),
             updated_at = now()
       where id = v_s.id;
    else
      update public.clinica_sessoes
         set status = 'contestada', contestada_em = now(),
             confirmacao_evidencia = jsonb_build_object('mensagem_id', v_msg.id, 'texto', left(v_msg.body, 200)),
             updated_at = now()
       where id = v_s.id;
      -- Contestou: a sessão volta ao saldo enquanto a gerência decide.
      if v_s.consome then
        insert into public.clinica_pacote_movimentos (organization_id, pacote_id, saldo_id, tipo, quantidade, motivo, sessao_id)
        values (v_msg.organization_id, v_s.pacote_id, v_s.saldo_id, 'estorno', 1, 'Cliente contestou pelo WhatsApp', v_s.id);
      end if;
    end if;
    v_afetadas := v_afetadas || jsonb_build_array(v_s.id);
  end loop;

  return jsonb_build_object('decisao', v_decisao, 'sessoes', v_afetadas, 'conversation_id', v_msg.conversation_id,
                            'organization_id', v_msg.organization_id);
end;
$$;

revoke execute on function public.fn_clinica_sessoes_processar_resposta(uuid) from public, anon, authenticated;
grant execute on function public.fn_clinica_sessoes_processar_resposta(uuid) to service_role;

-- ---------------------------------------------------------------------------
-- Confirmação presencial (assinatura com o dedo) — atendente+
-- ---------------------------------------------------------------------------
-- O servidor sobe o PNG em clinica-evidencias/<org>/<sessao>/<sha256>.png; aqui
-- o banco confere que o objeto existe com esse nome.
create or replace function public.fn_clinica_sessao_confirmar_presencial(p_org uuid, p_sessao uuid, p_sha256 text)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_path text;
begin
  perform public.fn_clinica_exigir_acesso(p_org, 'agent');
  if p_sha256 is null or p_sha256 !~ '^[0-9a-f]{64}$' then
    raise exception 'clinica_sessao_evidencia_invalida' using errcode = '22023';
  end if;
  v_path := p_org::text || '/' || p_sessao::text || '/' || p_sha256 || '.png';
  if not exists (select 1 from storage.objects where bucket_id = 'clinica-evidencias' and name = v_path) then
    raise exception 'clinica_sessao_evidencia_ausente' using errcode = '23514';
  end if;
  update public.clinica_sessoes
     set status = 'confirmada', confirmacao_metodo = 'presencial', confirmada_em = now(),
         confirmacao_evidencia = jsonb_build_object('assinatura_path', v_path, 'sha256', p_sha256, 'registrado_por', auth.uid()),
         updated_at = now()
   where id = p_sessao and organization_id = p_org and status = 'pendente';
  if not found then
    raise exception 'clinica_sessao_estado_invalido' using errcode = '55000';
  end if;
  return jsonb_build_object('id', p_sessao, 'status', 'confirmada');
end;
$$;

revoke execute on function public.fn_clinica_sessao_confirmar_presencial(uuid, uuid, text) from public, anon;
grant execute on function public.fn_clinica_sessao_confirmar_presencial(uuid, uuid, text) to authenticated;

-- ---------------------------------------------------------------------------
-- Gerência: confirmar sem o cliente (override) e estornar — com motivo
-- ---------------------------------------------------------------------------
create or replace function public.fn_clinica_sessao_override(p_org uuid, p_sessao uuid, p_motivo text)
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
  select * into v from public.clinica_sessoes where id = p_sessao and organization_id = p_org for update;
  if not found then
    raise exception 'clinica_sessao_nao_encontrada' using errcode = 'P0002';
  end if;
  if v.status not in ('pendente', 'contestada') then
    raise exception 'clinica_sessao_estado_invalido' using errcode = '55000';
  end if;
  -- Contestada já devolveu o saldo: confirmar de novo debita outra vez.
  if v.status = 'contestada' and v.consome then
    if (select coalesce(sum(quantidade), 0) from public.clinica_pacote_movimentos where saldo_id = v.saldo_id) <= 0 then
      raise exception 'clinica_sessao_sem_saldo' using errcode = '55000';
    end if;
    insert into public.clinica_pacote_movimentos (organization_id, pacote_id, saldo_id, tipo, quantidade, motivo, sessao_id, criado_por)
    values (p_org, v.pacote_id, v.saldo_id, 'consumo', -1, btrim(p_motivo), v.id, auth.uid());
  end if;
  update public.clinica_sessoes
     set status = 'confirmada', confirmacao_metodo = 'gerencia', confirmada_em = now(),
         confirmacao_evidencia = jsonb_build_object('motivo', btrim(p_motivo), 'por', auth.uid(), 'status_anterior', v.status,
                                                    'resposta_anterior', v.confirmacao_evidencia),
         updated_at = now()
   where id = p_sessao;
  return jsonb_build_object('id', p_sessao, 'status', 'confirmada');
end;
$$;

revoke execute on function public.fn_clinica_sessao_override(uuid, uuid, text) from public, anon;
grant execute on function public.fn_clinica_sessao_override(uuid, uuid, text) to authenticated;

-- Estorno (R-PAC-07): devolve a sessão ao saldo (se ainda não devolvida).
create or replace function public.fn_clinica_sessao_estornar(p_org uuid, p_sessao uuid, p_motivo text)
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
  select * into v from public.clinica_sessoes where id = p_sessao and organization_id = p_org for update;
  if not found then
    raise exception 'clinica_sessao_nao_encontrada' using errcode = 'P0002';
  end if;
  if v.status not in ('pendente', 'confirmada', 'contestada') then
    raise exception 'clinica_sessao_estado_invalido' using errcode = '55000';
  end if;
  -- Contestada já devolveu o saldo; as outras devolvem agora (se consumiram).
  if v.consome and v.status <> 'contestada' then
    insert into public.clinica_pacote_movimentos (organization_id, pacote_id, saldo_id, tipo, quantidade, motivo, sessao_id, criado_por)
    values (p_org, v.pacote_id, v.saldo_id, 'estorno', 1, btrim(p_motivo), v.id, auth.uid());
  end if;
  update public.clinica_sessoes
     set status = 'estornada', estornada_em = now(), estornada_por = auth.uid(), estorno_motivo = btrim(p_motivo), updated_at = now()
   where id = p_sessao;
  return jsonb_build_object('id', p_sessao, 'status', 'estornada');
end;
$$;

revoke execute on function public.fn_clinica_sessao_estornar(uuid, uuid, text) from public, anon;
grant execute on function public.fn_clinica_sessao_estornar(uuid, uuid, text) to authenticated;

-- ---- sessão registrada atualiza a Agenda (migration 0234) ----
-- Entra ANTES da VARREDURA anon. Trigger só emite no event_log; o handler
-- clinica-sessao-agenda muda o agendamento pelo caminho da Agenda.
create or replace function public.fn_clinica_sessao_emite_registrada()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $$
begin
  if new.appointment_id is not null then
    insert into public.event_log (organization_id, event_type, entity_kind, entity_id, payload)
    values (
      new.organization_id,
      'clinica_sessao.registrada',
      'clinica_sessao',
      new.id,
      jsonb_build_object(
        'sessao_id', new.id,
        'appointment_id', new.appointment_id,
        'tipo', new.tipo,
        'registrado_por', new.registrado_por
      )
    );
  end if;
  return new;
end;
$$;

revoke execute on function public.fn_clinica_sessao_emite_registrada() from public, anon, authenticated;

drop trigger if exists trg_clinica_sessao_emite_registrada on public.clinica_sessoes;
create trigger trg_clinica_sessao_emite_registrada
  after insert on public.clinica_sessoes
  for each row execute function public.fn_clinica_sessao_emite_registrada();

-- Sessões já registradas (antes deste trigger) com agendamento ainda aberto.
insert into public.event_log (organization_id, event_type, entity_kind, entity_id, payload)
select s.organization_id, 'clinica_sessao.registrada', 'clinica_sessao', s.id,
       jsonb_build_object('sessao_id', s.id, 'appointment_id', s.appointment_id, 'tipo', s.tipo, 'registrado_por', s.registrado_por)
  from public.clinica_sessoes s
  join public.calendar_appointments a on a.id = s.appointment_id
 where s.status <> 'estornada'
   and a.status in ('pending', 'confirmed', 'declined')
   and not exists (
     select 1 from public.event_log e
      where e.event_type = 'clinica_sessao.registrada' and e.entity_id = s.id
   );

-- ---- celular com e sem o nono dígito é a mesma pessoa (migration 0236) ----
-- 0236 — o mesmo celular COM e SEM o nono dígito é a mesma pessoa.
--
-- ─── O defeito (medido em produção, 2026-12-04) ─────────────────────────────
--
-- O WhatsApp identifica celulares brasileiros antigos SEM o 9 (55 84 9646-6335),
-- e as pessoas digitam COM o 9 (55 84 99646-6335). `lib/channels/phone-variants.ts`
-- já tratava isso para a BUSCA no TypeScript (envio, importação, Belle), mas o
-- banco comparava o telefone EXATO em três lugares:
--
--   - `fn_upsert_wa_contact` (todo inbound do WhatsApp por QR) e
--     `fn_upsert_wa_contact_bsuid` (API oficial): a pessoa já cadastrada com o 9
--     (Belle, formulário, landing) que escrevia pelo WhatsApp virava um SEGUNDO
--     contato. 206 pares em 6 clínicas — 144 nascidos exatamente aqui.
--   - `fn_clinica_assinatura_checar_confirmacao`: procurava o código só na
--     conversa para onde o link foi enviado. A resposta da cliente caía na
--     conversa do gêmeo e a assinatura nunca concluía (Ads Pro, 2026-12-04).
--   - `fn_clinica_sessoes_processar_resposta`: o mesmo, para o SIM/NÃO da sessão.
--
-- ─── O conserto ─────────────────────────────────────────────────────────────
--
-- `fn_telefone_variantes` espelha `phoneLookupVariants` (mesma regra prudente:
-- só celular brasileiro gera variante; fixo e estrangeiro não). Um invariante
-- compara as duas implementações caso a caso.
--
-- `fn_conversas_equivalentes(conversa)` = as conversas da MESMA pessoa no MESMO
-- número da clínica: mesmo contato, contato fundido nele (ou ele no outro), ou
-- contato com o mesmo celular em outra forma. Assinatura e sessão passam a
-- aceitar a resposta vinda de qualquer uma delas. O canal (número da clínica) e
-- a organização continuam travados — não amplia quem pode confirmar, só deixa
-- de perder a confirmação legítima.
--
-- Os upserts de contato passam a reencontrar a pessoa por qualquer variante
-- (a forma exata tem preferência). Assinaturas das funções NÃO mudam.

create or replace function public.fn_telefone_variantes(p_raw text)
returns text[]
language plpgsql
immutable
set search_path = public
as $$
declare
  d text := regexp_replace(coalesce(p_raw, ''), '\D', '', 'g');
  v_ddd text;
  v_local text;
begin
  if d = '' then
    return '{}'::text[];
  end if;
  -- Fora do Brasil o nono dígito não existe.
  if left(d, 2) <> '55' then
    return array['+' || d];
  end if;
  v_ddd := substr(d, 3, 2);
  v_local := substr(d, 5);
  if length(v_ddd) <> 2 or v_ddd !~ '^[1-9][0-9]$' then
    return array['+' || d];
  end if;
  -- 12 dígitos: celular antigo sem o 9 (local começando em 6-9) → devolve o 9.
  if length(v_local) = 8 then
    if v_local !~ '^[6-9]' then
      return array['+' || d];
    end if;
    return array['+' || d, '+55' || v_ddd || '9' || v_local];
  end if;
  -- 13 dígitos: 9 + celular → remove o 9 só se o que sobra também é celular
  -- (um 9 grudado num fixo geraria o fixo REAL de outra pessoa).
  if length(v_local) = 9 and left(v_local, 1) = '9' and substr(v_local, 2) ~ '^[6-9]' then
    return array['+' || d, '+55' || v_ddd || substr(v_local, 2)];
  end if;
  return array['+' || d];
end;
$$;

revoke execute on function public.fn_telefone_variantes(text) from public, anon, authenticated;
grant execute on function public.fn_telefone_variantes(text) to service_role;

create or replace function public.fn_conversas_equivalentes(p_conversation uuid)
returns uuid[]
language sql
stable
set search_path = public
as $$
  with base as (
    select cv.organization_id, cv.channel_session_id, cv.contact_id, ct.phone_number,
           coalesce(ct.is_merged_into, ct.id) as raiz
      from public.conversations cv
      join public.contacts ct on ct.id = cv.contact_id
     where cv.id = p_conversation
  ),
  pessoas as (
    select c.id
      from public.contacts c, base b
     where c.organization_id = b.organization_id
       and (c.id = b.contact_id
            or coalesce(c.is_merged_into, c.id) = b.raiz
            or (b.phone_number is not null
                and c.phone_number = any (public.fn_telefone_variantes(b.phone_number))))
  )
  select coalesce(
    (select array_agg(cv.id)
       from public.conversations cv, base b
      where cv.organization_id = b.organization_id
        and cv.channel_session_id is not distinct from b.channel_session_id
        and coalesce(cv.is_group, false) = false
        and cv.contact_id in (select id from pessoas)),
    array[p_conversation]);
$$;

revoke execute on function public.fn_conversas_equivalentes(uuid) from public, anon, authenticated;
grant execute on function public.fn_conversas_equivalentes(uuid) to service_role;

-- Inbound do WhatsApp (QR): reencontra a pessoa por QUALQUER variante do
-- telefone, com preferência pela forma exata. Resto idêntico à versão anterior
-- (0108/0190): LID primeiro, completar sem sobrescrever, telefone em conflito
-- vai para `source_metadata` em vez de estourar a unicidade.
create or replace function public.fn_upsert_wa_contact(
  p_org uuid, p_kind text, p_phone text, p_lid text, p_chat_id text, p_notify text
) returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_id uuid;
  v_conflito text;
  v_lid text := nullif(regexp_replace(coalesce(p_lid, ''), '@.*$', ''), '');
  v_phone text := nullif(p_phone, '');
begin
  -- A assinatura NÃO muda (grants e invariantes de hardening a citam).

  -- 1 · pela correlação do WhatsApp, que não depende do telefone.
  if v_lid is not null then
    select id into v_id from public.contacts
     where organization_id = p_org and wa_lid = v_lid and is_merged_into is null
     limit 1;
  end if;

  -- 2 · pelo telefone EM QUALQUER FORMA (0236). Antes era igualdade exata, e a
  --     pessoa cadastrada com o 9 que escrevia pelo WhatsApp (que manda sem o 9)
  --     virava um segundo contato. A forma exata tem preferência.
  if v_id is null and v_phone is not null then
    select id into v_id from public.contacts
     where organization_id = p_org and is_merged_into is null
       and phone_number = any (public.fn_telefone_variantes(v_phone))
     order by (phone_number = v_phone) desc, created_at asc
     limit 1;
  end if;

  -- 3 · COMPLETA o que falta, nunca sobrescreve. O telefone só sobe para a
  --     coluna se nenhuma OUTRA pessoa viva da org já o tiver em alguma forma —
  --     senão vai para `source_metadata.telefone_em_conflito` (fundir é decisão
  --     de quem opera, nunca do webhook).
  if v_id is not null and v_phone is not null and exists (
    select 1 from public.contacts
     where organization_id = p_org and is_merged_into is null and id <> v_id
       and phone_number = any (public.fn_telefone_variantes(v_phone))
  ) then
    v_conflito := v_phone;
    v_phone := null;
  end if;

  if v_id is not null then
    update public.contacts set
      phone_number = coalesce(phone_number, v_phone),
      display_name = coalesce(display_name, nullif(p_notify, '')),
      source_metadata = source_metadata
        || case when v_lid is not null then jsonb_build_object('waha_lid', v_lid) else '{}'::jsonb end
        || case when p_chat_id is not null then jsonb_build_object('waha_chat_id', p_chat_id) else '{}'::jsonb end
        || case when nullif(p_notify, '') is not null then jsonb_build_object('notify_name', p_notify) else '{}'::jsonb end
        || case when v_conflito is not null then jsonb_build_object('telefone_em_conflito', v_conflito) else '{}'::jsonb end,
      updated_at = now()
    where id = v_id;
    return v_id;
  end if;

  insert into public.contacts (organization_id, phone_number, source, consent, tags, source_metadata, display_name)
  values (p_org, v_phone, 'whatsapp', '{}'::jsonb, '{}'::text[],
    case when v_lid is not null
      then jsonb_build_object('waha_lid', v_lid, 'waha_chat_id', p_chat_id, 'notify_name', nullif(p_notify, ''))
      else jsonb_build_object('waha_chat_id', p_chat_id, 'notify_name', nullif(p_notify, '')) end,
    nullif(p_notify, ''))
  returning id into v_id;
  return v_id;
end; $$;

revoke execute on function public.fn_upsert_wa_contact(uuid, text, text, text, text, text) from public, anon, authenticated;
grant execute on function public.fn_upsert_wa_contact(uuid, text, text, text, text, text) to service_role;

-- API oficial (BSUID): a mesma regra de variante na busca por telefone e na
-- guarda que completa o telefone.
create or replace function public.fn_upsert_wa_contact_bsuid(p_org uuid, p_bsuid text, p_phone text, p_notify text)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id uuid;
  v_por_telefone uuid;
begin
  if p_bsuid is null or btrim(p_bsuid) = '' then
    raise exception 'fn_upsert_wa_contact_bsuid: bsuid obrigatorio';
  end if;

  select id into v_id
    from public.contacts
   where organization_id = p_org and wa_bsuid = p_bsuid and is_merged_into is null
   limit 1;
  if v_id is not null then
    if p_phone is not null then
      update public.contacts c
         set phone_number = p_phone, updated_at = now()
       where c.id = v_id
         and c.phone_number is null
         and not exists (
           select 1 from public.contacts o
            where o.organization_id = p_org and o.is_merged_into is null and o.id <> v_id
              and o.phone_number = any (public.fn_telefone_variantes(p_phone))
         );
    end if;
    return v_id;
  end if;

  if p_phone is not null then
    select id into v_por_telefone
      from public.contacts
     where organization_id = p_org and is_merged_into is null
       and phone_number = any (public.fn_telefone_variantes(p_phone))
     order by (phone_number = p_phone) desc, created_at asc
     limit 1;
    if v_por_telefone is not null then
      update public.contacts
         set source_metadata = coalesce(source_metadata, '{}'::jsonb)
                               || jsonb_build_object('wa_bsuid', p_bsuid),
             updated_at = now()
       where id = v_por_telefone;
      return v_por_telefone;
    end if;
  end if;

  begin
    insert into public.contacts
      (organization_id, phone_number, source, consent, tags, source_metadata, display_name)
    values
      (p_org, p_phone, 'whatsapp', '{}'::jsonb, '{}'::text[],
       jsonb_build_object('wa_bsuid', p_bsuid, 'notify_name', nullif(p_notify, '')),
       nullif(p_notify, ''))
    returning id into v_id;
  exception when unique_violation then
    select id into v_id
      from public.contacts
     where organization_id = p_org and is_merged_into is null
       and (wa_bsuid = p_bsuid or (p_phone is not null and phone_number = p_phone))
     limit 1;
  end;
  return v_id;
end;
$$;

revoke execute on function public.fn_upsert_wa_contact_bsuid(uuid, text, text, text) from public, anon, authenticated;
grant execute on function public.fn_upsert_wa_contact_bsuid(uuid, text, text, text) to service_role;

-- Assinatura: o código pode chegar por qualquer conversa EQUIVALENTE (mesma
-- pessoa, mesmo número da clínica) — não só pela conversa para onde o link foi.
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
   where m.conversation_id = any (public.fn_conversas_equivalentes(v.conversation_id))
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


-- Confirmação de sessão: idem para o SIM/NÃO.
create or replace function public.fn_clinica_sessoes_processar_resposta(p_mensagem uuid)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_msg record;
  v_texto text;
  v_decisao text;
  v_s record;
  v_afetadas jsonb := '[]'::jsonb;
begin
  select id, organization_id, conversation_id, direction, body, sent_at into v_msg
    from public.messages where id = p_mensagem;
  if not found or v_msg.direction <> 'inbound' or v_msg.body is null then
    return jsonb_build_object('decisao', null, 'sessoes', v_afetadas);
  end if;
  if not exists (
    select 1 from public.organization_modules
     where organization_id = v_msg.organization_id and module = 'clinica_pacotes' and status = 'active'
  ) then
    return jsonb_build_object('decisao', null, 'sessoes', v_afetadas);
  end if;

  v_texto := lower(btrim(regexp_replace(v_msg.body, '[[:punct:]]', ' ', 'g')));
  v_decisao := case
    when v_texto ~ '^(sim|s|1|confirmo|confirmado|ok|isso)( |$)' then 'confirmar'
    when v_texto ~ '^(nao|não|n|2)( |$)' then 'contestar'
    else null
  end;
  if v_decisao is null then
    return jsonb_build_object('decisao', null, 'sessoes', v_afetadas);
  end if;

  for v_s in
    select s.id, s.pacote_id, s.saldo_id, s.consome
      from public.clinica_sessoes s
     where s.organization_id = v_msg.organization_id
       and s.pedido_conversation_id = any (public.fn_conversas_equivalentes(v_msg.conversation_id))
       and s.status = 'pendente'
       and s.pedido_enviado_em is not null
       and s.pedido_enviado_em <= v_msg.sent_at
       and s.pedido_enviado_em >= v_msg.sent_at - interval '7 days'
     for update
  loop
    if v_decisao = 'confirmar' then
      update public.clinica_sessoes
         set status = 'confirmada', confirmacao_metodo = 'whatsapp', confirmada_em = now(),
             confirmacao_evidencia = jsonb_build_object('mensagem_id', v_msg.id, 'texto', left(v_msg.body, 200)),
             updated_at = now()
       where id = v_s.id;
    else
      update public.clinica_sessoes
         set status = 'contestada', contestada_em = now(),
             confirmacao_evidencia = jsonb_build_object('mensagem_id', v_msg.id, 'texto', left(v_msg.body, 200)),
             updated_at = now()
       where id = v_s.id;
      -- Contestou: a sessão volta ao saldo enquanto a gerência decide.
      if v_s.consome then
        insert into public.clinica_pacote_movimentos (organization_id, pacote_id, saldo_id, tipo, quantidade, motivo, sessao_id)
        values (v_msg.organization_id, v_s.pacote_id, v_s.saldo_id, 'estorno', 1, 'Cliente contestou pelo WhatsApp', v_s.id);
      end if;
    end if;
    v_afetadas := v_afetadas || jsonb_build_array(v_s.id);
  end loop;

  return jsonb_build_object('decisao', v_decisao, 'sessoes', v_afetadas, 'conversation_id', v_msg.conversation_id,
                            'organization_id', v_msg.organization_id);
end;
$$;

revoke execute on function public.fn_clinica_sessoes_processar_resposta(uuid) from public, anon, authenticated;
grant execute on function public.fn_clinica_sessoes_processar_resposta(uuid) to service_role;

-- ---- funde contatos duplicados pelo nono dígito (migration 0237) ----
-- Roda a cada update.sh: a função é idempotente (sem par, não faz nada).
-- 0237 — Funde os contatos duplicados pelo nono dígito (mesma pessoa, dois cadastros).
--
-- Até a 0236 o banco comparava telefone EXATO: a pessoa cadastrada com o 9
-- (Belle, formulário, landing) que escrevia pelo WhatsApp — que manda o celular
-- antigo SEM o 9 — virava um segundo contato. Medido em 2026-12-04: 206 pares em
-- 6 organizações; 60 com conversa no mesmo número da clínica; uma assinatura de
-- contrato que nunca concluía porque a resposta caiu no gêmeo.
--
-- A 0236 para de criar gêmeos. Esta migration junta os que já existem — por
-- decisão do dono do produto (2026-12-04), sem fila de revisão manual.
--
-- ─── Regras ──────────────────────────────────────────────────────────────────
--
-- Par = dois contatos vivos (não fundidos, não anonimizados) da MESMA org cujos
-- telefones são variantes um do outro em `fn_telefone_variantes` — só celular
-- brasileiro; fixo e estrangeiro nunca formam par.
--
-- Quem fica: o que tem registro da Clínica (contrato, venda, pacote, sessão —
-- tabelas com `contact_id` IMUTÁVEL por trigger, de propósito); senão o mais
-- antigo. Se os dois têm registro da Clínica, o par é PULADO (notice) — decisão
-- humana.
--
-- Pulado também se juntar violaria uma regra de "um por pessoa" que não temos
-- como resolver sem decidir negócio: dois `lead_state`, dois follow-ups vivos,
-- dois jobs rodando. (Medido em produção: zero pares nesse caso.)
--
-- Conversas: se as duas metades conversaram pelo MESMO número da clínica, as
-- duas conversas viram UMA (a de atividade mais recente fica; mensagens, notas,
-- casos, vínculos — todo FK que aponta para a outra — vêm para ela). Negócios
-- (crm_leads) NÃO são fundidos: dois negócios abertos é decisão comercial.
--
-- Todo FK que aponta para `contacts` é repontado, descoberto pelo CATÁLOGO (não
-- uma lista: a 0108 repontou 7 tabelas, hoje são 29). Exceções: as 4 tabelas
-- imutáveis da Clínica (o perdedor não tem linhas nelas, pela regra acima) e o
-- próprio `contacts.is_merged_into`.
--
-- O que fica é COMPLETADO com o que falta (nome, e-mail, CPF, nascimento, LID,
-- BSUID, tags), nunca sobrescrito. O perdedor vira `is_merged_into = quem fica`
-- — não é apagado; o histórico de quem ele foi continua consultável.
--
-- Cada fusão deixa uma linha em `contato_fusoes` (o que foi movido, por tabela,
-- e a foto do perdedor), só para service role.
--
-- Idempotente: na segunda execução não há par (o perdedor já está fundido).
-- No baseline a chamada roda a cada `update.sh`: um gêmeo que escape (dado
-- antigo, caminho ainda não coberto) é fundido na próxima atualização.

create table if not exists public.contato_fusoes (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  contato_que_fica uuid not null references public.contacts (id) on delete cascade,
  contato_fundido uuid not null references public.contacts (id) on delete cascade,
  motivo text not null,
  movidos jsonb not null default '{}'::jsonb,
  foto_do_fundido jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  constraint contato_fusoes_um_destino unique (contato_fundido)
);

alter table public.contato_fusoes enable row level security;
revoke all on public.contato_fusoes from anon, authenticated;
grant all on public.contato_fusoes to service_role;

-- A fusão é uma função (só service role) para poder ser TESTADA com dados
-- semeados (tests/invariants/nono-digito.test.ts) e rodar de
-- novo se um gêmeo escapar. A migration a chama uma vez, no fim.
create or replace function public.fn_fundir_contatos_nono_digito()
returns jsonb
language plpgsql
set search_path = public
as $$
-- EM LOTE, não par a par: cada tabela é atualizada UMA vez para todos os pares
-- (join com o mapa sai→fica). A primeira versão fazia 29 updates por par — com
-- 206 pares, ~6.000 varreduras, e estourou o tempo do SQL Editor (2026-12-04,
-- desfeita inteira pela transação, nada mudou).
declare
  fk record;
  v_sai uuid[];
  v_fica uuid[];
  v_csai uuid[];
  v_cfica uuid[];
  v_n bigint;
  v_movidos jsonb := '{}'::jsonb;
  v_pulados int;
  v_pular uuid[];
  -- Tabelas com contact_id IMUTÁVEL por trigger (Clínica) — conferido no
  -- catálogo em 2026-12-04: todo BEFORE UPDATE que levanta exceção sobre a coluna.
  v_imutaveis text[] := array['clinica_contratos', 'clinica_vendas', 'clinica_pacotes_cliente',
                              'clinica_sessoes', 'clinica_contrato_assinaturas'];
  -- E as referências IMUTÁVEIS a conversas: a conversa de uma assinatura e a do
  -- pedido de confirmação de sessão não podem mudar (evidência).
  v_conv_imutaveis text[] := array['clinica_contrato_assinaturas.conversation_id',
                                   'clinica_sessoes.pedido_conversation_id'];
begin
  -- 1 · Pares e quem fica.
  with pares as (
    select c13.organization_id as org, c13.id as a, c12.id as b, c13.created_at as ta, c12.created_at as tb
      from public.contacts c13
      join public.contacts c12
        on c12.organization_id = c13.organization_id
       and c12.id <> c13.id
       and c12.phone_number = (public.fn_telefone_variantes(c13.phone_number))[2]
       and c12.is_merged_into is null
       and coalesce(c12.is_anonymized, false) = false
     where c13.is_merged_into is null
       and coalesce(c13.is_anonymized, false) = false
       and length(regexp_replace(coalesce(c13.phone_number, ''), '\D', '', 'g')) = 13
  ),
  clin as (
    select p.*,
      (exists (select 1 from public.clinica_vendas where contact_id = p.a)
       or exists (select 1 from public.clinica_contratos where contact_id = p.a)
       or exists (select 1 from public.clinica_pacotes_cliente where contact_id = p.a)
       or exists (select 1 from public.clinica_sessoes where contact_id = p.a)
       or exists (select 1 from public.clinica_contrato_assinaturas where contact_id = p.a)) as ca,
      (exists (select 1 from public.clinica_vendas where contact_id = p.b)
       or exists (select 1 from public.clinica_contratos where contact_id = p.b)
       or exists (select 1 from public.clinica_pacotes_cliente where contact_id = p.b)
       or exists (select 1 from public.clinica_sessoes where contact_id = p.b)
       or exists (select 1 from public.clinica_contrato_assinaturas where contact_id = p.b)) as cb
      from pares p
  ),
  decisao as (
    select org,
           case when ca and not cb then a
                when cb and not ca then b
                when ta < tb or (ta = tb and a < b) then a else b end as fica,
           case when ca and not cb then b
                when cb and not ca then a
                when ta < tb or (ta = tb and a < b) then b else a end as sai,
           (ca and cb) as pula_clinica
      from clin
  ),
  validos as (
    select d.* from decisao d
     where not d.pula_clinica
       -- "Um por pessoa" que exigiria decisão de negócio → pula.
       and not (exists (select 1 from public.lead_state where contact_id = d.fica)
                and exists (select 1 from public.lead_state where contact_id = d.sai))
       and not (exists (select 1 from public.followup_enrollments where contact_id = d.fica
                         and status in ('active', 'waiting_reply', 'paused_handoff', 'paused_manual'))
                and exists (select 1 from public.followup_enrollments where contact_id = d.sai
                         and status in ('active', 'waiting_reply', 'paused_handoff', 'paused_manual')))
       and not (exists (select 1 from public.job_queue where contact_id = d.fica and status = 'running')
                and exists (select 1 from public.job_queue where contact_id = d.sai and status = 'running'))
  )
  select coalesce(array_agg(sai), '{}'), coalesce(array_agg(fica), '{}'),
         (select count(*) from decisao) - count(*)
    into v_sai, v_fica, v_pulados
    from validos;

  -- Par cujas DUAS conversas no mesmo número estão presas a evidência da Clínica
  -- (assinatura, pedido de sessão): não dá para fundir as conversas, e sem isso
  -- não dá para fundir os contatos (uma conversa por pessoa por número) → pula.
  select coalesce(array_agg(distinct m.sai), '{}')
    into v_pular
    from unnest(v_sai, v_fica) as m(sai, fica)
    join public.conversations s on s.contact_id = m.sai and coalesce(s.is_group, false) = false
    join public.conversations f on f.contact_id = m.fica and coalesce(f.is_group, false) = false
                               and f.organization_id = s.organization_id
                               and f.channel_session_id is not distinct from s.channel_session_id
   where (exists (select 1 from public.clinica_contrato_assinaturas x where x.conversation_id = s.id)
          or exists (select 1 from public.clinica_sessoes x where x.pedido_conversation_id = s.id))
     and (exists (select 1 from public.clinica_contrato_assinaturas x where x.conversation_id = f.id)
          or exists (select 1 from public.clinica_sessoes x where x.pedido_conversation_id = f.id));
  if cardinality(v_pular) > 0 then
    raise notice '0237: % pares pulados — as duas conversas presas a evidência da Clínica', cardinality(v_pular);
    select coalesce(array_agg(m.sai), '{}'), coalesce(array_agg(m.fica), '{}')
      into v_sai, v_fica
      from unnest(v_sai, v_fica) as m(sai, fica)
     where m.sai <> all (v_pular);
    v_pulados := v_pulados + cardinality(v_pular);
  end if;

  if cardinality(v_sai) = 0 then
    return jsonb_build_object('fundidos', 0, 'pulados', v_pulados);
  end if;

  -- 2 · Trilha ANTES de mexer: a foto de quem sai.
  insert into public.contato_fusoes (organization_id, contato_que_fica, contato_fundido, motivo, foto_do_fundido)
  select s.organization_id, m.fica, m.sai, 'nono_digito_0237', to_jsonb(s)
    from unnest(v_sai, v_fica) as m(sai, fica)
    join public.contacts s on s.id = m.sai
  on conflict (contato_fundido) do nothing;

  -- 3 · Conversas no MESMO número da clínica viram uma. Fica a que está presa a
  --     evidência da Clínica (não pode mudar); senão a de atividade mais recente
  --     (é a que a equipe está vendo).
  with par_conv as (
    select s.id as conv_do_sai, f.id as conv_do_fica,
           coalesce(s.last_message_at, '-infinity'::timestamptz) > coalesce(f.last_message_at, '-infinity'::timestamptz) as sai_mais_recente,
           (exists (select 1 from public.clinica_contrato_assinaturas x where x.conversation_id = s.id)
            or exists (select 1 from public.clinica_sessoes x where x.pedido_conversation_id = s.id)) as sai_presa,
           (exists (select 1 from public.clinica_contrato_assinaturas x where x.conversation_id = f.id)
            or exists (select 1 from public.clinica_sessoes x where x.pedido_conversation_id = f.id)) as fica_presa
      from unnest(v_sai, v_fica) as m(sai, fica)
      join public.conversations s on s.contact_id = m.sai and coalesce(s.is_group, false) = false
      join public.conversations f on f.contact_id = m.fica and coalesce(f.is_group, false) = false
                                 and f.organization_id = s.organization_id
                                 and f.channel_session_id is not distinct from s.channel_session_id
  ),
  escolha as (
    select conv_do_sai, conv_do_fica,
           case when fica_presa then false
                when sai_presa then true
                else sai_mais_recente end as fica_a_do_sai
      from par_conv
  )
  select coalesce(array_agg(case when fica_a_do_sai then conv_do_fica else conv_do_sai end), '{}'),
         coalesce(array_agg(case when fica_a_do_sai then conv_do_sai else conv_do_fica end), '{}')
    into v_csai, v_cfica
    from escolha;

  if cardinality(v_csai) > 0 then
    -- Foto de cada conversa que some, na trilha do par.
    update public.contato_fusoes z
       set movidos = z.movidos || agg.fotos
      from (
        select z2.contato_fundido,
               jsonb_object_agg('conversa_absorvida:' || c.id::text,
                                jsonb_build_object('ficou_em', m.fica, 'foto', to_jsonb(c))) as fotos
          from unnest(v_csai, v_cfica) as m(sai, fica)
          join public.conversations c on c.id = m.sai
          join public.contato_fusoes z2
            on z2.contato_fundido = any (v_sai)
           and c.contact_id in (z2.contato_fundido, z2.contato_que_fica)
         group by z2.contato_fundido
      ) agg
     where z.contato_fundido = agg.contato_fundido;

    -- Vínculo conversa↔demanda que já existe na que fica não pode duplicar.
    delete from public.demanda_conversas d
     using unnest(v_csai, v_cfica) as m(sai, fica)
     where d.conversation_id = m.sai
       and exists (select 1 from public.demanda_conversas k where k.demanda_id = d.demanda_id and k.conversation_id = m.fica);
    -- Só uma execução de IA "rodando" por conversa.
    update public.ai_agent_runs r set status = 'aborted'
      from unnest(v_csai, v_cfica) as m(sai, fica)
     where r.conversation_id = m.sai and r.status = 'running' and r.is_dry_run = false
       and exists (select 1 from public.ai_agent_runs k where k.conversation_id = m.fica and k.status = 'running' and k.is_dry_run = false);

    for fk in
      select con.conrelid::regclass::text as tabela, a.attname as coluna
        from pg_constraint con
        join pg_attribute a on a.attrelid = con.conrelid and a.attnum = any (con.conkey)
       where con.contype = 'f' and con.confrelid = 'public.conversations'::regclass
         and array_length(con.conkey, 1) = 1
         -- Nunca apontam para a conversa que some (ela foi escolhida para ficar).
         and not ((con.conrelid::regclass::text || '.' || a.attname) = any (v_conv_imutaveis))
    loop
      execute format(
        'update %s t set %I = m.fica from unnest($1::uuid[], $2::uuid[]) as m(sai, fica) where t.%I = m.sai',
        fk.tabela, fk.coluna, fk.coluna) using v_csai, v_cfica;
      get diagnostics v_n = row_count;
      if v_n > 0 then
        v_movidos := v_movidos || jsonb_build_object('conversa:' || fk.tabela || '.' || fk.coluna, v_n);
      end if;
    end loop;

    -- A que fica herda o melhor das duas.
    update public.conversations k set
      last_message_at = greatest(k.last_message_at, d.last_message_at),
      last_inbound_at = greatest(k.last_inbound_at, d.last_inbound_at),
      last_outbound_at = greatest(k.last_outbound_at, d.last_outbound_at),
      last_message_preview = case when coalesce(d.last_message_at, '-infinity'::timestamptz) > coalesce(k.last_message_at, '-infinity'::timestamptz)
                                  then d.last_message_preview else k.last_message_preview end,
      unread_count_for_assignee = coalesce(k.unread_count_for_assignee, 0) + coalesce(d.unread_count_for_assignee, 0),
      tags = (select coalesce(array_agg(distinct t), '{}'::text[]) from unnest(coalesce(k.tags, '{}') || coalesce(d.tags, '{}')) t),
      metadata = coalesce(d.metadata, '{}'::jsonb) || coalesce(k.metadata, '{}'::jsonb)
           || jsonb_build_object('conversa_fundida_0237', d.id),
      updated_at = now()
      from unnest(v_csai, v_cfica) as m(sai, fica)
      join public.conversations d on d.id = m.sai
     where k.id = m.fica;

    delete from public.conversations where id = any (v_csai);
    v_movidos := v_movidos || jsonb_build_object('conversas_absorvidas', cardinality(v_csai));
  end if;

  -- 4 · Libera as unicidades de quem sai (todas valem só com is_merged_into null).
  update public.contacts c set is_merged_into = m.fica, merged_at = now(), updated_at = now()
    from unnest(v_sai, v_fica) as m(sai, fica)
   where c.id = m.sai;

  -- 5 · Reponta todo FK para contatos (catálogo), uma vez por tabela.
  delete from public.contact_field_proposals x
   using unnest(v_sai, v_fica) as m(sai, fica)
   where x.contact_id = m.sai and x.status = 'pending'
     and exists (select 1 from public.contact_field_proposals y
                  where y.contact_id = m.fica and y.status = 'pending' and y.campo = x.campo);

  for fk in
    select con.conrelid::regclass::text as tabela, a.attname as coluna, c.relname
      from pg_constraint con
      join pg_attribute a on a.attrelid = con.conrelid and a.attnum = any (con.conkey)
      join pg_class c on c.oid = con.conrelid
     where con.contype = 'f' and con.confrelid = 'public.contacts'::regclass
       and array_length(con.conkey, 1) = 1
       and not (c.relname = 'contacts' and a.attname = 'is_merged_into')
       and c.relname <> 'contato_fusoes'
       and not (c.relname = any (v_imutaveis))
  loop
    execute format(
      'update %s t set %I = m.fica from unnest($1::uuid[], $2::uuid[]) as m(sai, fica) where t.%I = m.sai',
      fk.tabela, fk.coluna, fk.coluna) using v_sai, v_fica;
    get diagnostics v_n = row_count;
    if v_n > 0 then
      v_movidos := v_movidos || jsonb_build_object(fk.tabela || '.' || fk.coluna, v_n);
    end if;
  end loop;

  -- 6 · Completa quem fica, nunca sobrescreve. `email_normalized`, `wa_lid` e
  --     `wa_bsuid` são GERADAS: vêm de `email` e de `source_metadata`.
  update public.contacts f set
    name = coalesce(f.name, s.name),
    display_name = coalesce(f.display_name, s.display_name),
    email = coalesce(f.email, s.email),
    cpf_hash = coalesce(f.cpf_hash, s.cpf_hash),
    cpf_encrypted = case when f.cpf_hash is null then s.cpf_encrypted else f.cpf_encrypted end,
    birthdate = coalesce(f.birthdate, s.birthdate),
    tags = (select coalesce(array_agg(distinct t), '{}'::text[]) from unnest(coalesce(f.tags, '{}') || coalesce(s.tags, '{}')) t),
    source_metadata = coalesce(s.source_metadata, '{}'::jsonb) || coalesce(f.source_metadata, '{}'::jsonb)
      || jsonb_build_object('fundido_0237', jsonb_build_object('de', s.id, 'telefone_alternativo', s.phone_number)),
    last_activity_at = greatest(f.last_activity_at, s.last_activity_at),
    updated_at = now()
    from unnest(v_sai, v_fica) as m(sai, fica)
    join public.contacts s on s.id = m.sai
   where f.id = m.fica;

  raise notice '0237: % pares fundidos, % pulados', cardinality(v_sai), v_pulados;
  return jsonb_build_object('fundidos', cardinality(v_sai), 'pulados', v_pulados, 'movidos', v_movidos);
end;
$$;

revoke execute on function public.fn_fundir_contatos_nono_digito() from public, anon, authenticated;
grant execute on function public.fn_fundir_contatos_nono_digito() to service_role;

select public.fn_fundir_contatos_nono_digito();

-- ---- tabela publicada no Realtime não é acessível por anon (migration 0235) ----
--
-- Assinatura `anon` em `postgres_changes` fazia o `realtime.apply_rls` rodar a
-- RLS como anon, cair em `permission denied for function fn_is_platform_admin`
-- e abortar o lote INTEIRO — a atualização ao vivo de todo mundo. Sem SELECT,
-- o apply_rls responde "401" só para a assinatura anônima. Ver a migration.
--
-- Fica aqui, logo antes da VARREDURA de funções, por dois motivos: o corpo do
-- dump re-concede `GRANT ALL ... TO anon` a cada `update.sh`, e precisa ser
-- desfeito DEPOIS dele; e tem que rodar depois de todo `alter publication ...
-- add table` do apêndice. Bloco novo que publicar tabela entra ACIMA deste.
-- Vigiado por tests/invariants/realtime-sem-anon.test.ts.
do $$
declare
  t record;
begin
  if to_regrole('anon') is null
     or not exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    return;
  end if;

  for t in
    select pt.schemaname, pt.tablename
      from pg_publication_tables pt
     where pt.pubname = 'supabase_realtime'
       and pt.schemaname = 'public'
  loop
    execute format('revoke all on table %I.%I from anon', t.schemaname, t.tablename);
  end loop;
end
$$;

-- ---- VARREDURA anon: função nova nasce exposta em quem ATUALIZA (migration 0116) ----
--
-- ⚠️ ESTE BLOCO É, DE PROPÓSITO, O ÚLTIMO DO ARQUIVO. Apêndice novo entra ANTES
-- dele — quem o empurrar para o meio desarma a cura para tudo que vier depois.
-- Vigiado por `tests/unit/varredura-anon-e-o-ultimo-bloco.test.ts`.
--
-- A 0108 revogou anon numa LISTA de 8 funções, medida num banco instalado do
-- ZERO. Quem ATUALIZA tem outro estado: o `ALTER DEFAULT PRIVILEGES ... GRANT
-- ALL ON FUNCTIONS TO anon` do corpo deste arquivo grava uma entrada em
-- `pg_default_acl` que fica no catálogo PARA SEMPRE, e a partir daí toda função
-- criada em `public` nasce com EXECUTE para anon — inclusive as deste apêndice.
--
-- Medido numa VPS real (2026-08-07), comparando com o que um install fresco
-- produz: 6 definer expostas a anon e 5 a authenticated, entre elas
-- `fn_decrypt_oauth` — alcançável pela anon key, que vai para o browser.
--
-- Lista conserta o estoque e reabre no próximo `create function`. Esta varredura
-- é auto-curativa e roda DEPOIS de tudo que cria função, então cura no mesmo run
-- em que o defeito nasceria. Desfazer o ALTER DEFAULT PRIVILEGES não serve: ele
-- vem do `pg_dump` do Supabase e é reescrito a cada re-aplicação.
--
-- As duas origens de EXECUTE (a mesma lição da 0108): grant DIRETO a anon, que
-- `revoke from public` não remove; e grant a PUBLIC, do qual anon HERDA, que
-- `revoke from anon` não remove. O privilégio EFETIVO de authenticated e
-- service_role é medido ANTES e devolvido depois — tira anon sem tirar leitura.
do $$
declare
  f record;
  tinha_auth boolean;
  tinha_service boolean;
begin
  if to_regrole('anon') is null then
    return;
  end if;

  for f in
    select p.oid, p.oid::regprocedure as assinatura
      from pg_proc p
      join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public'
       and p.prosecdef
  loop
    tinha_auth := to_regrole('authenticated') is not null
                  and has_function_privilege('authenticated', f.oid, 'EXECUTE');
    tinha_service := to_regrole('service_role') is not null
                     and has_function_privilege('service_role', f.oid, 'EXECUTE');

    execute format('revoke execute on function %s from public, anon', f.assinatura);

    if tinha_auth then
      execute format('grant execute on function %s to authenticated', f.assinatura);
    end if;
    if tinha_service then
      execute format('grant execute on function %s to service_role', f.assinatura);
    end if;
  end loop;
end $$;

-- regra 2 (authenticated): as 5 que o update abriu e o install não abre. Aqui não
-- cabe varredura — `authenticated` PRECISA de EXECUTE nos helpers de RLS e em
-- `retrieve_top_k_chunks` (num install fresco ele tem). É julgamento por função,
-- e o alvo de cada linha é o valor que um install fresco produz, medido.
revoke execute on function public.fn_audit_log_row() from authenticated;
revoke execute on function public.fn_decrypt_oauth(bytea) from authenticated;
revoke execute on function public.fn_encrypt_oauth(text) from authenticated;
revoke execute on function public.fn_lgpd_cascade_redact_contact(uuid, uuid, uuid) from authenticated;
revoke execute on function public.fn_update_budget_consumption() from authenticated;

grant execute on function public.fn_audit_log_row() to service_role;
grant execute on function public.fn_decrypt_oauth(bytea) to service_role;
grant execute on function public.fn_encrypt_oauth(text) to service_role;
grant execute on function public.fn_lgpd_cascade_redact_contact(uuid, uuid, uuid) to service_role;
grant execute on function public.fn_update_budget_consumption() to service_role;

-- ---- mensagem editada e mensagem apagada (migration 0153) ----
-- O cliente edita ou apaga no aplicativo e o CRM seguia mostrando a versão
-- velha — sem erro em lugar nenhum. Combinar preço ou endereço a partir de um
-- texto que o cliente já corrigiu gera um erro que ninguém rastreia depois.
-- Duas colunas e não um estado: editada continua valendo (o texto novo conta),
-- apagada deixou de valer (o texto não pode mais aparecer). Timestamp e não
-- booleano porque a pergunta seguinte é "quando?". A linha apagada NÃO some: a
-- remoção levaria junto o contexto das vizinhas e o histórico de quem atendeu.
alter table public.messages add column if not exists edited_at timestamptz;
alter table public.messages add column if not exists revoked_at timestamptz;

-- ---- definição sabe de qual conexão é (migration 0154) ----
-- `meta_templates` nasceu para um canal só: a única marca de origem é
-- `waba_id`, o id da conta na plataforma da Meta. Um segundo canal não tem onde
-- entrar sem mentir sobre o que aquele campo significa — e o endpoint, que
-- resolve a sessão por `metaSessionForOrg`, devolvia lista VAZIA numa
-- instalação que só tem o canal intermediado. A conexão, e não um `provider`:
-- dois números do mesmo provider têm definições diferentes. `set null` no
-- delete porque apagar a conexão não pode apagar o registro do que a
-- plataforma aprovou — ela continua existindo lá.
alter table public.meta_templates
  add column if not exists channel_session_id uuid
    references public.channel_sessions(id) on delete set null;
create index if not exists meta_templates_sessao_idx
  on public.meta_templates (channel_session_id, status)
  where channel_session_id is not null;

-- ---- o arquivo do webhook aceita os canais novos (migration 0151) ----
-- `webhook_events_log` guarda o corpo CRU do que o provedor mandou — é o único
-- lugar onde ele fica. O CHECK do dump conhecia três provedores e nenhum dos
-- canais do seam, então a rota genérica de canal não tinha como gravar sem
-- mentir sobre a origem ('generic' para um canal que se sabe qual é).
--
-- Este é o BLOCO ÚNICO desta constraint (regra da issue #159): canal novo edita
-- ESTA lista, e não acrescenta um segundo bloco — dois blocos fazem o
-- `update.sh` de um clone com dados falhar no primeiro e deixar a tabela sem
-- constraint entre o `drop` e o `add` que funciona.
--
-- Alargamento puro: um CHECK que aceita MAIS valores não pode ser violado por
-- linha que já passava pelo antigo, então não precisa de backfill antes.
alter table public.webhook_events_log
  drop constraint if exists webhook_events_log_provider_check;
alter table public.webhook_events_log
  add constraint webhook_events_log_provider_check check (provider in (
    'waha', 'nuvemshop', 'generic', 'meta_cloud', 'zernio'
  ));

notify pgrst, 'reload schema';

-- ---- campanhas: disparo de template aprovado pra uma lista de leads/contatos (migration 0167) ----
-- Ver o cabeçalho da migration 0167 pra contexto completo. Duas tabelas:
-- `whatsapp_campaigns` (a intenção) e `whatsapp_campaign_recipients` (o
-- público MATERIALIZADO na criação, não reavaliado a cada tick do
-- despachante).
create table if not exists public.whatsapp_campaigns (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  name text not null,
  channel_session_id uuid not null references public.channel_sessions(id),
  template_name text not null,
  template_language text not null,
  variable_mapping jsonb not null default '{}'::jsonb,
  audience_filter jsonb not null,
  status text not null default 'draft',
  total_recipients integer not null default 0,
  sent_count integer not null default 0,
  failed_count integer not null default 0,
  created_by uuid references auth.users(id),
  started_at timestamptz,
  completed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint whatsapp_campaigns_status_check
    check (status in ('draft', 'queued', 'running', 'paused', 'completed', 'cancelled'))
);

create or replace trigger trg_whatsapp_campaigns_updated_at
  before update on public.whatsapp_campaigns
  for each row execute function public.fn_set_updated_at();

create index if not exists whatsapp_campaigns_org_status_idx
  on public.whatsapp_campaigns (organization_id, status);

alter table public.whatsapp_campaigns enable row level security;

drop policy if exists whatsapp_campaigns_select on public.whatsapp_campaigns;
drop policy if exists whatsapp_campaigns_write on public.whatsapp_campaigns;

create policy whatsapp_campaigns_select
  on public.whatsapp_campaigns for select
  using (
    organization_id in (select public.fn_user_org_ids())
    or public.fn_is_platform_admin()
  );

create policy whatsapp_campaigns_write
  on public.whatsapp_campaigns
  using (
    public.fn_is_platform_admin()
    or (
      organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'manager')
    )
  )
  with check (
    public.fn_is_platform_admin()
    or (
      organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'manager')
    )
  );

revoke all on public.whatsapp_campaigns from anon;

create table if not exists public.whatsapp_campaign_recipients (
  id uuid primary key default gen_random_uuid(),
  campaign_id uuid not null references public.whatsapp_campaigns(id) on delete cascade,
  organization_id uuid not null references public.organizations(id) on delete cascade,
  contact_id uuid not null references public.contacts(id),
  lead_id uuid references public.crm_leads(id),
  resolved_values jsonb not null default '{}'::jsonb,
  status text not null default 'pending',
  external_id text,
  error_message text,
  sent_at timestamptz,
  created_at timestamptz not null default now(),
  constraint whatsapp_campaign_recipients_status_check
    check (status in ('pending', 'sending', 'sent', 'failed', 'skipped'))
);

create index if not exists whatsapp_campaign_recipients_campaign_status_idx
  on public.whatsapp_campaign_recipients (campaign_id, status);

alter table public.whatsapp_campaign_recipients enable row level security;

drop policy if exists whatsapp_campaign_recipients_select on public.whatsapp_campaign_recipients;
drop policy if exists whatsapp_campaign_recipients_write on public.whatsapp_campaign_recipients;

create policy whatsapp_campaign_recipients_select
  on public.whatsapp_campaign_recipients for select
  using (
    organization_id in (select public.fn_user_org_ids())
    or public.fn_is_platform_admin()
  );

create policy whatsapp_campaign_recipients_write
  on public.whatsapp_campaign_recipients
  using (
    public.fn_is_platform_admin()
    or (
      organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'manager')
    )
  )
  with check (
    public.fn_is_platform_admin()
    or (
      organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'manager')
    )
  );

revoke all on public.whatsapp_campaign_recipients from anon;

-- ---- meta_templates.channel_session_id backfill (migration 0168) ----
-- Ver o cabeçalho da migration 0168: coluna existe desde 0154, mas o sync
-- nunca a preenchia. Idempotente — só toca linha órfã.
update public.meta_templates mt
set channel_session_id = cs.id
from public.channel_sessions cs
where mt.channel_session_id is null
  and cs.organization_id = mt.organization_id
  and cs.meta_waba_id = mt.waba_id;

notify pgrst, 'reload schema';

-- ---- message type: button (migration 0170) ----
-- Ver o cabeçalho da migration 0170: resposta de botão de template
-- ("Confirmo presença"/"Preciso remarcar") reprovava no CHECK e se perdia
-- pra sempre — não é payload malformado, a Meta não re-entrega. O valor
-- `button` já está no ÚNICO bloco que reconstrói `messages_type_check`
-- (marcado "migration 0091", no início deste arquivo) — doutrina de
-- `tests/unit/baseline-constraint-reconstruida.test.ts`: uma constraint, um
-- bloco, editado no lugar em vez de reconstruído em série.

notify pgrst, 'reload schema';

-- ---- channel_sessions.meta_app_id (migration 0172) ----
-- Ver o cabeçalho da migration 0172: template com imagem no cabeçalho
-- sempre falhava porque faltava o App ID da Meta pra chamar a Resumable
-- Upload API. Nullable — canal conectado antes desta coluna continua
-- funcionando pra template de texto/botão.
alter table public.channel_sessions
  add column if not exists meta_app_id text;

comment on column public.channel_sessions.meta_app_id is
  'App ID da Meta dono da WABA — necessário pra Resumable Upload API (imagem de cabeçalho de template). Nullable: canais conectados antes desta coluna continuam funcionando pra template sem imagem.';

notify pgrst, 'reload schema';

-- ---- RBAC na base de conhecimento da IA (migration 0174) ----
-- Ver o cabeçalho da migration 0174: ai_knowledge_sources e
-- ai_knowledge_versions só isolavam por organização na escrita, sem checar
-- papel — qualquer membro, inclusive "viewer", podia alterar ou apagar o
-- material que o agente de IA usa pra responder cliente. Alinha ao mesmo
-- piso que toda rota de mutação já exige ("manager"), no mesmo padrão que
-- ai_agents/ai_agent_versions já usa.

drop policy if exists "tenant_isolation_ai_knowledge_sources_all" on "public"."ai_knowledge_sources";

create policy "tenant_isolation_ai_knowledge_sources_select" on "public"."ai_knowledge_sources"
  for select
  using (
    (organization_id in (select public.fn_user_org_ids()))
    or public.fn_is_platform_admin()
  );

create policy "tenant_isolation_ai_knowledge_sources_write" on "public"."ai_knowledge_sources"
  for all
  using (
    (
      (organization_id in (select public.fn_user_org_ids()))
      and public.fn_role_at_least(organization_id, 'manager')
    )
    or public.fn_is_platform_admin()
  )
  with check (
    (
      (organization_id in (select public.fn_user_org_ids()))
      and public.fn_role_at_least(organization_id, 'manager')
    )
    or public.fn_is_platform_admin()
  );

drop policy if exists "tenant_isolation_ai_kbv_all" on "public"."ai_knowledge_versions";

create policy "tenant_isolation_ai_kbv_select" on "public"."ai_knowledge_versions"
  for select
  using (
    (organization_id in (select public.fn_user_org_ids()))
    or public.fn_is_platform_admin()
  );

create policy "tenant_isolation_ai_kbv_write" on "public"."ai_knowledge_versions"
  for all
  using (
    (
      (organization_id in (select public.fn_user_org_ids()))
      and public.fn_role_at_least(organization_id, 'manager')
    )
    or public.fn_is_platform_admin()
  )
  with check (
    (
      (organization_id in (select public.fn_user_org_ids()))
      and public.fn_role_at_least(organization_id, 'manager')
    )
    or public.fn_is_platform_admin()
  );

notify pgrst, 'reload schema';

-- ---- Botões das mensagens de modelo já enviadas (migration 0209) ----
-- Espelho idempotente da migration 0209 (só dados); racional completo no arquivo da
-- migration. Só preenche quem ainda não tem `metadata.template` — reaplicar no
-- update.sh não muda nada; banco novo não tem mensagem e passa direto.
-- Fica no FIM do arquivo de propósito: lê `meta_templates.channel_session_id`,
-- que só nasce no bloco da migration 0154, abaixo da VARREDURA anon. Não cria
-- função, então não precisa ficar antes da varredura.
with alvo as (
  select m.id, d.components
    from public.messages m
    cross join lateral (
      select t.components
        from public.meta_templates t
       where t.organization_id = m.organization_id
         and t.name = m.template_name
         and t.language = m.template_language
         and (t.channel_session_id = m.channel_session_id or t.channel_session_id is null)
         and jsonb_typeof(t.components) = 'array'
       order by (t.channel_session_id is not null) desc
       limit 1
    ) d
   where m.type = 'template'
     and m.direction = 'outbound'
     and not (coalesce(m.metadata, '{}'::jsonb) ? 'template')
),
retrato as (
  select a.id,
    (select c->>'text'
       from jsonb_array_elements(a.components) c
      where upper(c->>'type') = 'HEADER'
        and upper(coalesce(c->>'format', 'TEXT')) = 'TEXT'
        and coalesce(c->>'text', '') <> ''
        and strpos(c->>'text', '{{') = 0
      limit 1) as header,
    (select c->>'text'
       from jsonb_array_elements(a.components) c
      where upper(c->>'type') = 'FOOTER'
        and coalesce(c->>'text', '') <> ''
      limit 1) as footer,
    coalesce((
      select jsonb_agg(
               jsonb_strip_nulls(jsonb_build_object(
                 'type', upper(coalesce(b->>'type', '')),
                 'text', b->>'text',
                 'url', case when strpos(coalesce(b->>'url', ''), '{{') = 0 then nullif(b->>'url', '') end,
                 'phone', nullif(b->>'phone_number', '')
               ))
               order by c_ord, b_ord)
        from jsonb_array_elements(a.components) with ordinality as cs(c, c_ord)
        cross join lateral jsonb_array_elements(
          case when jsonb_typeof(c->'buttons') = 'array' then c->'buttons' else '[]'::jsonb end
        ) with ordinality as bs(b, b_ord)
       where upper(c->>'type') = 'BUTTONS'
         and coalesce(b->>'text', '') <> ''
    ), '[]'::jsonb) as buttons
  from alvo a
)
update public.messages m
   set metadata = coalesce(m.metadata, '{}'::jsonb) || jsonb_build_object(
         'template',
         jsonb_strip_nulls(jsonb_build_object(
           'header', r.header,
           'footer', r.footer,
           'buttons', r.buttons,
           'retroativo', true
         ))
       )
  from retrato r
 where r.id = m.id
   and (r.header is not null or r.footer is not null or jsonb_array_length(r.buttons) > 0);

-- ---- não lidas que a equipe já respondeu (migration 0214) ----
-- Espelho idempotente da migration 0214; racional (contador que nunca zerava ao abrir) no arquivo dela.
update public.conversations
   set unread_count_for_assignee = 0
 where unread_count_for_assignee > 0
   and last_outbound_at is not null
   and (last_inbound_at is null or last_outbound_at >= last_inbound_at);

-- ---- índice de quem recebeu campanha (migration 0215) ----
-- Espelho idempotente da migration 0215; racional (regra "não enviar para quem recebeu") no arquivo dela.
create index if not exists whatsapp_campaign_recipients_org_sent_idx
  on public.whatsapp_campaign_recipients (organization_id, sent_at)
  where status = 'sent';

-- ---- link da campanha: tabela (migration 0216) ----
-- Espelho idempotente da migration 0216; racional (Meta fixa o link na aprovação e recusa link do WhatsApp) no arquivo dela.
create table if not exists public.whatsapp_campaign_links (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  campaign_id uuid references public.whatsapp_campaigns(id) on delete cascade,
  codigo text not null check (codigo ~ '^[A-Za-z0-9]{8,32}$'),
  destino text not null check (destino ~* '^https?://' and length(destino) <= 2048),
  cliques integer not null default 0,
  ultimo_clique_at timestamptz,
  created_at timestamptz not null default now(),
  constraint whatsapp_campaign_links_codigo_unico unique (codigo)
);

create index if not exists idx_whatsapp_campaign_links_campanha
  on public.whatsapp_campaign_links (campaign_id);

alter table public.whatsapp_campaign_links enable row level security;

drop policy if exists tenant_isolation_whatsapp_campaign_links_select on public.whatsapp_campaign_links;
create policy tenant_isolation_whatsapp_campaign_links_select
  on public.whatsapp_campaign_links for select
  using (
    organization_id in (select public.fn_user_org_ids())
    or public.fn_is_platform_admin()
  );

revoke all on public.whatsapp_campaign_links from anon;

-- ---- velocidade da campanha (migration 0217) ----
-- Espelho idempotente da migration 0217. Aditiva: linhas existentes ficam 'cuidadosa' (o ritmo de sempre).
alter table public.whatsapp_campaigns
  add column if not exists velocidade text not null default 'cuidadosa'
    check (velocidade in ('cuidadosa', 'normal', 'rapida'));

-- ---- freios, painel e espera programada das campanhas (migration 0218) ----
-- Espelho idempotente da migration 0218 (a função do painel fica antes da varredura de anon).
-- Aditiva: campanhas existentes ficam sem motivo de pausa e sem blocos.
alter table public.whatsapp_campaigns
  add column if not exists pausa_motivo text
    check (pausa_motivo in (
      'manual',
      'cobranca_recusada',
      'modelo_nota_amarela',
      'modelo_nota_vermelha',
      'modelo_pausado',
      'modelo_desativado',
      'alerta_da_conta',
      'violacao_da_conta',
      'numero_qualidade_baixa',
      'saidas_acima_do_limite'
    )),
  add column if not exists pausa_detalhe text,
  add column if not exists pausada_em timestamptz,
  add column if not exists retomada_em timestamptz,
  add column if not exists freios_dispensados text[] not null default '{}',
  add column if not exists bloco_tamanho integer check (bloco_tamanho between 10 and 100000),
  add column if not exists bloco_espera_minutos integer check (bloco_espera_minutos between 1 and 1440),
  add column if not exists bloco_enviados integer not null default 0,
  add column if not exists proximo_bloco_em timestamptz;

do $$
begin
  if not exists (
    select 1 from pg_constraint
     where conrelid = 'public.whatsapp_campaigns'::regclass
       and conname = 'whatsapp_campaigns_bloco_completo'
  ) then
    alter table public.whatsapp_campaigns
      add constraint whatsapp_campaigns_bloco_completo
      check ((bloco_tamanho is null) = (bloco_espera_minutos is null));
  end if;
end $$;

alter table public.channel_sessions
  add column if not exists meta_quality_rating text,
  add column if not exists meta_messaging_limit text,
  add column if not exists meta_quality_event text,
  add column if not exists meta_quality_updated_at timestamptz;

-- ---- envio de automação: 'skipped' e reserva 'sending' (migrations 0220 + 0221) ----
-- Espelho idempotente. O despachante reserva a ocorrência ('sending') antes de chamar
-- a Meta, e 'skipped' marca a ocorrência dispensada por decisão humana. Aditivo: as
-- linhas existentes só têm 'sent'/'failed', que continuam válidos.
alter table public.whatsapp_template_automation_sends
  drop constraint if exists whatsapp_template_automation_sends_status_check;
alter table public.whatsapp_template_automation_sends
  add constraint whatsapp_template_automation_sends_status_check
  check (status in ('sending', 'sent', 'failed', 'skipped'));

create index if not exists whatsapp_template_automation_sends_compromisso_idx
  on public.whatsapp_template_automation_sends (automation_id, appointment_id)
  where appointment_id is not null;

-- Envios de chave antiga ganham o compromisso (idempotente: só toca appointment_id nulo).
select public.fn_vincular_envios_antigos_ao_compromisso();

-- ---- automação excluída: archived_at (migration 0222) ----
-- Espelho idempotente. "Excluir" não apaga a linha (o histórico de envios e o elo das respostas
-- dos pacientes dependem dela): preenche `archived_at`. Aditiva — as existentes ficam nulas.
alter table public.whatsapp_template_automations
  add column if not exists archived_at timestamptz;

-- ---- confirmação sem consulta de hoje (migration 0223) ----
-- A definição de fn_due_appointment_reminders acima já leva o filtro (versão final); sem schema novo.

-- ---- integrações de agenda Uno e Zandu (migration 0224) ----
-- 1 + 2. A conexão
alter table public.calendar_integrations drop constraint if exists calendar_integrations_provider_check;
alter table public.calendar_integrations
  add constraint calendar_integrations_provider_check check (provider in ('belle', 'uno', 'zandu'));

alter table public.calendar_integrations alter column credential_encrypted drop not null;
alter table public.calendar_integrations alter column credential_last4 drop not null;
alter table public.calendar_integrations alter column external_account_id drop not null;

alter table public.calendar_integrations add column if not exists inbound_path_token text;
alter table public.calendar_integrations add column if not exists inbound_secret_hash text;

create unique index if not exists uniq_calendar_integrations_inbound_path_token
  on public.calendar_integrations (inbound_path_token)
  where inbound_path_token is not null;

comment on column public.calendar_integrations.inbound_path_token is
  'Uno/Zandu: segredo do endereço que recebe os avisos (/api/v1/webhooks/agenda/<token>). Resolve a organização. Migration 0224.';
comment on column public.calendar_integrations.inbound_secret_hash is
  'Uno: SHA-256 (hex) do token que o Uno manda em X-UNO-Webhook-Token. O texto puro é mostrado uma vez só. Migration 0224.';

-- 3. De onde veio o compromisso: 'uno'/'zandu' já estão no bloco único de
--    calendar_appointments_external_provider_check (seção da migration 0205, acima).

-- 4. Avisos recebidos
create table if not exists public.calendar_integration_events (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  integration_id uuid not null references public.calendar_integrations(id) on delete cascade,
  event_type text,
  external_id text,
  payload jsonb not null,
  received_at timestamptz not null default now(),
  processed_at timestamptz,
  attempts integer not null default 0,
  last_error text
);

comment on table public.calendar_integration_events is
  'Avisos (webhooks) de agendamento recebidos do Uno/Zandu. Gravados antes de processar; o cron reprocessa os pendentes. Migration 0224.';

create index if not exists idx_calendar_integration_events_pendentes
  on public.calendar_integration_events (received_at)
  where processed_at is null;

create index if not exists idx_calendar_integration_events_integracao
  on public.calendar_integration_events (integration_id, received_at desc);

alter table public.calendar_integration_events enable row level security;

drop policy if exists calendar_integration_events_select on public.calendar_integration_events;
create policy calendar_integration_events_select
  on public.calendar_integration_events for select
  using (
    public.fn_is_platform_admin()
    or (
      organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'manager')
    )
  );

-- Escrita só pelo servidor (service role, que ignora RLS).
revoke all on public.calendar_integration_events from anon;
revoke insert, update, delete on public.calendar_integration_events from authenticated;

-- ---- índices das consultas de fundo (migration 0225) ----
-- Reaper do drain, redriveQueued e fn_ia_organizacoes_silenciosas liam event_log e
-- messages inteiras a cada execução; em 2026-11-25 isso esgotou o Disk IO do banco
-- e o CRM parou de abrir. Parciais: só a fatia que essas consultas pedem.
create index if not exists idx_event_log_reaper_processing
  on public.event_log (event_type, updated_at)
  where status = 'processing';

create index if not exists idx_messages_ai_queued
  on public.messages (created_at)
  where sent_via = 'ai' and status = 'queued';

create index if not exists idx_messages_inbound_created
  on public.messages (created_at)
  where direction = 'inbound';

-- ---- índice da FK webhook_events_log.channel_session_id (migration 0227) ----
-- Excluir uma conexão sem histórico fazia o Postgres varrer a webhook_events_log
-- inteira (ON DELETE SET NULL sem índice) e estourar o statement_timeout.
create index if not exists idx_webhook_events_log_channel_session
  on public.webhook_events_log (channel_session_id)
  where channel_session_id is not null;

notify pgrst, 'reload schema';
