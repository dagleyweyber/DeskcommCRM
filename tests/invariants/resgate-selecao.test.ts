import { execFileSync } from "node:child_process";

import { beforeAll, describe, expect, it } from "vitest";

/**
 * Aba Resgate (migration 0265), contra o Postgres do `pnpm test:db`:
 *
 *  - as funções só rodam pelo service role;
 *  - cada contato cai em UM grupo, e quem fica de fora ganha dos três casos;
 *  - nada de outra empresa aparece;
 *  - a paginação não pula nem repete ninguém.
 */

const container = process.env.TEST_DB_CONTAINER;
if (!container) {
  throw new Error("TEST_DB_CONTAINER not set — run this suite via `pnpm test:db` (scripts/test-db.sh)");
}
const containerName: string = container;

function sql(script: string): string {
  return execFileSync(
    "docker",
    ["exec", "-i", containerName, "psql", "-U", "postgres", "-d", "postgres", "-v", "ON_ERROR_STOP=1", "-qtA", "-f", "-"],
    { input: script, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"] },
  ).trim();
}

const ORG = "7a650000-0000-4000-8000-0000000002a1";
const OUTRA = "7a650000-0000-4000-8000-0000000002b2";
const CANAL = "7a650000-1111-4000-8000-0000000002a1";
const CANAL_OUTRA = "7a650000-1111-4000-8000-0000000002b2";
const C = (n: number) => `7a650000-2222-4000-8001-${String(n).padStart(12, "0")}`;

/** [entrada, saída] em dias atrás; null = nunca. */
const conversa = (n: number, entrada: number | null, saida: number | null, org = ORG, canal = CANAL) => `
  insert into public.conversations (organization_id, contact_id, channel_session_id, status, is_group, last_inbound_at, last_outbound_at)
  values ('${org}', '${C(n)}', '${canal}', 'open', false,
          ${entrada === null ? "null" : `now() - interval '${entrada} days'`},
          ${saida === null ? "null" : `now() - interval '${saida} days'`});`;

const horario = (n: number, titulo: string, status: string, dias: number) => `
  insert into public.calendar_appointments (organization_id, contact_id, title, status, starts_at, ends_at, cancelled_at, cancellation_reason)
  values ('${ORG}', '${C(n)}', '${titulo}', '${status}',
          now() + interval '${dias} days', now() + interval '${dias} days' + interval '1 hour',
          ${status === "cancelled" ? "now(), 'teste'" : "null, null"});`;

const grupoDe = (n: number) =>
  sql(`select grupo from public.fn_resgate_classificar('${ORG}') where contact_id = '${C(n)}';`);

beforeAll(() => {
  const contatos = Array.from({ length: 13 }, (_, i) => `('${C(i + 1)}', '${ORG}', 'Pessoa ${i + 1}')`).join(",");
  sql(`
    insert into public.organizations (id, slug, legal_name, display_name) values
      ('${ORG}', 'resgate-inv', 'Resgate Inv', 'Resgate Inv'),
      ('${OUTRA}', 'resgate-inv-2', 'Resgate Inv 2', 'Resgate Inv 2') on conflict (id) do nothing;
    insert into public.channel_sessions (id, organization_id, waha_session_name, status, webhook_secret_encrypted) values
      ('${CANAL}', '${ORG}', 'resgate-inv', 'WORKING', '\\x00'::bytea),
      ('${CANAL_OUTRA}', '${OUTRA}', 'resgate-inv-2', 'WORKING', '\\x00'::bytea) on conflict (id) do nothing;
    insert into public.contacts (id, organization_id, display_name) values ${contatos};
    insert into public.contacts (id, organization_id, display_name) values ('${C(90)}', '${OUTRA}', 'De outra empresa');
    ${conversa(1, 5, 4)}
    ${horario(1, "Avaliação", "no_show", -5)}
    ${conversa(2, 5, 4)}
    ${conversa(3, null, 4)}
    ${conversa(4, 2, 3)}
    ${conversa(5, 5, 4)}
    ${horario(5, "Avaliação", "pending", -3)}
    ${conversa(6, 5, 4)}
    update public.contacts set became_customer_at = now() where id = '${C(6)}';
    ${conversa(7, 5, 4)}
    ${horario(7, "Avaliação", "cancelled", -5)}
    ${horario(7, "Avaliação", "confirmed", 5)}
    ${conversa(8, 5, 4)}
    update public.contacts set is_blocked = true where id = '${C(8)}';
    ${conversa(9, 5, 4)}
    update public.contacts set force_human = true where id = '${C(9)}';
    ${conversa(10, 5, 0)}
    ${conversa(11, 5, 4)}
    ${horario(11, "Sessão de laser", "completed", -20)}
    ${conversa(12, 5, 4)}
    ${horario(12, "Avaliação", "cancelled", -9)}
    ${horario(12, "Avaliação", "completed", -6)}
    ${conversa(90, 5, 4, OUTRA, CANAL_OUTRA)}
  `);
});

describe("0265 — acesso", () => {
  it("anon e authenticated não executam; service_role executa", () => {
    for (const fn of [
      "fn_resgate_classificar(uuid)",
      "fn_resgate_resumo(uuid)",
      "fn_resgate_pessoas(uuid, text, int, timestamptz, uuid)",
    ]) {
      const r = sql(`
        select has_function_privilege('anon', 'public.${fn}', 'execute')::text || ','
            || has_function_privilege('authenticated', 'public.${fn}', 'execute')::text || ','
            || has_function_privilege('service_role', 'public.${fn}', 'execute')::text;`);
      expect(r, fn).toBe("false,false,true");
    }
  });
});

describe("0265 — em que grupo cada pessoa cai", () => {
  it.each([
    [1, "avaliacao", "faltou e não remarcou"],
    [2, "parou", "falou e não respondeu à clínica"],
    [3, "nunca", "nunca falou"],
    [4, "esperando", "a última mensagem foi da pessoa"],
    [5, "confirmar", "horário vencido sem desfecho"],
    [6, "cliente", "já comprou"],
    [7, "horario_futuro", "cancelou, mas já remarcou"],
    [8, "bloqueado", "bloqueado"],
    [9, "atendimento_humano", "uma pessoa assumiu"],
    [10, "recente", "a clínica escreveu hoje"],
    [11, "cliente", "já fez sessão, mesmo sem venda no CRM"],
    [12, "parou", "cancelou uma vez, mas depois compareceu"],
    [13, "sem_conversa", "nunca houve conversa"],
  ])("contato %i → %s (%s)", (n, grupo) => {
    expect(grupoDe(n)).toBe(grupo);
  });

  it("⭐ cada contato aparece uma vez, e o resumo soma o total da empresa", () => {
    expect(
      sql(`select count(*) || ',' || count(distinct contact_id) from public.fn_resgate_classificar('${ORG}');`),
    ).toBe("13,13");
    expect(sql(`select sum(pessoas) from public.fn_resgate_resumo('${ORG}');`)).toBe("13");
  });
});

describe("0265 — lista", () => {
  it("⭐ nunca traz gente de outra empresa", () => {
    expect(sql(`select count(*) from public.fn_resgate_classificar('${ORG}') where contact_id = '${C(90)}';`)).toBe("0");
    expect(sql(`select contact_id from public.fn_resgate_pessoas('${OUTRA}', 'parou');`)).toBe(C(90));
  });

  it("grupo de fora não é listável", () => {
    expect(sql(`select count(*) from public.fn_resgate_pessoas('${ORG}', 'cliente');`)).toBe("0");
  });

  it("a segunda página continua de onde a primeira parou, com data empatada", () => {
    sql(`update public.conversations set last_inbound_at = date_trunc('day', now()) - interval '6 days'
          where organization_id = '${ORG}' and contact_id in ('${C(2)}', '${C(12)}');`);
    const primeira = sql(`select contact_id || '|' || referencia from public.fn_resgate_pessoas('${ORG}', 'parou', 1);`);
    const [id1, ref] = primeira.split("|");
    const segunda = sql(`select contact_id from public.fn_resgate_pessoas('${ORG}', 'parou', 1, '${ref}', '${id1}');`);
    expect([id1, segunda].sort()).toEqual([C(2), C(12)].sort());
  });
});
