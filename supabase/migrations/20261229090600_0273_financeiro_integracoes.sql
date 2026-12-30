-- 0273 — Módulo Financeiro, Fase 1: integrações (venda → a-receber, sangria).
--
-- Spec: Claude Doc "Spec Técnica F1" §4, §5.
--
-- 1. fn_fin_criar_lancamentos_da_venda  gera lançamentos a-receber a partir de
--    uma venda confirmada (clinica_venda.confirmada no event_log).
--    Chamada pelo worker de eventos.
--
-- 2. fn_fin_cancelar_lancamentos_da_venda  cancela pendentes quando venda é cancelada.
--
-- 3. fn_caixa_sangria_emite_evento  trigger que emite caixa.sangria no event_log
--    (só se o módulo financeiro estiver ativo na org).
--
-- 4. fn_fin_criar_lancamento_da_sangria  gera lançamento a partir da sangria.
--    Chamada pelo worker de eventos.
--
-- Aditiva. Nenhum DROP de tabela.

-- ---------------------------------------------------------------------------
-- 1. Venda confirmada → lançamentos a-receber
-- ---------------------------------------------------------------------------
-- O worker chama esta função quando processa 'clinica_venda.confirmada'.
-- Idempotent: idempotency_key = uuid_generate_v5(venda_id, pagamento.id || parcela).
create or replace function public.fn_fin_criar_lancamentos_da_venda(
  p_org uuid,
  p_venda_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_venda record;
  v_pag record;
  v_conta_padrao uuid;
  v_cat_receita uuid;
  v_parcela int;
  v_valor_parcela bigint;
  v_vencimento date;
  v_idem uuid;
  v_gerados int := 0;
  v_duplicados int := 0;
begin
  -- Busca venda
  select * into v_venda
    from public.clinica_vendas
   where id = p_venda_id and organization_id = p_org;
  if not found then
    raise exception 'fin_venda_nao_encontrada' using errcode = 'P0002';
  end if;
  if v_venda.status <> 'confirmada' then
    return jsonb_build_object('gerados', 0, 'motivo', 'venda não confirmada');
  end if;

  -- Conta padrão (primeira conta ativa)
  select id into v_conta_padrao
    from public.fin_contas_bancarias
   where organization_id = p_org and ativa = true
   order by created_at limit 1;

  -- Categoria padrão de receita: "6.01 Vendas Clínica" ou primeira receita
  select id into v_cat_receita
    from public.fin_plano_contas
   where organization_id = p_org and ativa = true
     and tipo = 'receita'
   order by
     case when codigo = '6.01' then 0 else 1 end,
     posicao
   limit 1;

  -- Para cada pagamento da venda
  for v_pag in
    select * from public.clinica_venda_pagamentos
     where venda_id = p_venda_id
     order by posicao
  loop
    for v_parcela in 1..v_pag.parcelas loop
      v_valor_parcela := v_pag.valor_cents / v_pag.parcelas;
      -- Última parcela absorve o resto da divisão
      if v_parcela = v_pag.parcelas then
        v_valor_parcela := v_pag.valor_cents - (v_pag.valor_cents / v_pag.parcelas) * (v_pag.parcelas - 1);
      end if;

      -- Vencimento: primeiro_vencimento + (parcela-1) meses
      if v_pag.primeiro_vencimento is not null then
        v_vencimento := v_pag.primeiro_vencimento + ((v_parcela - 1) || ' months')::interval;
      else
        v_vencimento := current_date + ((v_parcela - 1) || ' months')::interval;
      end if;

      -- Idempotency determinística
      v_idem := uuid_generate_v5(p_venda_id, v_pag.id::text || '-' || v_parcela::text);

      begin
        insert into public.fin_lancamentos (
          organization_id, conta_id, categoria_id, tipo, descricao,
          valor_cents, currency, data_competencia, data_vencimento,
          data_pagamento, status, forma_pagamento,
          origem_tipo, origem_id, idempotency_key
        ) values (
          p_org,
          v_conta_padrao,
          v_cat_receita,
          'receita',
          'Venda #' || left(p_venda_id::text, 8) ||
            case when v_pag.parcelas > 1
              then ' (' || v_parcela || '/' || v_pag.parcelas || ')'
              else '' end,
          v_valor_parcela,
          v_venda.currency,
          coalesce(v_pag.primeiro_vencimento, current_date),
          v_vencimento,
          case when v_pag.parcelas = 1 then current_date else null end,
          case when v_pag.parcelas = 1 then 'pago' else 'pendente' end,
          v_pag.forma,
          'venda',
          p_venda_id,
          v_idem
        );
        v_gerados := v_gerados + 1;
      exception when unique_violation then
        v_duplicados := v_duplicados + 1;
      end;
    end loop;
  end loop;

  return jsonb_build_object('gerados', v_gerados, 'duplicados', v_duplicados);
end;
$$;

revoke execute on function public.fn_fin_criar_lancamentos_da_venda(uuid, uuid)
  from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 2. Venda cancelada → cancela pendentes
-- ---------------------------------------------------------------------------
create or replace function public.fn_fin_cancelar_lancamentos_da_venda(
  p_org uuid,
  p_venda_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_cancelados int;
begin
  update public.fin_lancamentos
     set status = 'cancelado', updated_at = now()
   where organization_id = p_org
     and origem_tipo = 'venda'
     and origem_id = p_venda_id
     and status = 'pendente';

  get diagnostics v_cancelados = row_count;

  return jsonb_build_object('cancelados', v_cancelados);
end;
$$;

revoke execute on function public.fn_fin_cancelar_lancamentos_da_venda(uuid, uuid)
  from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 3. Trigger: sangria do caixa → event_log (só se módulo financeiro ativo)
-- ---------------------------------------------------------------------------
-- A tabela de sangrias (0260) já existe. Esta trigger emite o evento para
-- o worker do financeiro consumir.
-- NOTA: se a tabela de sangrias do 0260 tiver nome diferente, ajustar aqui.
-- O Dagley aplica a trigger manualmente na tabela correta.

create or replace function public.fn_caixa_sangria_emite_evento()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $$
begin
  if exists (
    select 1 from public.organization_modules
     where organization_id = new.organization_id
       and module = 'financeiro'
       and status = 'active'
  ) then
    insert into public.event_log (event_type, payload)
    values ('caixa.sangria', jsonb_build_object(
      'sangria_id', new.id,
      'organization_id', new.organization_id,
      'valor_cents', new.valor_cents
    ));
  end if;
  return new;
end;
$$;

-- ---------------------------------------------------------------------------
-- 4. Sangria → lançamento financeiro
-- ---------------------------------------------------------------------------
-- Chamada pelo worker quando processa 'caixa.sangria'.
-- p_dados: { sangria_id, organization_id, valor_cents, tipo_sangria?,
--            destino_conta_id?, responsavel? }
create or replace function public.fn_fin_criar_lancamento_da_sangria(
  p_org uuid,
  p_dados jsonb
)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_sangria_id uuid;
  v_idem uuid;
  v_tipo_sangria text;
  v_destino uuid;
  v_conta_caixa uuid;
  v_cat_retirada uuid;
  v_id uuid;
  v_existente uuid;
begin
  v_sangria_id := (p_dados->>'sangria_id')::uuid;
  v_idem := v_sangria_id; -- idempotency = sangria.id
  v_tipo_sangria := coalesce(p_dados->>'tipo_sangria', 'retirada_socio');

  -- Idempotency
  select id into v_existente
    from public.fin_lancamentos
   where organization_id = p_org and idempotency_key = v_idem;
  if found then
    return jsonb_build_object('id', v_existente, 'ja_existia', true);
  end if;

  -- Conta caixa (primeira conta tipo 'caixa')
  select id into v_conta_caixa
    from public.fin_contas_bancarias
   where organization_id = p_org and tipo = 'caixa' and ativa = true
   order by created_at limit 1;

  if v_tipo_sangria = 'deposito' and (p_dados->>'destino_conta_id') is not null then
    -- Transferência caixa → conta corrente
    v_destino := (p_dados->>'destino_conta_id')::uuid;
    return public.fn_fin_transferir(p_org, jsonb_build_object(
      'idempotency_key', v_idem,
      'conta_origem', v_conta_caixa,
      'conta_destino', v_destino,
      'valor_cents', (p_dados->>'valor_cents')::bigint,
      'data_competencia', current_date,
      'descricao', 'Depósito do caixa na conta'
    ));
  else
    -- Retirada de sócio → despesa
    select id into v_cat_retirada
      from public.fin_plano_contas
     where organization_id = p_org and ativa = true
       and codigo = '5.01'
     limit 1;

    insert into public.fin_lancamentos (
      organization_id, conta_id, categoria_id, tipo, descricao,
      valor_cents, currency, data_competencia, data_pagamento,
      status, origem_tipo, origem_id, idempotency_key
    ) values (
      p_org, v_conta_caixa, v_cat_retirada, 'despesa',
      'Sangria: retirada de sócio',
      (p_dados->>'valor_cents')::bigint, 'BRL', current_date, current_date,
      'pago', 'sangria', v_sangria_id, v_idem
    )
    returning id into v_id;

    return jsonb_build_object('id', v_id, 'ja_existia', false);
  end if;
end;
$$;

revoke execute on function public.fn_fin_criar_lancamento_da_sangria(uuid, jsonb)
  from public, anon, authenticated;
