import { execFileSync } from "node:child_process";

import { beforeAll, describe, expect, it } from "vitest";

/**
 * E-mail marketing / Brevo (migration 0262), contra o Postgres do `pnpm test:db`:
 *
 *  - as três tabelas têm RLS e NENHUM privilégio para anon/authenticated (a chave
 *    cifrada só sai pelo service role, nas rotas que conferem o papel);
 *  - uma conexão por unidade e provedor; provedor e status fechados por CHECK;
 *  - a lista é única por conexão; tag de 1 a 60; cursor_offset não negativo;
 *  - desconectar (apagar a conexão) leva listas e vínculos, e NÃO apaga contato
 *    nem lead (vínculo é `on delete set null` do lado do CRM);
 *  - a Central aceita o kind `email_marketing_falha`.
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

const ORG = "e3a10000-0000-4000-8000-0000000000a1";
const USUARIO = "e3a10000-1111-4000-8000-0000000000a1";
const CONTATO = "e3a10000-2222-4000-8000-0000000000a1";
const CONEXAO = "e3a10000-3333-4000-8000-0000000000a1";
const TABELAS = ["email_marketing_conexoes", "email_marketing_listas", "email_marketing_contatos"] as const;

const conexao = (id: string) => `
  insert into public.email_marketing_conexoes (id, organization_id, provider, credential_encrypted)
  values ('${id}', '${ORG}', 'brevo', '\\x00'::bytea);`;

beforeAll(() => {
  sql(`
    insert into auth.users (id, email) values ('${USUARIO}', 'brevo-inv@invariant.test') on conflict (id) do nothing;
    insert into public.organizations (id, slug, legal_name, display_name)
      values ('${ORG}', 'brevo-inv', 'Brevo Inv', 'Brevo Inv') on conflict (id) do nothing;
    insert into public.user_organizations (user_id, organization_id, role, accepted_at)
      values ('${USUARIO}', '${ORG}', 'admin', now()) on conflict do nothing;
    insert into public.contacts (id, organization_id, display_name, email)
      values ('${CONTATO}', '${ORG}', 'Lead da Brevo', 'lead@brevo.test') on conflict (id) do nothing;
    ${conexao(CONEXAO)}
    insert into public.email_marketing_listas (organization_id, conexao_id, lista_externa_id, nome, tag, ativa)
      values ('${ORG}', '${CONEXAO}', 7, 'Lead Meta', 'Expansão - Meta', true);
    insert into public.email_marketing_contatos (conexao_id, contato_externo_id, organization_id, email, contact_id, listas)
      values ('${CONEXAO}', 101, '${ORG}', 'lead@brevo.test', '${CONTATO}', '{7}');
  `);
});

describe("0262 — acesso", () => {
  it("RLS ligada nas três tabelas", () => {
    const r = sql(`
      select string_agg(relname || ':' || relrowsecurity, ',' order by relname)
        from pg_class where relnamespace = 'public'::regnamespace and relname in (${TABELAS.map((t) => `'${t}'`).join(",")});
    `);
    expect(r).toBe("email_marketing_conexoes:true,email_marketing_contatos:true,email_marketing_listas:true");
  });

  it("anon e authenticated não têm privilégio nenhum (a chave cifrada nunca vai ao navegador)", () => {
    for (const t of TABELAS) {
      for (const papel of ["anon", "authenticated"]) {
        const r = sql(`
          select bool_or(has_table_privilege('${papel}', 'public.${t}', p))
            from unnest(array['select','insert','update','delete']) p;
        `);
        expect(r, `${papel} em ${t}`).toBe("f");
      }
    }
  });

  it("usuário logado da própria unidade não lê a conexão", () => {
    const r = erro(`
      set role authenticated;
      select set_config('request.jwt.claims', '{"sub":"${USUARIO}","role":"authenticated"}', false);
      select count(*) from public.email_marketing_conexoes;
    `);
    expect(r).toContain("permission denied");
  });
});

describe("0262 — regras", () => {
  it("uma conexão por unidade e provedor; provedor e status fechados", () => {
    expect(erro(conexao("e3a10000-3333-4000-8000-0000000000a2"))).toContain("duplicate key");
    expect(
      erro(`insert into public.email_marketing_conexoes (organization_id, provider, credential_encrypted)
              values ('${ORG}', 'mailchimp', '\\x00'::bytea);`),
    ).toContain("check");
    expect(erro(`update public.email_marketing_conexoes set status = 'pausado' where id = '${CONEXAO}';`)).toContain("check");
    expect(erro(`update public.email_marketing_conexoes set cursor_offset = -1 where id = '${CONEXAO}';`)).toContain("check");
  });

  it("lista única por conexão; tag de 1 a 60", () => {
    expect(
      erro(`insert into public.email_marketing_listas (organization_id, conexao_id, lista_externa_id, nome, tag)
              values ('${ORG}', '${CONEXAO}', 7, 'Repetida', 'x');`),
    ).toContain("duplicate key");
    expect(
      erro(`insert into public.email_marketing_listas (organization_id, conexao_id, lista_externa_id, nome, tag)
              values ('${ORG}', '${CONEXAO}', 8, 'Sem tag', '');`),
    ).toContain("check");
  });

  it("a Central aceita o kind email_marketing_falha", () => {
    expect(
      sql(`with novo as (
             insert into public.agent_inbox_items (organization_id, kind, severity, title, ref_kind, ref_id)
             values ('${ORG}', 'email_marketing_falha', 'warn', 'teste', 'email_marketing', '${CONEXAO}') returning kind)
           select kind from novo;`),
    ).toBe("email_marketing_falha");
  });

  it("desconectar leva listas e vínculos, e o contato do CRM fica", () => {
    sql(`delete from public.email_marketing_conexoes where id = '${CONEXAO}';`);
    expect(sql(`select count(*) from public.email_marketing_listas where conexao_id = '${CONEXAO}';`)).toBe("0");
    expect(sql(`select count(*) from public.email_marketing_contatos where conexao_id = '${CONEXAO}';`)).toBe("0");
    expect(sql(`select count(*) from public.contacts where id = '${CONTATO}';`)).toBe("1");
  });
});
