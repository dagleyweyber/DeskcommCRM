-- 0226 — módulos contratados por organização (Módulos Clínica, Fase 1).
--
-- Os módulos Clínica (Contratos e Pacotes · Estoque) são vendidos à parte e
-- liberados organização por organização. Até aqui o CRM não tinha nenhum jeito de
-- ligar um recurso para uma org e não para outra. Decisão e alternativas
-- recusadas: docs/adr/0003-modulos-contrataveis-por-organizacao.md.
--
-- Esta migration só ACRESCENTA: uma tabela e duas funções. Nenhuma tabela
-- existente muda. Sem linha em organization_modules, nada muda para a org.
--
--   organization_modules   uma linha por (org, módulo); status active|suspended.
--                          Membro da org LÊ; ninguém escreve pela API pública —
--                          só o servidor (service role) pela rota do admin da
--                          plataforma, que audita.
--   fn_org_has_module()    a trava do banco: toda policy de tabela de módulo
--                          exige membro da org E módulo ativo. Responde false
--                          para org de que o chamador não é membro (não revela
--                          o que outra org contratou).
--
-- Suspender não apaga nada: os dados do módulo ficam inacessíveis até reativar.

create table if not exists public.organization_modules (
  organization_id uuid not null references public.organizations(id) on delete cascade,
  module text not null,
  status text not null default 'active',
  activated_at timestamptz not null default now(),
  activated_by uuid references auth.users(id) on delete set null,
  suspended_at timestamptz,
  suspended_by uuid references auth.users(id) on delete set null,
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (organization_id, module),
  constraint organization_modules_module_check
    check (module in ('clinica_pacotes', 'clinica_estoque')),
  constraint organization_modules_status_check
    check (status in ('active', 'suspended')),
  constraint organization_modules_suspenso_tem_data
    check (status <> 'suspended' or suspended_at is not null)
);

comment on table public.organization_modules is
  'Módulos contratados por organização (ADR-0003). Escrita só pelo servidor, via rota do admin da plataforma. Migration 0226.';

alter table public.organization_modules enable row level security;

drop policy if exists organization_modules_select on public.organization_modules;
create policy organization_modules_select
  on public.organization_modules for select
  using (
    public.fn_is_platform_admin()
    or organization_id in (select public.fn_user_org_ids())
  );

-- Escrita só pelo servidor (service role, que ignora RLS).
revoke all on public.organization_modules from anon;
revoke insert, update, delete on public.organization_modules from authenticated;

-- A trava do banco. `stable` + busca por PK: barata dentro de policy.
create or replace function public.fn_org_has_module(p_org uuid, p_module text)
returns boolean
language sql
stable
security definer
set search_path to 'public'
as $$
  select exists (
    select 1
    from public.organization_modules m
    where m.organization_id = p_org
      and m.module = p_module
      and m.status = 'active'
  )
  and (
    public.fn_is_platform_admin()
    or p_org in (select public.fn_user_org_ids())
  );
$$;

comment on function public.fn_org_has_module(uuid, text) is
  'true se a org tem o módulo ativo E o chamador é membro dela (ou admin da plataforma). Usada nas policies das tabelas de módulo. Migration 0226.';

-- Policies rodam com o papel de quem consulta: `authenticated` precisa executar.
revoke execute on function public.fn_org_has_module(uuid, text) from public, anon;
grant execute on function public.fn_org_has_module(uuid, text) to authenticated, service_role;
