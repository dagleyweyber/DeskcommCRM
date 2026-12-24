import { execFileSync } from "node:child_process";

import { beforeAll, describe, expect, it } from "vitest";

/**
 * Painel de vendas + meta do mês (migration 0259), contra o Postgres do
 * `pnpm test:db`, com o papel `authenticated` e JWT simulado:
 *
 *  - só gerente+ define a meta; atendente, leitor e outra org não gravam;
 *  - definir de novo o mesmo mês corrige (upsert), e o mês é normalizado
 *    para o dia 1;
 *  - o painel devolve a meta do mês corrente e a estrutura completa;
 *  - o painel é INVOKER: usuário de outra org não enxerga a unidade (null);
 *  - anon não executa nenhuma das duas.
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

const ORG_A = "a1e00000-0000-4000-8000-0000000000a1";
const ORG_B = "a1e00000-0000-4000-8000-0000000000b1";
const GERENTE = "a1e00000-1111-4000-8000-0000000000a1";
const ATENDENTE = "a1e00000-1111-4000-8000-0000000000a2";
const LEITOR = "a1e00000-1111-4000-8000-0000000000a3";
const B_DONO = "a1e00000-1111-4000-8000-0000000000b1";

/** Primeiro dia do mês corrente no fuso da unidade de teste. */
const mesAtual = () => sql(`select date_trunc('month', (now() at time zone 'America/Sao_Paulo'))::date;`);

const definir = (org: string, mes: string, meta: number, ticket: number | null) =>
  `select public.fn_clinica_meta_definir('${org}', '${mes}'::date, ${meta}, ${ticket === null ? "null" : ticket});`;

beforeAll(() => {
  sql(`
    insert into auth.users (id, email) values
      ('${GERENTE}', 'painel-gerente@invariant.test'),
      ('${ATENDENTE}', 'painel-atendente@invariant.test'),
      ('${LEITOR}', 'painel-leitor@invariant.test'),
      ('${B_DONO}', 'painel-b@invariant.test')
      on conflict (id) do nothing;
    insert into public.organizations (id, slug, legal_name, display_name) values
      ('${ORG_A}', 'painel-inv-a', 'Painel A', 'Painel A'),
      ('${ORG_B}', 'painel-inv-b', 'Painel B', 'Painel B')
      on conflict (id) do nothing;
    insert into public.user_organizations (user_id, organization_id, role, accepted_at) values
      ('${GERENTE}', '${ORG_A}', 'manager', now()),
      ('${ATENDENTE}', '${ORG_A}', 'agent', now()),
      ('${LEITOR}', '${ORG_A}', 'viewer', now()),
      ('${B_DONO}', '${ORG_B}', 'admin', now())
      on conflict do nothing;
    insert into public.organization_modules (organization_id, module) values
      ('${ORG_A}', 'clinica_pacotes'), ('${ORG_B}', 'clinica_pacotes')
      on conflict (organization_id, module) do nothing;
  `);
});

describe("0259 — meta do mês", () => {
  it("gerente define; o mês é normalizado para o dia 1; definir de novo corrige", () => {
    const mes = mesAtual();
    const meioDoMes = sql(`select ('${mes}'::date + 14)::text;`);
    const r = JSON.parse(comoUsuario(GERENTE, definir(ORG_A, meioDoMes, 5_000_000, 150_000))) as Record<string, unknown>;
    expect(r.mes).toBe(mes);
    comoUsuario(GERENTE, definir(ORG_A, mes, 6_000_000, null));
    expect(
      sql(
        `select meta_vendas_cents || '|' || coalesce(meta_ticket_cents::text, '-') || '|' || count(*) over ()
           from public.clinica_metas_mensais where organization_id = '${ORG_A}';`,
      ),
    ).toBe("6000000|-|1");
  });

  it("atendente, leitor e dono de outra org não gravam meta desta unidade", () => {
    const mes = mesAtual();
    expect(erroComoUsuario(ATENDENTE, definir(ORG_A, mes, 1, null))).toContain("clinica_sem_permissao");
    expect(erroComoUsuario(LEITOR, definir(ORG_A, mes, 1, null))).toContain("clinica_sem_permissao");
    expect(erroComoUsuario(B_DONO, definir(ORG_A, mes, 1, null))).toContain("clinica_sem_permissao");
  });

  it("valor inválido é recusado no banco", () => {
    expect(erroComoUsuario(GERENTE, definir(ORG_A, mesAtual(), 0, null))).toContain("clinica_meta_valor_invalido");
    expect(erroComoUsuario(GERENTE, definir(ORG_A, mesAtual(), 100, 0))).toContain("clinica_meta_ticket_invalido");
  });

  it("ninguém escreve direto na tabela", () => {
    expect(
      erroComoUsuario(
        GERENTE,
        `insert into public.clinica_metas_mensais (organization_id, mes, meta_vendas_cents) values ('${ORG_A}', '2030-01-01', 1);`,
      ),
    ).toMatch(/permission denied/);
  });
});

describe("0259 — painel", () => {
  it("devolve a meta do mês e a estrutura completa para quem é da unidade", () => {
    const p = JSON.parse(comoUsuario(LEITOR, `select public.fn_clinica_painel_vendas('${ORG_A}');`)) as Record<
      string,
      Record<string, unknown> | number | string | null
    >;
    expect(p.mes).toBe(mesAtual());
    expect(p.meta_vendas_cents).toBe(6_000_000);
    expect(p.vendas).toMatchObject({ mes_cents: 0, mes_qtd: 0, hoje_cents: 0 });
    expect(p.avaliacoes).toMatchObject({ marcadas: 0, realizadas: 0, convertidas: 0 });
    expect(p.itens).toMatchObject({ pacotes_cents: 0, produtos_cents: 0 });
    expect(Number(p.dias_funcionamento_restantes)).toBeGreaterThanOrEqual(0);
    expect(Number(p.dias_funcionamento_mes)).toBeGreaterThan(20);
  });

  it("é invoker: dono de outra org não enxerga a unidade", () => {
    expect(comoUsuario(B_DONO, `select coalesce(public.fn_clinica_painel_vendas('${ORG_A}')::text, 'NULO');`)).toBe("NULO");
  });

  it("anon não executa", () => {
    expect(
      sql(`
        select has_function_privilege('anon', 'public.fn_clinica_painel_vendas(uuid)', 'EXECUTE')
            or has_function_privilege('anon', 'public.fn_clinica_meta_definir(uuid,date,bigint,bigint)', 'EXECUTE');
      `),
    ).toBe("f");
  });
});
