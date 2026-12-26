-- 0263 — fn_saude_das_clinicas rápida de novo: a fila parada deixa de varrer
-- todos os eventos pendentes de cada empresa.
--
-- ## O que quebrou (2026-12-26)
--
-- Cadastro novo ("RevitaFio Franquia") pulou todas as etapas e, no "Ir para o
-- Inbox", recebeu "Falha: db_error". O gate de prontidão (finishOnboarding)
-- chama esta função, e ela passou a levar 9,6–10,6 s; o limite do PostgREST é
-- 8 s (statement_timeout do authenticator). O vigia da saúde (cron de 15 min)
-- falhava pelo mesmo motivo — monitoramento cego.
--
-- ## Causa raiz
--
-- Evento de FATO sem consumidor (message.outbound, channel_session.status_changed,
-- lead.lost…) fica pending para sempre por desenho (ver 0187): hoje são ~89 mil.
-- A sub-consulta da fila era um LATERAL por empresa:
--   where organization_id = o.id and status = 'pending' and event_type = any(p)
-- Com o array como PARÂMETRO, o plano lia TODOS os pendentes de cada empresa
-- pelo event_log_pending_idx (organization_id, created_at) e só depois filtrava
-- o tipo — 11,5 s medidos só nesse trecho, mesmo com a lista VAZIA.
--
-- ## Correção
--
-- A fila vira um CTE agregado uma vez: unnest(tipos) JOIN event_log pelo índice
-- event_log_pendente_por_tipo_idx (event_type, created_at) where pending.
-- Medido em produção: lista vazia 6 ms; lista real do vigia (23 tipos) 53 ms.
-- Mesma assinatura e mesma saída — create or replace, sem drop; grants mantidos.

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
  -- Fila parada: calculada UMA vez, só para os tipos pedidos, pelo índice
  -- event_log_pendente_por_tipo_idx (event_type, created_at) where pending.
  -- Lista vazia (gate do cadastro) = nenhuma leitura.
  with fila as (
    select e.organization_id, min(e.created_at) as mais_antiga
    from unnest(coalesce(p_tipos_acionaveis, '{}'::text[])) as t(tipo)
    join public.event_log e on e.event_type = t.tipo and e.status = 'pending'
    group by e.organization_id
  )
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
  left join fila on fila.organization_id = o.id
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

revoke execute on function public.fn_saude_das_clinicas(text[]) from public, anon, authenticated;
grant  execute on function public.fn_saude_das_clinicas(text[]) to service_role;

notify pgrst, 'reload schema';
