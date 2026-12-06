-- 0240 — Módulos Clínica, Fase 4a: fundação do estoque (livro-razão de produtos).
--
-- Spec: docs/specs/clinica/SPEC-modulo-clinica-estetica.md §3.7, R-EST-04 (lote),
-- R-EST-07 (correção é movimento, nunca sobrescreve), R-EST-08 (custo médio
-- ponderado por depósito). ADR-0005: tabelas em `public` com prefixo `estoque_`,
-- FKs só para organizations, auth.users e o catálogo (clinica_produtos) — um
-- invariante lê o catálogo do banco e reprova FK proibida. Módulo contratado:
-- `clinica_estoque` (ADR-0003). Só ACRESCENTA: nenhuma tabela existente muda.
--
--   estoque_depositos    onde o produto está. Nesta fase, UM por org (o padrão,
--                        "Estoque da clínica"), criado na primeira entrada. A
--                        central da rede e a transferência entre unidades vêm
--                        com a camada de rede (ADR-0004).
--   estoque_lotes        lote e validade do produto que controla lote
--                        (clinica_produtos.controla_lote).
--   estoque_movimentos   LIVRO-RAZÃO: + entrada / − saída. Nunca muda nem some
--                        (grant + trigger); correção é movimento novo com motivo
--                        ou estorno (R-EST-07). Idempotente por
--                        (organization_id, idempotency_key).
--   estoque_posicoes     PROJEÇÃO por (depósito, produto): quantidade e custo
--                        médio ponderado. Atualizada pelo trigger do movimento,
--                        NA MESMA TRANSAÇÃO; ninguém escreve nela direto. O custo
--                        médio depende da ORDEM das entradas (não é uma soma), por
--                        isso vive aqui e não numa view. `fn_estoque_conferir_posicoes`
--                        compara a quantidade com a soma do livro-razão.
--   estoque_lote_saldos  view (security_invoker): saldo por lote = soma.
--
-- Saldo NEGATIVO é permitido na posição: a venda de produto sem saldo segue com
-- alerta (decisão do dono do produto para a Fase 4b). Ajuste/perda manuais, ao
-- contrário, não deixam o saldo abaixo de zero.

-- ---------------------------------------------------------------------------
-- Acesso: papel + módulo `clinica_estoque` (espelho de fn_clinica_exigir_acesso)
-- ---------------------------------------------------------------------------
create or replace function public.fn_estoque_exigir_acesso(p_org uuid, p_min text)
returns text
language plpgsql
stable
security definer
set search_path to 'public'
as $$
declare
  v_papel text;
  v_nivel int;
  v_min int;
begin
  if auth.uid() is null then
    raise exception 'clinica_sem_sessao' using errcode = '42501';
  end if;
  if not exists (
    select 1 from public.organization_modules
     where organization_id = p_org and module = 'clinica_estoque' and status = 'active'
  ) then
    raise exception 'clinica_modulo_inativo' using errcode = 'P0002';
  end if;

  if public.fn_is_platform_admin() then
    v_papel := 'admin';
  else
    v_papel := public.fn_user_role_in_org(p_org);
  end if;

  v_nivel := case v_papel when 'agent' then 2 when 'manager' then 3 when 'admin' then 4 else 0 end;
  v_min := case p_min when 'agent' then 2 when 'manager' then 3 when 'admin' then 4 else 99 end;
  if v_nivel < v_min then
    raise exception 'clinica_sem_permissao' using errcode = '42501';
  end if;
  return v_papel;
end;
$$;

revoke execute on function public.fn_estoque_exigir_acesso(uuid, text) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Tabelas
-- ---------------------------------------------------------------------------
create table if not exists public.estoque_depositos (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  nome text not null check (char_length(btrim(nome)) between 1 and 80),
  tipo text not null default 'unidade' check (tipo in ('unidade', 'central')),
  padrao boolean not null default false,
  ativo boolean not null default true,
  created_at timestamptz not null default now()
);

comment on table public.estoque_depositos is
  'Depósitos de estoque. Fase 4a: um padrão por org, criado na primeira entrada. Migration 0240.';

create unique index if not exists uq_estoque_depositos_padrao
  on public.estoque_depositos (organization_id) where padrao;

create table if not exists public.estoque_lotes (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  produto_id uuid not null references public.clinica_produtos(id),
  codigo text not null check (char_length(btrim(codigo)) between 1 and 60),
  validade date,
  created_at timestamptz not null default now()
);

comment on table public.estoque_lotes is
  'Lote (código + validade) de produto que controla lote. Imutável. Migration 0240.';

create unique index if not exists uq_estoque_lotes_codigo
  on public.estoque_lotes (organization_id, produto_id, lower(codigo));
create index if not exists idx_estoque_lotes_validade
  on public.estoque_lotes (organization_id, validade) where validade is not null;

create table if not exists public.estoque_movimentos (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  deposito_id uuid not null references public.estoque_depositos(id),
  produto_id uuid not null references public.clinica_produtos(id),
  lote_id uuid references public.estoque_lotes(id),
  tipo text not null check (tipo in (
    'inicial', 'entrada', 'compra', 'venda', 'consumo',
    'transferencia_saida', 'transferencia_entrada', 'inventario', 'perda', 'ajuste', 'estorno'
  )),
  quantidade numeric(14,3) not null check (quantidade <> 0),
  -- Entrada: custo informado. Saída: custo médio do momento (carimbado pelo
  -- trigger) — base do custo da mercadoria vendida/consumida.
  custo_unitario_cents numeric(18,4) check (custo_unitario_cents is null or custo_unitario_cents >= 0),
  -- Documento de origem SEM FK (ADR-0005): 'clinica_venda', 'clinica_sessao', …
  referencia_tipo text check (referencia_tipo is null or referencia_tipo ~ '^[a-z_]{3,40}$'),
  referencia_id uuid,
  motivo text check (motivo is null or char_length(motivo) <= 500),
  estorna_movimento_id uuid references public.estoque_movimentos(id),
  idempotency_key text check (idempotency_key is null or char_length(idempotency_key) between 8 and 120),
  criado_por uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  constraint estoque_movimentos_sinal check (
    (tipo in ('inicial', 'entrada', 'compra', 'transferencia_entrada') and quantidade > 0)
    or (tipo in ('venda', 'consumo', 'transferencia_saida', 'perda') and quantidade < 0)
    or tipo in ('inventario', 'ajuste', 'estorno')
  ),
  constraint estoque_movimentos_entrada_tem_custo
    check (tipo not in ('inicial', 'entrada', 'compra') or custo_unitario_cents is not null),
  constraint estoque_movimentos_motivo
    check (tipo not in ('ajuste', 'perda', 'inventario', 'estorno') or char_length(btrim(coalesce(motivo, ''))) >= 5),
  constraint estoque_movimentos_estorno_aponta
    check ((tipo = 'estorno') = (estorna_movimento_id is not null)),
  constraint estoque_movimentos_referencia_par
    check ((referencia_tipo is null) = (referencia_id is null))
);

comment on table public.estoque_movimentos is
  'Livro-razão do estoque (+ entrada / − saída). Nunca muda nem some (grant + trigger). Migration 0240.';

create unique index if not exists uq_estoque_movimentos_idem
  on public.estoque_movimentos (organization_id, idempotency_key) where idempotency_key is not null;
create unique index if not exists uq_estoque_movimentos_estorno
  on public.estoque_movimentos (estorna_movimento_id) where estorna_movimento_id is not null;
create index if not exists idx_estoque_movimentos_produto
  on public.estoque_movimentos (organization_id, produto_id, created_at desc);
create index if not exists idx_estoque_movimentos_deposito_produto
  on public.estoque_movimentos (deposito_id, produto_id);
create index if not exists idx_estoque_movimentos_lote
  on public.estoque_movimentos (lote_id) where lote_id is not null;
create index if not exists idx_estoque_movimentos_referencia
  on public.estoque_movimentos (organization_id, referencia_tipo, referencia_id) where referencia_id is not null;
create index if not exists idx_estoque_movimentos_org_data
  on public.estoque_movimentos (organization_id, created_at desc);

create table if not exists public.estoque_posicoes (
  deposito_id uuid not null references public.estoque_depositos(id) on delete cascade,
  produto_id uuid not null references public.clinica_produtos(id),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  quantidade numeric(14,3) not null default 0,
  custo_medio_cents numeric(18,4) not null default 0 check (custo_medio_cents >= 0),
  ultimo_movimento_em timestamptz,
  primary key (deposito_id, produto_id)
);

comment on table public.estoque_posicoes is
  'Projeção do livro-razão por depósito e produto: quantidade (= soma dos movimentos) e custo médio ponderado (R-EST-08). Escrita só pelo trigger do movimento. Migration 0240.';

create index if not exists idx_estoque_posicoes_org on public.estoque_posicoes (organization_id, produto_id);

create or replace view public.estoque_lote_saldos
with (security_invoker = true) as
select m.organization_id,
       m.deposito_id,
       m.produto_id,
       l.id as lote_id,
       l.codigo,
       l.validade,
       sum(m.quantidade)::numeric(14,3) as quantidade
  from public.estoque_movimentos m
  join public.estoque_lotes l on l.id = m.lote_id
 group by m.organization_id, m.deposito_id, m.produto_id, l.id, l.codigo, l.validade;

comment on view public.estoque_lote_saldos is
  'Saldo por lote = soma dos movimentos (security_invoker: vale a RLS de quem lê). Migration 0240.';

-- ---------------------------------------------------------------------------
-- Movimento: confere e aplica na posição (mesma transação)
-- ---------------------------------------------------------------------------
-- BEFORE INSERT: (1) tudo da MESMA org — a FK não olha a org e o service role
-- ignora a RLS; (2) lote coerente com o produto; (3) trava a posição e atualiza
-- quantidade e custo médio:
--   quantidade > 0 com custo  → média ponderada (base negativa conta como zero);
--   estorno < 0 com custo     → desfaz a média da entrada estornada;
--   demais                    → média não muda; o movimento recebe o custo médio
--                               do momento (custo da saída).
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
  elsif v_controla_lote then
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

drop trigger if exists trg_estoque_movimento_aplicar on public.estoque_movimentos;
create trigger trg_estoque_movimento_aplicar
  before insert on public.estoque_movimentos
  for each row execute function public.fn_estoque_movimento_aplicar();

-- ---------------------------------------------------------------------------
-- Imutabilidade
-- ---------------------------------------------------------------------------
-- Movimento e lote: nunca mudam; somem só na cascata da org inteira. (Não há
-- caminho que apague um depósito ou produto com movimento: as FKs sem ação
-- recusam, e produto se arquiva, não se apaga.)
create or replace function public.fn_estoque_append_only()
returns trigger
language plpgsql
set search_path to 'public'
as $$
begin
  if tg_op = 'DELETE'
     and not exists (select 1 from public.organizations o where o.id = old.organization_id) then
    return old;
  end if;
  -- Usuário apagado (FK `criado_por ... on delete set null`): a autoria vira
  -- nula e nada mais muda. Sem isto, apagar um usuário que movimentou estoque
  -- falharia aqui.
  if tg_op = 'UPDATE'
     and (to_jsonb(new) ->> 'criado_por') is null
     and (to_jsonb(new) - 'criado_por') = (to_jsonb(old) - 'criado_por') then
    return new;
  end if;
  raise exception 'estoque_registro_imutavel' using errcode = '55000';
end;
$$;

revoke execute on function public.fn_estoque_append_only() from public, anon, authenticated;

drop trigger if exists trg_estoque_movimentos_imutavel on public.estoque_movimentos;
create trigger trg_estoque_movimentos_imutavel
  before update or delete on public.estoque_movimentos
  for each row execute function public.fn_estoque_append_only();

drop trigger if exists trg_estoque_lotes_imutavel on public.estoque_lotes;
create trigger trg_estoque_lotes_imutavel
  before update or delete on public.estoque_lotes
  for each row execute function public.fn_estoque_append_only();

-- Posição: só o trigger do movimento escreve (profundidade de trigger ≥ 2: este
-- guarda roda dentro do trigger do movimento, ou da cascata da FK). Escrita
-- direta — até do service role — é recusada: a projeção não pode divergir do
-- livro-razão por um UPDATE solto.
create or replace function public.fn_estoque_posicao_guarda()
returns trigger
language plpgsql
set search_path to 'public'
as $$
begin
  if pg_trigger_depth() < 2 then
    raise exception 'estoque_posicao_so_por_movimento' using errcode = '55000';
  end if;
  if tg_op = 'DELETE' then
    return old;
  end if;
  return new;
end;
$$;

revoke execute on function public.fn_estoque_posicao_guarda() from public, anon, authenticated;

drop trigger if exists trg_estoque_posicao_guarda on public.estoque_posicoes;
create trigger trg_estoque_posicao_guarda
  before insert or update or delete on public.estoque_posicoes
  for each row execute function public.fn_estoque_posicao_guarda();

-- ---------------------------------------------------------------------------
-- RLS: leitura para quem tem o módulo. Escrita = funções abaixo.
-- ---------------------------------------------------------------------------
alter table public.estoque_depositos enable row level security;
alter table public.estoque_lotes enable row level security;
alter table public.estoque_movimentos enable row level security;
alter table public.estoque_posicoes enable row level security;

drop policy if exists estoque_depositos_select on public.estoque_depositos;
create policy estoque_depositos_select on public.estoque_depositos for select
  using (organization_id in (select public.fn_orgs_com_modulo('clinica_estoque')));

drop policy if exists estoque_lotes_select on public.estoque_lotes;
create policy estoque_lotes_select on public.estoque_lotes for select
  using (organization_id in (select public.fn_orgs_com_modulo('clinica_estoque')));

drop policy if exists estoque_movimentos_select on public.estoque_movimentos;
create policy estoque_movimentos_select on public.estoque_movimentos for select
  using (organization_id in (select public.fn_orgs_com_modulo('clinica_estoque')));

drop policy if exists estoque_posicoes_select on public.estoque_posicoes;
create policy estoque_posicoes_select on public.estoque_posicoes for select
  using (organization_id in (select public.fn_orgs_com_modulo('clinica_estoque')));

revoke all on public.estoque_depositos from anon;
revoke all on public.estoque_lotes from anon;
revoke all on public.estoque_movimentos from anon;
revoke all on public.estoque_posicoes from anon;
revoke all on public.estoque_lote_saldos from anon;
revoke insert, update, delete on public.estoque_depositos from authenticated;
revoke insert, update, delete on public.estoque_lotes from authenticated;
revoke insert, update, delete on public.estoque_movimentos from authenticated;
revoke insert, update, delete on public.estoque_posicoes from authenticated;

-- ---------------------------------------------------------------------------
-- Funções internas
-- ---------------------------------------------------------------------------
-- Depósito padrão da org (cria na primeira vez; concorrência resolvida pelo
-- índice único parcial).
create or replace function public.fn_estoque_deposito_padrao(p_org uuid)
returns uuid
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_id uuid;
begin
  select id into v_id from public.estoque_depositos where organization_id = p_org and padrao;
  if v_id is not null then
    return v_id;
  end if;
  insert into public.estoque_depositos (organization_id, nome, tipo, padrao)
  values (p_org, 'Estoque da clínica', 'unidade', true)
  on conflict (organization_id) where padrao do nothing;
  select id into v_id from public.estoque_depositos where organization_id = p_org and padrao;
  return v_id;
end;
$$;

revoke execute on function public.fn_estoque_deposito_padrao(uuid) from public, anon, authenticated;
grant execute on function public.fn_estoque_deposito_padrao(uuid) to service_role;

-- Lote pelo código (cria se não existe). Mesmo código com validade diferente é
-- erro: o lote é físico, a validade não muda.
create or replace function public.fn_estoque_lote(p_org uuid, p_produto uuid, p_codigo text, p_validade date)
returns uuid
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v record;
begin
  if char_length(btrim(coalesce(p_codigo, ''))) = 0 then
    raise exception 'estoque_lote_obrigatorio' using errcode = '23514';
  end if;
  insert into public.estoque_lotes (organization_id, produto_id, codigo, validade)
  values (p_org, p_produto, btrim(p_codigo), p_validade)
  on conflict (organization_id, produto_id, lower(codigo)) do nothing;
  select id, validade into v
    from public.estoque_lotes
   where organization_id = p_org and produto_id = p_produto and lower(codigo) = lower(btrim(p_codigo));
  if p_validade is not null and v.validade is distinct from p_validade then
    raise exception 'estoque_lote_validade_diferente' using errcode = '23514';
  end if;
  return v.id;
end;
$$;

revoke execute on function public.fn_estoque_lote(uuid, uuid, text, date) from public, anon, authenticated;
grant execute on function public.fn_estoque_lote(uuid, uuid, text, date) to service_role;

create or replace function public.fn_estoque_exigir_motivo(p_motivo text)
returns void
language plpgsql
immutable
set search_path to 'public'
as $$
begin
  if char_length(btrim(coalesce(p_motivo, ''))) < 5 then
    raise exception 'clinica_motivo_obrigatorio' using errcode = '23514';
  end if;
end;
$$;

revoke execute on function public.fn_estoque_exigir_motivo(text) from public, anon, authenticated;

-- Resposta padrão das funções de escrita.
create or replace function public.fn_estoque_resposta(p_mov uuid, p_ja_existia boolean)
returns jsonb
language sql
stable
security definer
set search_path to 'public'
as $$
  select jsonb_build_object(
           'movimento_id', m.id,
           'ja_existia', p_ja_existia,
           'produto_id', m.produto_id,
           'quantidade', p.quantidade,
           'custo_medio_cents', p.custo_medio_cents
         )
    from public.estoque_movimentos m
    join public.estoque_posicoes p on p.deposito_id = m.deposito_id and p.produto_id = m.produto_id
   where m.id = p_mov;
$$;

revoke execute on function public.fn_estoque_resposta(uuid, boolean) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Entrada de mercadoria (atendente+: `estoque.receber`)
-- ---------------------------------------------------------------------------
-- p_dados: { produto_id, quantidade, custo_unitario_cents, lote_codigo?, validade?,
--            observacao?, idempotency_key }
-- Primeira entrada do produto no depósito = 'inicial'; as demais = 'entrada'.
-- (Entrada por pedido de compra, com fornecedor, é a Fase 4c: tipo 'compra'.)
create or replace function public.fn_estoque_entrada(p_org uuid, p_dados jsonb)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_chave text := nullif(btrim(p_dados ->> 'idempotency_key'), '');
  v_produto uuid := (p_dados ->> 'produto_id')::uuid;
  v_qtd numeric := (p_dados ->> 'quantidade')::numeric;
  v_custo numeric := (p_dados ->> 'custo_unitario_cents')::numeric;
  v_prod record;
  v_deposito uuid;
  v_lote uuid;
  v_tipo text;
  v_mov uuid;
begin
  perform public.fn_estoque_exigir_acesso(p_org, 'agent');
  if v_chave is null then
    raise exception 'estoque_idempotency_key_obrigatoria' using errcode = '23514';
  end if;
  select id into v_mov from public.estoque_movimentos where organization_id = p_org and idempotency_key = v_chave;
  if v_mov is not null then
    return public.fn_estoque_resposta(v_mov, true);
  end if;

  if v_qtd is null or v_qtd <= 0 or v_qtd > 1000000 then
    raise exception 'estoque_quantidade_invalida' using errcode = '23514';
  end if;
  if v_custo is null or v_custo < 0 or v_custo > 100000000 then
    raise exception 'estoque_custo_invalido' using errcode = '23514';
  end if;

  select id, controla_lote, arquivado_em into v_prod
    from public.clinica_produtos where id = v_produto and organization_id = p_org;
  if not found or v_prod.arquivado_em is not null then
    raise exception 'estoque_produto_nao_encontrado' using errcode = 'P0002';
  end if;

  v_deposito := public.fn_estoque_deposito_padrao(p_org);
  if v_prod.controla_lote then
    v_lote := public.fn_estoque_lote(p_org, v_produto, p_dados ->> 'lote_codigo', nullif(p_dados ->> 'validade', '')::date);
  elsif nullif(btrim(coalesce(p_dados ->> 'lote_codigo', '')), '') is not null then
    raise exception 'estoque_produto_sem_lote' using errcode = '23514';
  end if;

  v_tipo := case
    when exists (select 1 from public.estoque_movimentos where deposito_id = v_deposito and produto_id = v_produto)
      then 'entrada' else 'inicial' end;

  begin
    insert into public.estoque_movimentos
      (organization_id, deposito_id, produto_id, lote_id, tipo, quantidade, custo_unitario_cents, motivo, idempotency_key, criado_por)
    values
      (p_org, v_deposito, v_produto, v_lote, v_tipo, v_qtd, v_custo,
       nullif(btrim(coalesce(p_dados ->> 'observacao', '')), ''), v_chave, auth.uid())
    returning id into v_mov;
  exception when unique_violation then
    select id into v_mov from public.estoque_movimentos where organization_id = p_org and idempotency_key = v_chave;
    if v_mov is null then
      raise;
    end if;
    return public.fn_estoque_resposta(v_mov, true);
  end;

  return public.fn_estoque_resposta(v_mov, false);
end;
$$;

revoke execute on function public.fn_estoque_entrada(uuid, jsonb) from public, anon;
grant execute on function public.fn_estoque_entrada(uuid, jsonb) to authenticated;

-- ---------------------------------------------------------------------------
-- Ajuste e perda (gerente+: `estoque.ajustar`; motivo obrigatório — R-EST-07)
-- ---------------------------------------------------------------------------
-- p_dados: { produto_id, lote_id?, quantidade (±), tipo: 'ajuste'|'perda', motivo, idempotency_key }
-- Saída manual não deixa produto nem lote abaixo de zero.
create or replace function public.fn_estoque_ajustar(p_org uuid, p_dados jsonb)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_chave text := nullif(btrim(p_dados ->> 'idempotency_key'), '');
  v_produto uuid := (p_dados ->> 'produto_id')::uuid;
  v_lote uuid := nullif(p_dados ->> 'lote_id', '')::uuid;
  v_qtd numeric := (p_dados ->> 'quantidade')::numeric;
  v_tipo text := p_dados ->> 'tipo';
  v_motivo text := p_dados ->> 'motivo';
  v_deposito uuid;
  v_atual numeric;
  v_mov uuid;
begin
  perform public.fn_estoque_exigir_acesso(p_org, 'manager');
  perform public.fn_estoque_exigir_motivo(v_motivo);
  if v_chave is null then
    raise exception 'estoque_idempotency_key_obrigatoria' using errcode = '23514';
  end if;
  select id into v_mov from public.estoque_movimentos where organization_id = p_org and idempotency_key = v_chave;
  if v_mov is not null then
    return public.fn_estoque_resposta(v_mov, true);
  end if;

  if v_tipo is null or v_tipo not in ('ajuste', 'perda') then
    raise exception 'estoque_tipo_invalido' using errcode = '23514';
  end if;
  if v_qtd is null or v_qtd = 0 or abs(v_qtd) > 1000000 or (v_tipo = 'perda' and v_qtd > 0) then
    raise exception 'estoque_quantidade_invalida' using errcode = '23514';
  end if;
  if not exists (select 1 from public.clinica_produtos where id = v_produto and organization_id = p_org) then
    raise exception 'estoque_produto_nao_encontrado' using errcode = 'P0002';
  end if;

  v_deposito := public.fn_estoque_deposito_padrao(p_org);

  -- Trava a posição antes de ler o saldo: dois ajustes simultâneos não passam
  -- ambos pela checagem.
  perform 1 from public.estoque_posicoes where deposito_id = v_deposito and produto_id = v_produto for update;

  if v_qtd < 0 then
    select coalesce(sum(quantidade), 0) into v_atual
      from public.estoque_movimentos where deposito_id = v_deposito and produto_id = v_produto;
    if v_atual + v_qtd < 0 then
      raise exception 'estoque_saldo_insuficiente' using errcode = '23514';
    end if;
    if v_lote is not null then
      select coalesce(sum(quantidade), 0) into v_atual
        from public.estoque_movimentos where deposito_id = v_deposito and lote_id = v_lote;
      if v_atual + v_qtd < 0 then
        raise exception 'estoque_saldo_insuficiente' using errcode = '23514';
      end if;
    end if;
  end if;

  begin
    insert into public.estoque_movimentos
      (organization_id, deposito_id, produto_id, lote_id, tipo, quantidade, motivo, idempotency_key, criado_por)
    values (p_org, v_deposito, v_produto, v_lote, v_tipo, v_qtd, btrim(v_motivo), v_chave, auth.uid())
    returning id into v_mov;
  exception when unique_violation then
    select id into v_mov from public.estoque_movimentos where organization_id = p_org and idempotency_key = v_chave;
    if v_mov is null then
      raise;
    end if;
    return public.fn_estoque_resposta(v_mov, true);
  end;

  return public.fn_estoque_resposta(v_mov, false);
end;
$$;

revoke execute on function public.fn_estoque_ajustar(uuid, jsonb) from public, anon;
grant execute on function public.fn_estoque_ajustar(uuid, jsonb) to authenticated;

-- ---------------------------------------------------------------------------
-- Estorno de um movimento (gerente+: `estoque.ajustar`; motivo obrigatório)
-- ---------------------------------------------------------------------------
-- Movimento oposto, apontando o original (uma vez só: índice único). Estornar
-- uma entrada cuja mercadoria já saiu deixaria o saldo negativo: recusa.
-- Venda e consumo são estornados pelos próprios módulos (Fase 4b), não aqui.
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
begin
  perform public.fn_estoque_exigir_acesso(p_org, 'manager');
  perform public.fn_estoque_exigir_motivo(p_motivo);

  select * into v from public.estoque_movimentos where id = p_movimento and organization_id = p_org;
  if not found then
    raise exception 'estoque_movimento_nao_encontrado' using errcode = 'P0002';
  end if;
  if v.tipo not in ('inicial', 'entrada', 'ajuste', 'perda') then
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
       motivo, estorna_movimento_id, criado_por)
    values
      (p_org, v.deposito_id, v.produto_id, v.lote_id, 'estorno', -v.quantidade,
       case when v.tipo in ('inicial', 'entrada') then v.custo_unitario_cents end,
       btrim(p_motivo), v.id, auth.uid())
    returning id into v_mov;
  exception when unique_violation then
    raise exception 'estoque_ja_estornado' using errcode = '55000';
  end;

  return public.fn_estoque_resposta(v_mov, false);
end;
$$;

revoke execute on function public.fn_estoque_estornar(uuid, uuid, text) from public, anon;
grant execute on function public.fn_estoque_estornar(uuid, uuid, text) to authenticated;

-- ---------------------------------------------------------------------------
-- Conferência: posição × livro-razão (service role; usada pelo invariante e
-- por diagnóstico). Devolve só as linhas que divergem — vazio = íntegro.
-- ---------------------------------------------------------------------------
create or replace function public.fn_estoque_conferir_posicoes(p_org uuid default null)
returns table (deposito_id uuid, produto_id uuid, posicao numeric, livro numeric)
language sql
stable
security definer
set search_path to 'public'
as $$
  select coalesce(p.deposito_id, m.deposito_id),
         coalesce(p.produto_id, m.produto_id),
         coalesce(p.quantidade, 0),
         coalesce(m.soma, 0)
    from (select * from public.estoque_posicoes where p_org is null or organization_id = p_org) p
    full join (
      select deposito_id, produto_id, sum(quantidade) as soma
        from public.estoque_movimentos
       where p_org is null or organization_id = p_org
       group by deposito_id, produto_id
    ) m on m.deposito_id = p.deposito_id and m.produto_id = p.produto_id
   where coalesce(p.quantidade, 0) <> coalesce(m.soma, 0);
$$;

revoke execute on function public.fn_estoque_conferir_posicoes(uuid) from public, anon, authenticated;
grant execute on function public.fn_estoque_conferir_posicoes(uuid) to service_role;
