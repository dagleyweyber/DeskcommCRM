-- 0229 — Módulos Clínica, Fase 2b: venda.
--
-- Spec: docs/specs/clinica/SPEC-modulo-clinica-estetica.md §3.4, §5, §7.1 (R-PAC-10),
-- §7.5 (R-DES-01). Adaptações: ADR-0002. Só ACRESCENTA tabelas e funções; em
-- tabela existente só escreve `contacts.cpf_hash/cpf_encrypted/birthdate` de quem
-- ainda não os tem, dentro da venda (CPF e nascimento são obrigatórios nela).
--
--   clinica_vendas            cabeçalho: contato, lead, origem (cópia), valores,
--                             estado, aprovação de desconto, cancelamento.
--   clinica_venda_itens       pacotes e produtos com CÓPIA do catálogo (snapshot):
--                             mudar o catálogo depois não muda venda (R-PAC-10).
--   clinica_venda_pagamentos  formas de pagamento REGISTRADAS (nada é cobrado).
--                             Parcelas são calculadas (valor, nº, 1º vencimento);
--                             viram tabela quando ganharem estado (Fase 5).
--
-- ⚠️ ESCRITA SÓ POR FUNÇÃO. As três tabelas não têm INSERT/UPDATE/DELETE para
-- `authenticated`: preço, desconto e estado saem do banco, nunca do navegador.
-- As funções são SECURITY DEFINER e conferem sessão, módulo, papel e org à mão
-- (fn_clinica_exigir_acesso). Com SECURITY INVOKER + policy de UPDATE, um gerente
-- poderia mudar o estado direto pelo PostgREST e pular a aprovação de desconto.
--
-- ⚠️ ARREDONDAMENTO (R-FIN-06) — num lugar só, aqui:
--   desconto em %  → round(subtotal × pct / 100), meio para cima (round numeric).
--   rateio entre itens → maiores restos (a soma fecha no centavo; o item nunca
--   recebe mais desconto do que vale). O TS só PREVÊ o total com a mesma conta.
--
-- Estados: aguardando_aprovacao → aguardando_contrato | confirmada | cancelada ·
--          aguardando_contrato → confirmada | cancelada.
-- Venda só de produto nasce `confirmada`; com pacote espera o contrato (2c/2d).
-- `confirmada` emite `clinica_venda.confirmada` no event_log (trigger) — o
-- handler marca o lead como ganho. O módulo não escreve em tabela do CRM.

-- ---------------------------------------------------------------------------
-- Tabelas
-- ---------------------------------------------------------------------------
create table if not exists public.clinica_vendas (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  contact_id uuid not null references public.contacts(id),
  lead_id uuid references public.crm_leads(id) on delete set null,
  vendedor_user_id uuid references auth.users(id) on delete set null,
  -- Cópia da origem do lead no momento da venda (relatório "vendas por origem"
  -- sobrevive a lead apagado/editado). DIRC: duplicação com fonte declarada.
  origem jsonb not null default '{}'::jsonb,
  status text not null
    check (status in ('aguardando_aprovacao', 'aguardando_contrato', 'confirmada', 'cancelada')),
  subtotal_cents bigint not null check (subtotal_cents >= 0),
  desconto_cents bigint not null default 0 check (desconto_cents >= 0),
  total_cents bigint not null check (total_cents >= 0),
  currency text not null default 'BRL' check (currency ~ '^[A-Z]{3}$'),
  observacoes text check (observacoes is null or char_length(observacoes) <= 1000),
  idempotency_key uuid not null,
  desconto_aprovado_por uuid references auth.users(id) on delete set null,
  desconto_aprovado_em timestamptz,
  desconto_motivo text,
  confirmada_em timestamptz,
  cancelada_em timestamptz,
  cancelada_por uuid references auth.users(id) on delete set null,
  cancelamento_motivo text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint clinica_vendas_total_fecha check (total_cents = subtotal_cents - desconto_cents),
  constraint clinica_vendas_confirmada_tem_data check (status <> 'confirmada' or confirmada_em is not null),
  constraint clinica_vendas_cancelada_tem_motivo
    check (status <> 'cancelada' or (cancelada_em is not null and char_length(btrim(coalesce(cancelamento_motivo, ''))) >= 5)),
  constraint clinica_vendas_aprovacao_tem_motivo
    check (desconto_aprovado_em is null or char_length(btrim(coalesce(desconto_motivo, ''))) >= 5)
);

comment on table public.clinica_vendas is
  'Vendas da clínica (Módulos Clínica). Escrita só por fn_clinica_criar_venda/aprovar/cancelar. Migration 0229.';

create unique index if not exists uq_clinica_vendas_idempotency
  on public.clinica_vendas (organization_id, idempotency_key);
create index if not exists idx_clinica_vendas_org_criada
  on public.clinica_vendas (organization_id, created_at desc);
create index if not exists idx_clinica_vendas_contato
  on public.clinica_vendas (organization_id, contact_id);
create index if not exists idx_clinica_vendas_lead
  on public.clinica_vendas (lead_id) where lead_id is not null;

create table if not exists public.clinica_venda_itens (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  venda_id uuid not null references public.clinica_vendas(id) on delete cascade,
  tipo text not null check (tipo in ('pacote', 'produto')),
  pacote_modelo_id uuid references public.clinica_pacote_modelos(id),
  produto_id uuid references public.clinica_produtos(id),
  descricao text not null,
  quantidade integer not null check (quantidade between 1 and 100),
  preco_unitario_cents bigint not null check (preco_unitario_cents >= 0),
  subtotal_cents bigint not null check (subtotal_cents >= 0),
  desconto_cents bigint not null default 0 check (desconto_cents >= 0),
  total_cents bigint not null check (total_cents >= 0),
  snapshot jsonb not null,
  posicao integer not null default 0,
  created_at timestamptz not null default now(),
  constraint clinica_venda_itens_ref check (
    (tipo = 'pacote' and pacote_modelo_id is not null and produto_id is null)
    or (tipo = 'produto' and produto_id is not null and pacote_modelo_id is null)
  ),
  constraint clinica_venda_itens_subtotal check (subtotal_cents = quantidade * preco_unitario_cents),
  constraint clinica_venda_itens_total check (total_cents = subtotal_cents - desconto_cents)
);

comment on table public.clinica_venda_itens is
  'Itens da venda com cópia do catálogo (snapshot, R-PAC-10). Imutáveis. Migration 0229.';

create index if not exists idx_clinica_venda_itens_venda
  on public.clinica_venda_itens (venda_id, posicao);

create table if not exists public.clinica_venda_pagamentos (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  venda_id uuid not null references public.clinica_vendas(id) on delete cascade,
  forma text not null
    check (forma in ('pix', 'cartao_credito', 'cartao_debito', 'dinheiro', 'boleto', 'outro')),
  valor_cents bigint not null check (valor_cents > 0),
  parcelas integer not null default 1 check (parcelas between 1 and 24),
  primeiro_vencimento date,
  observacao text check (observacao is null or char_length(observacao) <= 200),
  posicao integer not null default 0,
  created_at timestamptz not null default now(),
  constraint clinica_venda_pagamentos_parcelado
    check (parcelas = 1 or forma in ('cartao_credito', 'boleto', 'outro'))
);

comment on table public.clinica_venda_pagamentos is
  'Formas de pagamento registradas na venda (nada é cobrado). Imutáveis. Migration 0229.';

create index if not exists idx_clinica_venda_pagamentos_venda
  on public.clinica_venda_pagamentos (venda_id, posicao);

-- ---------------------------------------------------------------------------
-- RLS: só leitura, para quem é da org e tem o módulo. Escrita = funções.
-- ---------------------------------------------------------------------------
alter table public.clinica_vendas enable row level security;
alter table public.clinica_venda_itens enable row level security;
alter table public.clinica_venda_pagamentos enable row level security;

drop policy if exists clinica_vendas_select on public.clinica_vendas;
create policy clinica_vendas_select on public.clinica_vendas for select
  using (organization_id in (select public.fn_orgs_com_modulo('clinica_pacotes')));

drop policy if exists clinica_venda_itens_select on public.clinica_venda_itens;
create policy clinica_venda_itens_select on public.clinica_venda_itens for select
  using (organization_id in (select public.fn_orgs_com_modulo('clinica_pacotes')));

drop policy if exists clinica_venda_pagamentos_select on public.clinica_venda_pagamentos;
create policy clinica_venda_pagamentos_select on public.clinica_venda_pagamentos for select
  using (organization_id in (select public.fn_orgs_com_modulo('clinica_pacotes')));

revoke all on public.clinica_vendas from anon;
revoke all on public.clinica_venda_itens from anon;
revoke all on public.clinica_venda_pagamentos from anon;
revoke insert, update, delete on public.clinica_vendas from authenticated;
revoke insert, update, delete on public.clinica_venda_itens from authenticated;
revoke insert, update, delete on public.clinica_venda_pagamentos from authenticated;

-- ---------------------------------------------------------------------------
-- Imutabilidade (vale até para o service role)
-- ---------------------------------------------------------------------------
-- Itens e pagamentos: nunca mudam depois de gravados.
create or replace function public.fn_clinica_venda_filho_imutavel()
returns trigger
language plpgsql
set search_path to 'public'
as $$
begin
  raise exception 'clinica_venda_imutavel' using errcode = '55000';
end;
$$;

revoke execute on function public.fn_clinica_venda_filho_imutavel() from public, anon;

drop trigger if exists trg_clinica_venda_itens_imutavel on public.clinica_venda_itens;
create trigger trg_clinica_venda_itens_imutavel
  before update on public.clinica_venda_itens
  for each row execute function public.fn_clinica_venda_filho_imutavel();

drop trigger if exists trg_clinica_venda_pagamentos_imutavel on public.clinica_venda_pagamentos;
create trigger trg_clinica_venda_pagamentos_imutavel
  before update on public.clinica_venda_pagamentos
  for each row execute function public.fn_clinica_venda_filho_imutavel();

-- Cabeçalho: valores, contato e chave nunca mudam; lead só pode virar nulo (FK
-- set null); estado só anda pelas transições da máquina (§5).
create or replace function public.fn_clinica_venda_guarda()
returns trigger
language plpgsql
set search_path to 'public'
as $$
begin
  if new.organization_id is distinct from old.organization_id
     or new.contact_id is distinct from old.contact_id
     or new.subtotal_cents is distinct from old.subtotal_cents
     or new.desconto_cents is distinct from old.desconto_cents
     or new.total_cents is distinct from old.total_cents
     or new.currency is distinct from old.currency
     or new.idempotency_key is distinct from old.idempotency_key
     or new.vendedor_user_id is distinct from old.vendedor_user_id and new.vendedor_user_id is not null
     or new.origem is distinct from old.origem
     or new.created_at is distinct from old.created_at
     or (new.lead_id is distinct from old.lead_id and new.lead_id is not null) then
    raise exception 'clinica_venda_imutavel' using errcode = '55000';
  end if;

  if new.status is distinct from old.status and not (
       (old.status = 'aguardando_aprovacao' and new.status in ('aguardando_contrato', 'confirmada', 'cancelada'))
    or (old.status = 'aguardando_contrato' and new.status in ('confirmada', 'cancelada'))
  ) then
    raise exception 'clinica_venda_transicao_invalida' using errcode = '55000';
  end if;

  return new;
end;
$$;

revoke execute on function public.fn_clinica_venda_guarda() from public, anon;

drop trigger if exists trg_clinica_venda_guarda on public.clinica_vendas;
create trigger trg_clinica_venda_guarda
  before update on public.clinica_vendas
  for each row execute function public.fn_clinica_venda_guarda();

-- ---------------------------------------------------------------------------
-- Evento: venda confirmada → event_log (o handler marca o lead como ganho)
-- ---------------------------------------------------------------------------
create or replace function public.fn_clinica_venda_emite_confirmada()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $$
begin
  if new.status = 'confirmada' and (tg_op = 'INSERT' or old.status is distinct from 'confirmada') then
    insert into public.event_log (organization_id, event_type, entity_kind, entity_id, payload)
    values (
      new.organization_id,
      'clinica_venda.confirmada',
      'clinica_venda',
      new.id,
      jsonb_build_object(
        'venda_id', new.id,
        'contact_id', new.contact_id,
        'lead_id', new.lead_id,
        'vendedor_user_id', new.vendedor_user_id,
        'total_cents', new.total_cents,
        'currency', new.currency
      )
    );
  end if;
  return new;
end;
$$;

revoke execute on function public.fn_clinica_venda_emite_confirmada() from public, anon, authenticated;

drop trigger if exists trg_clinica_venda_emite_confirmada on public.clinica_vendas;
create trigger trg_clinica_venda_emite_confirmada
  after insert or update of status on public.clinica_vendas
  for each row execute function public.fn_clinica_venda_emite_confirmada();

-- ---------------------------------------------------------------------------
-- Acesso: sessão + módulo + papel. Devolve o papel efetivo.
-- ---------------------------------------------------------------------------
-- Admin da plataforma conta como dono (suporte/impersonate) — mas o MÓDULO
-- continua obrigatório, como no requireModule da API. ai_operator não vende.
create or replace function public.fn_clinica_exigir_acesso(p_org uuid, p_min text)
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
     where organization_id = p_org and module = 'clinica_pacotes' and status = 'active'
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

revoke execute on function public.fn_clinica_exigir_acesso(uuid, text) from public, anon, authenticated;

-- Limite de desconto (%) do papel. NULL = sem limite (dono). Sem linha de
-- configuração = padrões (os mesmos de CONFIG_PADRAO; invariante compara).
create or replace function public.fn_clinica_limite_desconto(p_org uuid, p_papel text)
returns numeric
language sql
stable
security definer
set search_path to 'public'
as $$
  select case p_papel
           when 'admin' then null
           when 'manager' then coalesce(c.desconto_max_pct_gerente, 20)
           else coalesce(c.desconto_max_pct_atendente, 10)
         end
    from (select 1) as um
    left join public.clinica_configuracoes c on c.organization_id = p_org;
$$;

revoke execute on function public.fn_clinica_limite_desconto(uuid, text) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Criar venda
-- ---------------------------------------------------------------------------
-- p_dados: {
--   idempotency_key, contact_id, lead_id?, observacoes?,
--   documento?: { cpf_hash, cpf_cifrado_hex, nascimento },   -- se o contato não tem
--   itens: [{ tipo: 'pacote'|'produto', ref_id, quantidade }],
--   desconto?: { tipo: 'pct'|'valor', valor },               -- valor em % ou centavos
--   pagamentos: [{ forma, valor_cents, parcelas, primeiro_vencimento? }]
-- }
-- Devolve { id, status, ja_existia }. Mesma idempotency_key → mesma venda.
create or replace function public.fn_clinica_criar_venda(p_org uuid, p_dados jsonb)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_papel text;
  v_uid uuid := auth.uid();
  v_chave uuid;
  v_existente record;
  v_contato record;
  v_lead record;
  v_lead_id uuid;
  v_origem jsonb := '{}'::jsonb;
  v_cpf_hash text;
  v_cpf_cifrado bytea;
  v_nasc date;
  v_item jsonb;
  v_qtd integer;
  v_preco bigint;
  v_linha jsonb;
  v_linhas jsonb := '[]'::jsonb;
  v_reg record;
  v_subtotal bigint := 0;
  v_desconto bigint := 0;
  v_total bigint;
  v_desc_tipo text;
  v_desc_valor numeric;
  v_limite numeric;
  v_tem_pacote boolean := false;
  v_status text;
  v_venda_id uuid;
  v_pag jsonb;
  v_soma_pag bigint := 0;
  v_constraint text;
begin
  v_papel := public.fn_clinica_exigir_acesso(p_org, 'agent');

  begin
    v_chave := (p_dados ->> 'idempotency_key')::uuid;
  exception when others then
    v_chave := null;
  end;
  if v_chave is null then
    raise exception 'clinica_venda_sem_chave' using errcode = '22023';
  end if;

  select id, status into v_existente
    from public.clinica_vendas
   where organization_id = p_org and idempotency_key = v_chave;
  if found then
    return jsonb_build_object('id', v_existente.id, 'status', v_existente.status, 'ja_existia', true);
  end if;

  -- Contato (trava a linha: duas vendas simultâneas não gravam CPF em corrida)
  select id, cpf_hash, birthdate, is_anonymized, is_merged_into
    into v_contato
    from public.contacts
   where id = (p_dados ->> 'contact_id')::uuid and organization_id = p_org
   for update;
  if not found or v_contato.is_anonymized or v_contato.is_merged_into is not null then
    raise exception 'clinica_venda_contato_invalido' using errcode = 'P0002';
  end if;

  -- Documento: CPF e nascimento são obrigatórios na venda; grava no contato
  -- só o que ele ainda não tem — nunca sobrescreve.
  v_cpf_hash := nullif(p_dados #>> '{documento,cpf_hash}', '');
  v_cpf_cifrado := decode(nullif(p_dados #>> '{documento,cpf_cifrado_hex}', ''), 'hex');
  v_nasc := nullif(p_dados #>> '{documento,nascimento}', '')::date;

  if (v_cpf_hash is null) <> (v_cpf_cifrado is null) then
    raise exception 'clinica_venda_documento_incompleto' using errcode = '22023';
  end if;
  if v_cpf_hash is not null and v_contato.cpf_hash is not null and v_cpf_hash <> v_contato.cpf_hash then
    raise exception 'clinica_venda_cpf_divergente' using errcode = '23514';
  end if;
  if v_nasc is not null and v_contato.birthdate is not null and v_nasc <> v_contato.birthdate then
    raise exception 'clinica_venda_nascimento_divergente' using errcode = '23514';
  end if;
  if v_nasc is not null and (v_nasc > current_date or v_nasc < date '1900-01-01') then
    raise exception 'clinica_venda_nascimento_invalido' using errcode = '23514';
  end if;

  if (v_contato.cpf_hash is null and v_cpf_hash is not null)
     or (v_contato.birthdate is null and v_nasc is not null) then
    update public.contacts
       set cpf_hash = coalesce(cpf_hash, v_cpf_hash),
           cpf_encrypted = case when cpf_hash is null then v_cpf_cifrado else cpf_encrypted end,
           birthdate = coalesce(birthdate, v_nasc),
           updated_at = now()
     where id = v_contato.id and organization_id = p_org;
  end if;

  if coalesce(v_contato.cpf_hash, v_cpf_hash) is null or coalesce(v_contato.birthdate, v_nasc) is null then
    raise exception 'clinica_venda_sem_documento' using errcode = '23514';
  end if;

  -- Lead: o informado (do mesmo contato) ou o aberto mais recente do contato.
  v_lead_id := nullif(p_dados ->> 'lead_id', '')::uuid;
  if v_lead_id is not null then
    select id, source, source_metadata into v_lead
      from public.crm_leads
     where id = v_lead_id and organization_id = p_org and contact_id = v_contato.id;
    if not found then
      raise exception 'clinica_venda_lead_invalido' using errcode = '23514';
    end if;
  else
    select id, source, source_metadata into v_lead
      from public.crm_leads
     where organization_id = p_org and contact_id = v_contato.id and status = 'open'
     order by updated_at desc
     limit 1;
  end if;
  if v_lead.id is not null then
    v_lead_id := v_lead.id;
    v_origem := jsonb_build_object('lead_source', v_lead.source, 'source_metadata', v_lead.source_metadata);
  end if;

  -- Itens: preço e cópia saem do catálogo, nunca do pedido.
  if jsonb_typeof(p_dados -> 'itens') is distinct from 'array'
     or jsonb_array_length(p_dados -> 'itens') = 0 then
    raise exception 'clinica_venda_sem_itens' using errcode = '23514';
  end if;
  if jsonb_array_length(p_dados -> 'itens') > 50 then
    raise exception 'clinica_venda_itens_demais' using errcode = '23514';
  end if;

  for v_item in select value from jsonb_array_elements(p_dados -> 'itens') loop
    v_qtd := coalesce((v_item ->> 'quantidade')::integer, 1);
    if v_qtd < 1 or v_qtd > 100 then
      raise exception 'clinica_venda_quantidade_invalida' using errcode = '23514';
    end if;

    if v_item ->> 'tipo' = 'pacote' then
      select m.id, m.nome, m.validade_dias, m.congelavel, m.max_congelamento_dias,
             coalesce((select sum(i.quantidade * i.preco_unitario_cents)
                         from public.clinica_pacote_modelo_itens i where i.modelo_id = m.id), 0)::bigint as preco,
             (select jsonb_agg(jsonb_build_object(
                        'event_type_id', i.event_type_id,
                        'servico', e.name,
                        'quantidade', i.quantidade,
                        'preco_unitario_cents', i.preco_unitario_cents) order by i.posicao)
                from public.clinica_pacote_modelo_itens i
                join public.calendar_event_types e on e.id = i.event_type_id
               where i.modelo_id = m.id) as itens
        into v_reg
        from public.clinica_pacote_modelos m
       where m.id = (v_item ->> 'ref_id')::uuid and m.organization_id = p_org and m.arquivado_em is null;
      if not found or v_reg.itens is null then
        raise exception 'clinica_venda_item_indisponivel' using errcode = 'P0002';
      end if;
      v_tem_pacote := true;
      v_preco := v_reg.preco;
      v_linha := jsonb_build_object(
        'tipo', 'pacote', 'pacote_modelo_id', v_reg.id, 'produto_id', null,
        'descricao', v_reg.nome, 'quantidade', v_qtd, 'preco', v_preco,
        'snapshot', jsonb_build_object(
          'modelo_id', v_reg.id, 'nome', v_reg.nome, 'validade_dias', v_reg.validade_dias,
          'congelavel', v_reg.congelavel, 'max_congelamento_dias', v_reg.max_congelamento_dias,
          'itens', v_reg.itens, 'preco_cents', v_preco));
    elsif v_item ->> 'tipo' = 'produto' then
      select p.id, p.nome, p.sku, p.ean, p.unidade, p.preco_venda_cents
        into v_reg
        from public.clinica_produtos p
       where p.id = (v_item ->> 'ref_id')::uuid and p.organization_id = p_org
         and p.arquivado_em is null and p.revenda and p.preco_venda_cents is not null;
      if not found then
        raise exception 'clinica_venda_item_indisponivel' using errcode = 'P0002';
      end if;
      v_preco := v_reg.preco_venda_cents;
      v_linha := jsonb_build_object(
        'tipo', 'produto', 'pacote_modelo_id', null, 'produto_id', v_reg.id,
        'descricao', v_reg.nome, 'quantidade', v_qtd, 'preco', v_preco,
        'snapshot', jsonb_build_object(
          'produto_id', v_reg.id, 'nome', v_reg.nome, 'sku', v_reg.sku, 'ean', v_reg.ean,
          'unidade', v_reg.unidade, 'preco_cents', v_preco));
    else
      raise exception 'clinica_venda_item_tipo_invalido' using errcode = '23514';
    end if;

    v_subtotal := v_subtotal + v_qtd * v_preco;
    v_linhas := v_linhas || jsonb_build_array(v_linha);
  end loop;

  -- Desconto (arredondamento: ver cabeçalho)
  v_desc_tipo := coalesce(p_dados #>> '{desconto,tipo}', 'valor');
  v_desc_valor := coalesce((p_dados #>> '{desconto,valor}')::numeric, 0);
  if v_desc_valor < 0 then
    raise exception 'clinica_venda_desconto_invalido' using errcode = '23514';
  end if;
  if v_desc_tipo = 'pct' then
    if v_desc_valor > 100 then
      raise exception 'clinica_venda_desconto_invalido' using errcode = '23514';
    end if;
    v_desconto := round(v_subtotal * v_desc_valor / 100)::bigint;
  elsif v_desc_tipo = 'valor' then
    if v_desc_valor <> trunc(v_desc_valor) then
      raise exception 'clinica_venda_desconto_invalido' using errcode = '23514';
    end if;
    v_desconto := v_desc_valor::bigint;
  else
    raise exception 'clinica_venda_desconto_invalido' using errcode = '23514';
  end if;
  if v_desconto > v_subtotal then
    raise exception 'clinica_venda_desconto_maior_que_total' using errcode = '23514';
  end if;
  v_total := v_subtotal - v_desconto;

  -- Limite do papel (R-DES-01): acima dele, a venda espera aprovação.
  v_limite := public.fn_clinica_limite_desconto(p_org, v_papel);

  -- Pagamentos: registrados; a soma fecha com o total.
  if v_total > 0 and (jsonb_typeof(p_dados -> 'pagamentos') is distinct from 'array'
                      or jsonb_array_length(p_dados -> 'pagamentos') = 0) then
    raise exception 'clinica_venda_sem_pagamento' using errcode = '23514';
  end if;
  if jsonb_typeof(p_dados -> 'pagamentos') = 'array' then
    if jsonb_array_length(p_dados -> 'pagamentos') > 10 then
      raise exception 'clinica_venda_pagamentos_demais' using errcode = '23514';
    end if;
    for v_pag in select value from jsonb_array_elements(p_dados -> 'pagamentos') loop
      v_soma_pag := v_soma_pag + coalesce((v_pag ->> 'valor_cents')::bigint, 0);
    end loop;
  end if;
  if v_soma_pag <> v_total then
    raise exception 'clinica_venda_pagamento_nao_fecha' using errcode = '23514';
  end if;

  v_status := case
    when v_limite is not null and v_desconto > round(v_subtotal * v_limite / 100) then 'aguardando_aprovacao'
    when v_tem_pacote then 'aguardando_contrato'
    else 'confirmada'
  end;

  begin
    insert into public.clinica_vendas (
      organization_id, contact_id, lead_id, vendedor_user_id, origem, status,
      subtotal_cents, desconto_cents, total_cents, observacoes, idempotency_key, confirmada_em
    ) values (
      p_org, v_contato.id, v_lead_id, v_uid, v_origem, v_status,
      v_subtotal, v_desconto, v_total, nullif(btrim(coalesce(p_dados ->> 'observacoes', '')), ''), v_chave,
      case when v_status = 'confirmada' then now() end
    )
    returning id into v_venda_id;
  exception when unique_violation then
    get stacked diagnostics v_constraint = constraint_name;
    if v_constraint = 'uq_clinica_vendas_idempotency' then
      select id, status into v_existente
        from public.clinica_vendas
       where organization_id = p_org and idempotency_key = v_chave;
      return jsonb_build_object('id', v_existente.id, 'status', v_existente.status, 'ja_existia', true);
    end if;
    raise;
  end;

  -- Itens, com o desconto rateado por maiores restos.
  insert into public.clinica_venda_itens (
    organization_id, venda_id, tipo, pacote_modelo_id, produto_id, descricao,
    quantidade, preco_unitario_cents, subtotal_cents, desconto_cents, total_cents, snapshot, posicao
  )
  with linhas as (
    select l, (ord - 1)::integer as posicao,
           (l ->> 'quantidade')::bigint * (l ->> 'preco')::bigint as subtotal
      from jsonb_array_elements(v_linhas) with ordinality as t(l, ord)
  ),
  base as (
    select linhas.*,
           case when v_subtotal = 0 then 0
                else floor(subtotal::numeric * v_desconto / v_subtotal)::bigint end as desc_base,
           case when v_subtotal = 0 then 0
                else mod(subtotal::numeric * v_desconto, v_subtotal) end as resto
      from linhas
  ),
  ordenado as (
    select base.*, row_number() over (order by resto desc, posicao) as rk,
           v_desconto - sum(desc_base) over () as sobra
      from base
  )
  select p_org, v_venda_id, l ->> 'tipo',
         nullif(l ->> 'pacote_modelo_id', '')::uuid, nullif(l ->> 'produto_id', '')::uuid,
         l ->> 'descricao', (l ->> 'quantidade')::integer, (l ->> 'preco')::bigint,
         subtotal,
         desc_base + case when rk <= sobra then 1 else 0 end,
         subtotal - (desc_base + case when rk <= sobra then 1 else 0 end),
         l -> 'snapshot', posicao
    from ordenado;

  if jsonb_typeof(p_dados -> 'pagamentos') = 'array' then
    insert into public.clinica_venda_pagamentos (
      organization_id, venda_id, forma, valor_cents, parcelas, primeiro_vencimento, observacao, posicao
    )
    select p_org, v_venda_id, p ->> 'forma', (p ->> 'valor_cents')::bigint,
           coalesce((p ->> 'parcelas')::integer, 1),
           nullif(p ->> 'primeiro_vencimento', '')::date,
           nullif(btrim(coalesce(p ->> 'observacao', '')), ''),
           (ord - 1)::integer
      from jsonb_array_elements(p_dados -> 'pagamentos') with ordinality as t(p, ord);
  end if;

  return jsonb_build_object('id', v_venda_id, 'status', v_status, 'ja_existia', false);
end;
$$;

revoke execute on function public.fn_clinica_criar_venda(uuid, jsonb) from public, anon;
grant execute on function public.fn_clinica_criar_venda(uuid, jsonb) to authenticated;

-- ---------------------------------------------------------------------------
-- Aprovar desconto acima do limite (R-DES-01)
-- ---------------------------------------------------------------------------
-- Gerente aprova até o limite DELE; acima disso, só o dono.
create or replace function public.fn_clinica_aprovar_desconto_venda(p_org uuid, p_venda uuid, p_motivo text)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_papel text;
  v_venda record;
  v_limite numeric;
  v_tem_pacote boolean;
  v_status text;
begin
  v_papel := public.fn_clinica_exigir_acesso(p_org, 'manager');
  if char_length(btrim(coalesce(p_motivo, ''))) < 5 then
    raise exception 'clinica_motivo_obrigatorio' using errcode = '23514';
  end if;

  select * into v_venda from public.clinica_vendas
   where id = p_venda and organization_id = p_org
   for update;
  if not found then
    raise exception 'clinica_venda_nao_encontrada' using errcode = 'P0002';
  end if;
  if v_venda.status <> 'aguardando_aprovacao' then
    raise exception 'clinica_venda_estado_invalido' using errcode = '55000';
  end if;

  v_limite := public.fn_clinica_limite_desconto(p_org, v_papel);
  if v_limite is not null and v_venda.desconto_cents > round(v_venda.subtotal_cents * v_limite / 100) then
    raise exception 'clinica_desconto_acima_do_seu_limite' using errcode = '42501';
  end if;

  select exists (select 1 from public.clinica_venda_itens where venda_id = p_venda and tipo = 'pacote')
    into v_tem_pacote;
  v_status := case when v_tem_pacote then 'aguardando_contrato' else 'confirmada' end;

  update public.clinica_vendas
     set status = v_status,
         desconto_aprovado_por = auth.uid(),
         desconto_aprovado_em = now(),
         desconto_motivo = btrim(p_motivo),
         confirmada_em = case when v_status = 'confirmada' then now() else confirmada_em end,
         updated_at = now()
   where id = p_venda and organization_id = p_org;

  return jsonb_build_object('id', p_venda, 'status', v_status);
end;
$$;

revoke execute on function public.fn_clinica_aprovar_desconto_venda(uuid, uuid, text) from public, anon;
grant execute on function public.fn_clinica_aprovar_desconto_venda(uuid, uuid, text) to authenticated;

-- ---------------------------------------------------------------------------
-- Cancelar venda ainda não confirmada (confirmada → distrato, fase futura)
-- ---------------------------------------------------------------------------
create or replace function public.fn_clinica_cancelar_venda(p_org uuid, p_venda uuid, p_motivo text)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_status text;
begin
  perform public.fn_clinica_exigir_acesso(p_org, 'manager');
  if char_length(btrim(coalesce(p_motivo, ''))) < 5 then
    raise exception 'clinica_motivo_obrigatorio' using errcode = '23514';
  end if;

  select status into v_status from public.clinica_vendas
   where id = p_venda and organization_id = p_org
   for update;
  if not found then
    raise exception 'clinica_venda_nao_encontrada' using errcode = 'P0002';
  end if;
  if v_status not in ('aguardando_aprovacao', 'aguardando_contrato') then
    raise exception 'clinica_venda_estado_invalido' using errcode = '55000';
  end if;

  update public.clinica_vendas
     set status = 'cancelada',
         cancelada_em = now(),
         cancelada_por = auth.uid(),
         cancelamento_motivo = btrim(p_motivo),
         updated_at = now()
   where id = p_venda and organization_id = p_org;

  return jsonb_build_object('id', p_venda, 'status', 'cancelada');
end;
$$;

revoke execute on function public.fn_clinica_cancelar_venda(uuid, uuid, text) from public, anon;
grant execute on function public.fn_clinica_cancelar_venda(uuid, uuid, text) to authenticated;
