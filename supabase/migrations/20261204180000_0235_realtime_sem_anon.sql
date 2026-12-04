-- 0235 — Tabela publicada no Realtime não é acessível por `anon`.
--
-- ─── O defeito (medido em produção, 2026-12-03/04) ─────────────────────────
--
-- O Realtime entrega `postgres_changes` passando cada mudança por
-- `realtime.apply_rls`, que roda a RLS da tabela UMA VEZ POR PAPEL das
-- assinaturas do lote. Para uma assinatura `anon`, a RLS chama
-- `fn_is_platform_admin()` — que, desde a 0108, `anon` não pode executar. O erro
-- `permission denied for function fn_is_platform_admin` aborta o `list_changes`
-- INTEIRO: o lote cai para TODOS os assinantes, não só para o anônimo.
--
-- Assinatura `anon` existia por um defeito do browser (a fonte de token do
-- supabase-js devolvia a anon key; corrigido no app, `lib/supabase/realtime-token.ts`),
-- mas aba aberta com o bundle antigo continua assinando anônima até recarregar —
-- 25 assinaturas `anon` em 2026-12-04 15:53 UTC, de 3 organizações. Uma aba
-- esquecida num computador de recepção derrubava a atualização ao vivo de todas.
--
-- ─── O conserto ─────────────────────────────────────────────────────────────
--
-- `apply_rls` confere o privilégio de coluna do papel ANTES de rodar a RLS
-- (`has_column_privilege(working_role, entity_, c.name, 'SELECT')`). Sem SELECT,
-- a assinatura recebe "Error 401: Unauthorized" — só ela — e a RLS nem roda.
-- Foi o que a 0182 já fez em `calendar_appointments`, que por isso nunca
-- apareceu nos erros.
--
-- `anon` não tem uso legítimo nessas tabelas: a RLS já devolvia zero linhas para
-- ele (nenhuma org em `fn_user_org_ids()`), o browser não as consulta (cookie de
-- sessão httpOnly; tudo passa pelas rotas `/api/v1`) e rota pública e cron usam
-- o client admin. O que sai é privilégio morto — inclusive TRUNCATE, que ignora
-- RLS.
--
-- Varredura, não lista: toda tabela de `public` na publicação `supabase_realtime`.
-- Tabela que entrar na publicação depois fica coberta na próxima aplicação do
-- baseline (o bloco equivalente lá roda no fim, depois de todo `add table`).
-- `authenticated` e `service_role` têm grant próprio e não são tocados.
do $$
declare
  t record;
begin
  if to_regrole('anon') is null
     or not exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    return;
  end if;

  for t in
    select pt.schemaname, pt.tablename
      from pg_publication_tables pt
     where pt.pubname = 'supabase_realtime'
       and pt.schemaname = 'public'
  loop
    execute format('revoke all on table %I.%I from anon', t.schemaname, t.tablename);
  end loop;
end
$$;
