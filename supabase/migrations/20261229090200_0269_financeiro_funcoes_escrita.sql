-- 0269 — Módulo Financeiro, Fase 1: funções de escrita.
--
-- Spec: Claude Doc "Spec Técnica F1" §3.
--
-- Funções (todas SECURITY DEFINER, revoke from public/anon/authenticated):
--   fn_fin_criar_lancamento       cria lançamento manual (idempotent)
--   fn_fin_pagar                  marca pendente → pago
--   fn_fin_estornar               estorna pago (cria lançamento inverso)
--   fn_fin_transferir             transferência entre contas (2 lançamentos)
--   fn_fin_criar_recorrencia      cria recorrência
--   fn_fin_desativar_recorrencia  desativa recorrência
--
-- Aditiva. Nenhum DROP de tabela.

-- ---------------------------------------------------------------------------
-- 1. fn_fin_criar_lancamento
-- ---------------------------------------------------------------------------
-- p_dados: {
--   idempotency_key, conta_id, categoria_id?, tipo: 'receita'|'despesa',
--   descricao, valor_cents, data_competencia, data_vencimento?,
--   forma_pagamento?, beneficiario?, observacoes?
-- }
-- Retorna: { id, status, ja_existia }
create or replace function public.fn_fin_criar_lancamento(p_org uuid, p_dados jsonb)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_papel text;
  v_id uuid;
  v_idem uuid;
  v_conta uuid;
  v_cat uuid;
  v_existente uuid;
begin
  v_papel := public.fn_fin_exigir_acesso(p_org, 'agent');

  v_idem := (p_dados->>'idempotency_key')::uuid;
  if v_idem is null then
    raise exception 'fin_idempotency_obrigatoria' using errcode = '23502';
  end if;

  -- Idempotency: se já existe, retorna o existente
  select id into v_existente
    from public.fin_lancamentos
   where organization_id = p_org and idempotency_key = v_idem;
  if found then
    return jsonb_build_object('id', v_existente, 'status', 'pendente', 'ja_existia', true);
  end if;

  -- Valida conta
  v_conta := (p_dados->>'conta_id')::uuid;
  if not exists (
    select 1 from public.fin_contas_bancarias
     where id = v_conta and organization_id = p_org and ativa = true
  ) then
    raise exception 'fin_conta_invalida' using errcode = 'P0002';
  end if;

  -- Valida categoria (opcional)
  v_cat := (p_dados->>'categoria_id')::uuid;
  if v_cat is not null and not exists (
    select 1 from public.fin_plano_contas
     where id = v_cat and organization_id = p_org and ativa = true
  ) then
    raise exception 'fin_categoria_invalida' using errcode = 'P0002';
  end if;

  insert into public.fin_lancamentos (
    organization_id, conta_id, categoria_id, tipo, descricao,
    valor_cents, currency, data_competencia, data_vencimento,
    forma_pagamento, beneficiario, observacoes,
    origem_tipo, idempotency_key, created_by
  ) values (
    p_org,
    v_conta,
    v_cat,
    p_dados->>'tipo',
    p_dados->>'descricao',
    (p_dados->>'valor_cents')::bigint,
    coalesce(p_dados->>'currency', 'BRL'),
    (p_dados->>'data_competencia')::date,
    (p_dados->>'data_vencimento')::date,
    p_dados->>'forma_pagamento',
    p_dados->>'beneficiario',
    p_dados->>'observacoes',
    'manual',
    v_idem,
    auth.uid()
  )
  returning id into v_id;

  return jsonb_build_object('id', v_id, 'status', 'pendente', 'ja_existia', false);
end;
$$;

revoke execute on function public.fn_fin_criar_lancamento(uuid, jsonb) from public, anon;
grant execute on function public.fn_fin_criar_lancamento(uuid, jsonb) to authenticated;

-- ---------------------------------------------------------------------------
-- 2. fn_fin_pagar
-- ---------------------------------------------------------------------------
-- p_dados: { lancamento_id, data_pagamento, forma_pagamento?, observacoes? }
-- Retorna: { id, status }
create or replace function public.fn_fin_pagar(p_org uuid, p_dados jsonb)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_papel text;
  v_lanc record;
begin
  v_papel := public.fn_fin_exigir_acesso(p_org, 'agent');

  select * into v_lanc
    from public.fin_lancamentos
   where id = (p_dados->>'lancamento_id')::uuid
     and organization_id = p_org
   for update;

  if not found then
    raise exception 'fin_lancamento_nao_encontrado' using errcode = 'P0002';
  end if;
  if v_lanc.status <> 'pendente' then
    raise exception 'fin_lancamento_nao_pendente' using errcode = '55000',
      detail = v_lanc.status;
  end if;

  update public.fin_lancamentos
     set status = 'pago',
         data_pagamento = (p_dados->>'data_pagamento')::date,
         forma_pagamento = coalesce(p_dados->>'forma_pagamento', v_lanc.forma_pagamento),
         observacoes = coalesce(p_dados->>'observacoes', v_lanc.observacoes),
         updated_at = now()
   where id = v_lanc.id;

  return jsonb_build_object('id', v_lanc.id, 'status', 'pago');
end;
$$;

revoke execute on function public.fn_fin_pagar(uuid, jsonb) from public, anon;
grant execute on function public.fn_fin_pagar(uuid, jsonb) to authenticated;

-- ---------------------------------------------------------------------------
-- 3. fn_fin_estornar
-- ---------------------------------------------------------------------------
-- p_dados: { lancamento_id, motivo, idempotency_key }
-- Retorna: { id, estorno_id }
create or replace function public.fn_fin_estornar(p_org uuid, p_dados jsonb)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_papel text;
  v_lanc record;
  v_estorno_id uuid;
  v_idem uuid;
begin
  v_papel := public.fn_fin_exigir_acesso(p_org, 'manager');

  v_idem := (p_dados->>'idempotency_key')::uuid;

  -- Idempotency
  select id into v_estorno_id
    from public.fin_lancamentos
   where organization_id = p_org and idempotency_key = v_idem;
  if found then
    return jsonb_build_object('id', (p_dados->>'lancamento_id')::uuid, 'estorno_id', v_estorno_id);
  end if;

  select * into v_lanc
    from public.fin_lancamentos
   where id = (p_dados->>'lancamento_id')::uuid
     and organization_id = p_org
   for update;

  if not found then
    raise exception 'fin_lancamento_nao_encontrado' using errcode = 'P0002';
  end if;
  if v_lanc.status <> 'pago' then
    raise exception 'fin_lancamento_nao_pago' using errcode = '55000';
  end if;

  -- Marca original como cancelado
  update public.fin_lancamentos
     set status = 'cancelado', updated_at = now()
   where id = v_lanc.id;

  -- Cria lançamento de estorno
  insert into public.fin_lancamentos (
    organization_id, conta_id, categoria_id, tipo, descricao,
    valor_cents, currency, data_competencia, data_pagamento,
    status, estorno_de, origem_tipo, observacoes,
    idempotency_key, created_by
  ) values (
    p_org,
    v_lanc.conta_id,
    v_lanc.categoria_id,
    'estorno',
    'Estorno: ' || v_lanc.descricao,
    v_lanc.valor_cents,
    v_lanc.currency,
    current_date,
    current_date,
    'pago',
    v_lanc.id,
    'manual',
    p_dados->>'motivo',
    v_idem,
    auth.uid()
  )
  returning id into v_estorno_id;

  return jsonb_build_object('id', v_lanc.id, 'estorno_id', v_estorno_id);
end;
$$;

revoke execute on function public.fn_fin_estornar(uuid, jsonb) from public, anon;
grant execute on function public.fn_fin_estornar(uuid, jsonb) to authenticated;

-- ---------------------------------------------------------------------------
-- 4. fn_fin_transferir
-- ---------------------------------------------------------------------------
-- p_dados: { idempotency_key, conta_origem, conta_destino, valor_cents,
--            data_competencia, descricao? }
-- Retorna: { saida_id, entrada_id }
create or replace function public.fn_fin_transferir(p_org uuid, p_dados jsonb)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_papel text;
  v_idem uuid;
  v_origem uuid;
  v_destino uuid;
  v_saida_id uuid;
  v_entrada_id uuid;
  v_desc text;
  v_valor bigint;
  v_data date;
  v_existente uuid;
begin
  v_papel := public.fn_fin_exigir_acesso(p_org, 'manager');

  v_idem := (p_dados->>'idempotency_key')::uuid;
  v_origem := (p_dados->>'conta_origem')::uuid;
  v_destino := (p_dados->>'conta_destino')::uuid;
  v_valor := (p_dados->>'valor_cents')::bigint;
  v_data := (p_dados->>'data_competencia')::date;
  v_desc := coalesce(p_dados->>'descricao', 'Transferência entre contas');

  -- Idempotency (checa pela saída)
  select id into v_existente
    from public.fin_lancamentos
   where organization_id = p_org
     and idempotency_key = public.fn_fin_idem_sufixo(v_idem, 'out');
  if found then
    select id into v_entrada_id
      from public.fin_lancamentos
     where organization_id = p_org
       and idempotency_key = public.fn_fin_idem_sufixo(v_idem, 'in');
    return jsonb_build_object('saida_id', v_existente, 'entrada_id', v_entrada_id);
  end if;

  if v_origem = v_destino then
    raise exception 'fin_mesma_conta' using errcode = '23514';
  end if;

  -- Valida contas
  if not exists (
    select 1 from public.fin_contas_bancarias
     where id = v_origem and organization_id = p_org and ativa = true
  ) then
    raise exception 'fin_conta_origem_invalida' using errcode = 'P0002';
  end if;
  if not exists (
    select 1 from public.fin_contas_bancarias
     where id = v_destino and organization_id = p_org and ativa = true
  ) then
    raise exception 'fin_conta_destino_invalida' using errcode = 'P0002';
  end if;

  -- Saída
  insert into public.fin_lancamentos (
    organization_id, conta_id, tipo, descricao,
    valor_cents, currency, data_competencia, data_pagamento,
    status, origem_tipo, idempotency_key, created_by
  ) values (
    p_org, v_origem, 'transferencia', v_desc || ' (saída)',
    v_valor, 'BRL', v_data, v_data,
    'pago', 'manual',
    public.fn_fin_idem_sufixo(v_idem, 'out'),
    auth.uid()
  )
  returning id into v_saida_id;

  -- Entrada
  insert into public.fin_lancamentos (
    organization_id, conta_id, tipo, descricao,
    valor_cents, currency, data_competencia, data_pagamento,
    status, origem_tipo, idempotency_key, created_by
  ) values (
    p_org, v_destino, 'transferencia', v_desc || ' (entrada)',
    v_valor, 'BRL', v_data, v_data,
    'pago', 'manual',
    public.fn_fin_idem_sufixo(v_idem, 'in'),
    auth.uid()
  )
  returning id into v_entrada_id;

  return jsonb_build_object('saida_id', v_saida_id, 'entrada_id', v_entrada_id);
end;
$$;

revoke execute on function public.fn_fin_transferir(uuid, jsonb) from public, anon;
grant execute on function public.fn_fin_transferir(uuid, jsonb) to authenticated;

-- Função auxiliar: gera uuid determinístico com sufixo para idempotency de transferência
create or replace function public.fn_fin_idem_sufixo(p_base uuid, p_sufixo text)
returns uuid
language sql
immutable
as $$
  select uuid_generate_v5(p_base, p_sufixo);
$$;

-- ---------------------------------------------------------------------------
-- 5. fn_fin_criar_recorrencia
-- ---------------------------------------------------------------------------
-- p_dados: { conta_id, categoria_id?, tipo, descricao, valor_cents,
--            dia_vencimento, inicio, fim?, beneficiario?, observacoes? }
-- Retorna: { id }
create or replace function public.fn_fin_criar_recorrencia(p_org uuid, p_dados jsonb)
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

  -- Valida conta
  if not exists (
    select 1 from public.fin_contas_bancarias
     where id = (p_dados->>'conta_id')::uuid and organization_id = p_org and ativa = true
  ) then
    raise exception 'fin_conta_invalida' using errcode = 'P0002';
  end if;

  insert into public.fin_recorrencias (
    organization_id, conta_id, categoria_id, tipo, descricao,
    valor_cents, currency, dia_vencimento, inicio, fim,
    beneficiario, observacoes, created_by
  ) values (
    p_org,
    (p_dados->>'conta_id')::uuid,
    (p_dados->>'categoria_id')::uuid,
    p_dados->>'tipo',
    p_dados->>'descricao',
    (p_dados->>'valor_cents')::bigint,
    coalesce(p_dados->>'currency', 'BRL'),
    (p_dados->>'dia_vencimento')::integer,
    (p_dados->>'inicio')::date,
    (p_dados->>'fim')::date,
    p_dados->>'beneficiario',
    p_dados->>'observacoes',
    auth.uid()
  )
  returning id into v_id;

  return jsonb_build_object('id', v_id);
end;
$$;

revoke execute on function public.fn_fin_criar_recorrencia(uuid, jsonb) from public, anon;
grant execute on function public.fn_fin_criar_recorrencia(uuid, jsonb) to authenticated;

-- ---------------------------------------------------------------------------
-- 6. fn_fin_desativar_recorrencia
-- ---------------------------------------------------------------------------
create or replace function public.fn_fin_desativar_recorrencia(p_org uuid, p_recorrencia_id uuid)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_papel text;
begin
  v_papel := public.fn_fin_exigir_acesso(p_org, 'manager');

  update public.fin_recorrencias
     set ativa = false, updated_at = now()
   where id = p_recorrencia_id
     and organization_id = p_org
     and ativa = true;

  if not found then
    raise exception 'fin_recorrencia_nao_encontrada' using errcode = 'P0002';
  end if;

  return jsonb_build_object('id', p_recorrencia_id, 'ativa', false);
end;
$$;

revoke execute on function public.fn_fin_desativar_recorrencia(uuid, uuid) from public, anon;
grant execute on function public.fn_fin_desativar_recorrencia(uuid, uuid) to authenticated;
