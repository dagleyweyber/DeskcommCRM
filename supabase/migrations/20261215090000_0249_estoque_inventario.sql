-- 0249 — Módulos Clínica, Fase 4e: inventário (contagem física do estoque).
--
-- Spec: R-EST-07 (inventário gera movimentos de ajuste com motivo; NUNCA
-- sobrescreve saldo), §6.5 (tela de inventário). ADR-0005: tabelas `estoque_*`
-- em `public`, FKs só para organizations, auth.users, clinica_produtos e outras
-- estoque_*.
--
--   estoque_inventarios        a contagem: aberta → concluída | cancelada. Uma
--                              aberta por depósito de cada vez. Número por org.
--   estoque_inventario_itens   uma linha por produto (ou por lote, no produto que
--                              controla lote): quanto foi CONTADO e quanto o
--                              sistema dizia NO MOMENTO da contagem.
--
-- POR QUE o saldo do sistema é fotografado NA CONTAGEM (e não na abertura): a
-- clínica não para durante o inventário. Se uma venda sai depois que a
-- prateleira foi contada, ela já está no livro-razão. Ao concluir, o ajuste de
-- cada linha é `contado − saldo_na_contagem`, lançado POR CIMA do saldo atual —
-- o resultado é o contado menos o que saiu depois, que é o real. Nenhum saldo é
-- sobrescrito: só nasce um movimento `inventario` por linha com diferença,
-- motivo "Inventário nº N", idempotente por item.
--
-- Produto que controla lote conta POR LOTE. A parte "sem lote" que a venda sem
-- saldo de lote deixa (Fase 4b) não existe fisicamente: a linha dela só aceita
-- contagem 0, e o ajuste zera essa parte. Para isso o movimento `inventario`
-- passa a aceitar lote vazio (único ajuste no gatilho do movimento).
--
-- Contagem às cegas é responsabilidade da tela: quem conta não vê o saldo do
-- sistema; a revisão (gerente) vê contado × sistema × diferença antes de concluir.
--
-- Só ACRESCENTA (ADR-0003), exceto `fn_estoque_movimento_aplicar`, redefinida com
-- a mesma assinatura (só o item acima muda).

-- ---------------------------------------------------------------------------
-- Gatilho do movimento: `inventario` pode vir sem lote (zera a parte sem lote)
-- ---------------------------------------------------------------------------
create or replace function public.fn_estoque_movimento_aplicar()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_controla_lote boolean;
  v_pos record;
  v_base numeric;
  v_depois numeric;
  v_media numeric;
begin
  if not exists (
    select 1 from public.estoque_depositos d
     where d.id = new.deposito_id and d.organization_id = new.organization_id
  ) then
    raise exception 'estoque_deposito_de_outra_org' using errcode = '23514';
  end if;

  select p.controla_lote into v_controla_lote
    from public.clinica_produtos p
   where p.id = new.produto_id and p.organization_id = new.organization_id;
  if not found then
    raise exception 'estoque_produto_de_outra_org' using errcode = '23514';
  end if;

  if new.lote_id is not null then
    if not exists (
      select 1 from public.estoque_lotes l
       where l.id = new.lote_id and l.organization_id = new.organization_id and l.produto_id = new.produto_id
    ) then
      raise exception 'estoque_lote_invalido' using errcode = '23514';
    end if;
  elsif v_controla_lote and new.tipo not in ('venda', 'consumo', 'estorno', 'inventario') then
    -- Venda/consumo sem lote = o que faltou no FEFO (sem saldo ou só lote vencido);
    -- o estorno dele volta igual, sem lote. Inventário sem lote (0249) = acerto
    -- que zera essa parte sem lote.
    raise exception 'estoque_lote_obrigatorio' using errcode = '23514';
  end if;
  if new.lote_id is not null and not v_controla_lote then
    raise exception 'estoque_produto_sem_lote' using errcode = '23514';
  end if;

  if new.estorna_movimento_id is not null and not exists (
    select 1 from public.estoque_movimentos o
     where o.id = new.estorna_movimento_id
       and o.organization_id = new.organization_id
       and o.deposito_id = new.deposito_id
       and o.produto_id = new.produto_id
       and o.lote_id is not distinct from new.lote_id
       and o.quantidade = -new.quantidade
  ) then
    raise exception 'estoque_estorno_invalido' using errcode = '23514';
  end if;

  insert into public.estoque_posicoes (deposito_id, produto_id, organization_id)
  values (new.deposito_id, new.produto_id, new.organization_id)
  on conflict (deposito_id, produto_id) do nothing;

  select quantidade, custo_medio_cents into v_pos
    from public.estoque_posicoes
   where deposito_id = new.deposito_id and produto_id = new.produto_id
   for update;

  v_depois := v_pos.quantidade + new.quantidade;
  v_media := v_pos.custo_medio_cents;

  if new.quantidade > 0 and new.custo_unitario_cents is not null then
    v_base := greatest(v_pos.quantidade, 0);
    v_media := (v_base * v_pos.custo_medio_cents + new.quantidade * new.custo_unitario_cents)
               / (v_base + new.quantidade);
  elsif new.tipo = 'estorno' and new.quantidade < 0 and new.custo_unitario_cents is not null then
    if v_pos.quantidade > 0 and v_depois > 0 then
      v_media := greatest(
        (v_pos.quantidade * v_pos.custo_medio_cents + new.quantidade * new.custo_unitario_cents) / v_depois,
        0
      );
    end if;
  else
    new.custo_unitario_cents := coalesce(new.custo_unitario_cents, v_pos.custo_medio_cents);
  end if;

  update public.estoque_posicoes
     set quantidade = v_depois,
         custo_medio_cents = round(v_media, 4),
         ultimo_movimento_em = new.created_at
   where deposito_id = new.deposito_id and produto_id = new.produto_id;

  return new;
end;
$$;

revoke execute on function public.fn_estoque_movimento_aplicar() from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Tabelas
-- ---------------------------------------------------------------------------
create table if not exists public.estoque_inventarios (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  deposito_id uuid not null references public.estoque_depositos(id),
  numero integer not null check (numero > 0),
  status text not null default 'aberto' check (status in ('aberto', 'concluido', 'cancelado')),
  observacao text check (observacao is null or char_length(observacao) <= 500),
  idempotency_key uuid not null,
  aberto_por uuid references auth.users(id) on delete set null,
  aberto_em timestamptz not null default now(),
  concluido_por uuid references auth.users(id) on delete set null,
  concluido_em timestamptz,
  cancelado_por uuid references auth.users(id) on delete set null,
  cancelado_em timestamptz,
  cancelado_motivo text,
  constraint uq_estoque_inventarios_numero unique (organization_id, numero),
  constraint uq_estoque_inventarios_idem unique (organization_id, idempotency_key),
  constraint estoque_inventarios_concluido_tem_data check (status <> 'concluido' or concluido_em is not null),
  constraint estoque_inventarios_cancelado_completo
    check (status <> 'cancelado' or (cancelado_em is not null and char_length(btrim(coalesce(cancelado_motivo, ''))) >= 5))
);

comment on table public.estoque_inventarios is
  'Inventário (contagem física): aberto → concluído | cancelado; um aberto por depósito. Ao concluir, cada diferença vira movimento `inventario` (R-EST-07). Migration 0249.';

create unique index if not exists uq_estoque_inventarios_um_aberto
  on public.estoque_inventarios (deposito_id) where status = 'aberto';
create index if not exists idx_estoque_inventarios_org on public.estoque_inventarios (organization_id, aberto_em desc);

create table if not exists public.estoque_inventario_itens (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  inventario_id uuid not null references public.estoque_inventarios(id) on delete cascade,
  produto_id uuid not null references public.clinica_produtos(id),
  lote_id uuid references public.estoque_lotes(id),
  -- Contagem física e o saldo do sistema no MESMO instante (ver cabeçalho).
  contado numeric(14,3) check (contado is null or (contado >= 0 and contado <= 1000000)),
  saldo_sistema numeric(14,3),
  contado_por uuid references auth.users(id) on delete set null,
  contado_em timestamptz,
  -- Movimento de ajuste lançado na conclusão (null = sem diferença ou não contado).
  movimento_id uuid references public.estoque_movimentos(id),
  posicao integer not null default 0,
  constraint uq_estoque_inventario_itens_linha unique nulls not distinct (inventario_id, produto_id, lote_id),
  constraint estoque_inventario_itens_contagem_completa
    check ((contado is null) = (saldo_sistema is null) and (contado is null) = (contado_em is null))
);

comment on table public.estoque_inventario_itens is
  'Linha do inventário: produto (ou lote) com o contado e o saldo do sistema no instante da contagem. Migration 0249.';

create index if not exists idx_estoque_inventario_itens_inv on public.estoque_inventario_itens (inventario_id, posicao);

alter table public.estoque_inventarios enable row level security;
alter table public.estoque_inventario_itens enable row level security;

drop policy if exists estoque_inventarios_select on public.estoque_inventarios;
create policy estoque_inventarios_select on public.estoque_inventarios for select
  using (organization_id in (select public.fn_orgs_com_modulo('clinica_estoque')));

drop policy if exists estoque_inventario_itens_select on public.estoque_inventario_itens;
create policy estoque_inventario_itens_select on public.estoque_inventario_itens for select
  using (organization_id in (select public.fn_orgs_com_modulo('clinica_estoque')));

revoke all on public.estoque_inventarios from anon;
revoke all on public.estoque_inventario_itens from anon;
revoke insert, update, delete on public.estoque_inventarios from authenticated;
revoke insert, update, delete on public.estoque_inventario_itens from authenticated;
grant all on public.estoque_inventarios to service_role;
grant all on public.estoque_inventario_itens to service_role;

-- ---------------------------------------------------------------------------
-- Saldo do sistema de uma linha agora: produto sem lote = posição; produto com
-- lote = saldo do lote; linha "sem lote" de produto com lote = soma do que saiu
-- sem lote.
-- ---------------------------------------------------------------------------
create or replace function public.fn_estoque_saldo_da_linha(p_deposito uuid, p_produto uuid, p_lote uuid)
returns numeric
language sql
stable
set search_path to 'public'
as $$
  select coalesce(sum(m.quantidade), 0)::numeric
    from public.estoque_movimentos m
    join public.clinica_produtos p on p.id = m.produto_id
   where m.deposito_id = p_deposito
     and m.produto_id = p_produto
     and (not p.controla_lote or m.lote_id is not distinct from p_lote);
$$;

revoke execute on function public.fn_estoque_saldo_da_linha(uuid, uuid, uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Abrir (gerente+). Linhas: todo produto ativo (ou os escolhidos); no produto com
-- lote, um por lote com saldo e um "sem lote" se essa parte não for zero.
-- ---------------------------------------------------------------------------
create or replace function public.fn_estoque_inventario_abrir(p_org uuid, p_dados jsonb)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_chave uuid := (p_dados ->> 'idempotency_key')::uuid;
  v_produtos uuid[];
  v_deposito uuid;
  v_id uuid;
  v_numero integer;
  v_itens integer;
begin
  perform public.fn_estoque_exigir_acesso(p_org, 'manager');
  if v_chave is null then
    raise exception 'estoque_idempotency_key_obrigatoria' using errcode = '23514';
  end if;
  select id into v_id from public.estoque_inventarios where organization_id = p_org and idempotency_key = v_chave;
  if v_id is not null then
    return jsonb_build_object('id', v_id, 'ja_existia', true);
  end if;

  if jsonb_typeof(p_dados -> 'produto_ids') = 'array' then
    select array_agg(distinct (x)::uuid) into v_produtos from jsonb_array_elements_text(p_dados -> 'produto_ids') x;
    if coalesce(cardinality(v_produtos), 0) = 0 or cardinality(v_produtos) > 2000 then
      raise exception 'estoque_inventario_sem_itens' using errcode = '23514';
    end if;
    if exists (
      select 1 from unnest(v_produtos) u
        left join public.clinica_produtos p on p.id = u and p.organization_id = p_org and p.arquivado_em is null
       where p.id is null
    ) then
      raise exception 'estoque_produto_nao_encontrado' using errcode = 'P0002';
    end if;
  end if;

  v_deposito := public.fn_estoque_deposito_padrao(p_org);
  if exists (select 1 from public.estoque_inventarios where deposito_id = v_deposito and status = 'aberto') then
    raise exception 'estoque_inventario_ja_aberto' using errcode = '55000';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('estoque_inventario_numero:' || p_org::text, 0));
  select coalesce(max(numero), 0) + 1 into v_numero from public.estoque_inventarios where organization_id = p_org;

  begin
    insert into public.estoque_inventarios (organization_id, deposito_id, numero, observacao, idempotency_key, aberto_por)
    values (p_org, v_deposito, v_numero, nullif(btrim(coalesce(p_dados ->> 'observacao', '')), ''), v_chave, auth.uid())
    returning id into v_id;
  exception when unique_violation then
    -- Corrida com outra abertura no mesmo depósito (ou reenvio da mesma chave).
    select id into v_id from public.estoque_inventarios where organization_id = p_org and idempotency_key = v_chave;
    if v_id is not null then
      return jsonb_build_object('id', v_id, 'ja_existia', true);
    end if;
    raise exception 'estoque_inventario_ja_aberto' using errcode = '55000';
  end;

  with produtos as (
    select p.id, p.nome, p.controla_lote
      from public.clinica_produtos p
     where p.organization_id = p_org
       and p.arquivado_em is null
       and (v_produtos is null or p.id = any (v_produtos))
  ), linhas as (
    -- produto sem lote: uma linha
    select pr.id as produto_id, null::uuid as lote_id, pr.nome, null::date as validade, ''::text as codigo
      from produtos pr where not pr.controla_lote
    union all
    -- produto com lote: um por lote com saldo
    select pr.id, s.lote_id, pr.nome, s.validade, s.codigo
      from produtos pr
      join public.estoque_lote_saldos s on s.produto_id = pr.id and s.deposito_id = v_deposito
     where pr.controla_lote and s.quantidade <> 0
    union all
    -- produto com lote: a parte sem lote, se existir
    select pr.id, null::uuid, pr.nome, null::date, ''
      from produtos pr
     where pr.controla_lote
       and public.fn_estoque_saldo_da_linha(v_deposito, pr.id, null) <> 0
  )
  insert into public.estoque_inventario_itens (organization_id, inventario_id, produto_id, lote_id, posicao)
  select p_org, v_id, l.produto_id, l.lote_id,
         (row_number() over (order by lower(l.nome), l.produto_id, l.validade nulls last, l.codigo))::integer
    from linhas l;
  get diagnostics v_itens = row_count;

  return jsonb_build_object('id', v_id, 'numero', v_numero, 'itens', v_itens, 'ja_existia', false);
end;
$$;

revoke execute on function public.fn_estoque_inventario_abrir(uuid, jsonb) from public, anon;
grant execute on function public.fn_estoque_inventario_abrir(uuid, jsonb) to authenticated;

-- ---------------------------------------------------------------------------
-- Contar (atendente+). Grava o contado e FOTOGRAFA o saldo do sistema no mesmo
-- instante. Recontar a linha substitui as duas coisas. Lote achado na prateleira
-- que o sistema não tinha entra como linha nova (`novos_lotes`).
-- ---------------------------------------------------------------------------
create or replace function public.fn_estoque_inventario_contar(p_org uuid, p_inventario uuid, p_dados jsonb)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_inv record;
  r record;
  v_item record;
  v_lote uuid;
  v_contado numeric;
  v_n integer := 0;
  v_pos integer;
begin
  perform public.fn_estoque_exigir_acesso(p_org, 'agent');
  select * into v_inv from public.estoque_inventarios
   where id = p_inventario and organization_id = p_org
   for update;
  if not found then
    raise exception 'estoque_inventario_nao_encontrado' using errcode = 'P0002';
  end if;
  if v_inv.status <> 'aberto' then
    raise exception 'estoque_inventario_estado_invalido' using errcode = '55000';
  end if;
  if coalesce(jsonb_array_length(case when jsonb_typeof(p_dados -> 'itens') = 'array' then p_dados -> 'itens' end), 0)
     + coalesce(jsonb_array_length(case when jsonb_typeof(p_dados -> 'novos_lotes') = 'array' then p_dados -> 'novos_lotes' end), 0) = 0 then
    raise exception 'estoque_inventario_contagem_vazia' using errcode = '23514';
  end if;

  -- Linhas existentes
  for r in
    select (x ->> 'item_id')::uuid as item_id, (x ->> 'contado')::numeric as contado
      from jsonb_array_elements(case when jsonb_typeof(p_dados -> 'itens') = 'array' then p_dados -> 'itens' else '[]'::jsonb end) x
  loop
    select i.*, p.controla_lote into v_item
      from public.estoque_inventario_itens i
      join public.clinica_produtos p on p.id = i.produto_id
     where i.id = r.item_id and i.inventario_id = p_inventario;
    if not found then
      raise exception 'estoque_item_nao_encontrado' using errcode = 'P0002';
    end if;
    if r.contado is null or r.contado < 0 or r.contado > 1000000 then
      raise exception 'estoque_quantidade_invalida' using errcode = '23514';
    end if;
    if v_item.controla_lote and v_item.lote_id is null and r.contado <> 0 then
      -- A parte "sem lote" não existe na prateleira: o que foi achado tem lote.
      raise exception 'estoque_inventario_sem_lote_conta_zero' using errcode = '23514';
    end if;
    update public.estoque_inventario_itens
       set contado = r.contado,
           saldo_sistema = public.fn_estoque_saldo_da_linha(v_inv.deposito_id, v_item.produto_id, v_item.lote_id),
           contado_por = auth.uid(),
           contado_em = now()
     where id = r.item_id;
    v_n := v_n + 1;
  end loop;

  -- Lotes achados que o sistema não tinha (ou que estavam zerados)
  for r in
    select (x ->> 'produto_id')::uuid as produto_id, x ->> 'lote_codigo' as codigo,
           nullif(x ->> 'validade', '')::date as validade, (x ->> 'contado')::numeric as contado
      from jsonb_array_elements(case when jsonb_typeof(p_dados -> 'novos_lotes') = 'array' then p_dados -> 'novos_lotes' else '[]'::jsonb end) x
  loop
    if not exists (select 1 from public.clinica_produtos
                    where id = r.produto_id and organization_id = p_org and arquivado_em is null and controla_lote) then
      raise exception 'estoque_produto_sem_lote' using errcode = '23514';
    end if;
    if r.contado is null or r.contado < 0 or r.contado > 1000000 then
      raise exception 'estoque_quantidade_invalida' using errcode = '23514';
    end if;
    v_lote := public.fn_estoque_lote(p_org, r.produto_id, r.codigo, r.validade);
    select coalesce(max(posicao), 0) + 1 into v_pos from public.estoque_inventario_itens where inventario_id = p_inventario;
    insert into public.estoque_inventario_itens
      (organization_id, inventario_id, produto_id, lote_id, contado, saldo_sistema, contado_por, contado_em, posicao)
    values (p_org, p_inventario, r.produto_id, v_lote, r.contado,
            public.fn_estoque_saldo_da_linha(v_inv.deposito_id, r.produto_id, v_lote), auth.uid(), now(), v_pos)
    on conflict (inventario_id, produto_id, lote_id) do update
       set contado = excluded.contado,
           saldo_sistema = excluded.saldo_sistema,
           contado_por = excluded.contado_por,
           contado_em = excluded.contado_em;
    v_n := v_n + 1;
  end loop;

  return jsonb_build_object('id', p_inventario, 'linhas', v_n);
end;
$$;

revoke execute on function public.fn_estoque_inventario_contar(uuid, uuid, jsonb) from public, anon;
grant execute on function public.fn_estoque_inventario_contar(uuid, uuid, jsonb) to authenticated;

-- ---------------------------------------------------------------------------
-- Concluir (gerente+). Cada linha contada com diferença vira UM movimento
-- `inventario` (idempotente por item); linha não contada fica sem ajuste.
-- ---------------------------------------------------------------------------
create or replace function public.fn_estoque_inventario_concluir(p_org uuid, p_inventario uuid)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_inv record;
  i record;
  v_mov uuid;
  v_dif numeric;
  v_ajustes integer := 0;
  v_contados integer := 0;
  v_sem_contagem integer := 0;
  v_valor numeric := 0;
  v_custo numeric;
begin
  perform public.fn_estoque_exigir_acesso(p_org, 'manager');
  select * into v_inv from public.estoque_inventarios
   where id = p_inventario and organization_id = p_org
   for update;
  if not found then
    raise exception 'estoque_inventario_nao_encontrado' using errcode = 'P0002';
  end if;
  if v_inv.status <> 'aberto' then
    raise exception 'estoque_inventario_estado_invalido' using errcode = '55000';
  end if;

  for i in
    select * from public.estoque_inventario_itens where inventario_id = p_inventario order by posicao
  loop
    if i.contado is null then
      v_sem_contagem := v_sem_contagem + 1;
      continue;
    end if;
    v_contados := v_contados + 1;
    v_dif := i.contado - i.saldo_sistema;
    if v_dif = 0 then
      continue;
    end if;
    insert into public.estoque_movimentos
      (organization_id, deposito_id, produto_id, lote_id, tipo, quantidade, motivo,
       referencia_tipo, referencia_id, idempotency_key, criado_por)
    values (p_org, v_inv.deposito_id, i.produto_id, i.lote_id, 'inventario', v_dif,
            'Inventário nº ' || v_inv.numero, 'estoque_inventario_item', i.id, 'inventario:' || i.id::text, auth.uid())
    returning id, custo_unitario_cents into v_mov, v_custo;
    update public.estoque_inventario_itens set movimento_id = v_mov where id = i.id;
    v_ajustes := v_ajustes + 1;
    v_valor := v_valor + v_dif * coalesce(v_custo, 0);
  end loop;

  update public.estoque_inventarios
     set status = 'concluido', concluido_em = now(), concluido_por = auth.uid()
   where id = p_inventario;

  -- O saldo mudou: os alertas de mínimo/validade (0245) acompanham na hora.
  perform public.fn_estoque_reconciliar_alertas(p_org, now());

  return jsonb_build_object('id', p_inventario, 'status', 'concluido', 'ajustes', v_ajustes,
                            'contados', v_contados, 'sem_contagem', v_sem_contagem,
                            'diferenca_cents', round(v_valor));
end;
$$;

revoke execute on function public.fn_estoque_inventario_concluir(uuid, uuid) from public, anon;
grant execute on function public.fn_estoque_inventario_concluir(uuid, uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- Cancelar (gerente+, motivo). Nada foi lançado: só fecha a contagem.
-- ---------------------------------------------------------------------------
create or replace function public.fn_estoque_inventario_cancelar(p_org uuid, p_inventario uuid, p_motivo text)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
begin
  perform public.fn_estoque_exigir_acesso(p_org, 'manager');
  perform public.fn_estoque_exigir_motivo(p_motivo);
  update public.estoque_inventarios
     set status = 'cancelado', cancelado_em = now(), cancelado_por = auth.uid(), cancelado_motivo = btrim(p_motivo)
   where id = p_inventario and organization_id = p_org and status = 'aberto';
  if not found then
    if exists (select 1 from public.estoque_inventarios where id = p_inventario and organization_id = p_org) then
      raise exception 'estoque_inventario_estado_invalido' using errcode = '55000';
    end if;
    raise exception 'estoque_inventario_nao_encontrado' using errcode = 'P0002';
  end if;
  return jsonb_build_object('id', p_inventario, 'status', 'cancelado');
end;
$$;

revoke execute on function public.fn_estoque_inventario_cancelar(uuid, uuid, text) from public, anon;
grant execute on function public.fn_estoque_inventario_cancelar(uuid, uuid, text) to authenticated;

notify pgrst, 'reload schema';
