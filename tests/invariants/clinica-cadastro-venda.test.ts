import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";

import { beforeAll, describe, expect, it } from "vitest";

/**
 * Cadastro completo do cliente na venda (migration 0255), contra o Postgres do
 * `pnpm test:db`, com o papel `authenticated` e JWT simulado:
 *
 *  - grava nome completo e CEP; telefone só no contato que não tem (o
 *    telefone é a identidade do WhatsApp — nunca é trocado pela venda);
 *  - nome sem sobrenome, CEP inválido e telefone ausente/mal formatado são
 *    recusados no banco, não só na tela;
 *  - telefone de outro contato da mesma clínica → erro nomeado (sem fundir);
 *  - mesma porta da venda: leitor, outra org e módulo desligado não gravam;
 *  - anonimizar o contato apaga o CEP (LGPD);
 *  - anon não executa.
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

const prefixo = (userId: string) => `
  set role authenticated;
  select set_config('request.jwt.claims', '{"sub":"${userId}","role":"authenticated"}', false);
`;

function comoUsuario(userId: string, consulta: string): string {
  const linhas = sql(prefixo(userId) + consulta).split("\n");
  return linhas[linhas.length - 1] ?? "";
}

function erroComoUsuario(userId: string, comando: string): string {
  try {
    sql(prefixo(userId) + comando);
    return "";
  } catch (e) {
    const err = e as { stderr?: string; message?: string };
    return String(err.stderr ?? err.message ?? e);
  }
}

const ORG_A = "cad00000-0000-4000-8000-0000000000a1";
const ORG_B = "cad00000-0000-4000-8000-0000000000b1";
const ORG_SEM_MODULO = "cad00000-0000-4000-8000-0000000000c1";
const ATENDENTE = "cad00000-1111-4000-8000-0000000000a1";
const LEITOR = "cad00000-1111-4000-8000-0000000000a2";
const B_DONO = "cad00000-1111-4000-8000-0000000000b1";
const S_DONO = "cad00000-1111-4000-8000-0000000000c1";

const completar = (org: string, contato: string, dados: Record<string, unknown>) =>
  `select public.fn_clinica_completar_cadastro_cliente('${org}', '${contato}', '${JSON.stringify(dados)}'::jsonb);`;

function contato(org: string, nome: string, telefone: string | null): string {
  const id = randomUUID();
  sql(
    `insert into public.contacts (id, organization_id, name, phone_number) values ('${id}', '${org}', '${nome}', ${
      telefone ? `'${telefone}'` : "null"
    });`,
  );
  return id;
}

const linha = (id: string) =>
  sql(`select name || '|' || coalesce(postal_code, '-') || '|' || coalesce(phone_number, '-') from public.contacts where id = '${id}';`);

beforeAll(() => {
  sql(`
    insert into auth.users (id, email) values
      ('${ATENDENTE}', 'cad-venda-atendente@invariant.test'),
      ('${LEITOR}', 'cad-venda-leitor@invariant.test'),
      ('${B_DONO}', 'cad-venda-b@invariant.test'),
      ('${S_DONO}', 'cad-venda-s@invariant.test')
      on conflict (id) do nothing;
    insert into public.organizations (id, slug, legal_name, display_name) values
      ('${ORG_A}', 'cad-venda-inv-a', 'Cad A', 'Cad A'),
      ('${ORG_B}', 'cad-venda-inv-b', 'Cad B', 'Cad B'),
      ('${ORG_SEM_MODULO}', 'cad-venda-inv-s', 'Cad S', 'Cad S')
      on conflict (id) do nothing;
    insert into public.user_organizations (user_id, organization_id, role, accepted_at) values
      ('${ATENDENTE}', '${ORG_A}', 'agent', now()),
      ('${LEITOR}', '${ORG_A}', 'viewer', now()),
      ('${B_DONO}', '${ORG_B}', 'admin', now()),
      ('${S_DONO}', '${ORG_SEM_MODULO}', 'admin', now())
      on conflict do nothing;
    insert into public.organization_modules (organization_id, module) values
      ('${ORG_A}', 'clinica_pacotes'), ('${ORG_B}', 'clinica_pacotes')
      on conflict (organization_id, module) do nothing;
  `);
});

describe("0255 — cadastro completo do cliente na venda", () => {
  it("grava nome completo (espaços normalizados) e CEP; telefone do contato fica como está", () => {
    const id = contato(ORG_A, "Dagley", "+5584999990001");
    const r = JSON.parse(
      comoUsuario(ATENDENTE, completar(ORG_A, id, { nome: "  Dagley   Weyber ", cep: "59600-000", telefone: "+5584988887777" })),
    ) as { nome: string; cep: string; telefone: string };
    expect(r).toEqual({ nome: "Dagley Weyber", cep: "59600000", telefone: "+5584999990001" });
    expect(linha(id)).toBe("Dagley Weyber|59600000|+5584999990001");
  });

  it("contato sem telefone: exige e grava o informado", () => {
    const id = contato(ORG_A, "Sem Telefone", null);
    expect(erroComoUsuario(ATENDENTE, completar(ORG_A, id, { nome: "Maria Souza", cep: "59600000" }))).toContain(
      "clinica_cliente_telefone_invalido",
    );
    expect(erroComoUsuario(ATENDENTE, completar(ORG_A, id, { nome: "Maria Souza", cep: "59600000", telefone: "84999" }))).toContain(
      "clinica_cliente_telefone_invalido",
    );
    comoUsuario(ATENDENTE, completar(ORG_A, id, { nome: "Maria Souza", cep: "59600000", telefone: "+5584977770002" }));
    expect(linha(id)).toBe("Maria Souza|59600000|+5584977770002");
  });

  it("telefone que já é de outro contato da clínica → erro nomeado, nada gravado", () => {
    contato(ORG_A, "Dono Do Numero", "+5584966660003");
    const id = contato(ORG_A, "Outro", null);
    expect(
      erroComoUsuario(ATENDENTE, completar(ORG_A, id, { nome: "Outro Cliente", cep: "59600000", telefone: "+5584966660003" })),
    ).toContain("clinica_cliente_telefone_em_uso");
    expect(linha(id)).toBe("Outro|-|-");
  });

  it("nome sem sobrenome e CEP inválido são recusados no banco", () => {
    const id = contato(ORG_A, "Ana", "+5584955550004");
    expect(erroComoUsuario(ATENDENTE, completar(ORG_A, id, { nome: "Ana", cep: "59600000" }))).toContain(
      "clinica_cliente_nome_incompleto",
    );
    expect(erroComoUsuario(ATENDENTE, completar(ORG_A, id, { nome: "Ana Lima", cep: "5960" }))).toContain(
      "clinica_cliente_cep_invalido",
    );
    expect(erroComoUsuario(ATENDENTE, completar(ORG_A, id, { nome: "Ana Lima", cep: "00000000" }))).toContain(
      "clinica_cliente_cep_invalido",
    );
    expect(linha(id)).toBe("Ana|-|+5584955550004");
  });

  it("CHECK de formato do CEP vale até para escrita direta", () => {
    const id = contato(ORG_A, "Check Cep", "+5584944440005");
    expect(() => sql(`update public.contacts set postal_code = '59600-000' where id = '${id}';`)).toThrow();
  });

  it("mesma porta da venda: leitor, outra org e módulo desligado não gravam", () => {
    const id = contato(ORG_A, "Porta", "+5584933330006");
    expect(erroComoUsuario(LEITOR, completar(ORG_A, id, { nome: "Porta Teste", cep: "59600000" }))).toContain(
      "clinica_sem_permissao",
    );
    expect(erroComoUsuario(B_DONO, completar(ORG_A, id, { nome: "Porta Teste", cep: "59600000" }))).not.toBe("");
    // contato de A pedido pela org B → não encontrado em B
    expect(erroComoUsuario(B_DONO, completar(ORG_B, id, { nome: "Porta Teste", cep: "59600000" }))).toContain(
      "clinica_venda_contato_invalido",
    );
    const s = contato(ORG_SEM_MODULO, "Sem Modulo", "+5584922220007");
    expect(erroComoUsuario(S_DONO, completar(ORG_SEM_MODULO, s, { nome: "Sem Modulo", cep: "59600000" }))).toContain(
      "clinica_modulo_inativo",
    );
    expect(linha(id)).toBe("Porta|-|+5584933330006");
  });

  it("anonimizar o contato apaga o CEP (LGPD)", () => {
    const id = contato(ORG_A, "Para Anonimizar", "+5584911110008");
    comoUsuario(ATENDENTE, completar(ORG_A, id, { nome: "Para Anonimizar", cep: "59600000" }));
    sql(`update public.contacts set is_anonymized = true, anonymized_at = now() where id = '${id}';`);
    expect(sql(`select coalesce(postal_code, 'NULO') from public.contacts where id = '${id}';`)).toBe("NULO");
  });

  it("anon não executa; authenticated sim (chamada pela rota com a sessão)", () => {
    expect(
      sql(`select has_function_privilege('anon', 'public.fn_clinica_completar_cadastro_cliente(uuid, uuid, jsonb)', 'EXECUTE');`),
    ).toBe("f");
    expect(
      sql(
        `select has_function_privilege('authenticated', 'public.fn_clinica_completar_cadastro_cliente(uuid, uuid, jsonb)', 'EXECUTE');`,
      ),
    ).toBe("t");
  });
});
