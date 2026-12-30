-- ============================================================================
-- 0265 — Resgate: quem parou, em que caso, e quem fica de fora (SÓ LEITURA)
--
-- ## Por quê
--
-- A aba Resgate mostra os leads parados em três casos. Nesta etapa ela só
-- MOSTRA: estas funções não escrevem em tabela nenhuma e não enfileiram envio.
--
-- ## O que cada uma faz
--
--   fn_resgate_classificar(org) — uma linha por contato, com UM grupo só. A
--       ordem do CASE é a regra: quem fica de fora é testado antes dos casos,
--       por isso ninguém aparece em dois e cliente conhecido não entra.
--   fn_resgate_resumo(org)      — quantas pessoas em cada grupo.
--   fn_resgate_pessoas(org, grupo, ...) — a lista, paginada por (data, id).
--
-- ## Decisões que não estão óbvias no SQL
--
--   * Sessão (não avaliação) já atendida na agenda conta como cliente, mesmo sem
--     venda registrada: é o sinal que sobra quando a venda foi feita fora do CRM.
--   * Quem já compareceu a algum horário não é "agendou e não veio".
--   * Horário vencido sem desfecho, mais novo que a falta, vai para `confirmar`:
--     não prova falta.
--   * Quem só recebeu campanha e nunca falou fica em `so_campanha`. O texto do
--     caso 3 diz "você pediu informações", o que seria falso para essa pessoa.
--
-- Só o service role executa (a rota confere papel e organização antes).
-- ============================================================================

create or replace function public.fn_resgate_classificar(p_org uuid)
returns table (
  contact_id uuid,
  grupo text,
  referencia timestamptz,
  ultima_da_pessoa timestamptz,
  ultima_da_clinica timestamptz,
  negocio text
)
language sql
stable
set search_path = public
as $$
  with conv as (
    select v.contact_id,
           max(v.last_inbound_at) as entrada,
           max(v.last_outbound_at) as saida,
           coalesce(bool_or(v.bot_silenced_until > now()), false) as humano
      from public.conversations v
     where v.organization_id = p_org and not v.is_group and v.contact_id is not null
     group by v.contact_id
  ),
  agenda as (
    select a.contact_id,
           bool_or(a.status = 'completed') as veio,
           bool_or(a.status = 'completed' and not t.avaliacao) as fez_sessao,
           bool_or(a.status in ('pending', 'confirmed') and a.starts_at > now()) as futura,
           max(a.starts_at) filter (where t.avaliacao and a.status in ('cancelled', 'no_show')) as caiu,
           max(a.starts_at) filter (where a.status in ('pending', 'confirmed') and a.starts_at <= now()) as vencida
      from public.calendar_appointments a
      left join public.calendar_event_types et
        on et.id = a.event_type_id and et.organization_id = a.organization_id
      cross join lateral (
        select (coalesce(et.name, '') || ' ' || coalesce(a.title, '')) ~* '\mavalia' as avaliacao
      ) t
     where a.organization_id = p_org and a.contact_id is not null
     group by a.contact_id
  ),
  negocios as (
    select l.contact_id,
           bool_or(l.status = 'won') as ganho,
           bool_or(l.status = 'open') as aberto,
           bool_or(l.status = 'open'
                   and (s.slug = 'avaliacao_nao_compareceu' or s.name ~* 'avalia.*n[ãÃa]o compareceu')) as faltou
      from public.crm_leads l
      left join public.crm_stages s on s.id = l.stage_id and s.organization_id = l.organization_id
     where l.organization_id = p_org and l.contact_id is not null
     group by l.contact_id
  ),
  vendas as (
    select distinct v.contact_id
      from public.clinica_vendas v
     where v.organization_id = p_org and v.status = 'confirmada'
  ),
  campanha as (
    select distinct r.contact_id
      from public.whatsapp_campaign_recipients r
     where r.organization_id = p_org and r.status = 'sent'
  ),
  em_fluxo as (
    select e.contact_id
      from public.followup_enrollments e
     where e.organization_id = p_org
       and e.status in ('active', 'waiting_reply', 'paused_handoff', 'paused_manual')
  ),
  base as (
    select c.id,
           c.created_at,
           conv.entrada,
           conv.saida,
           agenda.caiu,
           agenda.vencida,
           coalesce(agenda.veio, false) as veio,
           coalesce(agenda.futura, false) as futura,
           coalesce(negocios.faltou, false) as faltou,
           c.is_blocked or c.is_anonymized as bloqueado,
           c.force_human or coalesce(conv.humano, false) as humano,
           c.became_customer_at is not null
             or coalesce(negocios.ganho, false)
             or coalesce(agenda.fez_sessao, false)
             or vendas.contact_id is not null as cliente,
           campanha.contact_id is not null as campanha,
           em_fluxo.contact_id is not null as em_fluxo,
           case when negocios.contact_id is null then 'sem_negocio'
                when negocios.aberto then 'aberto'
                else 'fechado' end as negocio
      from public.contacts c
      left join conv on conv.contact_id = c.id
      left join agenda on agenda.contact_id = c.id
      left join negocios on negocios.contact_id = c.id
      left join vendas on vendas.contact_id = c.id
      left join campanha on campanha.contact_id = c.id
      left join em_fluxo on em_fluxo.contact_id = c.id
     where c.organization_id = p_org and c.is_merged_into is null
  ),
  classificado as (
    select b.*,
           case
             when b.bloqueado then 'bloqueado'
             when b.cliente then 'cliente'
             when b.futura then 'horario_futuro'
             when b.humano then 'atendimento_humano'
             when b.em_fluxo then 'em_fluxo'
             when b.entrada is not null and (b.saida is null or b.entrada > b.saida) then 'esperando'
             when b.saida > now() - interval '1 day' then 'recente'
             when not b.veio and b.vencida is not null and (b.caiu is null or b.vencida > b.caiu) then 'confirmar'
             when not b.veio and (b.caiu is not null or b.faltou) then 'avaliacao'
             when b.saida is null then 'sem_conversa'
             when b.entrada is not null then 'parou'
             when b.campanha then 'so_campanha'
             else 'nunca'
           end as grupo
      from base b
  )
  select k.id,
         k.grupo,
         coalesce(
           case k.grupo
             when 'avaliacao' then k.caiu
             when 'confirmar' then k.vencida
             when 'parou' then k.entrada
             when 'esperando' then k.entrada
           end,
           k.saida, k.entrada, k.created_at),
         k.entrada,
         k.saida,
         k.negocio
    from classificado k;
$$;

create or replace function public.fn_resgate_resumo(p_org uuid)
returns table (grupo text, pessoas int, ultimos_30_dias int, sem_negocio int)
language sql
stable
set search_path = public
as $$
  select k.grupo,
         count(*)::int,
         (count(*) filter (where k.referencia >= now() - interval '30 days'))::int,
         (count(*) filter (where k.negocio = 'sem_negocio'))::int
    from public.fn_resgate_classificar(p_org) k
   group by k.grupo;
$$;

create or replace function public.fn_resgate_pessoas(
  p_org uuid,
  p_grupo text,
  p_limite int default 50,
  p_antes_de timestamptz default null,
  p_antes_id uuid default null
)
returns table (
  contact_id uuid,
  display_name text,
  name text,
  phone_number text,
  conversation_id uuid,
  referencia timestamptz,
  ultima_da_pessoa timestamptz,
  ultima_da_clinica timestamptz,
  negocio text
)
language sql
stable
set search_path = public
as $$
  with pagina as (
    select k.*
      from public.fn_resgate_classificar(p_org) k
     where k.grupo = p_grupo
       -- Só os grupos que a tela lista; "de fora" sai apenas como contagem.
       and p_grupo in ('avaliacao', 'parou', 'nunca', 'esperando', 'confirmar')
       and (p_antes_de is null or (k.referencia, k.contact_id) < (p_antes_de, p_antes_id))
     order by k.referencia desc, k.contact_id desc
     limit least(greatest(p_limite, 1), 101)
  )
  select p.contact_id, c.display_name, c.name, c.phone_number, v.id,
         p.referencia, p.ultima_da_pessoa, p.ultima_da_clinica, p.negocio
    from pagina p
    join public.contacts c on c.id = p.contact_id and c.organization_id = p_org
    left join lateral (
      select cv.id
        from public.conversations cv
       where cv.organization_id = p_org and cv.contact_id = p.contact_id and not cv.is_group
       order by cv.last_message_at desc nulls last
       limit 1
    ) v on true
   order by p.referencia desc, p.contact_id desc;
$$;

revoke execute on function public.fn_resgate_classificar(uuid) from public, anon, authenticated;
revoke execute on function public.fn_resgate_resumo(uuid) from public, anon, authenticated;
revoke execute on function public.fn_resgate_pessoas(uuid, text, int, timestamptz, uuid) from public, anon, authenticated;
grant  execute on function public.fn_resgate_classificar(uuid) to service_role;
grant  execute on function public.fn_resgate_resumo(uuid) to service_role;
grant  execute on function public.fn_resgate_pessoas(uuid, text, int, timestamptz, uuid) to service_role;
