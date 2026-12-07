-- 0242 — Módulos Clínica, Fase 4c: fornecedores e pedidos de compra.
--
-- Spec §3.7 (suppliers, purchase_orders, purchase_order_items), R-EST-08 (o
-- recebimento entra no custo médio) e R-EST-09 (pedido registra quando foi
-- pedido e quando foi recebido — obrigatórios). ADR-0005: só tabelas `estoque_*`.
--
--   estoque_fornecedores         cadastro simples (nome, CNPJ, contato).
--   estoque_pedidos_compra       pedido: rascunho → enviado → recebido_parcial →
--                                recebido; cancelado a qualquer momento antes de
--                                fechar. `solicitado_em` nasce com o pedido;
--                                `recebido_em` é obrigatório quando fecha.
--   estoque_pedido_compra_itens  produto, quantidade e custo combinado.
--
-- RECEBIDO NÃO É COLUNA: a quantidade recebida de cada item = soma dos
-- movimentos do livro-razão com `referencia = ('estoque_pedido_item', item)`
-- (compra + estorno dela). O status do pedido é recalculado a partir daí a cada
-- recebimento ou estorno (fn_estoque_pedido_recalcular). Uma fonte de verdade só.
--
-- Estorno: `fn_estoque_estornar` passa a aceitar `compra` (recebimento lançado
-- errado) e o estorno herda a referência do movimento original — assim a soma
-- por item já desconta, e o pedido volta a "parcial" sozinho.

-- ---------------------------------------------------------------------------
-- Tabelas
-- ---------------------------------------------------------------------------
create table if not exists public.estoque_fornecedores (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  nome text not null check (char_length(btrim(nome)) between 1 and 120),
  cnpj text check (cnpj is null or cnpj ~ '^[0-9]{14}$'),
  telefone text check (telefone is null or char_length(telefone) <= 30),
  email text check (email is null or char_length(email) <= 200),
  observacao text check (observacao is null or char_length(observacao) <= 500),
  ativo boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users(id) on delete set null
);

comment on table public.estoque_fornecedores is
  'Fornecedores do estoque da clínica. Não se apaga: desativa. Migration 0242.';

create unique index if not exists uq_estoque_fornecedores_nome
  on public.estoque_fornecedores (organization_id, lower(nome)) where ativo;
create unique index if not exists uq_estoque_fornecedores_cnpj
  on public.estoque_fornecedores (organization_id, cnpj) where cnpj is not null and ativo;

create table if not exists public.estoque_pedidos_compra (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  numero integer not null check (numero > 0),
  deposito_id uuid not null references public.estoque_depositos(id),
  fornecedor_id uuid not null references public.estoque_fornecedores(id),
  status text not null default 'rascunho'
    check (status in ('rascunho', 'enviado', 'recebido_parcial', 'recebido', 'cancelado')),
  solicitado_em timestamptz not null default now(),
  enviado_em timestamptz,
  previsto_para date,
  recebido_em timestamptz,
  cancelado_em timestamptz,
  cancelado_motivo text,
  observacao text check (observacao is null or char_length(observacao) <= 1000),
  idempotency_key uuid not null,
  criado_por uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint uq_estoque_pedidos_compra_numero unique (organization_id, numero),
  constraint uq_estoque_pedidos_compra_idem unique (organization_id, idempotency_key),
  -- R-EST-09: pedido fechado tem data de recebimento; enviado tem data de envio.
  constraint estoque_pedidos_compra_recebido_tem_data check (status <> 'recebido' or recebido_em is not null),
  constraint estoque_pedidos_compra_enviado_tem_data
    check (status not in ('enviado', 'recebido_parcial', 'recebido') or enviado_em is not null),
  constraint estoque_pedidos_compra_cancelado_completo
    check (status <> 'cancelado' or (cancelado_em is not null and char_length(btrim(coalesce(cancelado_motivo, ''))) >= 5))
);

comment on table public.estoque_pedidos_compra is
  'Pedido de compra. Recebido por item = soma do livro-razão (não é coluna); status recalculado por fn_estoque_pedido_recalcular. Migration 0242.';

create index if not exists idx_estoque_pedidos_compra_org on public.estoque_pedidos_compra (organization_id, created_at desc);
create index if not exists idx_estoque_pedidos_compra_fornecedor on public.estoque_pedidos_compra (fornecedor_id);

create table if not exists public.estoque_pedido_compra_itens (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  pedido_id uuid not null references public.estoque_pedidos_compra(id) on delete cascade,
  produto_id uuid not null references public.clinica_produtos(id),
  quantidade numeric(14,3) not null check (quantidade > 0 and quantidade <= 1000000),
  custo_unitario_cents bigint not null check (custo_unitario_cents between 0 and 100000000),
  posicao integer not null default 0,
  constraint uq_estoque_pedido_compra_itens_produto unique (pedido_id, produto_id)
);

comment on table public.estoque_pedido_compra_itens is
  'Itens do pedido de compra (produto, quantidade, custo combinado). Mudam só enquanto o pedido é rascunho. Migration 0242.';

create index if not exists idx_estoque_pedido_compra_itens_pedido on public.estoque_pedido_compra_itens (pedido_id, posicao);

-- Recebido por item = soma do livro-razão.
create or replace view public.estoque_pedido_itens_recebidos
with (security_invoker = true) as
select i.id as item_id,
       i.organization_id,
       i.pedido_id,
       i.produto_id,
       i.quantidade,
       i.custo_unitario_cents,
       i.posicao,
       coalesce((
         select sum(m.quantidade)
           from public.estoque_movimentos m
          where m.organization_id = i.organization_id
            and m.referencia_tipo = 'estoque_pedido_item'
            and m.referencia_id = i.id
       ), 0)::numeric(14,3) as recebido
  from public.estoque_pedido_compra_itens i;

comment on view public.estoque_pedido_itens_recebidos is
  'Item do pedido com a quantidade recebida (soma do livro-razão). security_invoker. Migration 0242.';

-- ---------------------------------------------------------------------------
-- Guarda: itens só mudam no rascunho; identidade do pedido não muda.
-- ---------------------------------------------------------------------------
create or replace function public.fn_estoque_pedido_guarda()
returns trigger
language plpgsql
set search_path to 'public'
as $$
begin
  if new.organization_id is distinct from old.organization_id
     or new.numero is distinct from old.numero
     or new.idempotency_key is distinct from old.idempotency_key
     or new.solicitado_em is distinct from old.solicitado_em
     or new.created_at is distinct from old.created_at
     or (old.status <> 'rascunho' and (new.fornecedor_id is distinct from old.fornecedor_id
                                       or new.deposito_id is distinct from old.deposito_id)) then
    raise exception 'estoque_pedido_imutavel' using errcode = '55000';
  end if;
  if new.status is distinct from old.status and not (
       (old.status = 'rascunho' and new.status in ('enviado', 'cancelado'))
    or (old.status = 'enviado' and new.status in ('recebido_parcial', 'recebido', 'cancelado'))
    or (old.status = 'recebido_parcial' and new.status in ('enviado', 'recebido', 'cancelado'))
    -- Estorno de recebimento reabre o pedido (o status vem do livro-razão).
    or (old.status = 'recebido' and new.status in ('recebido_parcial', 'enviado'))
  ) then
    raise exception 'estoque_pedido_transicao_invalida' using errcode = '55000';
  end if;
  return new;
end;
$$;

revoke execute on function public.fn_estoque_pedido_guarda() from public, anon, authenticated;

drop trigger if exists trg_estoque_pedido_guarda on public.estoque_pedidos_compra;
create trigger trg_estoque_pedido_guarda
  before update on public.estoque_pedidos_compra
  for each row execute function public.fn_estoque_pedido_guarda();

create or replace function public.fn_estoque_pedido_item_guarda()
returns trigger
language plpgsql
set search_path to 'public'
as $$
declare
  v_pedido uuid := coalesce(new.pedido_id, old.pedido_id);
  v_org uuid := coalesce(new.organization_id, old.organization_id);
begin
  -- Cascata da org/pedido apagado: deixa passar.
  if tg_op = 'DELETE' and not exists (select 1 from public.estoque_pedidos_compra where id = v_pedido) then
    return old;
  end if;
  if not exists (
    select 1 from public.estoque_pedidos_compra p
     where p.id = v_pedido and p.organization_id = v_org and p.status = 'rascunho'
  ) then
    raise exception 'estoque_pedido_nao_editavel' using errcode = '55000';
  end if;
  if tg_op <> 'DELETE' and not exists (
    select 1 from public.clinica_produtos where id = new.produto_id and organization_id = new.organization_id
  ) then
    raise exception 'estoque_produto_de_outra_org' using errcode = '23514';
  end if;
  return coalesce(new, old);
end;
$$;

revoke execute on function public.fn_estoque_pedido_item_guarda() from public, anon, authenticated;

drop trigger if exists trg_estoque_pedido_item_guarda on public.estoque_pedido_compra_itens;
create trigger trg_estoque_pedido_item_guarda
  before insert or update or delete on public.estoque_pedido_compra_itens
  for each row execute function public.fn_estoque_pedido_item_guarda();

-- ---------------------------------------------------------------------------
-- RLS: leitura com o módulo; escrita só pelas funções.
-- ---------------------------------------------------------------------------
alter table public.estoque_fornecedores enable row level security;
alter table public.estoque_pedidos_compra enable row level security;
alter table public.estoque_pedido_compra_itens enable row level security;

drop policy if exists estoque_fornecedores_select on public.estoque_fornecedores;
create policy estoque_fornecedores_select on public.estoque_fornecedores for select
  using (organization_id in (select public.fn_orgs_com_modulo('clinica_estoque')));

drop policy if exists estoque_pedidos_compra_select on public.estoque_pedidos_compra;
create policy estoque_pedidos_compra_select on public.estoque_pedidos_compra for select
  using (organization_id in (select public.fn_orgs_com_modulo('clinica_estoque')));

drop policy if exists estoque_pedido_compra_itens_select on public.estoque_pedido_compra_itens;
create policy estoque_pedido_compra_itens_select on public.estoque_pedido_compra_itens for select
  using (organization_id in (select public.fn_orgs_com_modulo('clinica_estoque')));

revoke all on public.estoque_fornecedores from anon;
revoke all on public.estoque_pedidos_compra from anon;
revoke all on public.estoque_pedido_compra_itens from anon;
revoke all on public.estoque_pedido_itens_recebidos from anon;
revoke insert, update, delete on public.estoque_fornecedores from authenticated;
revoke insert, update, delete on public.estoque_pedidos_compra from authenticated;
revoke insert, update, delete on public.estoque_pedido_compra_itens from authenticated;

-- ---------------------------------------------------------------------------
-- Fornecedor (gerente+: `estoque.compra`)
-- ---------------------------------------------------------------------------
-- p_dados: { nome, cnpj?, telefone?, email?, observacao?, ativo? }. p_id null = novo.
create or replace function public.fn_estoque_fornecedor_salvar(p_org uuid, p_id uuid, p_dados jsonb)
returns uuid
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_id uuid := p_id;
begin
  perform public.fn_estoque_exigir_acesso(p_org, 'manager');
  if v_id is null then
    insert into public.estoque_fornecedores (organization_id, nome, cnpj, telefone, email, observacao, updated_by)
    values (p_org, btrim(p_dados ->> 'nome'), nullif(p_dados ->> 'cnpj', ''), nullif(p_dados ->> 'telefone', ''),
            nullif(p_dados ->> 'email', ''), nullif(p_dados ->> 'observacao', ''), auth.uid())
    returning id into v_id;
  else
    update public.estoque_fornecedores
       set nome = btrim(p_dados ->> 'nome'),
           cnpj = nullif(p_dados ->> 'cnpj', ''),
           telefone = nullif(p_dados ->> 'telefone', ''),
           email = nullif(p_dados ->> 'email', ''),
           observacao = nullif(p_dados ->> 'observacao', ''),
           ativo = coalesce((p_dados ->> 'ativo')::boolean, ativo),
           updated_at = now(),
           updated_by = auth.uid()
     where id = v_id and organization_id = p_org;
    if not found then
      raise exception 'estoque_fornecedor_nao_encontrado' using errcode = 'P0002';
    end if;
  end if;
  return v_id;
end;
$$;

revoke execute on function public.fn_estoque_fornecedor_salvar(uuid, uuid, jsonb) from public, anon;
grant execute on function public.fn_estoque_fornecedor_salvar(uuid, uuid, jsonb) to authenticated;

-- ---------------------------------------------------------------------------
-- Pedido: criar/editar rascunho (gerente+), enviar, cancelar
-- ---------------------------------------------------------------------------
-- p_dados: { idempotency_key, fornecedor_id, previsto_para?, observacao?,
--            itens: [{ produto_id, quantidade, custo_unitario_cents }] }
-- p_id null = novo (idempotente pela chave); senão substitui o rascunho.
create or replace function public.fn_estoque_pedido_salvar(p_org uuid, p_id uuid, p_dados jsonb)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_id uuid := p_id;
  v_chave uuid := (p_dados ->> 'idempotency_key')::uuid;
  v_fornecedor uuid := (p_dados ->> 'fornecedor_id')::uuid;
  v_numero integer;
begin
  perform public.fn_estoque_exigir_acesso(p_org, 'manager');
  if jsonb_typeof(p_dados -> 'itens') is distinct from 'array'
     or jsonb_array_length(p_dados -> 'itens') = 0
     or jsonb_array_length(p_dados -> 'itens') > 100 then
    raise exception 'estoque_pedido_sem_itens' using errcode = '23514';
  end if;
  if not exists (select 1 from public.estoque_fornecedores where id = v_fornecedor and organization_id = p_org and ativo) then
    raise exception 'estoque_fornecedor_nao_encontrado' using errcode = 'P0002';
  end if;
  if exists (
    select 1 from jsonb_array_elements(p_dados -> 'itens') i
      left join public.clinica_produtos p
        on p.id = (i ->> 'produto_id')::uuid and p.organization_id = p_org and p.arquivado_em is null
     where p.id is null
  ) then
    raise exception 'estoque_produto_nao_encontrado' using errcode = 'P0002';
  end if;

  if v_id is null then
    if v_chave is null then
      raise exception 'estoque_idempotency_key_obrigatoria' using errcode = '23514';
    end if;
    select id into v_id from public.estoque_pedidos_compra where organization_id = p_org and idempotency_key = v_chave;
    if v_id is not null then
      return jsonb_build_object('id', v_id, 'ja_existia', true);
    end if;
    perform pg_advisory_xact_lock(hashtextextended('estoque_pedido_numero:' || p_org::text, 0));
    select coalesce(max(numero), 0) + 1 into v_numero from public.estoque_pedidos_compra where organization_id = p_org;
    insert into public.estoque_pedidos_compra
      (organization_id, numero, deposito_id, fornecedor_id, previsto_para, observacao, idempotency_key, criado_por)
    values (p_org, v_numero, public.fn_estoque_deposito_padrao(p_org), v_fornecedor,
            nullif(p_dados ->> 'previsto_para', '')::date, nullif(p_dados ->> 'observacao', ''), v_chave, auth.uid())
    returning id into v_id;
  else
    update public.estoque_pedidos_compra
       set fornecedor_id = v_fornecedor,
           previsto_para = nullif(p_dados ->> 'previsto_para', '')::date,
           observacao = nullif(p_dados ->> 'observacao', ''),
           updated_at = now()
     where id = v_id and organization_id = p_org and status = 'rascunho';
    if not found then
      raise exception 'estoque_pedido_nao_editavel' using errcode = '55000';
    end if;
    delete from public.estoque_pedido_compra_itens where pedido_id = v_id;
  end if;

  insert into public.estoque_pedido_compra_itens (organization_id, pedido_id, produto_id, quantidade, custo_unitario_cents, posicao)
  select p_org, v_id, (i ->> 'produto_id')::uuid, (i ->> 'quantidade')::numeric, (i ->> 'custo_unitario_cents')::bigint, (ord - 1)::integer
    from jsonb_array_elements(p_dados -> 'itens') with ordinality as t(i, ord);

  return jsonb_build_object('id', v_id, 'ja_existia', false);
end;
$$;

revoke execute on function public.fn_estoque_pedido_salvar(uuid, uuid, jsonb) from public, anon;
grant execute on function public.fn_estoque_pedido_salvar(uuid, uuid, jsonb) to authenticated;

create or replace function public.fn_estoque_pedido_enviar(p_org uuid, p_pedido uuid)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
begin
  perform public.fn_estoque_exigir_acesso(p_org, 'manager');
  update public.estoque_pedidos_compra
     set status = 'enviado', enviado_em = now(), updated_at = now()
   where id = p_pedido and organization_id = p_org and status = 'rascunho';
  if not found then
    raise exception 'estoque_pedido_estado_invalido' using errcode = '55000';
  end if;
  return jsonb_build_object('id', p_pedido, 'status', 'enviado');
end;
$$;

revoke execute on function public.fn_estoque_pedido_enviar(uuid, uuid) from public, anon;
grant execute on function public.fn_estoque_pedido_enviar(uuid, uuid) to authenticated;

-- Cancelar: o que já foi recebido continua no estoque (correção = estorno do
-- recebimento). Cancela rascunho, enviado ou parcial; recebido não.
create or replace function public.fn_estoque_pedido_cancelar(p_org uuid, p_pedido uuid, p_motivo text)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
begin
  perform public.fn_estoque_exigir_acesso(p_org, 'manager');
  perform public.fn_estoque_exigir_motivo(p_motivo);
  update public.estoque_pedidos_compra
     set status = 'cancelado', cancelado_em = now(), cancelado_motivo = btrim(p_motivo), updated_at = now()
   where id = p_pedido and organization_id = p_org and status in ('rascunho', 'enviado', 'recebido_parcial');
  if not found then
    raise exception 'estoque_pedido_estado_invalido' using errcode = '55000';
  end if;
  return jsonb_build_object('id', p_pedido, 'status', 'cancelado');
end;
$$;

revoke execute on function public.fn_estoque_pedido_cancelar(uuid, uuid, text) from public, anon;
grant execute on function public.fn_estoque_pedido_cancelar(uuid, uuid, text) to authenticated;

-- ---------------------------------------------------------------------------
-- Status a partir do livro-razão
-- ---------------------------------------------------------------------------
create or replace function public.fn_estoque_pedido_recalcular(p_pedido uuid)
returns text
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_status text;
  v_algum boolean;
  v_todos boolean;
begin
  select status into v_status from public.estoque_pedidos_compra where id = p_pedido for update;
  if v_status is null or v_status in ('rascunho', 'cancelado') then
    return v_status;
  end if;
  select bool_or(recebido > 0), bool_and(recebido >= quantidade)
    into v_algum, v_todos
    from public.estoque_pedido_itens_recebidos where pedido_id = p_pedido;

  if v_todos then
    update public.estoque_pedidos_compra
       set status = 'recebido', recebido_em = coalesce(recebido_em, now()), updated_at = now()
     where id = p_pedido and status <> 'recebido';
    return 'recebido';
  elsif v_algum then
    update public.estoque_pedidos_compra
       set status = 'recebido_parcial', recebido_em = null, updated_at = now()
     where id = p_pedido and status <> 'recebido_parcial';
    return 'recebido_parcial';
  else
    update public.estoque_pedidos_compra
       set status = 'enviado', recebido_em = null, updated_at = now()
     where id = p_pedido and status <> 'enviado';
    return 'enviado';
  end if;
end;
$$;

revoke execute on function public.fn_estoque_pedido_recalcular(uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Receber (atendente+: `estoque.receber`)
-- ---------------------------------------------------------------------------
-- p_dados: { idempotency_key, observacao?,
--            itens: [{ item_id, quantidade, custo_unitario_cents?, lote_codigo?, validade? }] }
-- Cada item vira um movimento `compra` (custo do item ou o informado — a nota
-- pode vir diferente do combinado), com lote quando o produto controla lote.
-- Não recebe mais do que falta. Idempotente pela chave.
create or replace function public.fn_estoque_pedido_receber(p_org uuid, p_pedido uuid, p_dados jsonb)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_chave text := nullif(btrim(p_dados ->> 'idempotency_key'), '');
  v_pedido record;
  v_entrada jsonb;
  v_item record;
  v_qtd numeric;
  v_custo numeric;
  v_lote uuid;
  v_controla boolean;
  v_n integer := 0;
  v_status text;
begin
  perform public.fn_estoque_exigir_acesso(p_org, 'agent');
  if v_chave is null then
    raise exception 'estoque_idempotency_key_obrigatoria' using errcode = '23514';
  end if;

  select id, status, deposito_id into v_pedido
    from public.estoque_pedidos_compra where id = p_pedido and organization_id = p_org for update;
  if not found then
    raise exception 'estoque_pedido_nao_encontrado' using errcode = 'P0002';
  end if;
  if exists (select 1 from public.estoque_movimentos where organization_id = p_org and idempotency_key = v_chave || ':1') then
    return jsonb_build_object('id', p_pedido, 'ja_existia', true, 'status', v_pedido.status);
  end if;
  if v_pedido.status not in ('enviado', 'recebido_parcial') then
    raise exception 'estoque_pedido_estado_invalido' using errcode = '55000';
  end if;
  if jsonb_typeof(p_dados -> 'itens') is distinct from 'array' or jsonb_array_length(p_dados -> 'itens') = 0 then
    raise exception 'estoque_recebimento_vazio' using errcode = '23514';
  end if;

  for v_entrada in select * from jsonb_array_elements(p_dados -> 'itens') loop
    select r.item_id, r.produto_id, r.quantidade, r.custo_unitario_cents, r.recebido
      into v_item
      from public.estoque_pedido_itens_recebidos r
     where r.item_id = (v_entrada ->> 'item_id')::uuid and r.pedido_id = p_pedido;
    if not found then
      raise exception 'estoque_item_nao_encontrado' using errcode = 'P0002';
    end if;
    v_qtd := (v_entrada ->> 'quantidade')::numeric;
    if v_qtd is null or v_qtd <= 0 then
      raise exception 'estoque_quantidade_invalida' using errcode = '23514';
    end if;
    if v_item.recebido + v_qtd > v_item.quantidade then
      raise exception 'estoque_recebimento_excede' using errcode = '23514';
    end if;
    v_custo := coalesce((v_entrada ->> 'custo_unitario_cents')::numeric, v_item.custo_unitario_cents);
    if v_custo < 0 or v_custo > 100000000 then
      raise exception 'estoque_custo_invalido' using errcode = '23514';
    end if;

    select controla_lote into v_controla from public.clinica_produtos where id = v_item.produto_id;
    v_lote := null;
    if v_controla then
      v_lote := public.fn_estoque_lote(p_org, v_item.produto_id, v_entrada ->> 'lote_codigo', nullif(v_entrada ->> 'validade', '')::date);
    end if;

    v_n := v_n + 1;
    insert into public.estoque_movimentos
      (organization_id, deposito_id, produto_id, lote_id, tipo, quantidade, custo_unitario_cents,
       referencia_tipo, referencia_id, motivo, idempotency_key, criado_por)
    values
      (p_org, v_pedido.deposito_id, v_item.produto_id, v_lote, 'compra', v_qtd, v_custo,
       'estoque_pedido_item', v_item.item_id, nullif(btrim(coalesce(p_dados ->> 'observacao', '')), ''),
       v_chave || ':' || v_n, auth.uid());
  end loop;

  v_status := public.fn_estoque_pedido_recalcular(p_pedido);
  return jsonb_build_object('id', p_pedido, 'ja_existia', false, 'status', v_status, 'movimentos', v_n);
end;
$$;

revoke execute on function public.fn_estoque_pedido_receber(uuid, uuid, jsonb) from public, anon;
grant execute on function public.fn_estoque_pedido_receber(uuid, uuid, jsonb) to authenticated;

-- ---------------------------------------------------------------------------
-- Estorno passa a aceitar `compra`, herda a referência e recalcula o pedido
-- ---------------------------------------------------------------------------
create or replace function public.fn_estoque_estornar(p_org uuid, p_movimento uuid, p_motivo text)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v record;
  v_atual numeric;
  v_mov uuid;
  v_pedido uuid;
begin
  perform public.fn_estoque_exigir_acesso(p_org, 'manager');
  perform public.fn_estoque_exigir_motivo(p_motivo);

  select * into v from public.estoque_movimentos where id = p_movimento and organization_id = p_org;
  if not found then
    raise exception 'estoque_movimento_nao_encontrado' using errcode = 'P0002';
  end if;
  if v.tipo not in ('inicial', 'entrada', 'compra', 'ajuste', 'perda') then
    raise exception 'estoque_estorno_nao_permitido' using errcode = '55000';
  end if;
  if exists (select 1 from public.estoque_movimentos where estorna_movimento_id = p_movimento) then
    raise exception 'estoque_ja_estornado' using errcode = '55000';
  end if;

  perform 1 from public.estoque_posicoes where deposito_id = v.deposito_id and produto_id = v.produto_id for update;

  if v.quantidade > 0 then
    select coalesce(sum(quantidade), 0) into v_atual
      from public.estoque_movimentos where deposito_id = v.deposito_id and produto_id = v.produto_id;
    if v_atual - v.quantidade < 0 then
      raise exception 'estoque_saldo_insuficiente' using errcode = '23514';
    end if;
    if v.lote_id is not null then
      select coalesce(sum(quantidade), 0) into v_atual
        from public.estoque_movimentos where deposito_id = v.deposito_id and lote_id = v.lote_id;
      if v_atual - v.quantidade < 0 then
        raise exception 'estoque_saldo_insuficiente' using errcode = '23514';
      end if;
    end if;
  end if;

  begin
    insert into public.estoque_movimentos
      (organization_id, deposito_id, produto_id, lote_id, tipo, quantidade, custo_unitario_cents,
       referencia_tipo, referencia_id, motivo, estorna_movimento_id, criado_por)
    values
      (p_org, v.deposito_id, v.produto_id, v.lote_id, 'estorno', -v.quantidade,
       case when v.tipo in ('inicial', 'entrada', 'compra') then v.custo_unitario_cents end,
       v.referencia_tipo, v.referencia_id, btrim(p_motivo), v.id, auth.uid())
    returning id into v_mov;
  exception when unique_violation then
    raise exception 'estoque_ja_estornado' using errcode = '55000';
  end;

  if v.referencia_tipo = 'estoque_pedido_item' then
    select pedido_id into v_pedido from public.estoque_pedido_compra_itens where id = v.referencia_id;
    if v_pedido is not null then
      perform public.fn_estoque_pedido_recalcular(v_pedido);
    end if;
  end if;

  return public.fn_estoque_resposta(v_mov, false);
end;
$$;

revoke execute on function public.fn_estoque_estornar(uuid, uuid, text) from public, anon;
grant execute on function public.fn_estoque_estornar(uuid, uuid, text) to authenticated;
