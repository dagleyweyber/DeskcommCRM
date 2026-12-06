import { execFileSync } from "node:child_process";
import { beforeAll, describe, expect, it } from "vitest";

/**
 * Módulos contratados por organização (migration 0226, ADR-0003) — trava 1, no
 * banco. Roda contra o Postgres efêmero do `pnpm test:db` (baseline aplicado),
 * com o papel `authenticated` e o JWT simulado como o PostgREST faz.
 *
 * Prova:
 *  - membro lê os módulos da PRÓPRIA org e zero linhas da vizinha;
 *  - fn_org_has_module é verdadeira só com módulo ATIVO e só para membro —
 *    não revela o que a vizinha contratou;
 *  - ninguém escreve em organization_modules pela API pública;
 *  - anon não executa a função.
 *
 * E deixa armadas duas regras para as fases seguintes (hoje passam vazias):
 *  - toda tabela clinica_* / estoque_* tem RLS e toda policy dela exige
 *    fn_org_has_module (trava 1 em toda tabela de módulo);
 *  - estoque_* não tem FK para tabela de outro módulo (ADR-0005).
 */

const container = process.env.TEST_DB_CONTAINER;
if (!container) {
  throw new Error(
    "TEST_DB_CONTAINER not set — run this suite via `pnpm test:db` (scripts/test-db.sh)",
  );
}
const containerName: string = container;

function sql(script: string): string {
  return execFileSync(
    "docker",
    ["exec", "-i", containerName, "psql", "-U", "postgres", "-d", "postgres", "-v", "ON_ERROR_STOP=1", "-tA", "-f", "-"],
    { input: script, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"] },
  ).trim();
}

/** Última linha da saída de um SELECT rodado como `authenticated` com o JWT do usuário. */
function comoUsuario(userId: string, consulta: string): string {
  const out = sql(`
    set role authenticated;
    select set_config('request.jwt.claims', '{"sub":"${userId}","role":"authenticated"}', false);
    ${consulta}
  `);
  const linhas = out.split("\n");
  return linhas[linhas.length - 1] ?? "";
}

/** Roda como `authenticated` e devolve a mensagem de erro do Postgres (ou "" se passou). */
function erroComoUsuario(userId: string, comando: string): string {
  try {
    sql(`
      set role authenticated;
      select set_config('request.jwt.claims', '{"sub":"${userId}","role":"authenticated"}', false);
      ${comando}
    `);
    return "";
  } catch (e) {
    const err = e as { stderr?: string; message?: string };
    return String(err.stderr ?? err.message ?? e);
  }
}

// IDs e e-mails próprios desta suíte: colisão de e-mail entre suítes já deixou
// outro invariante vermelho (fn-conversas-ia-ativa, 2026-11-25).
const ORG_A = "c1a00000-0000-4000-8000-0000000000a1";
const ORG_B = "c1a00000-0000-4000-8000-0000000000b2";
const USER_A = "c1a00000-1111-4000-8000-0000000000a1";
const USER_B = "c1a00000-1111-4000-8000-0000000000b2";

beforeAll(() => {
  sql(`
    insert into auth.users (id, email) values
      ('${USER_A}', 'clinica-modulos-a@invariant.test'),
      ('${USER_B}', 'clinica-modulos-b@invariant.test')
      on conflict (id) do nothing;
    insert into public.organizations (id, slug, legal_name, display_name) values
      ('${ORG_A}', 'clinica-mod-inv-a', 'Clinica Modulos A', 'Clinica Modulos A'),
      ('${ORG_B}', 'clinica-mod-inv-b', 'Clinica Modulos B', 'Clinica Modulos B')
      on conflict (id) do nothing;
    insert into public.user_organizations (user_id, organization_id, role, accepted_at) values
      ('${USER_A}', '${ORG_A}', 'admin', now()),
      ('${USER_B}', '${ORG_B}', 'admin', now())
      on conflict do nothing;
    -- A contratou Pacotes (ativo) e Estoque (suspenso). B não contratou nada.
    insert into public.organization_modules (organization_id, module, status, suspended_at) values
      ('${ORG_A}', 'clinica_pacotes', 'active', null),
      ('${ORG_A}', 'clinica_estoque', 'suspended', now())
      on conflict (organization_id, module) do nothing;
  `);
});

describe("organization_modules — leitura isolada por org", () => {
  it("membro de A lê os 2 módulos de A", () => {
    expect(
      comoUsuario(USER_A, `select count(*) from public.organization_modules where organization_id = '${ORG_A}';`),
    ).toBe("2");
  });

  it("membro de B lê 0 linhas de A", () => {
    expect(
      comoUsuario(USER_B, `select count(*) from public.organization_modules where organization_id = '${ORG_A}';`),
    ).toBe("0");
  });

  it("sanidade: as linhas de A existem de fato (superusuário vê)", () => {
    expect(
      sql(`select count(*) from public.organization_modules where organization_id = '${ORG_A}';`),
    ).toBe("2");
  });
});

describe("fn_org_has_module — a trava das policies", () => {
  it("true para membro com módulo ativo", () => {
    expect(comoUsuario(USER_A, `select public.fn_org_has_module('${ORG_A}', 'clinica_pacotes');`)).toBe("t");
  });

  it("false para módulo suspenso — suspender corta o acesso", () => {
    expect(comoUsuario(USER_A, `select public.fn_org_has_module('${ORG_A}', 'clinica_estoque');`)).toBe("f");
  });

  it("false para org sem o módulo", () => {
    expect(comoUsuario(USER_B, `select public.fn_org_has_module('${ORG_B}', 'clinica_pacotes');`)).toBe("f");
  });

  it("false para quem não é membro — não revela o que a vizinha contratou", () => {
    expect(comoUsuario(USER_B, `select public.fn_org_has_module('${ORG_A}', 'clinica_pacotes');`)).toBe("f");
  });

  it("anon não executa a função", () => {
    const msg = (() => {
      try {
        sql(`set role anon; select public.fn_org_has_module('${ORG_A}', 'clinica_pacotes');`);
        return "";
      } catch (e) {
        return String((e as { stderr?: string }).stderr ?? e);
      }
    })();
    expect(msg).toMatch(/permission denied/i);
  });
});

describe("organization_modules — ninguém escreve pela API pública", () => {
  it("admin da org não consegue se dar um módulo (insert)", () => {
    expect(
      erroComoUsuario(
        USER_B,
        `insert into public.organization_modules (organization_id, module) values ('${ORG_B}', 'clinica_pacotes');`,
      ),
    ).toMatch(/permission denied/i);
  });

  it("admin da org não consegue reativar um módulo suspenso (update)", () => {
    expect(
      erroComoUsuario(
        USER_A,
        `update public.organization_modules set status = 'active', suspended_at = null where organization_id = '${ORG_A}';`,
      ),
    ).toMatch(/permission denied/i);
  });

  it("admin da org não consegue apagar o registro (delete)", () => {
    expect(
      erroComoUsuario(USER_A, `delete from public.organization_modules where organization_id = '${ORG_A}';`),
    ).toMatch(/permission denied/i);
  });

  it("o estado não mudou depois das tentativas", () => {
    expect(
      sql(
        `select string_agg(module || ':' || status, ',' order by module) from public.organization_modules where organization_id in ('${ORG_A}', '${ORG_B}');`,
      ),
    ).toBe("clinica_estoque:suspended,clinica_pacotes:active");
  });
});

describe("regras armadas para as tabelas dos módulos (fases 2+)", () => {
  it("toda tabela clinica_* / estoque_* tem RLS ligada", () => {
    const semRls = sql(`
      select coalesce(string_agg(c.relname, ','), '')
        from pg_class c join pg_namespace n on n.oid = c.relnamespace
       where n.nspname = 'public' and c.relkind = 'r'
         and (c.relname like 'clinica\\_%' or c.relname like 'estoque\\_%')
         and not c.relrowsecurity;
    `);
    expect(semRls).toBe("");
  });

  it("toda policy de tabela clinica_* / estoque_* exige o módulo", () => {
    // fn_orgs_com_modulo (0228) é a forma preferida: subplano avaliado uma vez
    // por consulta. fn_org_has_module (0226) continua aceita.
    const semTrava = sql(`
      select coalesce(string_agg(tablename || '.' || policyname, ','), '')
        from pg_policies
       where schemaname = 'public'
         and (tablename like 'clinica\\_%' or tablename like 'estoque\\_%')
         and coalesce(qual, '') || coalesce(with_check, '') not like '%fn_org_has_module%'
         and coalesce(qual, '') || coalesce(with_check, '') not like '%fn_orgs_com_modulo%';
    `);
    expect(semTrava).toBe("");
  });

  it("estoque_* só tem FK para estoque_*, o catálogo (clinica_produtos, calendar_event_types), organizations e auth.users (ADR-0005 + adendo 4b)", () => {
    const proibidas = sql(`
      select coalesce(string_agg(src.relname || ' -> ' || dn.nspname || '.' || dst.relname, ','), '')
        from pg_constraint con
        join pg_class src on src.oid = con.conrelid
        join pg_namespace sn on sn.oid = src.relnamespace
        join pg_class dst on dst.oid = con.confrelid
        join pg_namespace dn on dn.oid = dst.relnamespace
       where con.contype = 'f'
         and sn.nspname = 'public'
         and src.relname like 'estoque\\_%'
         and not (
           (dn.nspname = 'public'
             and (dst.relname like 'estoque\\_%' or dst.relname in ('organizations', 'clinica_produtos', 'calendar_event_types')))
           or (dn.nspname = 'auth' and dst.relname = 'users')
         );
    `);
    expect(proibidas).toBe("");
  });
});
