-- 0241 — Módulos Clínica, Fase 4b: saídas automáticas do estoque.
--
-- Spec §3.7, R-EST-01/02/03/04. ADR-0005 (com adendo da 4a): o estoque NÃO é
-- chamado por vendas nem por pacotes — eles PUBLICAM fatos no event_log e os
-- handlers do estoque (lib/clinica/estoque/baixas.handler.ts) chamam as funções
-- daqui. Idempotência no banco: a chave de cada baixa é derivada do documento
-- de origem, então reprocessar o evento não baixa duas vezes.
--
--   Venda de produto confirmada  → `clinica_venda.produtos_confirmados` (trigger
--       ADIADO para o fim da transação: a venda nasce antes dos itens, e um
--       trigger comum veria a venda sem itens) → baixa `venda` por item.
--       Sem saldo: a venda NÃO é barrada — o saldo fica negativo e a tela da
--       venda avisa antes (decisão do dono do produto, R-EST-02 "permitir com alerta").
--   Sessão confirmada (realizada) → `clinica_sessao.confirmada` → baixa `consumo`
--       dos insumos da FICHA TÉCNICA do serviço (R-EST-03).
--   Sessão confirmada depois estornada → `clinica_sessao.estornada` → estorno
--       dos consumos dela (o insumo volta).
--
--   FEFO (R-EST-04): produto com lote sai do lote que vence primeiro; lote
--   vencido não sai. O que faltar (sem saldo, ou só lote vencido) sai SEM lote —
--   a posição do produto fica negativa e o saldo dos lotes continua verdadeiro.
--
--   estoque_fichas_tecnicas  insumos por sessão de cada serviço. O serviço é o
--       calendar_event_types da Agenda (ADR-0002 A11: o catálogo de serviços) —
--       FK permitida pelo adendo da 4b ao ADR-0005, ao lado de clinica_produtos.
--
-- Eventos só são emitidos para org com o módulo `clinica_estoque` ativo: as
-- outras não ganham linhas no event_log.

-- ---------------------------------------------------------------------------
-- 1. Venda/consumo podem sair sem lote (o que faltou no FEFO)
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
  elsif v_controla_lote and new.tipo not in ('venda', 'consumo', 'estorno') then
    -- Venda/consumo sem lote = o que faltou no FEFO (sem saldo ou só lote vencido);
    -- o estorno dele volta igual, sem lote.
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
-- 2. Ficha técnica
-- ---------------------------------------------------------------------------
create table if not exists public.estoque_fichas_tecnicas (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  event_type_id uuid not null references public.calendar_event_types(id) on delete cascade,
  produto_id uuid not null references public.clinica_produtos(id),
  quantidade numeric(14,3) not null check (quantidade > 0 and quantidade <= 100000),
  posicao integer not null default 0,
  updated_by uuid references auth.users(id) on delete set null,
  updated_at timestamptz not null default now(),
  constraint uq_estoque_fichas_tecnicas_item unique (event_type_id, produto_id)
);

comment on table public.estoque_fichas_tecnicas is
  'Ficha técnica: insumos consumidos por sessão de cada serviço (calendar_event_types). Substituída em bloco por fn_estoque_salvar_ficha. Migration 0241.';

create index if not exists idx_estoque_fichas_tecnicas_org on public.estoque_fichas_tecnicas (organization_id, event_type_id);

alter table public.estoque_fichas_tecnicas enable row level security;

drop policy if exists estoque_fichas_tecnicas_select on public.estoque_fichas_tecnicas;
create policy estoque_fichas_tecnicas_select on public.estoque_fichas_tecnicas for select
  using (organization_id in (select public.fn_orgs_com_modulo('clinica_estoque')));

revoke all on public.estoque_fichas_tecnicas from anon;
revoke insert, update, delete on public.estoque_fichas_tecnicas from authenticated;

-- Substitui a ficha do serviço (gerente+). p_itens: [{ produto_id, quantidade }]
-- (lista vazia = serviço sem insumos). Só produto marcado como INSUMO, da org.
create or replace function public.fn_estoque_salvar_ficha(p_org uuid, p_event_type uuid, p_itens jsonb)
returns integer
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_n integer;
begin
  perform public.fn_estoque_exigir_acesso(p_org, 'manager');
  if jsonb_typeof(p_itens) is distinct from 'array' or jsonb_array_length(p_itens) > 50 then
    raise exception 'estoque_ficha_invalida' using errcode = '23514';
  end if;
  if not exists (select 1 from public.calendar_event_types where id = p_event_type and organization_id = p_org) then
    raise exception 'estoque_servico_nao_encontrado' using errcode = 'P0002';
  end if;
  if exists (
    select 1
      from jsonb_array_elements(p_itens) i
      left join public.clinica_produtos p
        on p.id = (i ->> 'produto_id')::uuid and p.organization_id = p_org and p.insumo and p.arquivado_em is null
     where p.id is null
  ) then
    raise exception 'estoque_ficha_produto_invalido' using errcode = '23514';
  end if;

  delete from public.estoque_fichas_tecnicas where event_type_id = p_event_type and organization_id = p_org;
  insert into public.estoque_fichas_tecnicas (organization_id, event_type_id, produto_id, quantidade, posicao, updated_by)
  select p_org, p_event_type, (i ->> 'produto_id')::uuid, (i ->> 'quantidade')::numeric, (ord - 1)::integer, auth.uid()
    from jsonb_array_elements(p_itens) with ordinality as t(i, ord);
  get diagnostics v_n = row_count;
  return v_n;
end;
$$;

revoke execute on function public.fn_estoque_salvar_ficha(uuid, uuid, jsonb) from public, anon;
grant execute on function public.fn_estoque_salvar_ficha(uuid, uuid, jsonb) to authenticated;

-- ---------------------------------------------------------------------------
-- 3. Baixa automática com FEFO (service role — chamada pelos handlers)
-- ---------------------------------------------------------------------------
-- p_chave identifica a baixa (ex.: 'venda:<item>', 'consumo:<sessão>:<produto>');
-- cada pedaço do FEFO grava `<chave>:<n>`. Já baixada → { ja_existia: true }.
-- Org sem o módulo → { pulado: 'modulo_inativo' } (trava 4 do ADR-0003).
create or replace function public.fn_estoque_baixar(
  p_org uuid,
  p_produto uuid,
  p_quantidade numeric,
  p_tipo text,
  p_ref_tipo text,
  p_ref_id uuid,
  p_chave text
)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_prod record;
  v_deposito uuid;
  v_resto numeric := p_quantidade;
  v_lote record;
  v_tira numeric;
  v_n integer := 0;
  v_lotes jsonb := '[]'::jsonb;
  v_saldo numeric;
begin
  if not exists (
    select 1 from public.organization_modules
     where organization_id = p_org and module = 'clinica_estoque' and status = 'active'
  ) then
    return jsonb_build_object('pulado', 'modulo_inativo');
  end if;
  if p_tipo not in ('venda', 'consumo') then
    raise exception 'estoque_tipo_invalido' using errcode = '23514';
  end if;
  if p_quantidade is null or p_quantidade <= 0 or p_quantidade > 1000000 then
    raise exception 'estoque_quantidade_invalida' using errcode = '23514';
  end if;
  if char_length(coalesce(p_chave, '')) not between 4 and 100 then
    raise exception 'estoque_idempotency_key_obrigatoria' using errcode = '23514';
  end if;

  select id, controla_lote into v_prod from public.clinica_produtos where id = p_produto and organization_id = p_org;
  if not found then
    return jsonb_build_object('pulado', 'produto_nao_encontrado');
  end if;

  v_deposito := public.fn_estoque_deposito_padrao(p_org);

  -- Trava a posição ANTES de olhar a chave e os lotes: duas entregas do mesmo
  -- evento, ou duas vendas do mesmo produto, passam uma de cada vez.
  insert into public.estoque_posicoes (deposito_id, produto_id, organization_id)
  values (v_deposito, p_produto, p_org)
  on conflict (deposito_id, produto_id) do nothing;
  perform 1 from public.estoque_posicoes where deposito_id = v_deposito and produto_id = p_produto for update;

  if exists (select 1 from public.estoque_movimentos where organization_id = p_org and idempotency_key = p_chave || ':1') then
    return jsonb_build_object('ja_existia', true);
  end if;

  if v_prod.controla_lote then
    for v_lote in
      select l.id, l.codigo, l.validade, sum(m.quantidade) as saldo
        from public.estoque_lotes l
        join public.estoque_movimentos m on m.lote_id = l.id and m.deposito_id = v_deposito
       where l.produto_id = p_produto
         and (l.validade is null or l.validade >= current_date)
       group by l.id, l.codigo, l.validade, l.created_at
      having sum(m.quantidade) > 0
       order by l.validade nulls last, l.created_at, l.id
    loop
      exit when v_resto <= 0;
      v_tira := least(v_resto, v_lote.saldo);
      v_n := v_n + 1;
      insert into public.estoque_movimentos
        (organization_id, deposito_id, produto_id, lote_id, tipo, quantidade, referencia_tipo, referencia_id, idempotency_key)
      values (p_org, v_deposito, p_produto, v_lote.id, p_tipo, -v_tira, p_ref_tipo, p_ref_id, p_chave || ':' || v_n);
      v_lotes := v_lotes || jsonb_build_object('lote', v_lote.codigo, 'quantidade', v_tira);
      v_resto := v_resto - v_tira;
    end loop;
  end if;

  if v_resto > 0 then
    v_n := v_n + 1;
    insert into public.estoque_movimentos
      (organization_id, deposito_id, produto_id, tipo, quantidade, referencia_tipo, referencia_id, idempotency_key)
    values (p_org, v_deposito, p_produto, p_tipo, -v_resto, p_ref_tipo, p_ref_id, p_chave || ':' || v_n);
  end if;

  select quantidade into v_saldo from public.estoque_posicoes where deposito_id = v_deposito and produto_id = p_produto;
  return jsonb_build_object(
    'ja_existia', false,
    'movimentos', v_n,
    'lotes', v_lotes,
    'sem_lote', case when v_prod.controla_lote then greatest(v_resto, 0) else 0 end,
    'saldo_depois', v_saldo
  );
end;
$$;

revoke execute on function public.fn_estoque_baixar(uuid, uuid, numeric, text, text, uuid, text) from public, anon, authenticated;
grant execute on function public.fn_estoque_baixar(uuid, uuid, numeric, text, text, uuid, text) to service_role;

-- Estorna todas as baixas automáticas de um documento (ex.: sessão estornada).
-- Idempotente: o que já foi estornado é pulado (índice único do estorno).
create or replace function public.fn_estoque_estornar_referencia(p_org uuid, p_ref_tipo text, p_ref_id uuid, p_motivo text)
returns integer
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v record;
  v_n integer := 0;
begin
  perform public.fn_estoque_exigir_motivo(p_motivo);
  for v in
    select m.*
      from public.estoque_movimentos m
     where m.organization_id = p_org
       and m.referencia_tipo = p_ref_tipo
       and m.referencia_id = p_ref_id
       and m.tipo in ('venda', 'consumo')
       and not exists (select 1 from public.estoque_movimentos e where e.estorna_movimento_id = m.id)
     order by m.created_at, m.id
  loop
    perform 1 from public.estoque_posicoes where deposito_id = v.deposito_id and produto_id = v.produto_id for update;
    begin
      insert into public.estoque_movimentos
        (organization_id, deposito_id, produto_id, lote_id, tipo, quantidade, custo_unitario_cents,
         referencia_tipo, referencia_id, motivo, estorna_movimento_id)
      values
        (p_org, v.deposito_id, v.produto_id, v.lote_id, 'estorno', -v.quantidade, v.custo_unitario_cents,
         p_ref_tipo, p_ref_id, btrim(p_motivo), v.id);
      v_n := v_n + 1;
    exception when unique_violation then
      null; -- outro processo estornou no meio: já está feito.
    end;
  end loop;
  return v_n;
end;
$$;

revoke execute on function public.fn_estoque_estornar_referencia(uuid, text, uuid, text) from public, anon, authenticated;
grant execute on function public.fn_estoque_estornar_referencia(uuid, text, uuid, text) to service_role;

-- ---------------------------------------------------------------------------
-- 4. Fatos publicados pela venda e pela sessão (só org com o módulo de estoque)
-- ---------------------------------------------------------------------------
create or replace function public.fn_estoque_org_tem_modulo(p_org uuid)
returns boolean
language sql
stable
security definer
set search_path to 'public'
as $$
  select exists (
    select 1 from public.organization_modules
     where organization_id = p_org and module = 'clinica_estoque' and status = 'active'
  );
$$;

revoke execute on function public.fn_estoque_org_tem_modulo(uuid) from public, anon, authenticated;

-- Venda: trigger ADIADO (constraint trigger, fim da transação) — quando roda, os
-- itens já existem. Venda só de pacote não publica nada.
create or replace function public.fn_clinica_venda_emite_produtos()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_itens jsonb;
begin
  if new.status <> 'confirmada' or (tg_op = 'UPDATE' and old.status = 'confirmada') then
    return null;
  end if;
  -- Releitura: o trigger adiado vê a linha do momento do evento; o que vale é o
  -- estado no fim da transação.
  if not exists (select 1 from public.clinica_vendas where id = new.id and status = 'confirmada') then
    return null;
  end if;
  if not public.fn_estoque_org_tem_modulo(new.organization_id) then
    return null;
  end if;
  select coalesce(jsonb_agg(jsonb_build_object('item_id', i.id, 'produto_id', i.produto_id, 'quantidade', i.quantidade)
                            order by i.posicao), '[]'::jsonb)
    into v_itens
    from public.clinica_venda_itens i
   where i.venda_id = new.id and i.tipo = 'produto';
  if jsonb_array_length(v_itens) = 0 then
    return null;
  end if;
  -- Uma vez por venda, mesmo que o trigger dispare duas vezes na transação.
  if exists (
    select 1 from public.event_log
     where organization_id = new.organization_id
       and event_type = 'clinica_venda.produtos_confirmados'
       and entity_id = new.id
  ) then
    return null;
  end if;
  insert into public.event_log (organization_id, event_type, entity_kind, entity_id, payload)
  values (new.organization_id, 'clinica_venda.produtos_confirmados', 'clinica_venda', new.id,
          jsonb_build_object('venda_id', new.id, 'itens', v_itens));
  return null;
end;
$$;

revoke execute on function public.fn_clinica_venda_emite_produtos() from public, anon, authenticated;

drop trigger if exists trg_clinica_venda_emite_produtos on public.clinica_vendas;
create constraint trigger trg_clinica_venda_emite_produtos
  after insert or update of status on public.clinica_vendas
  deferrable initially deferred
  for each row execute function public.fn_clinica_venda_emite_produtos();

-- Sessão realizada confirmada → consome insumos; confirmada depois estornada →
-- devolve. (Pendente/contestada estornada nunca consumiu: nada a publicar.)
create or replace function public.fn_clinica_sessao_emite_estoque()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_servico uuid;
  v_tipo text;
begin
  if new.tipo <> 'realizada' then
    return null;
  end if;
  if new.status = 'confirmada' and (tg_op = 'INSERT' or old.status is distinct from 'confirmada') then
    v_tipo := 'clinica_sessao.confirmada';
  elsif tg_op = 'UPDATE' and new.status = 'estornada' and old.status = 'confirmada' then
    v_tipo := 'clinica_sessao.estornada';
  else
    return null;
  end if;
  if not public.fn_estoque_org_tem_modulo(new.organization_id) then
    return null;
  end if;
  select event_type_id into v_servico from public.clinica_pacote_saldos where id = new.saldo_id;
  insert into public.event_log (organization_id, event_type, entity_kind, entity_id, payload)
  values (new.organization_id, v_tipo, 'clinica_sessao', new.id,
          jsonb_build_object('sessao_id', new.id, 'event_type_id', v_servico, 'realizada_em', new.realizada_em));
  return null;
end;
$$;

revoke execute on function public.fn_clinica_sessao_emite_estoque() from public, anon, authenticated;

drop trigger if exists trg_clinica_sessao_emite_estoque on public.clinica_sessoes;
create trigger trg_clinica_sessao_emite_estoque
  after insert or update of status on public.clinica_sessoes
  for each row execute function public.fn_clinica_sessao_emite_estoque();
