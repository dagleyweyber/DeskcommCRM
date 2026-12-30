-- 0277 — Financeiro: cadastros, relatórios e correções da F1.
--
-- Correções:
--   * fn_fin_seed_plano_contas volta a ser só interna (0275 a abriu para
--     authenticated sem checar a org: escrita cruzada entre clientes).
--   * fn_fin_criar_lancamento respeita status 'pago' (antes ignorava) e
--     recusa categoria de tipo diferente do lançamento.
--   * fn_fin_estornar não exige mais idempotency_key do cliente: deriva uma por
--     lançamento (um estorno por lançamento).
--   * fn_fin_criar_recorrencia valida a categoria e já gera o mês corrente.
--   * fn_fin_gerar_recorrencias_mes só gera para org com módulo ativo, não gera
--     antes do início da recorrência e aceita filtrar uma org. pg_cron não existe
--     neste projeto: quem chama é o scheduler (api/v1/cron/financeiro-recorrencias).
--   * fn_fin_salvar_orcamento valida a categoria da org.
--   * fn_fin_consolidado_rede: estorno fora das somas (o original já fica
--     cancelado) e categoria agrupada por código (IDs diferem entre lojas).
--
-- Novas:
--   fn_fin_salvar_conta, fn_fin_salvar_categoria   (manager+)
--   fn_fin_resumo_anual    DRE e orçamento x realizado, regime caixa|competencia (agent+)
--   fn_fin_fluxo_caixa     entradas/saídas por dia, realizadas e previstas (agent+)
--   fn_fin_saldos_contas   saldo atual por conta (agent+)
--
-- ⚠️ Tem DROP FUNCTION (troca de assinatura): rodar no SQL Editor.

-- ---------------------------------------------------------------------------
-- 0. Seed só interno + uuid v5 qualificado
-- ---------------------------------------------------------------------------
revoke execute on function public.fn_fin_seed_plano_contas(uuid) from public, anon, authenticated;

-- uuid_generate_v5 mora no schema `extensions`; com search_path = public as
-- funções que a chamavam sem schema (transferir, recorrências) falhavam.
create or replace function public.fn_fin_idem_sufixo(p_base uuid, p_sufixo text)
returns uuid
language sql
immutable
set search_path to 'public'
as $$
  select extensions.uuid_generate_v5(p_base, p_sufixo);
$$;

-- ---------------------------------------------------------------------------
-- 1. fn_fin_criar_lancamento
-- ---------------------------------------------------------------------------
create or replace function public.fn_fin_criar_lancamento(p_org uuid, p_dados jsonb)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_id uuid;
  v_idem uuid;
  v_conta uuid;
  v_cat uuid;
  v_cat_tipo text;
  v_existente record;
  v_status text;
  v_pagamento date;
begin
  perform public.fn_fin_exigir_acesso(p_org, 'agent');

  v_idem := (p_dados->>'idempotency_key')::uuid;
  if v_idem is null then
    raise exception 'fin_idempotency_obrigatoria' using errcode = '23502';
  end if;

  select id, status into v_existente
    from public.fin_lancamentos
   where organization_id = p_org and idempotency_key = v_idem;
  if found then
    return jsonb_build_object('id', v_existente.id, 'status', v_existente.status, 'ja_existia', true);
  end if;

  if p_dados->>'tipo' not in ('receita', 'despesa') then
    raise exception 'fin_tipo_invalido' using errcode = '22023';
  end if;

  v_conta := (p_dados->>'conta_id')::uuid;
  if not exists (
    select 1 from public.fin_contas_bancarias
     where id = v_conta and organization_id = p_org and ativa = true
  ) then
    raise exception 'fin_conta_invalida' using errcode = 'P0002';
  end if;

  v_cat := (p_dados->>'categoria_id')::uuid;
  if v_cat is not null then
    select tipo into v_cat_tipo
      from public.fin_plano_contas
     where id = v_cat and organization_id = p_org and ativa = true;
    if not found then
      raise exception 'fin_categoria_invalida' using errcode = 'P0002';
    end if;
    if v_cat_tipo <> p_dados->>'tipo' then
      raise exception 'fin_categoria_tipo_diferente' using errcode = '22023';
    end if;
  end if;

  v_status := coalesce(p_dados->>'status', 'pendente');
  if v_status not in ('pendente', 'pago') then
    raise exception 'fin_status_invalido' using errcode = '22023';
  end if;
  v_pagamento := case when v_status = 'pago'
    then coalesce((p_dados->>'data_pagamento')::date, (p_dados->>'data_competencia')::date)
  end;

  insert into public.fin_lancamentos (
    organization_id, conta_id, categoria_id, tipo, descricao,
    valor_cents, currency, data_competencia, data_vencimento, data_pagamento,
    status, forma_pagamento, beneficiario, observacoes,
    origem_tipo, idempotency_key, created_by
  ) values (
    p_org, v_conta, v_cat, p_dados->>'tipo', p_dados->>'descricao',
    (p_dados->>'valor_cents')::bigint,
    coalesce(p_dados->>'currency', 'BRL'),
    (p_dados->>'data_competencia')::date,
    (p_dados->>'data_vencimento')::date,
    v_pagamento,
    v_status,
    p_dados->>'forma_pagamento',
    p_dados->>'beneficiario',
    p_dados->>'observacoes',
    'manual', v_idem, auth.uid()
  )
  returning id into v_id;

  return jsonb_build_object('id', v_id, 'status', v_status, 'ja_existia', false);
end;
$$;

revoke execute on function public.fn_fin_criar_lancamento(uuid, jsonb) from public, anon;
grant execute on function public.fn_fin_criar_lancamento(uuid, jsonb) to authenticated;

-- ---------------------------------------------------------------------------
-- 2. fn_fin_estornar — idempotency derivada do lançamento
-- ---------------------------------------------------------------------------
create or replace function public.fn_fin_estornar(p_org uuid, p_dados jsonb)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_lanc record;
  v_estorno_id uuid;
  v_idem uuid;
  v_alvo uuid;
begin
  perform public.fn_fin_exigir_acesso(p_org, 'manager');

  v_alvo := (p_dados->>'lancamento_id')::uuid;
  v_idem := coalesce(
    (p_dados->>'idempotency_key')::uuid,
    public.fn_fin_idem_sufixo(v_alvo, 'estorno')
  );

  select id into v_estorno_id
    from public.fin_lancamentos
   where organization_id = p_org and idempotency_key = v_idem;
  if found then
    return jsonb_build_object('id', v_alvo, 'estorno_id', v_estorno_id);
  end if;

  select * into v_lanc
    from public.fin_lancamentos
   where id = v_alvo and organization_id = p_org
   for update;

  if not found then
    raise exception 'fin_lancamento_nao_encontrado' using errcode = 'P0002';
  end if;
  if v_lanc.status <> 'pago' then
    raise exception 'fin_lancamento_nao_pago' using errcode = '55000';
  end if;
  if v_lanc.tipo not in ('receita', 'despesa') then
    raise exception 'fin_lancamento_nao_estornavel' using errcode = '55000';
  end if;

  update public.fin_lancamentos
     set status = 'cancelado', updated_at = now()
   where id = v_lanc.id;

  insert into public.fin_lancamentos (
    organization_id, conta_id, categoria_id, tipo, descricao,
    valor_cents, currency, data_competencia, data_pagamento,
    status, estorno_de, origem_tipo, observacoes,
    idempotency_key, created_by
  ) values (
    p_org, v_lanc.conta_id, v_lanc.categoria_id, 'estorno',
    left('Estorno: ' || v_lanc.descricao, 500),
    v_lanc.valor_cents, v_lanc.currency,
    current_date, current_date, 'pago', v_lanc.id, 'manual',
    p_dados->>'motivo', v_idem, auth.uid()
  )
  returning id into v_estorno_id;

  return jsonb_build_object('id', v_lanc.id, 'estorno_id', v_estorno_id);
end;
$$;

revoke execute on function public.fn_fin_estornar(uuid, jsonb) from public, anon;
grant execute on function public.fn_fin_estornar(uuid, jsonb) to authenticated;

-- ---------------------------------------------------------------------------
-- 3. fn_fin_gerar_recorrencias_mes — nova assinatura (org opcional)
-- ---------------------------------------------------------------------------
drop function if exists public.fn_fin_gerar_recorrencias_mes(integer, integer);

create or replace function public.fn_fin_gerar_recorrencias_mes(
  p_ano integer,
  p_mes integer,
  p_org uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_rec record;
  v_ref date;
  v_ultimo date;
  v_vencimento date;
  v_idem uuid;
  v_gerados int := 0;
  v_duplicados int := 0;
begin
  v_ref := make_date(p_ano, p_mes, 1);
  v_ultimo := (v_ref + interval '1 month' - interval '1 day')::date;

  for v_rec in
    select r.* from public.fin_recorrencias r
      join public.organization_modules m
        on m.organization_id = r.organization_id
       and m.module = 'financeiro' and m.status = 'active'
     where r.ativa = true
       and (p_org is null or r.organization_id = p_org)
       and r.inicio <= v_ultimo
       and (r.fim is null or r.fim >= v_ref)
  loop
    v_vencimento := make_date(p_ano, p_mes, least(v_rec.dia_vencimento, extract(day from v_ultimo)::int));
    -- Recorrência criada no meio do mês com dia já passado começa no mês seguinte.
    continue when v_vencimento < v_rec.inicio or (v_rec.fim is not null and v_vencimento > v_rec.fim);

    v_idem := public.fn_fin_idem_sufixo(v_rec.id, p_ano::text || '-' || p_mes::text);

    begin
      insert into public.fin_lancamentos (
        organization_id, conta_id, categoria_id, tipo, descricao,
        valor_cents, currency, data_competencia, data_vencimento,
        status, beneficiario, recorrencia_id, origem_tipo, idempotency_key
      ) values (
        v_rec.organization_id, v_rec.conta_id, v_rec.categoria_id, v_rec.tipo,
        left(v_rec.descricao || ' (' || to_char(v_ref, 'MM/YYYY') || ')', 500),
        v_rec.valor_cents, v_rec.currency, v_vencimento, v_vencimento,
        'pendente', v_rec.beneficiario, v_rec.id, 'manual', v_idem
      );
      v_gerados := v_gerados + 1;
    exception when unique_violation then
      v_duplicados := v_duplicados + 1;
    end;
  end loop;

  return jsonb_build_object('gerados', v_gerados, 'duplicados', v_duplicados);
end;
$$;

revoke execute on function public.fn_fin_gerar_recorrencias_mes(integer, integer, uuid) from public, anon, authenticated;
grant execute on function public.fn_fin_gerar_recorrencias_mes(integer, integer, uuid) to service_role;

-- ---------------------------------------------------------------------------
-- 4. fn_fin_criar_recorrencia — valida categoria e gera o mês corrente
-- ---------------------------------------------------------------------------
create or replace function public.fn_fin_criar_recorrencia(p_org uuid, p_dados jsonb)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_id uuid;
  v_cat uuid;
  v_cat_tipo text;
  v_hoje date := (now() at time zone 'America/Sao_Paulo')::date;
begin
  perform public.fn_fin_exigir_acesso(p_org, 'manager');

  if p_dados->>'tipo' not in ('receita', 'despesa') then
    raise exception 'fin_tipo_invalido' using errcode = '22023';
  end if;

  if not exists (
    select 1 from public.fin_contas_bancarias
     where id = (p_dados->>'conta_id')::uuid and organization_id = p_org and ativa = true
  ) then
    raise exception 'fin_conta_invalida' using errcode = 'P0002';
  end if;

  v_cat := (p_dados->>'categoria_id')::uuid;
  if v_cat is not null then
    select tipo into v_cat_tipo
      from public.fin_plano_contas
     where id = v_cat and organization_id = p_org and ativa = true;
    if not found then
      raise exception 'fin_categoria_invalida' using errcode = 'P0002';
    end if;
    if v_cat_tipo <> p_dados->>'tipo' then
      raise exception 'fin_categoria_tipo_diferente' using errcode = '22023';
    end if;
  end if;

  insert into public.fin_recorrencias (
    organization_id, conta_id, categoria_id, tipo, descricao,
    valor_cents, currency, dia_vencimento, inicio, fim,
    beneficiario, observacoes, created_by
  ) values (
    p_org,
    (p_dados->>'conta_id')::uuid,
    v_cat,
    p_dados->>'tipo',
    p_dados->>'descricao',
    (p_dados->>'valor_cents')::bigint,
    coalesce(p_dados->>'currency', 'BRL'),
    (p_dados->>'dia_vencimento')::integer,
    coalesce((p_dados->>'inicio')::date, v_hoje),
    (p_dados->>'fim')::date,
    p_dados->>'beneficiario',
    p_dados->>'observacoes',
    auth.uid()
  )
  returning id into v_id;

  -- Mês corrente e o seguinte já aparecem no fluxo de caixa (mesma chave do cron).
  perform public.fn_fin_gerar_recorrencias_mes(
    extract(year from v_hoje)::int, extract(month from v_hoje)::int, p_org);
  perform public.fn_fin_gerar_recorrencias_mes(
    extract(year from v_hoje + interval '1 month')::int,
    extract(month from v_hoje + interval '1 month')::int, p_org);

  return jsonb_build_object('id', v_id);
end;
$$;

revoke execute on function public.fn_fin_criar_recorrencia(uuid, jsonb) from public, anon;
grant execute on function public.fn_fin_criar_recorrencia(uuid, jsonb) to authenticated;

-- ---------------------------------------------------------------------------
-- 5. fn_fin_salvar_orcamento — categoria tem de ser da org
-- ---------------------------------------------------------------------------
create or replace function public.fn_fin_salvar_orcamento(p_org uuid, p_dados jsonb)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_id uuid;
  v_cat uuid := (p_dados->>'categoria_id')::uuid;
begin
  perform public.fn_fin_exigir_acesso(p_org, 'manager');

  if not exists (
    select 1 from public.fin_plano_contas
     where id = v_cat and organization_id = p_org and ativa = true
  ) then
    raise exception 'fin_categoria_invalida' using errcode = 'P0002';
  end if;

  insert into public.fin_orcamento (
    organization_id, categoria_id, ano, mes, previsto_cents, created_by
  ) values (
    p_org, v_cat,
    (p_dados->>'ano')::integer,
    (p_dados->>'mes')::integer,
    (p_dados->>'previsto_cents')::bigint,
    auth.uid()
  )
  on conflict (organization_id, categoria_id, ano, mes)
  do update set previsto_cents = excluded.previsto_cents, updated_at = now()
  returning id into v_id;

  return jsonb_build_object('id', v_id);
end;
$$;

revoke execute on function public.fn_fin_salvar_orcamento(uuid, jsonb) from public, anon;
grant execute on function public.fn_fin_salvar_orcamento(uuid, jsonb) to authenticated;

-- ---------------------------------------------------------------------------
-- 6. fn_fin_salvar_conta
-- ---------------------------------------------------------------------------
-- p_dados: { id?, nome, tipo, banco?, agencia?, numero_conta?, saldo_inicial_cents?, ativa? }
create or replace function public.fn_fin_salvar_conta(p_org uuid, p_dados jsonb)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_id uuid := (p_dados->>'id')::uuid;
  v_ativa boolean := coalesce((p_dados->>'ativa')::boolean, true);
begin
  perform public.fn_fin_exigir_acesso(p_org, 'manager');

  if v_id is null then
    insert into public.fin_contas_bancarias (
      organization_id, nome, tipo, banco, agencia, numero_conta, saldo_inicial_cents
    ) values (
      p_org,
      btrim(p_dados->>'nome'),
      p_dados->>'tipo',
      nullif(btrim(p_dados->>'banco'), ''),
      nullif(btrim(p_dados->>'agencia'), ''),
      nullif(btrim(p_dados->>'numero_conta'), ''),
      coalesce((p_dados->>'saldo_inicial_cents')::bigint, 0)
    )
    returning id into v_id;
    return jsonb_build_object('id', v_id);
  end if;

  perform 1 from public.fin_contas_bancarias
   where id = v_id and organization_id = p_org
   for update;
  if not found then
    raise exception 'fin_conta_nao_encontrada' using errcode = 'P0002';
  end if;

  if not v_ativa and not exists (
    select 1 from public.fin_contas_bancarias
     where organization_id = p_org and ativa = true and id <> v_id
  ) then
    raise exception 'fin_ultima_conta' using errcode = '55000';
  end if;

  update public.fin_contas_bancarias
     set nome = coalesce(btrim(p_dados->>'nome'), nome),
         tipo = coalesce(p_dados->>'tipo', tipo),
         banco = case when p_dados ? 'banco' then nullif(btrim(p_dados->>'banco'), '') else banco end,
         agencia = case when p_dados ? 'agencia' then nullif(btrim(p_dados->>'agencia'), '') else agencia end,
         numero_conta = case when p_dados ? 'numero_conta' then nullif(btrim(p_dados->>'numero_conta'), '') else numero_conta end,
         saldo_inicial_cents = coalesce((p_dados->>'saldo_inicial_cents')::bigint, saldo_inicial_cents),
         ativa = v_ativa,
         updated_at = now()
   where id = v_id;

  return jsonb_build_object('id', v_id);
end;
$$;

revoke execute on function public.fn_fin_salvar_conta(uuid, jsonb) from public, anon;
grant execute on function public.fn_fin_salvar_conta(uuid, jsonb) to authenticated;

-- ---------------------------------------------------------------------------
-- 7. fn_fin_salvar_categoria
-- ---------------------------------------------------------------------------
-- Novo grupo:      { nome, tipo, natureza }
-- Nova subcategoria: { parent_id, nome, natureza? }   (herda tipo do grupo)
-- Editar:          { id, nome?, natureza?, ativa? }
-- Código gerado: grupo = próximo inteiro; subcategoria = <grupo>.<NN>.
create or replace function public.fn_fin_salvar_categoria(p_org uuid, p_dados jsonb)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_id uuid := (p_dados->>'id')::uuid;
  v_pai record;
  v_cat record;
  v_seq int;
  v_codigo text;
begin
  perform public.fn_fin_exigir_acesso(p_org, 'manager');

  if v_id is not null then
    select * into v_cat from public.fin_plano_contas
     where id = v_id and organization_id = p_org
     for update;
    if not found then
      raise exception 'fin_categoria_nao_encontrada' using errcode = 'P0002';
    end if;

    if coalesce((p_dados->>'ativa')::boolean, v_cat.ativa) = false
       and v_cat.parent_id is null
       and exists (select 1 from public.fin_plano_contas
                    where parent_id = v_id and ativa = true) then
      raise exception 'fin_categoria_tem_filhas' using errcode = '55000';
    end if;

    update public.fin_plano_contas
       set nome = coalesce(btrim(p_dados->>'nome'), nome),
           natureza = coalesce(p_dados->>'natureza', natureza),
           ativa = coalesce((p_dados->>'ativa')::boolean, ativa),
           updated_at = now()
     where id = v_id;
    return jsonb_build_object('id', v_id, 'codigo', v_cat.codigo);
  end if;

  if p_dados->>'parent_id' is not null then
    select * into v_pai from public.fin_plano_contas
     where id = (p_dados->>'parent_id')::uuid
       and organization_id = p_org and ativa = true and parent_id is null;
    if not found then
      raise exception 'fin_grupo_invalido' using errcode = 'P0002';
    end if;

    -- Trava o grupo: duas criações simultâneas não pegam o mesmo código.
    perform 1 from public.fin_plano_contas where id = v_pai.id for update;

    select coalesce(max(case when split_part(codigo, '.', 2) ~ '^\d+$'
                             then split_part(codigo, '.', 2)::int end), 0) + 1 into v_seq
      from public.fin_plano_contas
     where organization_id = p_org and parent_id = v_pai.id;
    v_codigo := v_pai.codigo || '.' || lpad(v_seq::text, 2, '0');

    insert into public.fin_plano_contas (
      organization_id, parent_id, codigo, nome, tipo, natureza, posicao
    ) values (
      p_org, v_pai.id, v_codigo, btrim(p_dados->>'nome'), v_pai.tipo,
      coalesce(p_dados->>'natureza', v_pai.natureza), v_seq
    )
    returning id into v_id;
  else
    perform pg_advisory_xact_lock(hashtext('fin_plano_contas:' || p_org::text));

    select coalesce(max(case when codigo ~ '^\d+$' then codigo::int end), 0) + 1 into v_seq
      from public.fin_plano_contas
     where organization_id = p_org and parent_id is null;
    v_codigo := v_seq::text;

    insert into public.fin_plano_contas (
      organization_id, codigo, nome, tipo, natureza, posicao
    ) values (
      p_org, v_codigo, btrim(p_dados->>'nome'), p_dados->>'tipo',
      coalesce(p_dados->>'natureza', 'variavel'), v_seq
    )
    returning id into v_id;
  end if;

  return jsonb_build_object('id', v_id, 'codigo', v_codigo);
end;
$$;

revoke execute on function public.fn_fin_salvar_categoria(uuid, jsonb) from public, anon;
grant execute on function public.fn_fin_salvar_categoria(uuid, jsonb) to authenticated;

-- ---------------------------------------------------------------------------
-- 8. fn_fin_resumo_anual — base da DRE e do orçamento x realizado
-- ---------------------------------------------------------------------------
-- Regime caixa: pagos, pela data de pagamento.
-- Regime competência: pagos + pendentes, pela data de competência.
-- Estorno e transferência ficam fora: o original estornado já está cancelado e
-- transferência não é receita nem despesa.
create or replace function public.fn_fin_resumo_anual(
  p_org uuid,
  p_ano integer,
  p_regime text default 'caixa'
)
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public'
as $$
declare
  v_categorias jsonb;
  v_realizado jsonb;
  v_previsto jsonb;
begin
  perform public.fn_fin_exigir_acesso(p_org, 'agent');
  if p_regime not in ('caixa', 'competencia') then
    raise exception 'fin_regime_invalido' using errcode = '22023';
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
           'id', c.id, 'parent_id', c.parent_id, 'codigo', c.codigo, 'nome', c.nome,
           'tipo', c.tipo, 'natureza', c.natureza, 'ativa', c.ativa)
         order by c.posicao, c.codigo), '[]'::jsonb)
    into v_categorias
    from public.fin_plano_contas c
   where c.organization_id = p_org;

  select coalesce(jsonb_agg(jsonb_build_object(
           'categoria_id', s.categoria_id, 'tipo', s.tipo, 'mes', s.mes, 'valor_cents', s.total)), '[]'::jsonb)
    into v_realizado
    from (
      select l.categoria_id, l.tipo,
             extract(month from case when p_regime = 'caixa' then l.data_pagamento else l.data_competencia end)::int as mes,
             sum(l.valor_cents) as total
        from public.fin_lancamentos l
       where l.organization_id = p_org
         and l.tipo in ('receita', 'despesa')
         and (
           (p_regime = 'caixa' and l.status = 'pago'
             and l.data_pagamento >= make_date(p_ano, 1, 1)
             and l.data_pagamento < make_date(p_ano + 1, 1, 1))
           or
           (p_regime = 'competencia' and l.status in ('pago', 'pendente')
             and l.data_competencia >= make_date(p_ano, 1, 1)
             and l.data_competencia < make_date(p_ano + 1, 1, 1))
         )
       group by 1, 2, 3
    ) s;

  select coalesce(jsonb_agg(jsonb_build_object(
           'categoria_id', o.categoria_id, 'mes', o.mes, 'valor_cents', o.previsto_cents)), '[]'::jsonb)
    into v_previsto
    from public.fin_orcamento o
   where o.organization_id = p_org and o.ano = p_ano;

  return jsonb_build_object(
    'ano', p_ano,
    'regime', p_regime,
    'categorias', v_categorias,
    'realizado', v_realizado,
    'previsto', v_previsto
  );
end;
$$;

revoke execute on function public.fn_fin_resumo_anual(uuid, integer, text) from public, anon;
grant execute on function public.fn_fin_resumo_anual(uuid, integer, text) to authenticated;

-- ---------------------------------------------------------------------------
-- 9. fn_fin_fluxo_caixa
-- ---------------------------------------------------------------------------
-- saldo_inicial = saldo inicial das contas ativas + o que foi pago antes de p_inicio.
-- Realizado por data de pagamento; previsto = pendente por vencimento (ou competência).
create or replace function public.fn_fin_fluxo_caixa(p_org uuid, p_inicio date, p_fim date)
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public'
as $$
declare
  v_hoje date := (now() at time zone 'America/Sao_Paulo')::date;
  v_saldo bigint;
  v_dias jsonb;
  v_vencidos jsonb;
begin
  perform public.fn_fin_exigir_acesso(p_org, 'agent');
  if p_fim < p_inicio or p_fim - p_inicio > 400 then
    raise exception 'fin_periodo_invalido' using errcode = '22023';
  end if;

  select coalesce(sum(saldo_inicial_cents), 0) into v_saldo
    from public.fin_contas_bancarias
   where organization_id = p_org and ativa = true;

  v_saldo := v_saldo + coalesce((
    select sum(case when tipo = 'receita' then valor_cents else -valor_cents end)
      from public.fin_lancamentos
     where organization_id = p_org and status = 'pago'
       and tipo in ('receita', 'despesa')
       and data_pagamento < p_inicio
  ), 0);

  select coalesce(jsonb_agg(jsonb_build_object(
           'dia', d.dia,
           'entradas_cents', d.entradas, 'saidas_cents', d.saidas,
           'entradas_previstas_cents', d.entradas_prev, 'saidas_previstas_cents', d.saidas_prev)
         order by d.dia), '[]'::jsonb)
    into v_dias
    from (
      select dia,
             sum(case when realizado and tipo = 'receita' then valor_cents else 0 end) as entradas,
             sum(case when realizado and tipo = 'despesa' then valor_cents else 0 end) as saidas,
             sum(case when not realizado and tipo = 'receita' then valor_cents else 0 end) as entradas_prev,
             sum(case when not realizado and tipo = 'despesa' then valor_cents else 0 end) as saidas_prev
        from (
          select tipo, valor_cents, true as realizado, data_pagamento as dia
            from public.fin_lancamentos
           where organization_id = p_org and status = 'pago'
             and tipo in ('receita', 'despesa')
             and data_pagamento between p_inicio and p_fim
          union all
          select tipo, valor_cents, false, coalesce(data_vencimento, data_competencia)
            from public.fin_lancamentos
           where organization_id = p_org and status = 'pendente'
             and tipo in ('receita', 'despesa')
             and coalesce(data_vencimento, data_competencia) between p_inicio and p_fim
        ) x
       group by dia
    ) d;

  select jsonb_build_object(
           'receber_cents', coalesce(sum(valor_cents) filter (where tipo = 'receita'), 0),
           'pagar_cents', coalesce(sum(valor_cents) filter (where tipo = 'despesa'), 0),
           'quantidade', count(*))
    into v_vencidos
    from public.fin_lancamentos
   where organization_id = p_org and status = 'pendente'
     and tipo in ('receita', 'despesa')
     and coalesce(data_vencimento, data_competencia) < v_hoje;

  return jsonb_build_object(
    'inicio', p_inicio,
    'fim', p_fim,
    'hoje', v_hoje,
    'saldo_inicial_cents', v_saldo,
    'vencidos', v_vencidos,
    'dias', v_dias
  );
end;
$$;

revoke execute on function public.fn_fin_fluxo_caixa(uuid, date, date) from public, anon;
grant execute on function public.fn_fin_fluxo_caixa(uuid, date, date) to authenticated;

-- ---------------------------------------------------------------------------
-- 10. fn_fin_saldos_contas
-- ---------------------------------------------------------------------------
-- Transferência: fn_fin_transferir é a única que grava, e marca a perna com
-- "(entrada)"/"(saída)" no fim da descrição — é o que dá o sentido aqui.
create or replace function public.fn_fin_saldos_contas(p_org uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public'
as $$
declare
  v_saldos jsonb;
begin
  perform public.fn_fin_exigir_acesso(p_org, 'agent');

  select coalesce(jsonb_agg(jsonb_build_object(
           'conta_id', c.id,
           'saldo_cents', c.saldo_inicial_cents + coalesce(m.movimento, 0))), '[]'::jsonb)
    into v_saldos
    from public.fin_contas_bancarias c
    left join (
      select conta_id, sum(case
               when tipo = 'receita' then valor_cents
               when tipo = 'despesa' then -valor_cents
               when tipo = 'transferencia' and descricao like '%(entrada)' then valor_cents
               when tipo = 'transferencia' then -valor_cents
               else 0 end) as movimento
        from public.fin_lancamentos
       where organization_id = p_org and status = 'pago'
       group by conta_id
    ) m on m.conta_id = c.id
   where c.organization_id = p_org;

  return v_saldos;
end;
$$;

revoke execute on function public.fn_fin_saldos_contas(uuid) from public, anon;
grant execute on function public.fn_fin_saldos_contas(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- 11. fn_fin_consolidado_rede — sem estorno, categoria por código
-- ---------------------------------------------------------------------------
create or replace function public.fn_fin_consolidado_rede(
  p_network uuid,
  p_ano integer,
  p_mes integer
)
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public'
as $$
declare
  v_uid uuid := auth.uid();
  v_mes_inicio date;
  v_mes_fim date;
  v_lojas uuid[];
  v_totais jsonb;
  v_por_categoria jsonb;
  v_por_loja jsonb;
begin
  if v_uid is null then
    raise exception 'fin_sem_sessao' using errcode = '42501';
  end if;

  if not public.fn_is_platform_admin() and not exists (
    select 1 from public.fin_rede_acesso
     where network_id = p_network and user_id = v_uid and pode_ver_consolidado = true
  ) then
    raise exception 'fin_sem_acesso_consolidado' using errcode = '42501';
  end if;

  v_mes_inicio := make_date(p_ano, p_mes, 1);
  v_mes_fim := (v_mes_inicio + interval '1 month' - interval '1 day')::date;

  select array_agg(m.organization_id) into v_lojas
    from public.org_network_members m
   where m.network_id = p_network and m.left_at is null;

  if v_lojas is null then
    return jsonb_build_object('lojas', '[]'::jsonb, 'totais', null, 'por_categoria', '[]'::jsonb);
  end if;

  select jsonb_build_object(
    'receita_cents', coalesce(sum(valor_cents) filter (where tipo = 'receita'), 0),
    'despesa_cents', coalesce(sum(valor_cents) filter (where tipo = 'despesa'), 0),
    'saldo_cents', coalesce(sum(case when tipo = 'receita' then valor_cents else -valor_cents end), 0)
  ) into v_totais
    from public.fin_lancamentos
   where organization_id = any(v_lojas)
     and status = 'pago' and tipo in ('receita', 'despesa')
     and data_pagamento between v_mes_inicio and v_mes_fim;

  select coalesce(jsonb_agg(row_to_json(sub)), '[]'::jsonb) into v_por_categoria
    from (
      select c.codigo as categoria_codigo,
             min(c.nome) as categoria_nome,
             c.tipo as categoria_tipo,
             sum(l.valor_cents) as total_cents,
             count(*) as qtd_lancamentos
        from public.fin_lancamentos l
        join public.fin_plano_contas c on c.id = l.categoria_id
       where l.organization_id = any(v_lojas)
         and l.status = 'pago' and l.tipo in ('receita', 'despesa')
         and l.data_pagamento between v_mes_inicio and v_mes_fim
       group by c.codigo, c.tipo
       order by c.codigo
    ) sub;

  select coalesce(jsonb_agg(row_to_json(sub)), '[]'::jsonb) into v_por_loja
    from (
      select o.id as organization_id,
             o.display_name as loja_nome,
             coalesce(sum(l.valor_cents) filter (where l.tipo = 'receita'), 0) as receita_cents,
             coalesce(sum(l.valor_cents) filter (where l.tipo = 'despesa'), 0) as despesa_cents
        from unnest(v_lojas) as lid(org_id)
        join public.organizations o on o.id = lid.org_id
        left join public.fin_lancamentos l
          on l.organization_id = lid.org_id
         and l.status = 'pago' and l.tipo in ('receita', 'despesa')
         and l.data_pagamento between v_mes_inicio and v_mes_fim
       group by o.id, o.display_name
       order by o.display_name
    ) sub;

  return jsonb_build_object('lojas', v_por_loja, 'totais', v_totais, 'por_categoria', v_por_categoria);
end;
$$;

revoke execute on function public.fn_fin_consolidado_rede(uuid, integer, integer) from public, anon;
grant execute on function public.fn_fin_consolidado_rede(uuid, integer, integer) to authenticated;

-- ---------------------------------------------------------------------------
-- Conferência
-- ---------------------------------------------------------------------------
select p.proname,
       pg_get_function_identity_arguments(p.oid) as args,
       has_function_privilege('authenticated', p.oid, 'execute') as authenticated_executa
  from pg_proc p
 where p.pronamespace = 'public'::regnamespace and p.proname like 'fn_fin%'
 order by 1;
