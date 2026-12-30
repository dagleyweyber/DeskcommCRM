import { execFileSync } from "node:child_process";

import { beforeAll, describe, expect, it } from "vitest";

/**
 * Tela de Tags (migration 0264), contra o Postgres do `pnpm test:db`:
 *
 *  - as três funções só rodam pelo service role;
 *  - `fn_tags_trocar` troca sem repetir e mantendo a ordem; null apaga;
 *  - `fn_tags_substituir` renomeia, junta e apaga só na empresa pedida, em lotes
 *    (repetir continua de onde parou) e leva junto a tag da lista da Brevo;
 *  - `fn_tags_em_uso` conta por tag.
 */

const container = process.env.TEST_DB_CONTAINER;
if (!container) {
  throw new Error("TEST_DB_CONTAINER not set — run this suite via `pnpm test:db` (scripts/test-db.sh)");
}
const containerName: string = container;

function sql(script: string): string {
  return execFileSync(
    "docker",
    ["exec", "-i", containerName, "psql", "-U", "postgres", "-d", "postgres", "-v", "ON_ERROR_STOP=1", "-tA", "-f", "-"],
    { input: script, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"] },
  ).trim();
}

function erro(script: string): string {
  try {
    sql(script);
    return "";
  } catch (e) {
    const err = e as { stderr?: string; message?: string };
    return String(err.stderr ?? err.message ?? e);
  }
}

const ORG = "7a650000-0000-4000-8000-0000000000a1";
const OUTRA = "7a650000-0000-4000-8000-0000000000b2";
const CONEXAO = "7a650000-3333-4000-8000-0000000000a1";
const C = (n: number) => `7a650000-2222-4000-8000-${String(n).padStart(12, "0")}`;

const tagsDe = (id: string) => sql(`select array_to_string(tags, '|') from public.contacts where id = '${id}';`);

beforeAll(() => {
  sql(`
    insert into public.organizations (id, slug, legal_name, display_name) values
      ('${ORG}', 'tags-inv', 'Tags Inv', 'Tags Inv'),
      ('${OUTRA}', 'tags-inv-2', 'Tags Inv 2', 'Tags Inv 2')
      on conflict (id) do nothing;
    insert into public.contacts (id, organization_id, display_name, tags) values
      ('${C(1)}', '${ORG}', 'Um', '{AGENDA CLARA,vip}'),
      ('${C(2)}', '${ORG}', 'Dois', '{vip,agenda clara,AGENDA CLARA}'),
      ('${C(3)}', '${ORG}', 'Tres', '{AGENDA CLARA}'),
      ('${C(4)}', '${ORG}', 'Quatro', '{lixo,vip}'),
      ('${C(9)}', '${OUTRA}', 'De outra empresa', '{AGENDA CLARA,lixo}')
      on conflict (id) do nothing;
    insert into public.email_marketing_conexoes (id, organization_id, provider, credential_encrypted)
      values ('${CONEXAO}', '${ORG}', 'brevo', '\\x00'::bytea) on conflict do nothing;
    insert into public.email_marketing_listas (organization_id, conexao_id, lista_externa_id, nome, tag, ativa)
      values ('${ORG}', '${CONEXAO}', 1, 'Agenda', 'AGENDA CLARA', true) on conflict do nothing;
  `);
});

describe("0264 — acesso", () => {
  it("anon e authenticated não executam nenhuma das três funções; service_role executa", () => {
    for (const fn of ["fn_tags_trocar(text[], text, text)", "fn_tags_em_uso(uuid)", "fn_tags_substituir(uuid, text, text, int)"]) {
      const r = sql(`
        select has_function_privilege('anon', 'public.${fn}', 'execute')::text || ','
            || has_function_privilege('authenticated', 'public.${fn}', 'execute')::text || ','
            || has_function_privilege('service_role', 'public.${fn}', 'execute')::text;`);
      expect(r, fn).toBe("false,false,true");
    }
  });
});

describe("0264 — fn_tags_trocar", () => {
  it("troca sem repetir e mantendo a ordem da primeira aparição; null apaga", () => {
    expect(sql(`select array_to_string(public.fn_tags_trocar('{a,B,c,a}', 'B', 'a'), '|');`)).toBe("a|c");
    expect(sql(`select array_to_string(public.fn_tags_trocar('{a,B,c}', 'B', null), '|');`)).toBe("a|c");
    expect(sql(`select cardinality(public.fn_tags_trocar('{B}', 'B', null));`)).toBe("0");
  });
});

describe("0264 — fn_tags_em_uso e fn_tags_substituir", () => {
  it("conta cada tag da empresa (e só dela)", () => {
    const r = sql(`select tag || '=' || contatos from public.fn_tags_em_uso('${ORG}') order by tag;`);
    // Ordem do banco segue a collation (minúscula pode vir antes): compara como conjunto.
    expect(r.split(/\r?\n/).sort()).toEqual(["AGENDA CLARA=3", "agenda clara=1", "lixo=1", "vip=3"].sort());
  });

  it("recusa origem vazia e destino igual à origem", () => {
    expect(erro(`select public.fn_tags_substituir('${ORG}', '', 'x');`)).toMatch(/obrigatória/);
    expect(erro(`select public.fn_tags_substituir('${ORG}', 'vip', 'vip');`)).toMatch(/inválida/);
  });

  it("junta em lotes: repetir continua de onde parou, quem tinha as duas fica com uma", () => {
    const r1 = sql(`select public.fn_tags_substituir('${ORG}', 'AGENDA CLARA', 'agenda clara', 2)::text;`);
    expect(JSON.parse(r1)).toEqual({ contatos: 2, negocios: 0, conversas: 0 });
    const r2 = sql(`select public.fn_tags_substituir('${ORG}', 'AGENDA CLARA', 'agenda clara', 2)::text;`);
    expect(JSON.parse(r2)).toEqual({ contatos: 1, negocios: 0, conversas: 0 });
    const r3 = sql(`select public.fn_tags_substituir('${ORG}', 'AGENDA CLARA', 'agenda clara', 2)::text;`);
    expect(JSON.parse(r3)).toEqual({ contatos: 0, negocios: 0, conversas: 0 });

    expect(tagsDe(C(1))).toBe("agenda clara|vip");
    expect(tagsDe(C(2))).toBe("vip|agenda clara");
    expect(tagsDe(C(3))).toBe("agenda clara");
  });

  it("a outra empresa não é tocada", () => {
    expect(tagsDe(C(9))).toBe("AGENDA CLARA|lixo");
  });

  it("a lista da Brevo acompanha a renomeação", () => {
    expect(sql(`select tag from public.email_marketing_listas where conexao_id = '${CONEXAO}';`)).toBe("agenda clara");
  });

  it("apagar tira a tag e deixa as outras", () => {
    sql(`select public.fn_tags_substituir('${ORG}', 'lixo', null);`);
    expect(tagsDe(C(4))).toBe("vip");
    expect(tagsDe(C(9))).toBe("AGENDA CLARA|lixo");
  });
});
