-- 0246 — Administrador da plataforma (Impersonate) pode criar fluxo de follow-up.
--
-- Achado ao vivo: "Novo fluxo de follow-up" em Impersonate dava erro de RLS em
-- followup_flow_pointers. O admin da plataforma não é membro de user_organizations
-- do tenant, e as políticas só liam fn_user_org_ids(). Mesma exceção do 0163.
-- Idempotente: ALTER POLICY repete o mesmo resultado.

alter policy tenant_isolation_followup_flow_pointers_all on public.followup_flow_pointers
  using (organization_id in (select public.fn_user_org_ids()) or public.fn_is_platform_admin())
  with check (organization_id in (select public.fn_user_org_ids()) or public.fn_is_platform_admin());

alter policy tenant_isolation_followup_flow_versions_all on public.followup_flow_versions
  using (organization_id in (select public.fn_user_org_ids()) or public.fn_is_platform_admin())
  with check (organization_id in (select public.fn_user_org_ids()) or public.fn_is_platform_admin());
