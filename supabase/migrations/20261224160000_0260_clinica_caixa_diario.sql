-- 0260 — Caixa diário da clínica (módulo Financeiro, fase 1).
--
-- O que nasce:
--   1. Formas de pagamento novas na venda: `transferencia` e `link_pagamento`
--      (o relatório diário das unidades já separa as duas). Link aceita parcelas.
--   2. `clinica_caixas`: um caixa por (unidade, dia). Abre com o dinheiro que
--      ficou na loja no fechamento anterior (automático) e fecha com a contagem
--      da gaveta. No fechamento o resumo do dia é CONGELADO em `resumo` — a
--      mensagem ao gestor e o histórico leem a foto, não uma conta que muda.
--   3. `clinica_caixa_movimentos`: entrada avulsa, saída (despesa) e sangria.
--      Sangria é do GESTOR e o dinheiro SAI da loja (fica com ele ou vai para a
--      conta da empresa) — decisão de 2026-12-24; registra quem e o destino.
--      Excluir é lógico (`excluido_em`), só com o caixa aberto.
--   4. `fn_clinica_caixa_resumo(org, data)`: as contas do dia (recebido por
--      forma, serviços x produtos, movimentos, gaveta esperada, acumulado do
--      mês). `fn_clinica_caixa_dia(org, data)`: tudo que a tela precisa numa
--      ida ao banco. As duas são SECURITY INVOKER + STABLE: a RLS limita.
--   5. Escrita só por funções definer com `fn_clinica_exigir_acesso`:
--      abrir/movimentar/excluir movimento/fechar = atendente+; reabrir = gerente+.
--
-- Regras (decisão, não detalhe):
--   - Valores AUTOMÁTICOS: pagamentos das vendas vendidas (confirmada ou
--     aguardando contrato — mesma regra do painel 0259) criadas no dia, no fuso
--     da unidade. Crédito à vista x parcelado sai de `parcelas`.
--   - Gaveta esperada = abertura + dinheiro das vendas + entradas − saídas − sangrias.
--   - Só se abre o caixa de HOJE, e só se nenhum caixa anterior ficou aberto.
--   - Reabrir só o último caixa (o seguinte abriu com o valor contado dele).
--   - Diferença entre contado e esperado exige justificativa (≥ 5 caracteres).

-- ---------------------------------------------------------------------------
-- 1. Formas de pagamento
-- ---------------------------------------------------------------------------
alter table public.clinica_venda_pagamentos
  drop constraint if exists clinica_venda_pagamentos_forma_check;
alter table public.clinica_venda_pagamentos
  add constraint clinica_venda_pagamentos_forma_check
  check (forma in ('pix', 'cartao_credito', 'cartao_debito', 'dinheiro', 'transferencia', 'link_pagamento', 'boleto', 'outro'));

alter table public.clinica_venda_pagamentos
  drop constraint if exists clinica_venda_pagamentos_parcelado;
alter table public.clinica_venda_pagamentos
  add constraint clinica_venda_pagamentos_parcelado
  check (parcelas = 1 or forma in ('cartao_credito', 'link_pagamento', 'boleto', 'outro'));

-- ---------------------------------------------------------------------------
-- 2. Tabelas
-- ---------------------------------------------------------------------------
create table if not exists public.clinica_caixas (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  data date not null,
  status text not null default 'aberto' check (status in ('aberto', 'fechado')),
  abertura_cents bigint not null check (abertura_cents >= 0),
  abertura_origem text not null check (abertura_origem in ('fechamento_anterior', 'informada')),
  aberto_por uuid references auth.users(id) on delete set null,
  aberto_em timestamptz not null default now(),
  fechado_por uuid references auth.users(id) on delete set null,
  fechado_em timestamptz,
  contado_cents bigint check (contado_cents is null or contado_cents >= 0),
  esperado_cents bigint,
  diferenca_cents bigint,
  justificativa text check (justificativa is null or char_length(justificativa) <= 500),
  resumo jsonb,
  reaberturas integer not null default 0,
  reaberto_por uuid references auth.users(id) on delete set null,
  reaberto_em timestamptz,
  reabertura_motivo text check (reabertura_motivo is null or char_length(reabertura_motivo) <= 500),
  constraint uq_clinica_caixas_dia unique (organization_id, data),
  constraint clinica_caixas_fechado_completo check (
    status <> 'fechado'
    or (fechado_em is not null and contado_cents is not null and esperado_cents is not null
        and diferenca_cents is not null and resumo is not null)
  )
);

comment on table public.clinica_caixas is
  'Caixa diário da unidade (abre/fecha por dia). Escrita só pelas fn_clinica_caixa_*. Migration 0260.';

create index if not exists idx_clinica_caixas_abertos
  on public.clinica_caixas (organization_id, data) where status = 'aberto';

create table if not exists public.clinica_caixa_movimentos (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  caixa_id uuid not null references public.clinica_caixas(id) on delete cascade,
  tipo text not null check (tipo in ('entrada', 'saida', 'sangria')),
  valor_cents bigint not null check (valor_cents > 0 and valor_cents <= 100000000),
  descricao text check (descricao is null or char_length(descricao) <= 200),
  responsavel text check (responsavel is null or char_length(responsavel) <= 120),
  destino text check (destino is null or destino in ('gestor', 'deposito')),
  criado_por uuid references auth.users(id) on delete set null,
  criado_em timestamptz not null default now(),
  excluido_por uuid references auth.users(id) on delete set null,
  excluido_em timestamptz,
  constraint clinica_caixa_mov_sangria_completa check (
    tipo <> 'sangria' or (destino is not null and char_length(btrim(coalesce(responsavel, ''))) >= 2)
  ),
  constraint clinica_caixa_mov_saida_descrita check (
    tipo <> 'saida' or char_length(btrim(coalesce(descricao, ''))) >= 2
  )
);

comment on table public.clinica_caixa_movimentos is
  'Entradas avulsas, saídas e sangrias do caixa do dia. Exclusão lógica. Migration 0260.';

create index if not exists idx_clinica_caixa_mov_caixa
  on public.clinica_caixa_movimentos (caixa_id, criado_em);

alter table public.clinica_caixas enable row level security;
alter table public.clinica_caixa_movimentos enable row level security;

drop policy if exists clinica_caixas_select on public.clinica_caixas;
create policy clinica_caixas_select on public.clinica_caixas for select
  using (organization_id in (select public.fn_orgs_com_modulo('clinica_pacotes')));

drop policy if exists clinica_caixa_movimentos_select on public.clinica_caixa_movimentos;
create policy clinica_caixa_movimentos_select on public.clinica_caixa_movimentos for select
  using (organization_id in (select public.fn_orgs_com_modulo('clinica_pacotes')));

revoke all on public.clinica_caixas from anon;
revoke all on public.clinica_caixa_movimentos from anon;
revoke insert, update, delete on public.clinica_caixas from authenticated;
revoke insert, update, delete on public.clinica_caixa_movimentos from authenticated;

-- ---------------------------------------------------------------------------
-- 3. Leitura: as contas do dia
-- ---------------------------------------------------------------------------
create or replace function public.fn_clinica_caixa_resumo(p_org uuid, p_data date)
returns jsonb
language plpgsql
stable
security invoker
set search_path to 'public'
as $$
declare
  v_tz text;
  v_ini timestamptz;
  v_fim timestamptz;
  v_ini_mes timestamptz;
  v_recebido jsonb;
  v_dia jsonb;
  v_mes jsonb;
  v_mov jsonb;
  v_abertura bigint;
  v_caixa_id uuid;
  v_meta bigint;
begin
  select coalesce(nullif(o.timezone, ''), 'America/Sao_Paulo') into v_tz
    from public.organizations o where o.id = p_org;
  if v_tz is null or p_data is null then
    return null;
  end if;

  v_ini := p_data::timestamp at time zone v_tz;
  v_fim := (p_data + 1)::timestamp at time zone v_tz;
  v_ini_mes := date_trunc('month', p_data)::date::timestamp at time zone v_tz;

  -- Recebido por forma: pagamentos das vendas vendidas do dia.
  select jsonb_build_object(
    'dinheiro',          coalesce(sum(p.valor_cents) filter (where p.forma = 'dinheiro'), 0),
    'pix',               coalesce(sum(p.valor_cents) filter (where p.forma = 'pix'), 0),
    'credito_avista',    coalesce(sum(p.valor_cents) filter (where p.forma = 'cartao_credito' and p.parcelas = 1), 0),
    'credito_parcelado', coalesce(sum(p.valor_cents) filter (where p.forma = 'cartao_credito' and p.parcelas > 1), 0),
    'debito',            coalesce(sum(p.valor_cents) filter (where p.forma = 'cartao_debito'), 0),
    'transferencia',     coalesce(sum(p.valor_cents) filter (where p.forma = 'transferencia'), 0),
    'link_pagamento',    coalesce(sum(p.valor_cents) filter (where p.forma = 'link_pagamento'), 0),
    'boleto',            coalesce(sum(p.valor_cents) filter (where p.forma = 'boleto'), 0),
    'outro',             coalesce(sum(p.valor_cents) filter (where p.forma = 'outro'), 0),
    'total',             coalesce(sum(p.valor_cents), 0)
  ) into v_recebido
  from public.clinica_venda_pagamentos p
  join public.clinica_vendas v on v.id = p.venda_id
 where v.organization_id = p_org
   and v.created_at >= v_ini and v.created_at < v_fim
   and v.status in ('confirmada', 'aguardando_contrato');

  -- Vendas do dia e do mês até o dia: total e serviços x produtos.
  with v as (
    select cv.id, cv.total_cents, cv.created_at >= v_ini as do_dia
      from public.clinica_vendas cv
     where cv.organization_id = p_org
       and cv.created_at >= v_ini_mes and cv.created_at < v_fim
       and cv.status in ('confirmada', 'aguardando_contrato')
  ),
  i as (
    select v.do_dia, it.tipo, it.total_cents
      from v join public.clinica_venda_itens it on it.venda_id = v.id
  )
  select
    jsonb_build_object(
      'qtd',            (select count(*) from v where do_dia),
      'total_cents',    (select coalesce(sum(total_cents), 0) from v where do_dia),
      'servicos_cents', (select coalesce(sum(total_cents), 0) from i where do_dia and tipo = 'pacote'),
      'produtos_cents', (select coalesce(sum(total_cents), 0) from i where do_dia and tipo = 'produto')
    ),
    jsonb_build_object(
      'qtd',            (select count(*) from v),
      'total_cents',    (select coalesce(sum(total_cents), 0) from v),
      'servicos_cents', (select coalesce(sum(total_cents), 0) from i where tipo = 'pacote'),
      'produtos_cents', (select coalesce(sum(total_cents), 0) from i where tipo = 'produto')
    )
  into v_dia, v_mes;

  select m.meta_vendas_cents into v_meta
    from public.clinica_metas_mensais m
   where m.organization_id = p_org and m.mes = date_trunc('month', p_data)::date;
  v_mes := v_mes || jsonb_build_object('meta_cents', v_meta);

  select c.id, c.abertura_cents into v_caixa_id, v_abertura
    from public.clinica_caixas c
   where c.organization_id = p_org and c.data = p_data;

  select jsonb_build_object(
    'entradas_cents', coalesce(sum(m.valor_cents) filter (where m.tipo = 'entrada'), 0),
    'saidas_cents',   coalesce(sum(m.valor_cents) filter (where m.tipo = 'saida'), 0),
    'sangrias_cents', coalesce(sum(m.valor_cents) filter (where m.tipo = 'sangria'), 0)
  ) into v_mov
  from public.clinica_caixa_movimentos m
 where m.caixa_id = v_caixa_id and m.excluido_em is null;

  return jsonb_build_object(
    'data', p_data,
    'recebido', v_recebido,
    'vendas', v_dia,
    'mes', v_mes,
    'movimentos', v_mov,
    'abertura_cents', coalesce(v_abertura, 0),
    'esperado_gaveta_cents',
      coalesce(v_abertura, 0)
      + (v_recebido ->> 'dinheiro')::bigint
      + (v_mov ->> 'entradas_cents')::bigint
      - (v_mov ->> 'saidas_cents')::bigint
      - (v_mov ->> 'sangrias_cents')::bigint
  );
end;
$$;

revoke execute on function public.fn_clinica_caixa_resumo(uuid, date) from public, anon;
grant execute on function public.fn_clinica_caixa_resumo(uuid, date) to authenticated;

-- Tudo que a tela do caixa precisa, numa ida. `p_data` nulo = hoje na unidade.
create or replace function public.fn_clinica_caixa_dia(p_org uuid, p_data date default null)
returns jsonb
language plpgsql
stable
security invoker
set search_path to 'public'
as $$
declare
  v_tz text;
  v_hoje date;
  v_data date;
  v_caixa jsonb;
  v_movs jsonb;
  v_ultimo jsonb;
  v_aberto_antes date;
  v_historico jsonb;
begin
  select coalesce(nullif(o.timezone, ''), 'America/Sao_Paulo') into v_tz
    from public.organizations o where o.id = p_org;
  if v_tz is null then
    return null;
  end if;
  v_hoje := (now() at time zone v_tz)::date;
  v_data := coalesce(p_data, v_hoje);

  select to_jsonb(c) - 'organization_id' into v_caixa
    from public.clinica_caixas c
   where c.organization_id = p_org and c.data = v_data;

  select coalesce(jsonb_agg(jsonb_build_object(
           'id', m.id, 'tipo', m.tipo, 'valor_cents', m.valor_cents, 'descricao', m.descricao,
           'responsavel', m.responsavel, 'destino', m.destino, 'criado_em', m.criado_em
         ) order by m.criado_em), '[]'::jsonb)
    into v_movs
    from public.clinica_caixa_movimentos m
   where m.caixa_id = (v_caixa ->> 'id')::uuid and m.excluido_em is null;

  select jsonb_build_object('data', c.data, 'contado_cents', c.contado_cents) into v_ultimo
    from public.clinica_caixas c
   where c.organization_id = p_org and c.status = 'fechado' and c.data < v_data
   order by c.data desc limit 1;

  select min(c.data) into v_aberto_antes
    from public.clinica_caixas c
   where c.organization_id = p_org and c.status = 'aberto' and c.data < v_hoje;

  select coalesce(jsonb_agg(h order by h.data desc), '[]'::jsonb) into v_historico
    from (
      select c.data, c.status, c.diferenca_cents,
             (c.resumo -> 'recebido' ->> 'total')::bigint as recebido_cents
        from public.clinica_caixas c
       where c.organization_id = p_org
       order by c.data desc
       limit 31
    ) h;

  return jsonb_build_object(
    'hoje', v_hoje,
    'data', v_data,
    'caixa', v_caixa,
    'movimentos', v_movs,
    'resumo', public.fn_clinica_caixa_resumo(p_org, v_data),
    'ultimo_fechado', v_ultimo,
    'caixa_aberto_anterior', v_aberto_antes,
    'historico', v_historico
  );
end;
$$;

revoke execute on function public.fn_clinica_caixa_dia(uuid, date) from public, anon;
grant execute on function public.fn_clinica_caixa_dia(uuid, date) to authenticated;

-- ---------------------------------------------------------------------------
-- 4. Escrita
-- ---------------------------------------------------------------------------

-- Abre o caixa de hoje. Idempotente: se já existe, devolve o existente.
create or replace function public.fn_clinica_caixa_abrir(p_org uuid, p_abertura_cents bigint)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_tz text;
  v_hoje date;
  v_id uuid;
  v_status text;
  v_ultimo bigint;
  v_abertura bigint;
  v_origem text;
begin
  perform public.fn_clinica_exigir_acesso(p_org, 'agent');

  select coalesce(nullif(o.timezone, ''), 'America/Sao_Paulo') into v_tz
    from public.organizations o where o.id = p_org;
  v_hoje := (now() at time zone v_tz)::date;

  select c.id, c.status into v_id, v_status
    from public.clinica_caixas c where c.organization_id = p_org and c.data = v_hoje;
  if v_id is not null then
    return jsonb_build_object('id', v_id, 'data', v_hoje, 'status', v_status, 'ja_existia', true);
  end if;

  if exists (select 1 from public.clinica_caixas c
              where c.organization_id = p_org and c.status = 'aberto' and c.data < v_hoje) then
    raise exception 'clinica_caixa_anterior_aberto' using errcode = '55000';
  end if;

  select c.contado_cents into v_ultimo
    from public.clinica_caixas c
   where c.organization_id = p_org and c.status = 'fechado'
   order by c.data desc limit 1;

  if v_ultimo is not null then
    v_abertura := v_ultimo;
    v_origem := 'fechamento_anterior';
  else
    if p_abertura_cents is null or p_abertura_cents < 0 or p_abertura_cents > 100000000 then
      raise exception 'clinica_caixa_abertura_obrigatoria' using errcode = '22023';
    end if;
    v_abertura := p_abertura_cents;
    v_origem := 'informada';
  end if;

  insert into public.clinica_caixas (organization_id, data, abertura_cents, abertura_origem, aberto_por)
  values (p_org, v_hoje, v_abertura, v_origem, auth.uid())
  on conflict (organization_id, data) do nothing
  returning id into v_id;

  if v_id is null then  -- outra pessoa abriu no mesmo instante
    select c.id into v_id from public.clinica_caixas c where c.organization_id = p_org and c.data = v_hoje;
    return jsonb_build_object('id', v_id, 'data', v_hoje, 'status', 'aberto', 'ja_existia', true);
  end if;

  return jsonb_build_object('id', v_id, 'data', v_hoje, 'status', 'aberto', 'ja_existia', false,
                            'abertura_cents', v_abertura, 'abertura_origem', v_origem);
end;
$$;

revoke execute on function public.fn_clinica_caixa_abrir(uuid, bigint) from public, anon;
grant execute on function public.fn_clinica_caixa_abrir(uuid, bigint) to authenticated;

create or replace function public.fn_clinica_caixa_movimentar(
  p_org uuid,
  p_caixa uuid,
  p_tipo text,
  p_valor_cents bigint,
  p_descricao text,
  p_responsavel text,
  p_destino text
)
returns uuid
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_status text;
  v_id uuid;
begin
  perform public.fn_clinica_exigir_acesso(p_org, 'agent');

  select c.status into v_status from public.clinica_caixas c
   where c.id = p_caixa and c.organization_id = p_org
   for update;
  if v_status is null then
    raise exception 'clinica_caixa_nao_encontrado' using errcode = 'P0002';
  end if;
  if v_status <> 'aberto' then
    raise exception 'clinica_caixa_fechado' using errcode = '55000';
  end if;

  if p_tipo is null or p_tipo not in ('entrada', 'saida', 'sangria') then
    raise exception 'clinica_caixa_movimento_invalido' using errcode = '22023';
  end if;
  if p_valor_cents is null or p_valor_cents <= 0 or p_valor_cents > 100000000 then
    raise exception 'clinica_caixa_valor_invalido' using errcode = '22023';
  end if;
  if p_tipo = 'sangria' and (char_length(btrim(coalesce(p_responsavel, ''))) < 2
                             or p_destino is null or p_destino not in ('gestor', 'deposito')) then
    raise exception 'clinica_caixa_sangria_incompleta' using errcode = '22023';
  end if;
  if p_tipo = 'saida' and char_length(btrim(coalesce(p_descricao, ''))) < 2 then
    raise exception 'clinica_caixa_saida_sem_descricao' using errcode = '22023';
  end if;

  insert into public.clinica_caixa_movimentos
    (organization_id, caixa_id, tipo, valor_cents, descricao, responsavel, destino, criado_por)
  values
    (p_org, p_caixa, p_tipo, p_valor_cents, nullif(btrim(coalesce(p_descricao, '')), ''),
     case when p_tipo = 'sangria' then btrim(p_responsavel) end,
     case when p_tipo = 'sangria' then p_destino end,
     auth.uid())
  returning id into v_id;
  return v_id;
end;
$$;

revoke execute on function public.fn_clinica_caixa_movimentar(uuid, uuid, text, bigint, text, text, text) from public, anon;
grant execute on function public.fn_clinica_caixa_movimentar(uuid, uuid, text, bigint, text, text, text) to authenticated;

create or replace function public.fn_clinica_caixa_movimento_excluir(p_org uuid, p_movimento uuid)
returns void
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_status text;
begin
  perform public.fn_clinica_exigir_acesso(p_org, 'agent');

  select c.status into v_status
    from public.clinica_caixa_movimentos m
    join public.clinica_caixas c on c.id = m.caixa_id
   where m.id = p_movimento and m.organization_id = p_org and m.excluido_em is null
   for update of c;
  if v_status is null then
    raise exception 'clinica_caixa_movimento_nao_encontrado' using errcode = 'P0002';
  end if;
  if v_status <> 'aberto' then
    raise exception 'clinica_caixa_fechado' using errcode = '55000';
  end if;

  update public.clinica_caixa_movimentos
     set excluido_em = now(), excluido_por = auth.uid()
   where id = p_movimento;
end;
$$;

revoke execute on function public.fn_clinica_caixa_movimento_excluir(uuid, uuid) from public, anon;
grant execute on function public.fn_clinica_caixa_movimento_excluir(uuid, uuid) to authenticated;

create or replace function public.fn_clinica_caixa_fechar(
  p_org uuid,
  p_caixa uuid,
  p_contado_cents bigint,
  p_justificativa text
)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_cx record;
  v_resumo jsonb;
  v_esperado bigint;
  v_diferenca bigint;
begin
  perform public.fn_clinica_exigir_acesso(p_org, 'agent');

  select c.id, c.data, c.status into v_cx
    from public.clinica_caixas c
   where c.id = p_caixa and c.organization_id = p_org
   for update;
  if v_cx.id is null then
    raise exception 'clinica_caixa_nao_encontrado' using errcode = 'P0002';
  end if;
  if v_cx.status <> 'aberto' then
    raise exception 'clinica_caixa_fechado' using errcode = '55000';
  end if;
  if p_contado_cents is null or p_contado_cents < 0 or p_contado_cents > 100000000 then
    raise exception 'clinica_caixa_valor_invalido' using errcode = '22023';
  end if;

  v_resumo := public.fn_clinica_caixa_resumo(p_org, v_cx.data);
  v_esperado := (v_resumo ->> 'esperado_gaveta_cents')::bigint;
  v_diferenca := p_contado_cents - v_esperado;

  if v_diferenca <> 0 and char_length(btrim(coalesce(p_justificativa, ''))) < 5 then
    raise exception 'clinica_caixa_justificativa_obrigatoria' using errcode = '22023';
  end if;

  update public.clinica_caixas
     set status = 'fechado',
         fechado_por = auth.uid(),
         fechado_em = now(),
         contado_cents = p_contado_cents,
         esperado_cents = v_esperado,
         diferenca_cents = v_diferenca,
         justificativa = nullif(btrim(coalesce(p_justificativa, '')), ''),
         resumo = v_resumo
   where id = p_caixa;

  return jsonb_build_object('id', p_caixa, 'data', v_cx.data, 'esperado_cents', v_esperado,
                            'contado_cents', p_contado_cents, 'diferenca_cents', v_diferenca);
end;
$$;

revoke execute on function public.fn_clinica_caixa_fechar(uuid, uuid, bigint, text) from public, anon;
grant execute on function public.fn_clinica_caixa_fechar(uuid, uuid, bigint, text) to authenticated;

create or replace function public.fn_clinica_caixa_reabrir(p_org uuid, p_caixa uuid, p_motivo text)
returns void
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_cx record;
begin
  perform public.fn_clinica_exigir_acesso(p_org, 'manager');

  select c.id, c.data, c.status into v_cx
    from public.clinica_caixas c
   where c.id = p_caixa and c.organization_id = p_org
   for update;
  if v_cx.id is null then
    raise exception 'clinica_caixa_nao_encontrado' using errcode = 'P0002';
  end if;
  if v_cx.status <> 'fechado' then
    raise exception 'clinica_caixa_ja_aberto' using errcode = '55000';
  end if;
  if char_length(btrim(coalesce(p_motivo, ''))) < 5 then
    raise exception 'clinica_caixa_motivo_obrigatorio' using errcode = '22023';
  end if;
  if exists (select 1 from public.clinica_caixas c
              where c.organization_id = p_org and c.data > v_cx.data) then
    raise exception 'clinica_caixa_tem_posterior' using errcode = '55000';
  end if;

  update public.clinica_caixas
     set status = 'aberto',
         fechado_por = null, fechado_em = null,
         contado_cents = null, esperado_cents = null, diferenca_cents = null,
         justificativa = null, resumo = null,
         reaberturas = reaberturas + 1,
         reaberto_por = auth.uid(), reaberto_em = now(),
         reabertura_motivo = btrim(p_motivo)
   where id = p_caixa;
end;
$$;

revoke execute on function public.fn_clinica_caixa_reabrir(uuid, uuid, text) from public, anon;
grant execute on function public.fn_clinica_caixa_reabrir(uuid, uuid, text) to authenticated;
