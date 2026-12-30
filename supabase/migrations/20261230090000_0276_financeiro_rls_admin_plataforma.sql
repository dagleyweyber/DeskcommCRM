-- 0276 — Leitura do Financeiro no padrão da Clínica.
-- As policies de SELECT usavam fn_user_org_ids(): admin da plataforma em
-- impersonate não é membro da org e recebia listas vazias (categorias, contas,
-- lançamentos). fn_orgs_com_modulo('financeiro') libera membro OU admin da
-- plataforma, e só para org com o módulo ativo.

drop policy if exists fin_plano_contas_select on public.fin_plano_contas;
create policy fin_plano_contas_select on public.fin_plano_contas for select
  using (organization_id in (select public.fn_orgs_com_modulo('financeiro')));

drop policy if exists fin_contas_bancarias_select on public.fin_contas_bancarias;
create policy fin_contas_bancarias_select on public.fin_contas_bancarias for select
  using (organization_id in (select public.fn_orgs_com_modulo('financeiro')));

drop policy if exists fin_recorrencias_select on public.fin_recorrencias;
create policy fin_recorrencias_select on public.fin_recorrencias for select
  using (organization_id in (select public.fn_orgs_com_modulo('financeiro')));

drop policy if exists fin_orcamento_select on public.fin_orcamento;
create policy fin_orcamento_select on public.fin_orcamento for select
  using (organization_id in (select public.fn_orgs_com_modulo('financeiro')));

drop policy if exists fin_lancamentos_select on public.fin_lancamentos;
create policy fin_lancamentos_select on public.fin_lancamentos for select
  using (organization_id in (select public.fn_orgs_com_modulo('financeiro')));

drop policy if exists fin_lancamento_anexos_select on public.fin_lancamento_anexos;
create policy fin_lancamento_anexos_select on public.fin_lancamento_anexos for select
  using (organization_id in (select public.fn_orgs_com_modulo('financeiro')));

-- Conferência: as 6 policies devem citar fn_orgs_com_modulo
select tablename, policyname, qual
  from pg_policies
 where tablename like 'fin\_%' and cmd = 'SELECT'
 order by tablename;
