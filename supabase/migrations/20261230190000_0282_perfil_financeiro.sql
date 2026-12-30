-- 0282 — Perfil Financeiro: acesso exclusivo, negado por padrão
--
-- Pedido (2026-12-30): "ninguém vê sem eu liberar; acesso exclusivo para a
-- pessoa do financeiro, com o módulo Financeiro para gestão e o módulo Clínica".
-- Decisões: alcance = a REDE inteira; Clínica = tudo (como um gerente);
-- bloqueio = o resto negado no banco e na API, não só escondido.
--
-- Desenho — NEGADO POR PADRÃO. Nada no sistema passa a enxergar o papel novo:
-- ele é que fica de fora de tudo, e só os módulos o deixam entrar de propósito.
--
--   1. Papel 'financeiro' em user_organizations. Quem tem esse papel:
--        * NÃO entra em fn_user_org_ids() → as ~170 políticas de RLS que olham
--          "é membro da org" passam a negar sozinhas (conversas, leads,
--          mensagens, campanhas, agentes, configurações…);
--        * fn_role_at_least / fn_user_role_in já devolvem 0 para papel que não
--          conhecem → toda checagem por papel nega;
--        * entra em fn_orgs_com_modulo() SÓ para 'financeiro', 'clinica_pacotes'
--          e 'clinica_estoque' → as políticas dos módulos o deixam ler;
--        * nas funções de escrita dos módulos vale como 'admin' no Financeiro e
--          'manager' na Clínica/Estoque (gestão, como pedido). O valor devolvido
--          por *_exigir_acesso já é o papel traduzido, para quem chama.
--   2. Liberações pontuais fora dos módulos (o mínimo que a Clínica usa):
--        * organizations / organization_modules: ler a PRÓPRIA empresa;
--        * contacts: ler, cadastrar e atualizar PACIENTE, só em empresa com o
--          módulo clinica_pacotes. Excluir, não;
--        * calendar_event_types: ler o catálogo de serviços;
--        * crm_leads: nada. A venda acha o negócio aberto do paciente pela
--          fn_clinica_lead_aberto_do_contato (só o id/título daquele contato);
--        * emit_event: só 'contact.created' / 'contact.updated'.
--   3. Conferência financeira (0261): o perfil É a equipe financeira — vê e
--      confere. Não RESPONDE (quem responde é a gerência da loja: segregação de
--      funções) nem gerencia a equipe.
--   4. Só o admin da plataforma dá ou tira o papel (trigger de guarda). Conta
--      com o perfil é EXCLUSIVA: não pode ter outro papel em empresa nenhuma, e
--      quem já tem outro papel não recebe o perfil (trigger de exclusividade).
--   5. Atribuição por REDE (perfil_financeiro_redes): a pessoa entra em todas as
--      unidades ativas da rede; unidade que entra na rede depois ganha o vínculo
--      sozinha, unidade que sai perde (trigger em org_network_members). Vem
--      junto o acesso ao consolidado da rede (fin_rede_acesso).
--      Atribuir/revogar/listar: só service_role (rota /api/v1/admin/redes/[id]/
--      perfil-financeiro, auditada).
--
-- A barreira do app (proxy + requireRole por domínio) é a segunda camada; esta
-- migration sozinha já fecha o banco.
--
-- Rodar no SQL Editor (tem DROP CONSTRAINT). Não emite evento: pode rodar antes
-- da imagem nova (o app atual não conhece o papel e simplesmente não o usa).

begin;

-- ─── 1. Papel ────────────────────────────────────────────────────────────────

alter table public.user_organizations drop constraint user_organizations_role_check;
alter table public.user_organizations add constraint user_organizations_role_check
  check (role in ('viewer', 'agent', 'manager', 'admin', 'financeiro'));

comment on column public.user_organizations.role is
  'viewer|agent|manager|admin|financeiro. financeiro = perfil exclusivo dado só pelo admin da '
  'plataforma (0282): fica fora de fn_user_org_ids e só entra nos módulos financeiro/clínica.';

-- Membro "de verdade" da org: todos os papéis MENOS o perfil financeiro.
create or replace function public.fn_user_org_ids()
returns setof uuid
language sql
stable security definer
set search_path to 'public'
as $$
  select organization_id from public.user_organizations
   where user_id = auth.uid() and revoked_at is null and role <> 'financeiro';
$$;

-- Empresas onde o usuário tem o perfil financeiro.
create or replace function public.fn_user_org_ids_perfil_financeiro()
returns setof uuid
language sql
stable security definer
set search_path to 'public'
as $$
  select organization_id from public.user_organizations
   where user_id = auth.uid() and revoked_at is null and role = 'financeiro';
$$;
revoke all on function public.fn_user_org_ids_perfil_financeiro() from public, anon;
grant execute on function public.fn_user_org_ids_perfil_financeiro() to authenticated, service_role;

create or replace function public.fn_orgs_com_modulo(p_module text)
returns setof uuid
language sql
stable security definer
set search_path to 'public'
as $$
  select m.organization_id
    from public.organization_modules m
   where m.module = p_module
     and m.status = 'active'
     and (
       public.fn_is_platform_admin()
       or m.organization_id in (select public.fn_user_org_ids())
       or (p_module in ('financeiro', 'clinica_pacotes', 'clinica_estoque')
           and m.organization_id in (select public.fn_user_org_ids_perfil_financeiro()))
     );
$$;

-- Papel de um colega: só quem é membro de verdade da org pergunta.
create or replace function public.fn_member_role_in_org(p_user uuid, p_org uuid)
returns text
language sql
stable security definer
set search_path to 'public'
as $$
  select uo.role
    from public.user_organizations uo
   where uo.user_id = p_user
     and uo.organization_id = p_org
     and uo.revoked_at is null
     and (
       auth.uid() is null
       or public.fn_is_platform_admin()
       or p_org in (select public.fn_user_org_ids())
     )
   limit 1;
$$;

-- ─── 2. Funções de acesso dos módulos: o perfil vale como gestor ─────────────

create or replace function public.fn_fin_exigir_acesso(p_org uuid, p_min text)
returns text
language plpgsql
stable security definer
set search_path to 'public'
as $$
declare
  v_papel text;
  v_nivel int;
  v_min int;
begin
  if auth.uid() is null then
    raise exception 'fin_sem_sessao' using errcode = '42501';
  end if;
  if not exists (
    select 1 from public.organization_modules
     where organization_id = p_org and module = 'financeiro' and status = 'active'
  ) then
    raise exception 'fin_modulo_inativo' using errcode = 'P0002';
  end if;

  if public.fn_is_platform_admin() then
    v_papel := 'admin';
  else
    v_papel := public.fn_user_role_in_org(p_org);
  end if;
  -- Perfil financeiro (0282): gestão completa do módulo.
  if v_papel = 'financeiro' then
    v_papel := 'admin';
  end if;

  v_nivel := case v_papel when 'agent' then 2 when 'manager' then 3 when 'admin' then 4 else 0 end;
  v_min := case p_min when 'agent' then 2 when 'manager' then 3 when 'admin' then 4 else 99 end;
  if v_nivel < v_min then
    raise exception 'fin_sem_permissao' using errcode = '42501';
  end if;
  return v_papel;
end;
$$;

create or replace function public.fn_clinica_exigir_acesso(p_org uuid, p_min text)
returns text
language plpgsql
stable security definer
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
  -- Perfil financeiro (0282): na Clínica, o mesmo que um gerente.
  if v_papel = 'financeiro' then
    v_papel := 'manager';
  end if;

  v_nivel := case v_papel when 'agent' then 2 when 'manager' then 3 when 'admin' then 4 else 0 end;
  v_min := case p_min when 'agent' then 2 when 'manager' then 3 when 'admin' then 4 else 99 end;
  if v_nivel < v_min then
    raise exception 'clinica_sem_permissao' using errcode = '42501';
  end if;
  return v_papel;
end;
$$;

create or replace function public.fn_estoque_exigir_acesso(p_org uuid, p_min text)
returns text
language plpgsql
stable security definer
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
  -- Perfil financeiro (0282): no Estoque, o mesmo que um gerente.
  if v_papel = 'financeiro' then
    v_papel := 'manager';
  end if;

  v_nivel := case v_papel when 'agent' then 2 when 'manager' then 3 when 'admin' then 4 else 0 end;
  v_min := case p_min when 'agent' then 2 when 'manager' then 3 when 'admin' then 4 else 99 end;
  if v_nivel < v_min then
    raise exception 'clinica_sem_permissao' using errcode = '42501';
  end if;
  return v_papel;
end;
$$;

-- Conferência financeira (0261): o perfil é a equipe financeira.
create or replace function public.fn_clinica_financeiro_acesso(p_org uuid)
returns jsonb
language plpgsql
stable security definer
set search_path to 'public'
as $$
declare
  v_papel text;
  v_fin boolean;
begin
  if auth.uid() is null or not exists (
    select 1 from public.organization_modules
     where organization_id = p_org and module = 'clinica_pacotes' and status = 'active'
  ) then
    return jsonb_build_object('ver', false, 'conferir', false, 'responder', false,
                              'gerenciar_equipe', false, 'financeiro', false);
  end if;
  v_papel := coalesce(case when public.fn_is_platform_admin() then 'admin' else public.fn_user_role_in_org(p_org) end, '');

  -- Perfil financeiro (0282): vê e confere; não responde (é a gerência da loja
  -- quem responde à divergência) nem mexe na equipe.
  if v_papel = 'financeiro' then
    return jsonb_build_object('ver', true, 'conferir', true, 'responder', false,
                              'gerenciar_equipe', false, 'financeiro', true);
  end if;

  v_fin := v_papel <> '' and exists (
    select 1 from public.clinica_financeiro_membros m
     where m.organization_id = p_org and m.user_id = auth.uid()
  );
  return jsonb_build_object(
    'ver',              v_fin or v_papel in ('manager', 'admin'),
    'conferir',         v_fin or v_papel = 'admin',
    'responder',        v_papel in ('manager', 'admin'),
    'gerenciar_equipe', v_papel = 'admin',
    'financeiro',       v_fin
  );
end;
$$;

-- O negócio aberto de UM paciente, para a venda ligar ao funil. Existe para o
-- perfil financeiro não precisar de leitura em crm_leads.
create or replace function public.fn_clinica_lead_aberto_do_contato(p_org uuid, p_contact uuid)
returns table (id uuid, title text, source text)
language plpgsql
stable security definer
set search_path to 'public'
as $$
begin
  perform public.fn_clinica_exigir_acesso(p_org, 'agent');
  return query
    select l.id, l.title, l.source
      from public.crm_leads l
     where l.organization_id = p_org
       and l.contact_id = p_contact
       and l.status = 'open'
     order by l.updated_at desc
     limit 1;
end;
$$;
revoke all on function public.fn_clinica_lead_aberto_do_contato(uuid, uuid) from public, anon;
grant execute on function public.fn_clinica_lead_aberto_do_contato(uuid, uuid) to authenticated, service_role;

-- emit_event: o perfil só emite os fatos do cadastro de paciente.
create or replace function public.emit_event(
  p_event_type text,
  p_entity_kind text,
  p_entity_id uuid,
  p_payload jsonb default '{}'::jsonb,
  p_metadata jsonb default '{}'::jsonb,
  p_organization_id uuid default null::uuid
)
returns uuid
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_org_id uuid;
  v_event_id uuid;
  v_status text;
begin
  v_org_id := p_organization_id;
  if v_org_id is null then
    select organization_id into v_org_id
      from public.user_organizations
      where user_id = auth.uid() and revoked_at is null
      limit 1;
  end if;
  if v_org_id is null then
    raise exception 'emit_event: organization_id obrigatorio';
  end if;

  if auth.uid() is not null
     and not public.fn_is_platform_admin()
     and not public.fn_role_at_least(v_org_id, 'viewer')
     and not (
       p_event_type in ('contact.created', 'contact.updated')
       and v_org_id in (select public.fn_user_org_ids_perfil_financeiro())
     ) then
    raise exception 'caller_not_authorized_for_org'
      using hint = 'emit_event: caller must be an active member of the organization';
  end if;

  -- "fato" sem consumidor por doutrina (ver cabeçalho desta migration) — nasce
  -- `done` pra não inflar o backlog operacional de `pending` pra sempre.
  v_status := case
    when p_event_type in ('message.sent', 'whatsapp.chat_id_not_recognized') then 'done'
    else 'pending'
  end;

  insert into public.event_log
    (organization_id, event_type, entity_kind, entity_id, payload, metadata, status)
  values
    (v_org_id, p_event_type, p_entity_kind, p_entity_id,
     coalesce(p_payload, '{}'::jsonb),
     coalesce(p_metadata, '{}'::jsonb)
       || jsonb_build_object('emitted_at', extract(epoch from now())),
     v_status)
  returning id into v_event_id;

  return v_event_id;
end $$;

-- ─── 3. Liberações pontuais de RLS (aditivas; nomes *_perfil_financeiro) ─────

create policy orgs_select_perfil_financeiro on public.organizations
  for select to authenticated
  using (id in (select public.fn_user_org_ids_perfil_financeiro()));

create policy organization_modules_select_perfil_financeiro on public.organization_modules
  for select to authenticated
  using (organization_id in (select public.fn_user_org_ids_perfil_financeiro()));

create policy contacts_select_perfil_financeiro on public.contacts
  for select to authenticated
  using (organization_id in (select public.fn_user_org_ids_perfil_financeiro())
         and organization_id in (select public.fn_orgs_com_modulo('clinica_pacotes')));

create policy contacts_insert_perfil_financeiro on public.contacts
  for insert to authenticated
  with check (organization_id in (select public.fn_user_org_ids_perfil_financeiro())
              and organization_id in (select public.fn_orgs_com_modulo('clinica_pacotes')));

create policy contacts_update_perfil_financeiro on public.contacts
  for update to authenticated
  using (organization_id in (select public.fn_user_org_ids_perfil_financeiro())
         and organization_id in (select public.fn_orgs_com_modulo('clinica_pacotes')))
  with check (organization_id in (select public.fn_user_org_ids_perfil_financeiro())
              and organization_id in (select public.fn_orgs_com_modulo('clinica_pacotes')));

create policy calendar_event_types_select_perfil_financeiro on public.calendar_event_types
  for select to authenticated
  using (organization_id in (select public.fn_user_org_ids_perfil_financeiro())
         and organization_id in (select public.fn_orgs_com_modulo('clinica_pacotes')));

-- ─── 4. Guarda: só a plataforma mexe no papel; conta exclusiva ───────────────

create or replace function public.fn_user_org_perfil_financeiro_guarda()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_user uuid;
  v_id uuid;
  v_toca boolean;
begin
  if tg_op = 'INSERT' then
    v_user := new.user_id; v_id := new.id;
    v_toca := new.role = 'financeiro';
  elsif tg_op = 'UPDATE' then
    v_user := new.user_id; v_id := new.id;
    v_toca := old.role = 'financeiro' or new.role = 'financeiro';
  else
    v_user := old.user_id; v_id := old.id;
    v_toca := old.role = 'financeiro';
  end if;

  if v_toca and auth.uid() is not null and not public.fn_is_platform_admin() then
    raise exception 'perfil_financeiro_so_plataforma'
      using errcode = '42501',
            hint = 'O perfil Financeiro é dado e retirado só pelo administrador da plataforma.';
  end if;

  if tg_op = 'DELETE' then
    return old;
  end if;

  if new.revoked_at is null then
    -- Serializa por pessoa: duas gravações simultâneas não furam a regra.
    perform pg_advisory_xact_lock(hashtextextended('perfil_financeiro:' || v_user::text, 0));
    if new.role = 'financeiro' and exists (
      select 1 from public.user_organizations u
       where u.user_id = v_user and u.revoked_at is null
         and u.role <> 'financeiro' and u.id <> v_id
    ) then
      raise exception 'perfil_financeiro_conta_em_uso'
        using errcode = '23514',
              hint = 'Esta conta já tem outro papel. O perfil Financeiro exige uma conta exclusiva.';
    end if;
    if new.role <> 'financeiro' and exists (
      select 1 from public.user_organizations u
       where u.user_id = v_user and u.revoked_at is null
         and u.role = 'financeiro' and u.id <> v_id
    ) then
      raise exception 'perfil_financeiro_exclusivo'
        using errcode = '23514',
              hint = 'Esta conta é do perfil Financeiro e não recebe outro papel.';
    end if;
  end if;
  return new;
end;
$$;
revoke all on function public.fn_user_org_perfil_financeiro_guarda() from public, anon, authenticated;

create trigger trg_user_org_perfil_financeiro
  before insert or update or delete on public.user_organizations
  for each row execute function public.fn_user_org_perfil_financeiro_guarda();

-- ─── 5. Atribuição por rede ──────────────────────────────────────────────────

create table public.perfil_financeiro_redes (
  id uuid primary key default gen_random_uuid(),
  network_id uuid not null references public.org_networks(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  atribuido_por uuid references auth.users(id) on delete set null,
  atribuido_em timestamptz not null default now(),
  revogado_por uuid references auth.users(id) on delete set null,
  revogado_em timestamptz
);
create unique index uq_perfil_financeiro_redes_ativa
  on public.perfil_financeiro_redes (network_id, user_id) where revogado_em is null;
create index idx_perfil_financeiro_redes_user
  on public.perfil_financeiro_redes (user_id) where revogado_em is null;

alter table public.perfil_financeiro_redes enable row level security;
-- Sem política: só service_role (as funções abaixo) lê e escreve.
revoke all on public.perfil_financeiro_redes from anon, authenticated;

comment on table public.perfil_financeiro_redes is
  'Quem tem o perfil Financeiro em qual rede (0282). Fonte dos vínculos role=financeiro: '
  'fn_perfil_financeiro_reconciliar mantém user_organizations igual a isto. Escrita só service_role.';

-- Deixa os vínculos role=financeiro de UMA pessoa iguais ao que as atribuições
-- ativas dela pedem: entra em toda unidade ativa das redes atribuídas, sai das
-- demais. Só mexe em linhas role=financeiro (as que este fluxo cria).
create or replace function public.fn_perfil_financeiro_reconciliar(p_user uuid, p_ator uuid default null)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_add int := 0;
  v_rem int := 0;
begin
  perform pg_advisory_xact_lock(hashtextextended('perfil_financeiro:' || p_user::text, 0));

  with desejadas as (
    select distinct m.organization_id
      from public.perfil_financeiro_redes a
      join public.org_networks n on n.id = a.network_id and n.arquivada_em is null
      join public.org_network_members m on m.network_id = a.network_id and m.left_at is null
     where a.user_id = p_user and a.revogado_em is null
  ), gravadas as (
    insert into public.user_organizations (user_id, organization_id, role, invited_by, invited_at, accepted_at)
    select p_user, d.organization_id, 'financeiro', p_ator, now(), now()
      from desejadas d
    on conflict (user_id, organization_id) do update
       set role = 'financeiro',
           revoked_at = null,
           accepted_at = coalesce(public.user_organizations.accepted_at, now())
     where public.user_organizations.revoked_at is not null
    returning 1
  )
  select count(*) into v_add from gravadas;

  with removidas as (
    update public.user_organizations u
       set revoked_at = now()
     where u.user_id = p_user
       and u.role = 'financeiro'
       and u.revoked_at is null
       and u.organization_id not in (
         select m.organization_id
           from public.perfil_financeiro_redes a
           join public.org_networks n on n.id = a.network_id and n.arquivada_em is null
           join public.org_network_members m on m.network_id = a.network_id and m.left_at is null
          where a.user_id = p_user and a.revogado_em is null
       )
    returning 1
  )
  select count(*) into v_rem from removidas;

  return jsonb_build_object('adicionadas', v_add, 'removidas', v_rem);
end;
$$;
revoke all on function public.fn_perfil_financeiro_reconciliar(uuid, uuid) from public, anon, authenticated;
grant execute on function public.fn_perfil_financeiro_reconciliar(uuid, uuid) to service_role;

-- Unidade entrou/saiu da rede, ou a rede foi arquivada: reconcilia quem tem o
-- perfil naquela rede. Só escreve no banco (nada de HTTP em trigger).
create or replace function public.fn_perfil_financeiro_rede_mudou()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  r record;
  v_redes uuid[];
begin
  -- Um ramo por tabela: em plpgsql, citar um campo que o registro não tem
  -- (org_networks não tem network_id) quebra mesmo no ramo que não roda.
  if tg_table_name = 'org_networks' then
    v_redes := array[new.id];
  elsif tg_op = 'UPDATE' then
    v_redes := array[new.network_id, old.network_id];
  else
    v_redes := array[new.network_id];
  end if;

  for r in
    select distinct a.user_id
      from public.perfil_financeiro_redes a
     where a.revogado_em is null
       and a.network_id = any (v_redes)
  loop
    perform public.fn_perfil_financeiro_reconciliar(r.user_id, null);
  end loop;
  return null;
end;
$$;
revoke all on function public.fn_perfil_financeiro_rede_mudou() from public, anon, authenticated;

create trigger trg_perfil_financeiro_membros_rede
  after insert or update of left_at, network_id on public.org_network_members
  for each row execute function public.fn_perfil_financeiro_rede_mudou();

create trigger trg_perfil_financeiro_rede_arquivada
  after update of arquivada_em on public.org_networks
  for each row execute function public.fn_perfil_financeiro_rede_mudou();

-- Dá o perfil a uma pessoa numa rede. Só service_role (rota de admin da plataforma).
create or replace function public.fn_perfil_financeiro_atribuir(p_network uuid, p_user uuid, p_ator uuid)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_ja_tinha boolean;
  v_rec jsonb;
  v_unidades int;
begin
  perform pg_advisory_xact_lock(hashtextextended('perfil_financeiro:' || p_user::text, 0));

  if not exists (select 1 from public.org_networks where id = p_network and arquivada_em is null) then
    raise exception 'perfil_financeiro_rede_nao_encontrada' using errcode = 'P0002';
  end if;
  if not exists (select 1 from auth.users where id = p_user) then
    raise exception 'perfil_financeiro_usuario_nao_encontrado' using errcode = 'P0002';
  end if;
  if exists (select 1 from public.platform_admins where user_id = p_user and revoked_at is null) then
    raise exception 'perfil_financeiro_admin_plataforma' using errcode = '23514';
  end if;
  if exists (
    select 1 from public.user_organizations
     where user_id = p_user and revoked_at is null and role <> 'financeiro'
  ) then
    raise exception 'perfil_financeiro_conta_em_uso' using errcode = '23514';
  end if;

  v_ja_tinha := exists (
    select 1 from public.perfil_financeiro_redes
     where network_id = p_network and user_id = p_user and revogado_em is null
  );
  if not v_ja_tinha then
    insert into public.perfil_financeiro_redes (network_id, user_id, atribuido_por)
    values (p_network, p_user, p_ator);
  end if;

  v_rec := public.fn_perfil_financeiro_reconciliar(p_user, p_ator);

  select count(*) into v_unidades
    from public.user_organizations u
    join public.org_network_members m on m.organization_id = u.organization_id and m.left_at is null
   where u.user_id = p_user and u.role = 'financeiro' and u.revoked_at is null
     and m.network_id = p_network;

  -- Consolidado da rede vem junto (precisa do vínculo, que acabou de ser criado).
  if v_unidades > 0 then
    perform public.fn_fin_rede_conceder(p_network, p_user, p_ator);
  end if;

  return jsonb_build_object('ja_tinha', v_ja_tinha, 'unidades', v_unidades) || v_rec;
end;
$$;
revoke all on function public.fn_perfil_financeiro_atribuir(uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function public.fn_perfil_financeiro_atribuir(uuid, uuid, uuid) to service_role;

-- Tira o perfil de uma pessoa numa rede. `restantes` = vínculos role=financeiro
-- que sobraram em outras redes; 0 → o app tira a marca da conta.
create or replace function public.fn_perfil_financeiro_revogar(p_network uuid, p_user uuid, p_ator uuid)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_revogado boolean;
  v_rec jsonb;
  v_restantes int;
begin
  perform pg_advisory_xact_lock(hashtextextended('perfil_financeiro:' || p_user::text, 0));

  update public.perfil_financeiro_redes
     set revogado_em = now(), revogado_por = p_ator
   where network_id = p_network and user_id = p_user and revogado_em is null;
  v_revogado := found;

  v_rec := public.fn_perfil_financeiro_reconciliar(p_user, p_ator);
  perform public.fn_fin_rede_revogar(p_network, p_user);

  select count(*) into v_restantes
    from public.user_organizations
   where user_id = p_user and role = 'financeiro' and revoked_at is null;

  return jsonb_build_object('revogado', v_revogado, 'restantes', v_restantes) || v_rec;
end;
$$;
revoke all on function public.fn_perfil_financeiro_revogar(uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function public.fn_perfil_financeiro_revogar(uuid, uuid, uuid) to service_role;

-- A conta deste e-mail, e se ela pode receber o perfil. O app consulta ANTES de
-- marcar a conta (app_metadata): marcar a conta de um atendente o trancaria
-- fora do CRM. bloqueio: null | 'conta_em_uso' | 'admin_plataforma'.
create or replace function public.fn_perfil_financeiro_conta(p_email text)
returns jsonb
language sql
stable security definer
set search_path to 'public'
as $$
  select case
    when u.id is null then jsonb_build_object('user_id', null, 'bloqueio', null)
    else jsonb_build_object(
      'user_id', u.id,
      'bloqueio',
        case
          when exists (select 1 from public.platform_admins p
                        where p.user_id = u.id and p.revoked_at is null) then 'admin_plataforma'
          when exists (select 1 from public.user_organizations o
                        where o.user_id = u.id and o.revoked_at is null and o.role <> 'financeiro')
            then 'conta_em_uso'
        end)
  end
  from (select 1) _
  left join auth.users u on lower(u.email) = lower(trim(p_email));
$$;
revoke all on function public.fn_perfil_financeiro_conta(text) from public, anon, authenticated;
grant execute on function public.fn_perfil_financeiro_conta(text) to service_role;

-- Quem tem o perfil na rede (para /admin/redes).
create or replace function public.fn_perfil_financeiro_da_rede(p_network uuid)
returns jsonb
language sql
stable security definer
set search_path to 'public'
as $$
  select coalesce(jsonb_agg(x order by x.atribuido_em), '[]'::jsonb)
    from (
      select a.user_id,
             au.email::text as email,
             coalesce(au.raw_user_meta_data ->> 'full_name', '') as nome,
             a.atribuido_em,
             (select count(*)
                from public.user_organizations u
                join public.org_network_members m
                  on m.organization_id = u.organization_id and m.left_at is null
               where u.user_id = a.user_id and u.role = 'financeiro' and u.revoked_at is null
                 and m.network_id = a.network_id) as unidades
        from public.perfil_financeiro_redes a
        join auth.users au on au.id = a.user_id
       where a.network_id = p_network and a.revogado_em is null
    ) x;
$$;
revoke all on function public.fn_perfil_financeiro_da_rede(uuid) from public, anon, authenticated;
grant execute on function public.fn_perfil_financeiro_da_rede(uuid) to service_role;

commit;

-- Conferência (só leitura) depois de rodar:
-- select proname,
--        has_function_privilege('authenticated', oid, 'execute') as auth,
--        has_function_privilege('service_role', oid, 'execute') as srv
--   from pg_proc
--  where proname in ('fn_user_org_ids_perfil_financeiro', 'fn_clinica_lead_aberto_do_contato',
--                    'fn_perfil_financeiro_reconciliar', 'fn_perfil_financeiro_atribuir',
--                    'fn_perfil_financeiro_revogar', 'fn_perfil_financeiro_da_rede')
--  order by 1;
