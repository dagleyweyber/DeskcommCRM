-- 0280 — Financeiro: transferência entre contas pela tela + desfazer
--
-- fn_fin_transferir (0269) nunca foi usada pela tela (0 transferências em
-- produção em 2026-12-30). Antes de ligar a tela:
--   * data em branco quebrava no NOT NULL de data_competencia → hoje (Brasília);
--   * valor zero/negativo e descrição curta caíam em CHECK sem mensagem clara;
--   * as duas pernas não tinham como ser achadas juntas depois → agora levam
--     origem_tipo 'manual' + origem_id = chave da transferência (a mesma nas duas).
-- Nova fn_fin_desfazer_transferencia: cancela as DUAS pernas de uma vez
-- (manager+). Só transferência manual: as de sangria são desfeitas pelo caixa.
--
-- Aditiva (create or replace, mesma assinatura). Pode rodar ANTES da imagem:
-- a tela atual não chama nenhuma das duas.

create or replace function public.fn_fin_transferir(p_org uuid, p_dados jsonb)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_idem uuid;
  v_origem uuid;
  v_destino uuid;
  v_saida_id uuid;
  v_entrada_id uuid;
  v_desc text;
  v_valor bigint;
  v_data date;
  v_obs text;
begin
  perform public.fn_fin_exigir_acesso(p_org, 'manager');

  v_idem := (p_dados->>'idempotency_key')::uuid;
  if v_idem is null then
    raise exception 'fin_chave_obrigatoria' using errcode = '22023';
  end if;

  -- Idempotência: reenvio devolve as pernas já gravadas.
  select id into v_saida_id
    from public.fin_lancamentos
   where organization_id = p_org
     and idempotency_key = public.fn_fin_idem_sufixo(v_idem, 'out');
  if found then
    select id into v_entrada_id
      from public.fin_lancamentos
     where organization_id = p_org
       and idempotency_key = public.fn_fin_idem_sufixo(v_idem, 'in');
    return jsonb_build_object('saida_id', v_saida_id, 'entrada_id', v_entrada_id, 'duplicado', true);
  end if;

  v_origem := (p_dados->>'conta_origem')::uuid;
  v_destino := (p_dados->>'conta_destino')::uuid;
  v_valor := (p_dados->>'valor_cents')::bigint;
  v_data := coalesce((p_dados->>'data_competencia')::date,
                     (now() at time zone 'America/Sao_Paulo')::date);
  v_desc := coalesce(nullif(btrim(p_dados->>'descricao'), ''), 'Transferência entre contas');
  v_obs := nullif(btrim(p_dados->>'observacoes'), '');

  if v_valor is null or v_valor <= 0 then
    raise exception 'fin_valor_invalido' using errcode = '22023';
  end if;
  if char_length(v_desc) < 3 then
    raise exception 'fin_descricao_curta' using errcode = '22023';
  end if;
  if v_origem is null or v_destino is null or v_origem = v_destino then
    raise exception 'fin_mesma_conta' using errcode = '23514';
  end if;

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

  -- O sufixo "(saída)"/"(entrada)" é o que fn_fin_saldos_contas e o fluxo usam
  -- para dar o sentido da perna: não mudar.
  insert into public.fin_lancamentos (
    organization_id, conta_id, tipo, descricao,
    valor_cents, currency, data_competencia, data_pagamento,
    status, origem_tipo, origem_id, observacoes, idempotency_key, created_by
  ) values (
    p_org, v_origem, 'transferencia', left(v_desc, 480) || ' (saída)',
    v_valor, 'BRL', v_data, v_data,
    'pago', 'manual', v_idem, v_obs,
    public.fn_fin_idem_sufixo(v_idem, 'out'),
    auth.uid()
  )
  returning id into v_saida_id;

  insert into public.fin_lancamentos (
    organization_id, conta_id, tipo, descricao,
    valor_cents, currency, data_competencia, data_pagamento,
    status, origem_tipo, origem_id, observacoes, idempotency_key, created_by
  ) values (
    p_org, v_destino, 'transferencia', left(v_desc, 480) || ' (entrada)',
    v_valor, 'BRL', v_data, v_data,
    'pago', 'manual', v_idem, v_obs,
    public.fn_fin_idem_sufixo(v_idem, 'in'),
    auth.uid()
  )
  returning id into v_entrada_id;

  return jsonb_build_object('saida_id', v_saida_id, 'entrada_id', v_entrada_id, 'duplicado', false);
end;
$$;

revoke execute on function public.fn_fin_transferir(uuid, jsonb) from public, anon;
grant execute on function public.fn_fin_transferir(uuid, jsonb) to authenticated;

-- ---------------------------------------------------------------------------
-- Desfazer: recebe o id de qualquer uma das pernas e cancela as duas.
-- p_dados: { lancamento_id, motivo }
-- Clique duplo: a segunda chamada acha tudo cancelado e devolve desfeitas = 0.
-- ---------------------------------------------------------------------------
create or replace function public.fn_fin_desfazer_transferencia(p_org uuid, p_dados jsonb)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_lanc record;
  v_motivo text;
  v_n int;
begin
  perform public.fn_fin_exigir_acesso(p_org, 'manager');

  v_motivo := nullif(btrim(p_dados->>'motivo'), '');
  if v_motivo is null or char_length(v_motivo) < 5 then
    raise exception 'fin_motivo_curto' using errcode = '22023';
  end if;

  select * into v_lanc
    from public.fin_lancamentos
   where id = (p_dados->>'lancamento_id')::uuid and organization_id = p_org;
  if not found then
    raise exception 'fin_lancamento_nao_encontrado' using errcode = 'P0002';
  end if;
  if v_lanc.tipo <> 'transferencia' or v_lanc.origem_tipo is distinct from 'manual'
     or v_lanc.origem_id is null then
    raise exception 'fin_transferencia_nao_desfazivel' using errcode = '55000';
  end if;

  -- Trava as duas pernas na mesma ordem (por id) para não haver deadlock.
  perform 1 from public.fin_lancamentos
   where organization_id = p_org and tipo = 'transferencia'
     and origem_tipo = 'manual' and origem_id = v_lanc.origem_id
   order by id
   for update;

  update public.fin_lancamentos
     set status = 'cancelado',
         observacoes = left(concat_ws(E'\n', observacoes, 'Desfeita: ' || v_motivo), 2000),
         updated_at = now()
   where organization_id = p_org and tipo = 'transferencia'
     and origem_tipo = 'manual' and origem_id = v_lanc.origem_id
     and status = 'pago';
  get diagnostics v_n = row_count;

  return jsonb_build_object('desfeitas', v_n);
end;
$$;

revoke execute on function public.fn_fin_desfazer_transferencia(uuid, jsonb) from public, anon;
grant execute on function public.fn_fin_desfazer_transferencia(uuid, jsonb) to authenticated;

-- Conferência
select p.proname,
       has_function_privilege('authenticated', p.oid, 'execute') as authenticated_executa,
       has_function_privilege('anon', p.oid, 'execute') as anon_executa
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
 where n.nspname = 'public'
   and p.proname in ('fn_fin_transferir', 'fn_fin_desfazer_transferencia');
