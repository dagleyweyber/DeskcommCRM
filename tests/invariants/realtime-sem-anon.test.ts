import { describe, expect, it } from "vitest";

import { sql } from "./gov-helpers";

/**
 * Migration 0235 — tabela publicada no Realtime não é acessível por `anon`.
 *
 * Uma assinatura `anon` em `postgres_changes` faz o `realtime.apply_rls` rodar a
 * RLS como anon; a RLS chama `fn_is_platform_admin()`, que anon não executa, e o
 * erro aborta o lote de mudanças de TODOS os assinantes (queda de 2026-12-03).
 * Sem privilégio de SELECT, o apply_rls responde "401" só para a assinatura
 * anônima e nem roda a RLS.
 *
 * Mede o estado final do baseline (install e update): o corpo do dump concede
 * `ALL` a anon em toda tabela, e o bloco da 0235 tem que desfazer isso DEPOIS —
 * inclusive para tabela que algum apêndice publicar no futuro.
 */
describe("0235: tabela publicada no Realtime não é acessível por anon", () => {
  it("a publicação supabase_realtime existe e tem tabelas de public", () => {
    const n = sql(`
      select count(*) from pg_publication_tables
       where pubname = 'supabase_realtime' and schemaname = 'public';
    `);
    expect(Number(n.trim())).toBeGreaterThan(0);
  });

  it("anon não tem NENHUM privilégio em tabela publicada (nem TRUNCATE, que ignora RLS)", () => {
    const expostas = sql(`
      select coalesce(string_agg(pt.tablename || ':' || p.priv, ',' order by pt.tablename, p.priv), '')
        from pg_publication_tables pt
        cross join unnest(array['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER']) as p(priv)
       where pt.pubname = 'supabase_realtime'
         and pt.schemaname = 'public'
         and has_table_privilege('anon', format('%I.%I', pt.schemaname, pt.tablename), p.priv);
    `);
    expect(expostas.trim()).toBe("");
  });

  it("anon também não tem SELECT por coluna (é o que o apply_rls confere)", () => {
    const colunas = sql(`
      select count(*)
        from pg_publication_tables pt
        join information_schema.columns c
          on c.table_schema = pt.schemaname and c.table_name = pt.tablename
       where pt.pubname = 'supabase_realtime'
         and pt.schemaname = 'public'
         and has_column_privilege('anon', format('%I.%I', pt.schemaname, pt.tablename), c.column_name, 'SELECT');
    `);
    expect(colunas.trim()).toBe("0");
  });

  it("authenticated e service_role continuam lendo toda tabela publicada", () => {
    const semLeitura = sql(`
      select coalesce(string_agg(r.papel || ':' || pt.tablename, ','), '')
        from pg_publication_tables pt
        cross join unnest(array['authenticated','service_role']) as r(papel)
       where pt.pubname = 'supabase_realtime'
         and pt.schemaname = 'public'
         and not has_table_privilege(r.papel, format('%I.%I', pt.schemaname, pt.tablename), 'SELECT');
    `);
    expect(semLeitura.trim()).toBe("");
  });
});
