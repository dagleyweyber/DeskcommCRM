-- 0228 — Módulos Clínica, Fase 2a: catálogo e regras da clínica.
--
-- Spec: docs/specs/clinica/SPEC-modulo-clinica-estetica.md §3.3. Adaptações:
-- ADR-0002 (A11: o SERVIÇO é o calendar_event_types da Agenda — vender e agendar
-- são o mesmo cadastro). Só ACRESCENTA: nenhuma tabela existente muda.
--
--   fn_orgs_com_modulo(módulo)   conjunto de orgs do chamador com o módulo ativo.
--       Nas policies, `organization_id in (select fn_orgs_com_modulo(..))` vira
--       subplano avaliado UMA vez por consulta — não uma chamada por linha, o
--       padrão que deixou a RLS do inbox lenta em 2026-10-30 (0207/0208).
--   clinica_configuracoes        regras da clínica (desconto por papel, validade
--       padrão do pacote, no-show, inatividade, prazo do link de assinatura).
--       Sem linha = valores padrão (os mesmos de `CONFIG_PADRAO` no TS; um
--       invariante compara os dois).
--   clinica_produtos             produtos de revenda e insumos. O Estoque (Fase 4)
--       referencia esta tabela — é a FK que o ADR-0005 permite.
--   clinica_pacote_modelos (+ _itens)  modelos de pacote: N sessões de cada
--       serviço a um preço unitário. Total = soma dos itens (calculado, não
--       guardado). Venda guarda cópia (snapshot) — editar o modelo não muda venda.
--
-- Escrita: gerente+ (catálogo) e dono (regras), com o módulo ativo. Ninguém
-- apaga pela API: arquiva (arquivado_em). Itens são substituídos em bloco pela
-- função fn_clinica_salvar_pacote_modelo (atômica, roda com a RLS de quem chama).

-- ---------------------------------------------------------------------------
-- Conjunto de orgs com módulo (para policies)
-- ---------------------------------------------------------------------------
create or replace function public.fn_orgs_com_modulo(p_module text)
returns setof uuid
language sql
stable
security definer
set search_path to 'public'
as $$
  select m.organization_id
    from public.organization_modules m
   where m.module = p_module
     and m.status = 'active'
     and (
       public.fn_is_platform_admin()
       or m.organization_id in (select public.fn_user_org_ids())
     );
$$;

comment on function public.fn_orgs_com_modulo(text) is
  'Orgs com o módulo ativo de que o chamador é membro (todas, para admin da plataforma). Para policies: avaliada uma vez por consulta. Migration 0228.';

revoke execute on function public.fn_orgs_com_modulo(text) from public, anon;
grant execute on function public.fn_orgs_com_modulo(text) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Regras da clínica
-- ---------------------------------------------------------------------------
create table if not exists public.clinica_configuracoes (
  organization_id uuid primary key references public.organizations(id) on delete cascade,
  desconto_max_pct_atendente numeric(5,2) not null default 10
    check (desconto_max_pct_atendente between 0 and 100),
  desconto_max_pct_gerente numeric(5,2) not null default 20
    check (desconto_max_pct_gerente between 0 and 100),
  validade_pacote_dias_padrao integer not null default 365
    check (validade_pacote_dias_padrao between 1 and 3650),
  inativo_apos_dias integer not null default 90
    check (inativo_apos_dias between 1 and 3650),
  noshow_consome_sessao boolean not null default false,
  contrato_link_validade_horas integer not null default 72
    check (contrato_link_validade_horas between 1 and 720),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users(id) on delete set null,
  constraint clinica_configuracoes_gerente_ge_atendente
    check (desconto_max_pct_gerente >= desconto_max_pct_atendente)
);

comment on table public.clinica_configuracoes is
  'Regras da clínica (Módulos Clínica). Sem linha = padrão de CONFIG_PADRAO (lib/clinica/catalogo). Migration 0228.';

alter table public.clinica_configuracoes enable row level security;

drop policy if exists clinica_configuracoes_select on public.clinica_configuracoes;
create policy clinica_configuracoes_select on public.clinica_configuracoes for select
  using (organization_id in (select public.fn_orgs_com_modulo('clinica_pacotes')));

drop policy if exists clinica_configuracoes_insert on public.clinica_configuracoes;
create policy clinica_configuracoes_insert on public.clinica_configuracoes for insert
  with check (
    organization_id in (select public.fn_orgs_com_modulo('clinica_pacotes'))
    and (public.fn_is_platform_admin() or public.fn_role_at_least(organization_id, 'admin'))
  );

drop policy if exists clinica_configuracoes_update on public.clinica_configuracoes;
create policy clinica_configuracoes_update on public.clinica_configuracoes for update
  using (
    organization_id in (select public.fn_orgs_com_modulo('clinica_pacotes'))
    and (public.fn_is_platform_admin() or public.fn_role_at_least(organization_id, 'admin'))
  )
  with check (
    organization_id in (select public.fn_orgs_com_modulo('clinica_pacotes'))
    and (public.fn_is_platform_admin() or public.fn_role_at_least(organization_id, 'admin'))
  );

revoke all on public.clinica_configuracoes from anon;
revoke delete on public.clinica_configuracoes from authenticated;

-- ---------------------------------------------------------------------------
-- Produtos (revenda e insumo)
-- ---------------------------------------------------------------------------
create table if not exists public.clinica_produtos (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  nome text not null check (char_length(btrim(nome)) between 1 and 120),
  sku text check (sku is null or char_length(btrim(sku)) between 1 and 60),
  ean text check (ean is null or ean ~ '^[0-9]{8,14}$'),
  unidade text not null default 'un'
    check (unidade in ('un', 'ml', 'l', 'g', 'kg', 'cx', 'fr', 'amp', 'par', 'kit')),
  revenda boolean not null default false,
  insumo boolean not null default false,
  controla_lote boolean not null default false,
  preco_venda_cents bigint check (preco_venda_cents is null or preco_venda_cents >= 0),
  arquivado_em timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  created_by uuid references auth.users(id) on delete set null,
  constraint clinica_produtos_revenda_ou_insumo check (revenda or insumo),
  constraint clinica_produtos_revenda_tem_preco check (not revenda or preco_venda_cents is not null)
);

comment on table public.clinica_produtos is
  'Produtos de revenda e insumos da clínica. Lido pelos módulos Pacotes e Estoque. Migration 0228.';

create unique index if not exists uq_clinica_produtos_sku
  on public.clinica_produtos (organization_id, lower(sku))
  where sku is not null and arquivado_em is null;

create unique index if not exists uq_clinica_produtos_nome
  on public.clinica_produtos (organization_id, lower(nome))
  where arquivado_em is null;

alter table public.clinica_produtos enable row level security;

drop policy if exists clinica_produtos_select on public.clinica_produtos;
create policy clinica_produtos_select on public.clinica_produtos for select
  using (
    organization_id in (select public.fn_orgs_com_modulo('clinica_pacotes'))
    or organization_id in (select public.fn_orgs_com_modulo('clinica_estoque'))
  );

drop policy if exists clinica_produtos_insert on public.clinica_produtos;
create policy clinica_produtos_insert on public.clinica_produtos for insert
  with check (
    (organization_id in (select public.fn_orgs_com_modulo('clinica_pacotes'))
      or organization_id in (select public.fn_orgs_com_modulo('clinica_estoque')))
    and (public.fn_is_platform_admin() or public.fn_role_at_least(organization_id, 'manager'))
  );

drop policy if exists clinica_produtos_update on public.clinica_produtos;
create policy clinica_produtos_update on public.clinica_produtos for update
  using (
    (organization_id in (select public.fn_orgs_com_modulo('clinica_pacotes'))
      or organization_id in (select public.fn_orgs_com_modulo('clinica_estoque')))
    and (public.fn_is_platform_admin() or public.fn_role_at_least(organization_id, 'manager'))
  )
  with check (
    (organization_id in (select public.fn_orgs_com_modulo('clinica_pacotes'))
      or organization_id in (select public.fn_orgs_com_modulo('clinica_estoque')))
    and (public.fn_is_platform_admin() or public.fn_role_at_least(organization_id, 'manager'))
  );

revoke all on public.clinica_produtos from anon;
revoke delete on public.clinica_produtos from authenticated;

-- ---------------------------------------------------------------------------
-- Modelos de pacote
-- ---------------------------------------------------------------------------
create table if not exists public.clinica_pacote_modelos (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  nome text not null check (char_length(btrim(nome)) between 1 and 120),
  descricao text check (descricao is null or char_length(descricao) <= 1000),
  validade_dias integer not null check (validade_dias between 1 and 3650),
  congelavel boolean not null default false,
  max_congelamento_dias integer
    check (max_congelamento_dias is null or max_congelamento_dias between 1 and 365),
  arquivado_em timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  created_by uuid references auth.users(id) on delete set null,
  constraint clinica_pacote_modelos_congelamento
    check (congelavel or max_congelamento_dias is null)
);

comment on table public.clinica_pacote_modelos is
  'Modelos de pacote (N sessões de cada serviço). Total calculado dos itens; a venda guarda snapshot. Migration 0228.';

create unique index if not exists uq_clinica_pacote_modelos_nome
  on public.clinica_pacote_modelos (organization_id, lower(nome))
  where arquivado_em is null;

alter table public.clinica_pacote_modelos enable row level security;

drop policy if exists clinica_pacote_modelos_select on public.clinica_pacote_modelos;
create policy clinica_pacote_modelos_select on public.clinica_pacote_modelos for select
  using (organization_id in (select public.fn_orgs_com_modulo('clinica_pacotes')));

drop policy if exists clinica_pacote_modelos_insert on public.clinica_pacote_modelos;
create policy clinica_pacote_modelos_insert on public.clinica_pacote_modelos for insert
  with check (
    organization_id in (select public.fn_orgs_com_modulo('clinica_pacotes'))
    and (public.fn_is_platform_admin() or public.fn_role_at_least(organization_id, 'manager'))
  );

drop policy if exists clinica_pacote_modelos_update on public.clinica_pacote_modelos;
create policy clinica_pacote_modelos_update on public.clinica_pacote_modelos for update
  using (
    organization_id in (select public.fn_orgs_com_modulo('clinica_pacotes'))
    and (public.fn_is_platform_admin() or public.fn_role_at_least(organization_id, 'manager'))
  )
  with check (
    organization_id in (select public.fn_orgs_com_modulo('clinica_pacotes'))
    and (public.fn_is_platform_admin() or public.fn_role_at_least(organization_id, 'manager'))
  );

revoke all on public.clinica_pacote_modelos from anon;
revoke delete on public.clinica_pacote_modelos from authenticated;

create table if not exists public.clinica_pacote_modelo_itens (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  modelo_id uuid not null references public.clinica_pacote_modelos(id) on delete cascade,
  event_type_id uuid not null references public.calendar_event_types(id) on delete restrict,
  quantidade integer not null check (quantidade between 1 and 1000),
  preco_unitario_cents bigint not null check (preco_unitario_cents >= 0),
  posicao integer not null default 0,
  created_at timestamptz not null default now(),
  constraint uq_clinica_pacote_modelo_itens_servico unique (modelo_id, event_type_id)
);

comment on table public.clinica_pacote_modelo_itens is
  'Itens do modelo de pacote: serviço (calendar_event_types), quantidade de sessões e preço unitário. Migration 0228.';

create index if not exists idx_clinica_pacote_modelo_itens_modelo
  on public.clinica_pacote_modelo_itens (modelo_id, posicao);

-- O item, o modelo e o serviço são da MESMA org. A RLS não garante isso sozinha
-- (o service role a ignora, e a FK não olha a org): a trava fica no banco.
create or replace function public.fn_clinica_item_mesma_org()
returns trigger
language plpgsql
set search_path to 'public'
as $$
begin
  if not exists (
    select 1 from public.clinica_pacote_modelos m
     where m.id = new.modelo_id and m.organization_id = new.organization_id
  ) then
    raise exception 'clinica_item_modelo_de_outra_org' using errcode = '23514';
  end if;
  if not exists (
    select 1 from public.calendar_event_types e
     where e.id = new.event_type_id and e.organization_id = new.organization_id
  ) then
    raise exception 'clinica_item_servico_de_outra_org' using errcode = '23514';
  end if;
  return new;
end;
$$;

revoke execute on function public.fn_clinica_item_mesma_org() from public, anon;

drop trigger if exists trg_clinica_item_mesma_org on public.clinica_pacote_modelo_itens;
create trigger trg_clinica_item_mesma_org
  before insert or update on public.clinica_pacote_modelo_itens
  for each row execute function public.fn_clinica_item_mesma_org();

alter table public.clinica_pacote_modelo_itens enable row level security;

drop policy if exists clinica_pacote_modelo_itens_select on public.clinica_pacote_modelo_itens;
create policy clinica_pacote_modelo_itens_select on public.clinica_pacote_modelo_itens for select
  using (organization_id in (select public.fn_orgs_com_modulo('clinica_pacotes')));

-- Itens são substituídos em bloco ao salvar o modelo: insert e delete de gerente+.
drop policy if exists clinica_pacote_modelo_itens_insert on public.clinica_pacote_modelo_itens;
create policy clinica_pacote_modelo_itens_insert on public.clinica_pacote_modelo_itens for insert
  with check (
    organization_id in (select public.fn_orgs_com_modulo('clinica_pacotes'))
    and (public.fn_is_platform_admin() or public.fn_role_at_least(organization_id, 'manager'))
  );

drop policy if exists clinica_pacote_modelo_itens_delete on public.clinica_pacote_modelo_itens;
create policy clinica_pacote_modelo_itens_delete on public.clinica_pacote_modelo_itens for delete
  using (
    organization_id in (select public.fn_orgs_com_modulo('clinica_pacotes'))
    and (public.fn_is_platform_admin() or public.fn_role_at_least(organization_id, 'manager'))
  );

revoke all on public.clinica_pacote_modelo_itens from anon;
revoke update on public.clinica_pacote_modelo_itens from authenticated;

-- ---------------------------------------------------------------------------
-- Salvar modelo + itens numa transação (RLS de quem chama: security invoker)
-- ---------------------------------------------------------------------------
-- p_dados: { nome, descricao, validade_dias, congelavel, max_congelamento_dias,
--            itens: [{ event_type_id, quantidade, preco_unitario_cents }] }
-- Validado por Zod na rota (pacoteModeloInputSchema) antes de chegar aqui; as
-- constraints das tabelas são a segunda linha. Devolve o id do modelo.
create or replace function public.fn_clinica_salvar_pacote_modelo(
  p_org uuid,
  p_id uuid,
  p_dados jsonb
)
returns uuid
language plpgsql
security invoker
set search_path to 'public'
as $$
declare
  v_id uuid := p_id;
begin
  if jsonb_typeof(p_dados -> 'itens') is distinct from 'array'
     or jsonb_array_length(p_dados -> 'itens') = 0 then
    raise exception 'clinica_pacote_sem_itens' using errcode = '23514';
  end if;

  if v_id is null then
    insert into public.clinica_pacote_modelos
      (organization_id, nome, descricao, validade_dias, congelavel, max_congelamento_dias, created_by)
    values (
      p_org,
      btrim(p_dados ->> 'nome'),
      nullif(p_dados ->> 'descricao', ''),
      (p_dados ->> 'validade_dias')::integer,
      coalesce((p_dados ->> 'congelavel')::boolean, false),
      (p_dados ->> 'max_congelamento_dias')::integer,
      auth.uid()
    )
    returning id into v_id;
  else
    update public.clinica_pacote_modelos
       set nome = btrim(p_dados ->> 'nome'),
           descricao = nullif(p_dados ->> 'descricao', ''),
           validade_dias = (p_dados ->> 'validade_dias')::integer,
           congelavel = coalesce((p_dados ->> 'congelavel')::boolean, false),
           max_congelamento_dias = (p_dados ->> 'max_congelamento_dias')::integer,
           updated_at = now()
     where id = v_id and organization_id = p_org and arquivado_em is null;
    if not found then
      raise exception 'clinica_pacote_modelo_nao_encontrado' using errcode = 'P0002';
    end if;
    delete from public.clinica_pacote_modelo_itens where modelo_id = v_id;
  end if;

  insert into public.clinica_pacote_modelo_itens
    (organization_id, modelo_id, event_type_id, quantidade, preco_unitario_cents, posicao)
  select p_org,
         v_id,
         (item ->> 'event_type_id')::uuid,
         (item ->> 'quantidade')::integer,
         (item ->> 'preco_unitario_cents')::bigint,
         (ord - 1)::integer
    from jsonb_array_elements(p_dados -> 'itens') with ordinality as t(item, ord);

  return v_id;
end;
$$;

revoke execute on function public.fn_clinica_salvar_pacote_modelo(uuid, uuid, jsonb) from public, anon;
grant execute on function public.fn_clinica_salvar_pacote_modelo(uuid, uuid, jsonb) to authenticated, service_role;
