-- 0259 — Painel de vendas da clínica + meta do mês por unidade.
--
-- O que nasce:
--   1. `clinica_metas_mensais`: uma linha por (unidade, mês) com a meta de vendas em
--      centavos e, opcional, a de ticket médio. Escrita SÓ por
--      `fn_clinica_meta_definir` (gerente+, decisão de 2026-12-24); leitura pela RLS
--      do módulo, como as vendas.
--   2. `fn_clinica_painel_vendas(org)`: TODO o painel numa ida ao banco (jsonb). É
--      SECURITY INVOKER e STABLE de propósito — não escreve nada, e quem limita o
--      que entra na conta é a RLS das tabelas lidas (vendas, agenda). Um painel
--      que precisasse de definer seria um painel que enxerga além do usuário.
--
-- Regras do painel (documentadas aqui porque são decisão, não detalhe):
--   - "Vendido" = venda confirmada OU aguardando contrato (a venda aconteceu; o
--     contrato é etapa seguinte). Aguardando aprovação e cancelada não contam.
--   - Datas no fuso da unidade (`organizations.timezone`), não em UTC: uma venda
--     às 22h de Brasília é do dia, não do dia seguinte.
--   - Comparação justa: o mês anterior é cortado no MESMO dia do mês atual.
--   - Dias de funcionamento restantes saem do expediente da agenda
--     (`calendar_settings.default_schedule.windows[].dow`, 0 = domingo); sem
--     expediente cadastrado, segunda a sábado.
--   - Avaliação = agendamento cujo tipo tem slug `avaliacao*` ou, para os
--     importados sem tipo (Zandu/Belle/Uno), título com "avalia". Convertida =
--     o mesmo contato tem venda vendida de 1 dia antes até 30 dias depois.

create table if not exists public.clinica_metas_mensais (
  organization_id uuid not null references public.organizations(id) on delete cascade,
  mes date not null,
  meta_vendas_cents bigint not null,
  meta_ticket_cents bigint,
  updated_by uuid,
  updated_at timestamptz not null default now(),
  primary key (organization_id, mes),
  constraint clinica_metas_mes_primeiro_dia check (extract(day from mes) = 1),
  constraint clinica_metas_vendas_positiva check (meta_vendas_cents > 0 and meta_vendas_cents <= 100000000000),
  constraint clinica_metas_ticket_positivo check (meta_ticket_cents is null or (meta_ticket_cents > 0 and meta_ticket_cents <= 100000000000))
);

alter table public.clinica_metas_mensais enable row level security;

drop policy if exists clinica_metas_mensais_select on public.clinica_metas_mensais;
create policy clinica_metas_mensais_select on public.clinica_metas_mensais for select
  using (organization_id in (select public.fn_orgs_com_modulo('clinica_pacotes')));

revoke all on public.clinica_metas_mensais from anon;
revoke insert, update, delete on public.clinica_metas_mensais from authenticated;

-- ---------------------------------------------------------------------------
-- Escrita da meta (gerente+). Upsert: definir de novo o mesmo mês corrige.
-- ---------------------------------------------------------------------------
create or replace function public.fn_clinica_meta_definir(
  p_org uuid,
  p_mes date,
  p_meta_vendas_cents bigint,
  p_meta_ticket_cents bigint
)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_mes date := date_trunc('month', p_mes)::date;
begin
  perform public.fn_clinica_exigir_acesso(p_org, 'manager');

  if p_mes is null then
    raise exception 'clinica_meta_mes_invalido' using errcode = '22023';
  end if;
  if p_meta_vendas_cents is null or p_meta_vendas_cents <= 0 then
    raise exception 'clinica_meta_valor_invalido' using errcode = '22023';
  end if;
  if p_meta_ticket_cents is not null and p_meta_ticket_cents <= 0 then
    raise exception 'clinica_meta_ticket_invalido' using errcode = '22023';
  end if;

  insert into public.clinica_metas_mensais as m
    (organization_id, mes, meta_vendas_cents, meta_ticket_cents, updated_by, updated_at)
  values (p_org, v_mes, p_meta_vendas_cents, p_meta_ticket_cents, auth.uid(), now())
  on conflict (organization_id, mes) do update
    set meta_vendas_cents = excluded.meta_vendas_cents,
        meta_ticket_cents = excluded.meta_ticket_cents,
        updated_by = excluded.updated_by,
        updated_at = excluded.updated_at;

  return jsonb_build_object(
    'mes', v_mes,
    'meta_vendas_cents', p_meta_vendas_cents,
    'meta_ticket_cents', p_meta_ticket_cents
  );
end;
$$;

revoke execute on function public.fn_clinica_meta_definir(uuid, date, bigint, bigint) from public, anon;
grant execute on function public.fn_clinica_meta_definir(uuid, date, bigint, bigint) to authenticated;

-- ---------------------------------------------------------------------------
-- O painel inteiro, numa consulta.
-- ---------------------------------------------------------------------------
create or replace function public.fn_clinica_painel_vendas(p_org uuid)
returns jsonb
language plpgsql
stable
security invoker
set search_path to 'public'
as $$
declare
  v_tz text;
  v_hoje date;
  v_ini_mes date;
  v_fim_mes date;
  v_dia int;
  v_ini_ant date;
  v_corte_ant date;
  v_ini_3m date;
  v_dows int[];
  v_dias_restantes int;
  v_dias_mes int;
  v_vendas jsonb;
  v_itens jsonb;
  v_aval jsonb;
  v_meta record;
begin
  select coalesce(nullif(o.timezone, ''), 'America/Sao_Paulo') into v_tz
    from public.organizations o where o.id = p_org;
  if v_tz is null then
    return null;  -- org invisível para quem pergunta (RLS) ou inexistente
  end if;

  v_hoje := (now() at time zone v_tz)::date;
  v_ini_mes := date_trunc('month', v_hoje)::date;
  v_fim_mes := (v_ini_mes + interval '1 month')::date;          -- exclusivo
  v_dia := extract(day from v_hoje)::int;
  v_ini_ant := (v_ini_mes - interval '1 month')::date;
  v_corte_ant := least(v_ini_ant + v_dia, v_ini_mes);           -- exclusivo, mesmo dia
  v_ini_3m := (v_ini_mes - interval '3 months')::date;

  -- Dias de funcionamento (0 = domingo), do expediente da agenda.
  select coalesce(array_agg(distinct (w ->> 'dow')::int), array[1,2,3,4,5,6])
    into v_dows
    from public.calendar_settings s,
         jsonb_array_elements(coalesce(s.default_schedule -> 'windows', '[]'::jsonb)) w
   where s.organization_id = p_org;
  if v_dows is null or cardinality(v_dows) = 0 then
    v_dows := array[1,2,3,4,5,6];
  end if;

  select count(*) filter (where d >= v_hoje), count(*)
    into v_dias_restantes, v_dias_mes
    from generate_series(v_ini_mes, v_fim_mes - 1, interval '1 day') g(dt),
         lateral (select g.dt::date as d) x
   where extract(dow from g.dt)::int = any (v_dows);

  -- Vendas: uma varredura do índice (org, created_at) desde 3 meses atrás.
  with v as (
    select cv.total_cents, cv.status, (cv.created_at at time zone v_tz)::date as d
      from public.clinica_vendas cv
     where cv.organization_id = p_org
       and cv.created_at >= (v_ini_3m::timestamp at time zone v_tz)
       and cv.status <> 'cancelada'
  )
  select jsonb_build_object(
    'mes_cents',      coalesce(sum(total_cents) filter (where d >= v_ini_mes and status in ('confirmada','aguardando_contrato')), 0),
    'mes_qtd',        count(*) filter (where d >= v_ini_mes and status in ('confirmada','aguardando_contrato')),
    'hoje_cents',     coalesce(sum(total_cents) filter (where d = v_hoje and status in ('confirmada','aguardando_contrato')), 0),
    'hoje_qtd',       count(*) filter (where d = v_hoje and status in ('confirmada','aguardando_contrato')),
    'ontem_cents',    coalesce(sum(total_cents) filter (where d = v_hoje - 1 and status in ('confirmada','aguardando_contrato')), 0),
    'ant_ate_dia_cents', coalesce(sum(total_cents) filter (where d >= v_ini_ant and d < v_corte_ant and status in ('confirmada','aguardando_contrato')), 0),
    'ant_ate_dia_qtd',   count(*) filter (where d >= v_ini_ant and d < v_corte_ant and status in ('confirmada','aguardando_contrato')),
    'media_3m_cents', coalesce(sum(total_cents) filter (where d >= v_ini_3m and d < v_ini_mes and status in ('confirmada','aguardando_contrato')), 0) / 3,
    'aguardando_contrato_qtd',   count(*) filter (where d >= v_ini_mes and status = 'aguardando_contrato'),
    'aguardando_contrato_cents', coalesce(sum(total_cents) filter (where d >= v_ini_mes and status = 'aguardando_contrato'), 0),
    'aguardando_aprovacao_qtd',  count(*) filter (where status = 'aguardando_aprovacao'),
    'confirmadas_qtd',           count(*) filter (where d >= v_ini_mes and status = 'confirmada')
  ) into v_vendas
  from v;

  -- Pacotes x produtos do mês (o caixa e o gestor olham separado).
  select jsonb_build_object(
    'pacotes_cents',  coalesce(sum(i.total_cents) filter (where i.tipo = 'pacote'), 0),
    'produtos_cents', coalesce(sum(i.total_cents) filter (where i.tipo = 'produto'), 0)
  ) into v_itens
  from public.clinica_venda_itens i
  join public.clinica_vendas cv on cv.id = i.venda_id
 where cv.organization_id = p_org
   and cv.created_at >= (v_ini_mes::timestamp at time zone v_tz)
   and cv.status in ('confirmada','aguardando_contrato');

  -- Avaliações: mês atual até hoje x mês anterior até o mesmo dia.
  with a as (
    select ap.contact_id, ap.status, ap.starts_at, (ap.starts_at at time zone v_tz)::date as d
      from public.calendar_appointments ap
      left join public.calendar_event_types t on t.id = ap.event_type_id
     where ap.organization_id = p_org
       and ap.starts_at >= (v_ini_ant::timestamp at time zone v_tz)
       and ap.starts_at <  ((v_hoje + 1)::timestamp at time zone v_tz)
       and ap.status not in ('cancelled', 'declined')
       and (t.slug like 'avaliacao%' or (ap.event_type_id is null and ap.title ilike '%avalia%'))
  ),
  marcadas as (
    select a.*,
           (a.d >= v_ini_mes) as atual,
           (a.d >= v_ini_ant and a.d < v_corte_ant) as anterior,
           (a.status = 'completed') as realizada,
           (a.status = 'completed' and a.contact_id is not null and exists (
              select 1 from public.clinica_vendas cv
               where cv.organization_id = p_org
                 and cv.contact_id = a.contact_id
                 and cv.status in ('confirmada','aguardando_contrato')
                 and cv.created_at >= a.starts_at - interval '1 day'
                 and cv.created_at <  a.starts_at + interval '30 days'
           )) as convertida
      from a
  )
  select jsonb_build_object(
    'marcadas',             count(*) filter (where atual),
    'realizadas',           count(*) filter (where atual and realizada),
    'convertidas',          count(*) filter (where atual and convertida),
    'marcadas_anterior',    count(*) filter (where anterior),
    'realizadas_anterior',  count(*) filter (where anterior and realizada),
    'convertidas_anterior', count(*) filter (where anterior and convertida)
  ) into v_aval
  from marcadas;

  select m.meta_vendas_cents, m.meta_ticket_cents into v_meta
    from public.clinica_metas_mensais m
   where m.organization_id = p_org and m.mes = v_ini_mes;

  return jsonb_build_object(
    'hoje', v_hoje,
    'mes', v_ini_mes,
    'dia_do_mes', v_dia,
    'dias_funcionamento_mes', v_dias_mes,
    'dias_funcionamento_restantes', v_dias_restantes,
    'meta_vendas_cents', v_meta.meta_vendas_cents,
    'meta_ticket_cents', v_meta.meta_ticket_cents,
    'vendas', v_vendas,
    'itens', v_itens,
    'avaliacoes', v_aval
  );
end;
$$;

revoke execute on function public.fn_clinica_painel_vendas(uuid) from public, anon;
grant execute on function public.fn_clinica_painel_vendas(uuid) to authenticated;
