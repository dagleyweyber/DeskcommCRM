-- 0279 — Financeiro: venda → contas a receber e sangria → lançamento.
--
-- A 0273 escreveu as funções mas nada as chamava, e elas não funcionariam:
-- `uuid_generate_v5` sem o schema `extensions`, forma `link_pagamento` (venda)
-- recusada pelo CHECK do financeiro (`link`), trigger de sangria apontando para
-- uma tabela que não existe (é `clinica_caixa_movimentos`, colunas `destino`
-- gestor|deposito) e o depósito chamando `fn_fin_transferir`, que exige
-- `auth.uid()` — o worker não tem usuário.
--
-- Mesmo desenho do estoque e do lead ganho (ADR-0002/0005): a venda e o caixa
-- PUBLICAM fatos no event_log e o consumidor do financeiro
-- (lib/financeiro/integracoes.handler.ts) chama as funções abaixo. Falha no
-- financeiro nunca trava a confirmação da venda nem o caixa; o dreno retenta.
--
--   clinica_venda.confirmada        → fn_fin_lancar_venda      (já emitido desde a 0229)
--   clinica_venda.cancelada         → fn_fin_cancelar_venda    (trigger novo)
--   clinica_caixa.sangria           → fn_fin_lancar_sangria    (trigger novo)
--   clinica_caixa.sangria_excluida  → fn_fin_desfazer_sangria  (trigger novo)
--
-- Funções só para service_role. Organização vem da linha do event_log (gravada
-- pelo trigger a partir da própria venda/movimento), e cada função relê o
-- documento no banco filtrando por organização — nada vem do payload.
-- Idempotentes pela chave derivada do documento: reentrega não duplica.
--
-- ORDEM: depois da 0278 e da imagem. O consumidor novo responde "retry"
-- enquanto as funções não existem; sem a imagem, as vendas confirmadas no
-- intervalo seriam finalizadas só pelo consumidor do lead ganho e não entrariam
-- no financeiro.
--
-- ⚠️ Tem DROP (funções mortas da 0273 + triggers): rodar no SQL Editor.

-- ---------------------------------------------------------------------------
-- 0. Funções mortas da 0273 (sem chamador, sem trigger ligado)
-- ---------------------------------------------------------------------------
drop function if exists public.fn_fin_criar_lancamentos_da_venda(uuid, uuid);
drop function if exists public.fn_fin_cancelar_lancamentos_da_venda(uuid, uuid);
drop function if exists public.fn_fin_criar_lancamento_da_sangria(uuid, jsonb);
drop function if exists public.fn_caixa_sangria_emite_evento();

-- ---------------------------------------------------------------------------
-- Apoio: módulo ativo, contas padrão
-- ---------------------------------------------------------------------------
create or replace function public.fn_fin_modulo_ativo(p_org uuid)
returns boolean
language sql
stable
security definer
set search_path to 'public'
as $$
  select exists (
    select 1 from public.organization_modules
     where organization_id = p_org and module = 'financeiro' and status = 'active'
  );
$$;

-- Conta do caixa físico (tipo 'caixa'); sem ela, a primeira ativa.
create or replace function public.fn_fin_conta_caixa(p_org uuid)
returns uuid
language sql
stable
security definer
set search_path to 'public'
as $$
  select id from public.fin_contas_bancarias
   where organization_id = p_org and ativa = true
   order by (tipo = 'caixa') desc, created_at
   limit 1;
$$;

-- Conta de banco (corrente/poupança/carteira digital). Pode não existir.
create or replace function public.fn_fin_conta_banco(p_org uuid)
returns uuid
language sql
stable
security definer
set search_path to 'public'
as $$
  select id from public.fin_contas_bancarias
   where organization_id = p_org and ativa = true
     and tipo in ('corrente', 'poupanca', 'carteira_digital')
   order by created_at
   limit 1;
$$;

revoke execute on function public.fn_fin_modulo_ativo(uuid) from public, anon, authenticated;
revoke execute on function public.fn_fin_conta_caixa(uuid) from public, anon, authenticated;
revoke execute on function public.fn_fin_conta_banco(uuid) from public, anon, authenticated;
grant execute on function public.fn_fin_modulo_ativo(uuid) to service_role;
grant execute on function public.fn_fin_conta_caixa(uuid) to service_role;
grant execute on function public.fn_fin_conta_banco(uuid) to service_role;

-- ---------------------------------------------------------------------------
-- 1. Venda confirmada → uma linha por parcela de cada pagamento
-- ---------------------------------------------------------------------------
-- Regras:
--  * competência = dia da confirmação (horário de Brasília);
--  * crédito e link (CONFIRMADO): a adquirente compensa todas as parcelas no
--    dia seguinte → UMA linha com o valor cheio, paga em D+1;
--  * dinheiro, pix, transferência e débito à vista entram PAGOS no dia (INFERIDO);
--  * boleto, outro e pix/dinheiro/transferência parcelados entram PENDENTES,
--    uma linha por parcela: 1º vencimento = o informado na venda ou o dia da
--    venda; parcelas seguintes, +1 mês cada (INFERIDO);
--  * categoria pela forma (6.02 Dinheiro, 6.03 Pix/Transferência, 6.04 Crédito,
--    6.05 Débito, 6.06 Links, 6.07 Outras), senão 6.01, senão sem categoria;
--  * dinheiro cai na conta Caixa; o resto na conta de banco (sem banco, Caixa).
create or replace function public.fn_fin_lancar_venda(p_org uuid, p_venda_id uuid)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_venda record;
  v_pag record;
  v_nome text;
  v_data date;
  v_caixa uuid;
  v_banco uuid;
  v_conta uuid;
  v_cat uuid;
  v_forma text;
  v_rotulo text;
  v_imediato boolean;
  v_base date;
  v_valor bigint;
  v_n int;
  v_gerados int := 0;
  v_duplicados int := 0;
begin
  if not public.fn_fin_modulo_ativo(p_org) then
    return jsonb_build_object('pulado', 'modulo_inativo');
  end if;

  select * into v_venda
    from public.clinica_vendas
   where id = p_venda_id and organization_id = p_org;
  if not found then
    return jsonb_build_object('pulado', 'venda_nao_encontrada');
  end if;
  -- Cancelada antes de o dreno chegar aqui: não lança.
  if v_venda.status <> 'confirmada' then
    return jsonb_build_object('pulado', 'venda_' || v_venda.status);
  end if;

  v_caixa := public.fn_fin_conta_caixa(p_org);
  v_banco := public.fn_fin_conta_banco(p_org);
  if v_caixa is null and v_banco is null then
    return jsonb_build_object('pulado', 'sem_conta');
  end if;

  v_data := (coalesce(v_venda.confirmada_em, now()) at time zone 'America/Sao_Paulo')::date;

  select nullif(btrim(coalesce(c.display_name, c.name)), '') into v_nome
    from public.contacts c
   where c.id = v_venda.contact_id;

  for v_pag in
    select * from public.clinica_venda_pagamentos
     where venda_id = p_venda_id and organization_id = p_org
     order by posicao, created_at
  loop
    v_forma := case v_pag.forma when 'link_pagamento' then 'link' else v_pag.forma end;
    v_rotulo := case v_pag.forma
      when 'dinheiro' then 'dinheiro'
      when 'pix' then 'pix'
      when 'transferencia' then 'transferência'
      when 'cartao_credito' then 'crédito'
      when 'cartao_debito' then 'débito'
      when 'link_pagamento' then 'link'
      when 'boleto' then 'boleto'
      else 'outro' end;

    select id into v_cat
      from public.fin_plano_contas
     where organization_id = p_org and ativa = true and tipo = 'receita'
       and codigo in (
         case v_pag.forma
           when 'dinheiro' then '6.02'
           when 'pix' then '6.03'
           when 'transferencia' then '6.03'
           when 'cartao_credito' then '6.04'
           when 'cartao_debito' then '6.05'
           when 'link_pagamento' then '6.06'
           else '6.07' end,
         '6.01')
     order by (codigo = '6.01')
     limit 1;

    v_conta := case when v_pag.forma = 'dinheiro'
                    then coalesce(v_caixa, v_banco)
                    else coalesce(v_banco, v_caixa) end;

    -- Crédito e link: a adquirente deposita o valor inteiro (todas as parcelas)
    -- no dia seguinte → uma linha só, paga em D+1 (confirmado pelo Dagley).
    if v_pag.forma in ('cartao_credito', 'link_pagamento') then
      insert into public.fin_lancamentos (
        organization_id, conta_id, categoria_id, tipo, descricao,
        valor_cents, currency, data_competencia, data_vencimento,
        data_pagamento, status, forma_pagamento, beneficiario,
        origem_tipo, origem_id, idempotency_key, created_by
      ) values (
        p_org, v_conta, v_cat, 'receita',
        left('Venda — ' || coalesce(v_nome, '#' || left(p_venda_id::text, 8)) || ' · ' || v_rotulo
             || case when v_pag.parcelas > 1 then ' ' || v_pag.parcelas || 'x' else '' end, 500),
        v_pag.valor_cents, v_venda.currency, v_data,
        v_data + 1, v_data + 1, 'pago',
        v_forma, left(v_nome, 200),
        'venda', p_venda_id,
        public.fn_fin_idem_sufixo(p_venda_id, 'venda:' || v_pag.id || ':1'),
        v_venda.vendedor_user_id
      )
      on conflict (organization_id, idempotency_key) do nothing;

      if found then v_gerados := v_gerados + 1; else v_duplicados := v_duplicados + 1; end if;
      continue;
    end if;

    v_imediato := v_pag.parcelas = 1
              and v_pag.forma in ('dinheiro', 'pix', 'transferencia', 'cartao_debito');
    v_base := coalesce(v_pag.primeiro_vencimento, v_data);

    v_n := v_pag.parcelas;
    for k in 1..v_n loop
      -- Última parcela absorve o resto da divisão.
      v_valor := case when k < v_n then v_pag.valor_cents / v_n
                      else v_pag.valor_cents - (v_pag.valor_cents / v_n) * (v_n - 1) end;
      continue when v_valor <= 0;

      insert into public.fin_lancamentos (
        organization_id, conta_id, categoria_id, tipo, descricao,
        valor_cents, currency, data_competencia, data_vencimento,
        data_pagamento, status, forma_pagamento, beneficiario,
        origem_tipo, origem_id, idempotency_key, created_by
      ) values (
        p_org, v_conta, v_cat, 'receita',
        left('Venda — ' || coalesce(v_nome, '#' || left(p_venda_id::text, 8)) || ' · ' || v_rotulo
             || case when v_n > 1 then ' ' || k || '/' || v_n else '' end, 500),
        v_valor, v_venda.currency, v_data,
        (v_base + make_interval(months => k - 1))::date,
        case when v_imediato then v_data end,
        case when v_imediato then 'pago' else 'pendente' end,
        v_forma, left(v_nome, 200),
        'venda', p_venda_id,
        public.fn_fin_idem_sufixo(p_venda_id, 'venda:' || v_pag.id || ':' || k),
        v_venda.vendedor_user_id
      )
      on conflict (organization_id, idempotency_key) do nothing;

      if found then v_gerados := v_gerados + 1; else v_duplicados := v_duplicados + 1; end if;
    end loop;
  end loop;

  return jsonb_build_object('gerados', v_gerados, 'duplicados', v_duplicados);
end;
$$;

-- ---------------------------------------------------------------------------
-- 2. Venda cancelada → pendentes cancelados, recebidos estornados
-- ---------------------------------------------------------------------------
create or replace function public.fn_fin_cancelar_venda(p_org uuid, p_venda_id uuid)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_lanc record;
  v_hoje date := (now() at time zone 'America/Sao_Paulo')::date;
  v_cancelados int := 0;
  v_estornados int := 0;
begin
  if not public.fn_fin_modulo_ativo(p_org) then
    return jsonb_build_object('pulado', 'modulo_inativo');
  end if;

  update public.fin_lancamentos
     set status = 'cancelado', updated_at = now()
   where organization_id = p_org and origem_tipo = 'venda' and origem_id = p_venda_id
     and status = 'pendente';
  get diagnostics v_cancelados = row_count;

  -- O que já entrou vira estorno (mesmo formato do fn_fin_estornar): o original
  -- fica cancelado e a linha de estorno guarda o registro.
  for v_lanc in
    select * from public.fin_lancamentos
     where organization_id = p_org and origem_tipo = 'venda' and origem_id = p_venda_id
       and status = 'pago' and tipo = 'receita'
     for update
  loop
    update public.fin_lancamentos set status = 'cancelado', updated_at = now() where id = v_lanc.id;
    insert into public.fin_lancamentos (
      organization_id, conta_id, categoria_id, tipo, descricao,
      valor_cents, currency, data_competencia, data_pagamento,
      status, estorno_de, origem_tipo, origem_id, observacoes, idempotency_key
    ) values (
      p_org, v_lanc.conta_id, v_lanc.categoria_id, 'estorno',
      left('Estorno: ' || v_lanc.descricao, 500),
      v_lanc.valor_cents, v_lanc.currency, v_hoje, v_hoje,
      'pago', v_lanc.id, 'venda', p_venda_id, 'Venda cancelada',
      public.fn_fin_idem_sufixo(v_lanc.id, 'estorno')
    )
    on conflict (organization_id, idempotency_key) do nothing;
    v_estornados := v_estornados + 1;
  end loop;

  return jsonb_build_object('cancelados', v_cancelados, 'estornados', v_estornados);
end;
$$;

-- ---------------------------------------------------------------------------
-- 3. Sangria → retirada (destino gestor) ou depósito no banco (destino deposito)
-- ---------------------------------------------------------------------------
-- Gestor: despesa paga na conta Caixa, categoria 5.01 Retirada de Sócios.
-- Depósito: transferência Caixa → banco (duas pernas, como fn_fin_transferir).
-- Sem conta de banco cadastrada, o depósito é pulado ('sem_conta_banco'):
-- cadastre a conta e reprocesse (a chamada é idempotente).
create or replace function public.fn_fin_lancar_sangria(p_org uuid, p_movimento_id uuid)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_mov record;
  v_caixa uuid;
  v_banco uuid;
  v_cat uuid;
  v_desc text;
  v_ok int := 0;
begin
  if not public.fn_fin_modulo_ativo(p_org) then
    return jsonb_build_object('pulado', 'modulo_inativo');
  end if;

  select m.*, c.data as data_caixa into v_mov
    from public.clinica_caixa_movimentos m
    join public.clinica_caixas c on c.id = m.caixa_id and c.organization_id = m.organization_id
   where m.id = p_movimento_id and m.organization_id = p_org and m.tipo = 'sangria';
  if not found then
    return jsonb_build_object('pulado', 'sangria_nao_encontrada');
  end if;
  if v_mov.excluido_em is not null then
    return jsonb_build_object('pulado', 'sangria_excluida');
  end if;

  v_caixa := public.fn_fin_conta_caixa(p_org);
  if v_caixa is null then
    return jsonb_build_object('pulado', 'sem_conta');
  end if;

  if v_mov.destino = 'deposito' then
    v_banco := public.fn_fin_conta_banco(p_org);
    if v_banco is null or v_banco = v_caixa then
      return jsonb_build_object('pulado', 'sem_conta_banco');
    end if;
    v_desc := left('Sangria: depósito no banco — ' || coalesce(v_mov.responsavel, '?'), 480);

    insert into public.fin_lancamentos (
      organization_id, conta_id, tipo, descricao, valor_cents, currency,
      data_competencia, data_pagamento, status, beneficiario,
      origem_tipo, origem_id, observacoes, idempotency_key, created_by
    ) values
      (p_org, v_caixa, 'transferencia', v_desc || ' (saída)', v_mov.valor_cents, 'BRL',
       v_mov.data_caixa, v_mov.data_caixa, 'pago', left(v_mov.responsavel, 200),
       'sangria', v_mov.id, v_mov.descricao,
       public.fn_fin_idem_sufixo(v_mov.id, 'out'), v_mov.criado_por),
      (p_org, v_banco, 'transferencia', v_desc || ' (entrada)', v_mov.valor_cents, 'BRL',
       v_mov.data_caixa, v_mov.data_caixa, 'pago', left(v_mov.responsavel, 200),
       'sangria', v_mov.id, v_mov.descricao,
       public.fn_fin_idem_sufixo(v_mov.id, 'in'), v_mov.criado_por)
    on conflict (organization_id, idempotency_key) do nothing;
    get diagnostics v_ok = row_count;
    return jsonb_build_object('tipo', 'deposito', 'gerados', v_ok);
  end if;

  select id into v_cat
    from public.fin_plano_contas
   where organization_id = p_org and ativa = true and tipo = 'despesa' and codigo = '5.01'
   limit 1;

  insert into public.fin_lancamentos (
    organization_id, conta_id, categoria_id, tipo, descricao, valor_cents, currency,
    data_competencia, data_pagamento, status, forma_pagamento, beneficiario,
    origem_tipo, origem_id, observacoes, idempotency_key, created_by
  ) values (
    p_org, v_caixa, v_cat, 'despesa',
    left('Sangria: retirada — ' || coalesce(v_mov.responsavel, '?'), 500),
    v_mov.valor_cents, 'BRL', v_mov.data_caixa, v_mov.data_caixa, 'pago', 'dinheiro',
    left(v_mov.responsavel, 200), 'sangria', v_mov.id, v_mov.descricao,
    public.fn_fin_idem_sufixo(v_mov.id, 'retirada'), v_mov.criado_por
  )
  on conflict (organization_id, idempotency_key) do nothing;
  get diagnostics v_ok = row_count;
  return jsonb_build_object('tipo', 'retirada', 'gerados', v_ok);
end;
$$;

-- ---------------------------------------------------------------------------
-- 4. Sangria excluída no caixa → desfaz no financeiro
-- ---------------------------------------------------------------------------
create or replace function public.fn_fin_desfazer_sangria(p_org uuid, p_movimento_id uuid)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_lanc record;
  v_hoje date := (now() at time zone 'America/Sao_Paulo')::date;
  v_transf int := 0;
  v_estornados int := 0;
begin
  if not public.fn_fin_modulo_ativo(p_org) then
    return jsonb_build_object('pulado', 'modulo_inativo');
  end if;

  -- Transferência não entra na DRE: cancelar as duas pernas basta para o saldo.
  update public.fin_lancamentos
     set status = 'cancelado', updated_at = now()
   where organization_id = p_org and origem_tipo = 'sangria' and origem_id = p_movimento_id
     and tipo = 'transferencia' and status = 'pago';
  get diagnostics v_transf = row_count;

  for v_lanc in
    select * from public.fin_lancamentos
     where organization_id = p_org and origem_tipo = 'sangria' and origem_id = p_movimento_id
       and tipo = 'despesa' and status = 'pago'
     for update
  loop
    update public.fin_lancamentos set status = 'cancelado', updated_at = now() where id = v_lanc.id;
    insert into public.fin_lancamentos (
      organization_id, conta_id, categoria_id, tipo, descricao,
      valor_cents, currency, data_competencia, data_pagamento,
      status, estorno_de, origem_tipo, origem_id, observacoes, idempotency_key
    ) values (
      p_org, v_lanc.conta_id, v_lanc.categoria_id, 'estorno',
      left('Estorno: ' || v_lanc.descricao, 500),
      v_lanc.valor_cents, v_lanc.currency, v_hoje, v_hoje,
      'pago', v_lanc.id, 'sangria', p_movimento_id, 'Sangria excluída no caixa',
      public.fn_fin_idem_sufixo(v_lanc.id, 'estorno')
    )
    on conflict (organization_id, idempotency_key) do nothing;
    v_estornados := v_estornados + 1;
  end loop;

  return jsonb_build_object('transferencias_canceladas', v_transf, 'estornados', v_estornados);
end;
$$;

revoke execute on function public.fn_fin_lancar_venda(uuid, uuid) from public, anon, authenticated;
revoke execute on function public.fn_fin_cancelar_venda(uuid, uuid) from public, anon, authenticated;
revoke execute on function public.fn_fin_lancar_sangria(uuid, uuid) from public, anon, authenticated;
revoke execute on function public.fn_fin_desfazer_sangria(uuid, uuid) from public, anon, authenticated;
grant execute on function public.fn_fin_lancar_venda(uuid, uuid) to service_role;
grant execute on function public.fn_fin_cancelar_venda(uuid, uuid) to service_role;
grant execute on function public.fn_fin_lancar_sangria(uuid, uuid) to service_role;
grant execute on function public.fn_fin_desfazer_sangria(uuid, uuid) to service_role;

-- ---------------------------------------------------------------------------
-- 5. Triggers: os fatos que faltavam (só INSERT no event_log, nada de HTTP)
-- ---------------------------------------------------------------------------
create or replace function public.fn_clinica_venda_emite_cancelada()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $$
begin
  if new.status = 'cancelada' and old.status is distinct from 'cancelada' then
    insert into public.event_log (organization_id, event_type, entity_kind, entity_id, payload)
    values (new.organization_id, 'clinica_venda.cancelada', 'clinica_venda', new.id,
            jsonb_build_object('venda_id', new.id, 'status_anterior', old.status));
  end if;
  return new;
end;
$$;

drop trigger if exists trg_clinica_venda_emite_cancelada on public.clinica_vendas;
create trigger trg_clinica_venda_emite_cancelada
  after update of status on public.clinica_vendas
  for each row execute function public.fn_clinica_venda_emite_cancelada();

create or replace function public.fn_clinica_caixa_movimento_emite()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $$
begin
  if new.tipo <> 'sangria' then
    return new;
  end if;
  if tg_op = 'INSERT' and new.excluido_em is null then
    insert into public.event_log (organization_id, event_type, entity_kind, entity_id, payload)
    values (new.organization_id, 'clinica_caixa.sangria', 'clinica_caixa_movimento', new.id,
            jsonb_build_object('movimento_id', new.id, 'caixa_id', new.caixa_id,
                               'valor_cents', new.valor_cents, 'destino', new.destino));
  elsif tg_op = 'UPDATE' and old.excluido_em is null and new.excluido_em is not null then
    insert into public.event_log (organization_id, event_type, entity_kind, entity_id, payload)
    values (new.organization_id, 'clinica_caixa.sangria_excluida', 'clinica_caixa_movimento', new.id,
            jsonb_build_object('movimento_id', new.id, 'caixa_id', new.caixa_id));
  end if;
  return new;
end;
$$;

drop trigger if exists trg_clinica_caixa_movimento_emite on public.clinica_caixa_movimentos;
create trigger trg_clinica_caixa_movimento_emite
  after insert or update of excluido_em on public.clinica_caixa_movimentos
  for each row execute function public.fn_clinica_caixa_movimento_emite();

revoke execute on function public.fn_clinica_venda_emite_cancelada() from public, anon, authenticated;
revoke execute on function public.fn_clinica_caixa_movimento_emite() from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Conferência
-- ---------------------------------------------------------------------------
select p.proname,
       has_function_privilege('authenticated', p.oid, 'execute') as authenticated,
       has_function_privilege('service_role', p.oid, 'execute') as service_role
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
 where n.nspname = 'public'
   and p.proname in ('fn_fin_lancar_venda', 'fn_fin_cancelar_venda', 'fn_fin_lancar_sangria',
                     'fn_fin_desfazer_sangria', 'fn_fin_criar_lancamentos_da_venda')
 order by 1;
