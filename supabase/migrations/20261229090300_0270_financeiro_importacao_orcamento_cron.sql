-- 0270 — Módulo Financeiro, Fase 1: importação CSV, orçamento, cron recorrências.
--
-- Spec: Claude Doc "Spec Técnica F1" §3.5, §3.6, §6.
--
-- Funções:
--   fn_fin_importar_lote          importa array de lançamentos (admin)
--   fn_fin_salvar_orcamento       upsert de orçamento mensal
--   fn_fin_gerar_recorrencias_mes gera lançamentos de recorrências ativas
--
-- Cron:
--   fin_recorrencias_mensais      pg_cron job: todo dia 1 às 03:00 UTC
--
-- Aditiva. Nenhum DROP.

-- ---------------------------------------------------------------------------
-- 1. fn_fin_importar_lote
-- ---------------------------------------------------------------------------
-- p_registros: array de objetos com:
--   { idempotency_key, data_competencia, tipo, categoria_codigo?,
--     descricao, valor_cents, conta_nome?, forma_pagamento?,
--     beneficiario?, status?, data_pagamento?, data_vencimento? }
-- Retorna: { importados, duplicados, erros: [{ indice, motivo }] }
create or replace function public.fn_fin_importar_lote(p_org uuid, p_registros jsonb)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_papel text;
  v_reg jsonb;
  v_idx int := 0;
  v_importados int := 0;
  v_duplicados int := 0;
  v_erros jsonb := '[]'::jsonb;
  v_conta_id uuid;
  v_cat_id uuid;
  v_conta_padrao uuid;
  v_idem uuid;
  v_status text;
begin
  v_papel := public.fn_fin_exigir_acesso(p_org, 'admin');

  -- Conta padrão: primeira conta ativa da org
  select id into v_conta_padrao
    from public.fin_contas_bancarias
   where organization_id = p_org and ativa = true
   order by created_at
   limit 1;

  for v_reg in select * from jsonb_array_elements(p_registros)
  loop
    v_idx := v_idx + 1;
    begin
      v_idem := (v_reg->>'idempotency_key')::uuid;

      -- Idempotency check
      if exists (
        select 1 from public.fin_lancamentos
         where organization_id = p_org and idempotency_key = v_idem
      ) then
        v_duplicados := v_duplicados + 1;
        continue;
      end if;

      -- Resolve categoria
      v_cat_id := null;
      if v_reg->>'categoria_codigo' is not null then
        select id into v_cat_id
          from public.fin_plano_contas
         where organization_id = p_org
           and lower(btrim(codigo)) = lower(btrim(v_reg->>'categoria_codigo'))
           and ativa = true;
      end if;

      -- Resolve conta
      v_conta_id := v_conta_padrao;
      if v_reg->>'conta_nome' is not null then
        select id into v_conta_id
          from public.fin_contas_bancarias
         where organization_id = p_org
           and lower(btrim(nome)) = lower(btrim(v_reg->>'conta_nome'))
           and ativa = true;
        if not found then
          v_conta_id := v_conta_padrao;
        end if;
      end if;

      if v_conta_id is null then
        v_erros := v_erros || jsonb_build_object('indice', v_idx, 'motivo', 'Nenhuma conta bancária ativa na organização');
        continue;
      end if;

      v_status := coalesce(v_reg->>'status', 'pendente');

      insert into public.fin_lancamentos (
        organization_id, conta_id, categoria_id, tipo, descricao,
        valor_cents, currency, data_competencia, data_vencimento, data_pagamento,
        status, forma_pagamento, beneficiario,
        origem_tipo, idempotency_key, created_by
      ) values (
        p_org,
        v_conta_id,
        v_cat_id,
        v_reg->>'tipo',
        v_reg->>'descricao',
        (v_reg->>'valor_cents')::bigint,
        coalesce(v_reg->>'currency', 'BRL'),
        (v_reg->>'data_competencia')::date,
        (v_reg->>'data_vencimento')::date,
        case when v_status = 'pago' then coalesce((v_reg->>'data_pagamento')::date, (v_reg->>'data_competencia')::date) else null end,
        v_status,
        v_reg->>'forma_pagamento',
        v_reg->>'beneficiario',
        'csv',
        v_idem,
        auth.uid()
      );

      v_importados := v_importados + 1;
    exception when others then
      v_erros := v_erros || jsonb_build_object('indice', v_idx, 'motivo', sqlerrm);
    end;
  end loop;

  return jsonb_build_object(
    'importados', v_importados,
    'duplicados', v_duplicados,
    'erros', v_erros
  );
end;
$$;

revoke execute on function public.fn_fin_importar_lote(uuid, jsonb) from public, anon;
grant execute on function public.fn_fin_importar_lote(uuid, jsonb) to authenticated;

-- ---------------------------------------------------------------------------
-- 2. fn_fin_salvar_orcamento
-- ---------------------------------------------------------------------------
-- p_dados: { categoria_id, ano, mes, previsto_cents }
create or replace function public.fn_fin_salvar_orcamento(p_org uuid, p_dados jsonb)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_papel text;
  v_id uuid;
begin
  v_papel := public.fn_fin_exigir_acesso(p_org, 'manager');

  insert into public.fin_orcamento (
    organization_id, categoria_id, ano, mes, previsto_cents, created_by
  ) values (
    p_org,
    (p_dados->>'categoria_id')::uuid,
    (p_dados->>'ano')::integer,
    (p_dados->>'mes')::integer,
    (p_dados->>'previsto_cents')::bigint,
    auth.uid()
  )
  on conflict (organization_id, categoria_id, ano, mes)
  do update set
    previsto_cents = excluded.previsto_cents,
    updated_at = now()
  returning id into v_id;

  return jsonb_build_object('id', v_id);
end;
$$;

revoke execute on function public.fn_fin_salvar_orcamento(uuid, jsonb) from public, anon;
grant execute on function public.fn_fin_salvar_orcamento(uuid, jsonb) to authenticated;

-- ---------------------------------------------------------------------------
-- 3. fn_fin_gerar_recorrencias_mes
-- ---------------------------------------------------------------------------
-- Gera lançamentos pendentes para todas as recorrências ativas cujo mês de
-- referência (p_ano, p_mes) esteja dentro do período [inicio, fim].
-- Idempotent: idempotency_key = recorrencia.id || '-' || ano || '-' || mes.
create or replace function public.fn_fin_gerar_recorrencias_mes(p_ano integer, p_mes integer)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_rec record;
  v_ref date;
  v_vencimento date;
  v_idem uuid;
  v_gerados int := 0;
  v_duplicados int := 0;
begin
  v_ref := make_date(p_ano, p_mes, 1);

  for v_rec in
    select * from public.fin_recorrencias
     where ativa = true
       and inicio <= (v_ref + interval '1 month' - interval '1 day')::date
       and (fim is null or fim >= v_ref)
  loop
    -- Calcula vencimento: dia_vencimento naquele mês (ou último dia do mês)
    v_vencimento := make_date(
      p_ano, p_mes,
      least(v_rec.dia_vencimento, (date_trunc('month', v_ref) + interval '1 month' - interval '1 day')::date - v_ref + 1)
    );

    -- Idempotency determinística
    v_idem := uuid_generate_v5(v_rec.id, p_ano::text || '-' || p_mes::text);

    begin
      insert into public.fin_lancamentos (
        organization_id, conta_id, categoria_id, tipo, descricao,
        valor_cents, currency, data_competencia, data_vencimento,
        status, beneficiario, recorrencia_id,
        origem_tipo, idempotency_key
      ) values (
        v_rec.organization_id,
        v_rec.conta_id,
        v_rec.categoria_id,
        v_rec.tipo,
        v_rec.descricao || ' (' || to_char(v_ref, 'MM/YYYY') || ')',
        v_rec.valor_cents,
        v_rec.currency,
        v_ref,
        v_vencimento,
        'pendente',
        v_rec.beneficiario,
        v_rec.id,
        'manual',
        v_idem
      );
      v_gerados := v_gerados + 1;
    exception when unique_violation then
      v_duplicados := v_duplicados + 1;
    end;
  end loop;

  return jsonb_build_object('gerados', v_gerados, 'duplicados', v_duplicados);
end;
$$;

revoke execute on function public.fn_fin_gerar_recorrencias_mes(integer, integer) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 4. pg_cron job: todo dia 1 às 03:00 UTC
-- ---------------------------------------------------------------------------
-- O cron gera os lançamentos do mês corrente.
-- Nota: pg_cron pode não estar habilitado em todos os ambientes. Se falhar,
-- o admin pode rodar manualmente:
--   select fn_fin_gerar_recorrencias_mes(2027, 1);
do $outer$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.unschedule('fin_recorrencias_mensais');
    perform cron.schedule(
      'fin_recorrencias_mensais',
      '0 3 1 * *',
      $$select public.fn_fin_gerar_recorrencias_mes(
        extract(year from current_date)::integer,
        extract(month from current_date)::integer
      )$$
    );
  end if;
exception when others then
  raise notice 'pg_cron não disponível: %', sqlerrm;
end;
$outer$;
