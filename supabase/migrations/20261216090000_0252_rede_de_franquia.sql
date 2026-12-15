-- 0252 — Rede de franquia: franqueadora (central) e franqueados acima das organizações.
--
-- ADR-0004 (rede como camada OPCIONAL acima das organizações), agora implementada
-- porque a central de estoque (Fase 4f) precisa dela. Só ACRESCENTA: nenhuma
-- tabela existente muda; org sem rede = nenhuma linha aqui, funciona como hoje.
--
--   org_networks          a rede (ex.: "B'Laser"). Nome, quem criou, arquivamento.
--   org_network_members   quem está na rede e em que papel:
--                           franchisor  = a franqueadora (a CENTRAL), uma por rede;
--                           franchisee  = franqueado.
--                         Entrar/sair é HISTÓRICO (left_at), não delete: um pedido de
--                         transferência antigo continua dizendo de qual rede veio.
--                         Uma org está em no máximo UMA rede ativa por vez.
--
-- Escrita: só pelo admin da plataforma (rota /api/v1/admin/... atrás de MFA), pelas
-- funções fn_rede_admin_* — que só o service_role executa. Leitura do app:
-- fn_rede_minha(org), que devolve o que aquela org pode ver da própria rede:
--   franqueado  → a rede e a CENTRAL (não vê os outros franqueados);
--   franqueadora→ a rede e TODOS os franqueados ativos.
-- Usuário de rede NÃO ganha acesso aos dados operacionais das lojas (ADR-0004):
-- só ao que cada módulo expõe por função própria (ex.: pedidos de transferência).

-- ---------------------------------------------------------------------------
-- Tabelas
-- ---------------------------------------------------------------------------
create table if not exists public.org_networks (
  id uuid primary key default gen_random_uuid(),
  nome text not null check (char_length(btrim(nome)) between 2 and 120),
  created_at timestamptz not null default now(),
  created_by uuid references auth.users(id) on delete set null,
  updated_at timestamptz not null default now(),
  arquivada_em timestamptz
);

comment on table public.org_networks is
  'Rede de franquia (ADR-0004): camada opcional acima das organizações. Escrita só pelo admin da plataforma. Migration 0252.';

create unique index if not exists uq_org_networks_nome
  on public.org_networks (lower(btrim(nome))) where arquivada_em is null;

create table if not exists public.org_network_members (
  id uuid primary key default gen_random_uuid(),
  network_id uuid not null references public.org_networks(id) on delete cascade,
  organization_id uuid not null references public.organizations(id) on delete cascade,
  role text not null check (role in ('franchisor', 'franchisee')),
  joined_at timestamptz not null default now(),
  joined_by uuid references auth.users(id) on delete set null,
  left_at timestamptz,
  left_by uuid references auth.users(id) on delete set null,
  constraint org_network_members_saida_depois check (left_at is null or left_at >= joined_at)
);

comment on table public.org_network_members is
  'Participação de uma organização numa rede (franchisor = central, franchisee = franqueado). Sair = left_at (histórico). Migration 0252.';

-- Uma org em no máximo uma rede ativa; uma franqueadora ativa por rede.
create unique index if not exists uq_org_network_members_org_ativa
  on public.org_network_members (organization_id) where left_at is null;
create unique index if not exists uq_org_network_members_uma_central
  on public.org_network_members (network_id) where role = 'franchisor' and left_at is null;
create index if not exists idx_org_network_members_rede
  on public.org_network_members (network_id) where left_at is null;

alter table public.org_networks enable row level security;
alter table public.org_network_members enable row level security;

-- Leitura direta: a própria participação (o que a org do usuário é na rede) e a
-- rede dela. Lista de franqueados e nome da central saem por fn_rede_minha.
drop policy if exists org_networks_select on public.org_networks;
create policy org_networks_select on public.org_networks for select
  using (
    public.fn_is_platform_admin()
    or id in (
      select m.network_id from public.org_network_members m
       where m.left_at is null and m.organization_id in (select public.fn_user_org_ids())
    )
  );

drop policy if exists org_network_members_select on public.org_network_members;
create policy org_network_members_select on public.org_network_members for select
  using (
    public.fn_is_platform_admin()
    or organization_id in (select public.fn_user_org_ids())
  );

revoke all on public.org_networks from anon;
revoke all on public.org_network_members from anon;
revoke insert, update, delete, truncate on public.org_networks from authenticated;
revoke insert, update, delete, truncate on public.org_network_members from authenticated;
grant all on public.org_networks to service_role;
grant all on public.org_network_members to service_role;

-- ---------------------------------------------------------------------------
-- Leitura interna (sem grant a authenticated): rede ativa e papel de uma org;
-- central da rede de uma org.
-- ---------------------------------------------------------------------------
create or replace function public.fn_rede_da_org(p_org uuid)
returns table (network_id uuid, role text)
language sql
stable
security definer
set search_path to 'public'
as $$
  select m.network_id, m.role
    from public.org_network_members m
    join public.org_networks n on n.id = m.network_id and n.arquivada_em is null
   where m.organization_id = p_org and m.left_at is null;
$$;

revoke execute on function public.fn_rede_da_org(uuid) from public, anon, authenticated;
grant execute on function public.fn_rede_da_org(uuid) to service_role;

create or replace function public.fn_rede_central_da_org(p_org uuid)
returns uuid
language sql
stable
security definer
set search_path to 'public'
as $$
  select c.organization_id
    from public.fn_rede_da_org(p_org) r
    join public.org_network_members c
      on c.network_id = r.network_id and c.role = 'franchisor' and c.left_at is null;
$$;

revoke execute on function public.fn_rede_central_da_org(uuid) from public, anon, authenticated;
grant execute on function public.fn_rede_central_da_org(uuid) to service_role;

-- ---------------------------------------------------------------------------
-- Leitura do app: a rede vista da org p_org (membro da org ou admin).
-- { rede: null } quando a org não está em rede nenhuma.
-- ---------------------------------------------------------------------------
create or replace function public.fn_rede_minha(p_org uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public'
as $$
declare
  v_rede record;
  v_central record;
  v_unidades jsonb := '[]'::jsonb;
begin
  if auth.uid() is null then
    raise exception 'clinica_sem_sessao' using errcode = '42501';
  end if;
  if not public.fn_is_platform_admin() and public.fn_user_role_in_org(p_org) is null then
    raise exception 'clinica_sem_permissao' using errcode = '42501';
  end if;

  select r.network_id, r.role, n.nome into v_rede
    from public.fn_rede_da_org(p_org) r
    join public.org_networks n on n.id = r.network_id;
  if not found then
    return jsonb_build_object('rede', null);
  end if;

  select o.id, o.display_name into v_central
    from public.org_network_members m
    join public.organizations o on o.id = m.organization_id
   where m.network_id = v_rede.network_id and m.role = 'franchisor' and m.left_at is null;

  if v_rede.role = 'franchisor' then
    select coalesce(jsonb_agg(jsonb_build_object('id', o.id, 'nome', o.display_name, 'desde', m.joined_at)
                              order by lower(o.display_name)), '[]'::jsonb)
      into v_unidades
      from public.org_network_members m
      join public.organizations o on o.id = m.organization_id
     where m.network_id = v_rede.network_id and m.role = 'franchisee' and m.left_at is null;
  end if;

  return jsonb_build_object(
    'rede', jsonb_build_object('id', v_rede.network_id, 'nome', v_rede.nome),
    'papel', v_rede.role,
    'central', case when v_central.id is null then null
                    else jsonb_build_object('id', v_central.id, 'nome', v_central.display_name) end,
    'unidades', v_unidades
  );
end;
$$;

revoke execute on function public.fn_rede_minha(uuid) from public, anon;
grant execute on function public.fn_rede_minha(uuid) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Escrita do admin da plataforma (service_role; a rota confere MFA e audita).
-- p_ator = usuário admin (vai para joined_by/left_by/created_by).
-- ---------------------------------------------------------------------------

-- Ganchos de saída: módulos que dependem da rede (ex.: pedidos de transferência,
-- 0253) redefinem esta função para recusar a saída enquanto houver pendência.
-- Aqui não há pendência nenhuma.
create or replace function public.fn_rede_pendencias_da_org(p_network uuid, p_org uuid)
returns text
language sql
stable
security definer
set search_path to 'public'
as $$
  select null::text;
$$;

revoke execute on function public.fn_rede_pendencias_da_org(uuid, uuid) from public, anon, authenticated;
grant execute on function public.fn_rede_pendencias_da_org(uuid, uuid) to service_role;

create or replace function public.fn_rede_admin_criar(p_nome text, p_franqueadora uuid, p_ator uuid)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_id uuid;
begin
  if char_length(btrim(coalesce(p_nome, ''))) not between 2 and 120 then
    raise exception 'rede_nome_invalido' using errcode = '23514';
  end if;
  if not exists (select 1 from public.organizations where id = p_franqueadora) then
    raise exception 'rede_org_nao_encontrada' using errcode = 'P0002';
  end if;
  if exists (select 1 from public.org_network_members where organization_id = p_franqueadora and left_at is null) then
    raise exception 'rede_org_ja_em_rede' using errcode = '23505';
  end if;
  begin
    insert into public.org_networks (nome, created_by) values (btrim(p_nome), p_ator) returning id into v_id;
  exception when unique_violation then
    raise exception 'rede_nome_em_uso' using errcode = '23505';
  end;
  begin
    insert into public.org_network_members (network_id, organization_id, role, joined_by)
    values (v_id, p_franqueadora, 'franchisor', p_ator);
  exception when unique_violation then
    raise exception 'rede_org_ja_em_rede' using errcode = '23505';
  end;
  return jsonb_build_object('id', v_id);
end;
$$;

revoke execute on function public.fn_rede_admin_criar(text, uuid, uuid) from public, anon, authenticated;
grant execute on function public.fn_rede_admin_criar(text, uuid, uuid) to service_role;

create or replace function public.fn_rede_admin_renomear(p_network uuid, p_nome text)
returns void
language plpgsql
security definer
set search_path to 'public'
as $$
begin
  if char_length(btrim(coalesce(p_nome, ''))) not between 2 and 120 then
    raise exception 'rede_nome_invalido' using errcode = '23514';
  end if;
  begin
    update public.org_networks set nome = btrim(p_nome), updated_at = now()
     where id = p_network and arquivada_em is null;
  exception when unique_violation then
    raise exception 'rede_nome_em_uso' using errcode = '23505';
  end;
  if not found then
    raise exception 'rede_nao_encontrada' using errcode = 'P0002';
  end if;
end;
$$;

revoke execute on function public.fn_rede_admin_renomear(uuid, text) from public, anon, authenticated;
grant execute on function public.fn_rede_admin_renomear(uuid, text) to service_role;

-- Inclui um franqueado. Org que já está em OUTRA rede: erro, ou — com p_mover —
-- sai de lá (conferindo as pendências) e entra aqui NA MESMA TRANSAÇÃO.
create or replace function public.fn_rede_admin_incluir(p_network uuid, p_org uuid, p_ator uuid, p_mover boolean default false)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_atual uuid;
begin
  if not exists (select 1 from public.org_networks where id = p_network and arquivada_em is null) then
    raise exception 'rede_nao_encontrada' using errcode = 'P0002';
  end if;
  if not exists (select 1 from public.organizations where id = p_org) then
    raise exception 'rede_org_nao_encontrada' using errcode = 'P0002';
  end if;
  select network_id into v_atual from public.org_network_members where organization_id = p_org and left_at is null;
  if v_atual = p_network then
    return jsonb_build_object('ja_estava', true);
  elsif v_atual is not null then
    if not coalesce(p_mover, false) then
      raise exception 'rede_org_ja_em_rede' using errcode = '23505';
    end if;
    perform public.fn_rede_admin_remover(v_atual, p_org, p_ator);
  end if;
  begin
    insert into public.org_network_members (network_id, organization_id, role, joined_by)
    values (p_network, p_org, 'franchisee', p_ator);
  exception when unique_violation then
    raise exception 'rede_org_ja_em_rede' using errcode = '23505';
  end;
  return jsonb_build_object('ja_estava', false, 'saiu_de', case when v_atual is distinct from p_network then v_atual end);
end;
$$;

revoke execute on function public.fn_rede_admin_incluir(uuid, uuid, uuid, boolean) from public, anon, authenticated;
grant execute on function public.fn_rede_admin_incluir(uuid, uuid, uuid, boolean) to service_role;

-- Tira um franqueado. A franqueadora não sai assim (a rede é dela): arquivar a rede
-- é outra decisão, fora desta fase. Pendência de módulo (pedido em andamento) trava.
create or replace function public.fn_rede_admin_remover(p_network uuid, p_org uuid, p_ator uuid)
returns void
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_membro record;
  v_pendencia text;
begin
  select * into v_membro from public.org_network_members
   where network_id = p_network and organization_id = p_org and left_at is null
   for update;
  if not found then
    raise exception 'rede_org_fora_da_rede' using errcode = 'P0002';
  end if;
  if v_membro.role = 'franchisor' then
    raise exception 'rede_central_nao_sai' using errcode = '55000';
  end if;
  v_pendencia := public.fn_rede_pendencias_da_org(p_network, p_org);
  if v_pendencia is not null then
    raise exception 'rede_org_com_pendencia' using errcode = '55000', detail = v_pendencia;
  end if;
  update public.org_network_members set left_at = now(), left_by = p_ator where id = v_membro.id;
end;
$$;

revoke execute on function public.fn_rede_admin_remover(uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function public.fn_rede_admin_remover(uuid, uuid, uuid) to service_role;
