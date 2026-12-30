import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";

import { beforeAll, describe, expect, it } from "vitest";

/**
 * Módulos Clínica, Fase 4d (migration 0245): alertas de estoque.
 *
 * Provamos no banco:
 *   - R-EST-10: abaixo do mínimo abre UM alerta (e UM item na Central) por
 *     cruzamento — rodar de novo não duplica; repor fecha os dois; cair de novo
 *     abre outro.
 *   - R-EST-05: lote com saldo vencendo em até 30 dias avisa; vencido vira outro
 *     alerta (crítico); lote zerado fecha.
 *   - mínimo 0 desliga; quem salva o mínimo é gerente+; a reconciliação é só do
 *     serviço; org sem o módulo não recebe nada.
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

function prefixo(userId: string): string {
  return `
    set role authenticated;
    select set_config('request.jwt.claims', '{"sub":"${userId}","role":"authenticated"}', false);
  `;
}

function comoUsuario(userId: string, consulta: string): string {
  const linhas = sql(prefixo(userId) + consulta).split("\n");
  return linhas[linhas.length - 1] ?? "";
}

function erro(comando: string, userId?: string): string {
  try {
    sql((userId ? prefixo(userId) : "") + comando);
    return "";
  } catch (e) {
    const err = e as { stderr?: string; message?: string };
    return String(err.stderr ?? err.message ?? e);
  }
}

const ORG = "e5701245-0000-4000-8000-000000000001";
const ORG_SEM = "e5701245-0000-4000-8000-000000000002";
const GERENTE = "e5701245-1111-4000-8000-000000000001";
const ATENDENTE = "e5701245-1111-4000-8000-000000000002";
const DONO_SEM = "e5701245-1111-4000-8000-000000000003";

function produtoNovo(opts: { lote?: boolean; org?: string } = {}): string {
  const id = randomUUID();
  sql(`
    insert into public.clinica_produtos (id, organization_id, nome, revenda, insumo, preco_venda_cents, controla_lote)
    values ('${id}', '${opts.org ?? ORG}', 'Prod ${id.slice(0, 8)}', true, false, 5000, ${opts.lote ? "true" : "false"});
  `);
  return id;
}

function entrada(produto: string, quantidade: number, lote?: { codigo: string; validade: string }, org = ORG, usuario = ATENDENTE): void {
  const corpo = {
    idempotency_key: randomUUID(),
    produto_id: produto,
    quantidade,
    custo_unitario_cents: 1000,
    ...(lote ? { lote_codigo: lote.codigo, validade: lote.validade } : {}),
  };
  comoUsuario(usuario, `select public.fn_estoque_entrada('${org}', '${JSON.stringify(corpo)}'::jsonb);`);
}

function perda(produto: string, quantidade: number, loteId?: string): void {
  const corpo = {
    idempotency_key: randomUUID(),
    produto_id: produto,
    tipo: "perda",
    quantidade: -quantidade,
    motivo: "teste de alerta",
    ...(loteId ? { lote_id: loteId } : {}),
  };
  comoUsuario(GERENTE, `select public.fn_estoque_ajustar('${ORG}', '${JSON.stringify(corpo)}'::jsonb);`);
}

const nivel = (produto: string, minimo: number, maximo: number | null = null, usuario = GERENTE, org = ORG) =>
  comoUsuario(usuario, `select public.fn_estoque_nivel_salvar('${org}', '${produto}', ${minimo}, ${maximo ?? "null"});`);

const reconciliar = (org = ORG) =>
  JSON.parse(sql(`select public.fn_estoque_reconciliar_alertas('${org}');`)) as { abertos: number; resolvidos: number; pulado?: string };

const abertos = (produto: string, tipo: string) =>
  Number(sql(`select count(*) from public.estoque_alertas where produto_id = '${produto}' and tipo = '${tipo}' and resolvido_em is null;`));
const total = (produto: string, tipo: string) =>
  Number(sql(`select count(*) from public.estoque_alertas where produto_id = '${produto}' and tipo = '${tipo}';`));

/** Itens da Central ligados aos alertas do produto, por status. */
const central = (produto: string, status: string) =>
  Number(
    sql(`
      select count(*) from public.agent_inbox_items i
        join public.estoque_alertas a on a.inbox_item_id = i.id
       where a.produto_id = '${produto}' and i.status = '${status}';
    `),
  );

const dia = (dias: number) => sql(`select (current_date + ${dias})::text;`);

beforeAll(() => {
  sql(`
    insert into auth.users (id, email) values
      ('${GERENTE}', 'estoque-alerta-gerente@invariant.test'),
      ('${ATENDENTE}', 'estoque-alerta-atendente@invariant.test'),
      ('${DONO_SEM}', 'estoque-alerta-sem@invariant.test')
      on conflict (id) do nothing;
    insert into public.organizations (id, slug, legal_name, display_name) values
      ('${ORG}', 'estoque-alerta-inv', 'Estoque Alerta', 'Estoque Alerta'),
      ('${ORG_SEM}', 'estoque-alerta-inv-sem', 'Estoque Alerta Sem', 'Estoque Alerta Sem')
      on conflict (id) do nothing;
    insert into public.user_organizations (user_id, organization_id, role, accepted_at) values
      ('${GERENTE}', '${ORG}', 'manager', now()),
      ('${ATENDENTE}', '${ORG}', 'agent', now()),
      ('${DONO_SEM}', '${ORG_SEM}', 'admin', now())
      on conflict do nothing;
    insert into public.organization_modules (organization_id, module) values
      ('${ORG}', 'clinica_estoque'), ('${ORG_SEM}', 'clinica_pacotes')
      on conflict (organization_id, module) do nothing;
  `);
});

describe("abaixo do mínimo — uma vez por cruzamento (R-EST-10)", () => {
  it("abre um alerta e um item na Central; rodar de novo não duplica", () => {
    const p = produtoNovo();
    entrada(p, 3);
    nivel(p, 5); // salvar o mínimo já reconcilia
    expect(abertos(p, "abaixo_minimo")).toBe(1);
    expect(central(p, "open")).toBe(1);

    reconciliar();
    reconciliar();
    expect(total(p, "abaixo_minimo")).toBe(1);
    expect(central(p, "open")).toBe(1);

    const item = sql(`
      select i.kind || '|' || i.severity || '|' || i.title || '|' || i.body from public.agent_inbox_items i
        join public.estoque_alertas a on a.inbox_item_id = i.id where a.produto_id = '${p}';
    `);
    const [kind, severidade, titulo, corpo] = item.split("|");
    expect(kind).toBe("estoque_abaixo_minimo");
    expect(severidade).toBe("warn");
    expect(titulo).toMatch(/^Estoque baixo: /);
    // sugestão sem máximo = 2× mínimo − saldo = 10 − 3 = 7
    expect(corpo).toContain("Sugestão de compra: 7 ");
  });

  it("repor até o mínimo fecha o alerta e o item; cair de novo abre outro", () => {
    const p = produtoNovo();
    entrada(p, 2);
    nivel(p, 5);
    entrada(p, 3); // saldo 5 = mínimo: não está ABAIXO
    expect(reconciliar().resolvidos).toBeGreaterThanOrEqual(1);
    expect(abertos(p, "abaixo_minimo")).toBe(0);
    expect(central(p, "resolved")).toBe(1);
    expect(central(p, "open")).toBe(0);

    perda(p, 1);
    reconciliar();
    expect(abertos(p, "abaixo_minimo")).toBe(1);
    expect(total(p, "abaixo_minimo")).toBe(2);
    expect(central(p, "open")).toBe(1);
  });

  it("estoque zerado é crítico; máximo define a sugestão", () => {
    const p = produtoNovo();
    nivel(p, 4, 20);
    const corpo = sql(`
      select i.severity || '|' || i.body from public.agent_inbox_items i
        join public.estoque_alertas a on a.inbox_item_id = i.id where a.produto_id = '${p}';
    `);
    expect(corpo.startsWith("critical|")).toBe(true);
    expect(corpo).toContain("Sugestão de compra: 20 ");
    expect(sql(`select public.fn_estoque_sugestao_compra(2.5, 4, null);`)).toBe("6");
    expect(sql(`select public.fn_estoque_sugestao_compra(-3, 4, 10);`)).toBe("13");
    expect(sql(`select public.fn_estoque_sugestao_compra(50, 4, 10);`)).toBe("0");
  });

  it("mínimo 0 desliga e fecha o que estava aberto", () => {
    const p = produtoNovo();
    nivel(p, 5);
    expect(abertos(p, "abaixo_minimo")).toBe(1);
    nivel(p, 0);
    expect(abertos(p, "abaixo_minimo")).toBe(0);
    expect(central(p, "resolved")).toBe(1);
  });
});

describe("validade do lote (R-EST-05)", () => {
  it("lote com saldo vencendo em até 30 dias avisa; com folga, não", () => {
    const p = produtoNovo({ lote: true });
    entrada(p, 4, { codigo: "PERTO", validade: dia(10) });
    entrada(p, 4, { codigo: "LONGE", validade: dia(90) });
    reconciliar();
    expect(abertos(p, "lote_vencendo")).toBe(1);
    expect(sql(`select l.codigo from public.estoque_alertas a join public.estoque_lotes l on l.id = a.lote_id where a.produto_id = '${p}';`)).toBe("PERTO");
    expect(sql(`select i.kind from public.agent_inbox_items i join public.estoque_alertas a on a.inbox_item_id = i.id where a.produto_id = '${p}';`)).toBe(
      "estoque_lote_validade",
    );
  });

  it("lote vencido abre alerta crítico; zerar o lote fecha", () => {
    const p = produtoNovo({ lote: true });
    entrada(p, 2, { codigo: "VELHO", validade: dia(-5) });
    reconciliar();
    expect(abertos(p, "lote_vencido")).toBe(1);
    expect(sql(`select i.severity from public.agent_inbox_items i join public.estoque_alertas a on a.inbox_item_id = i.id where a.produto_id = '${p}';`)).toBe(
      "critical",
    );

    const lote = sql(`select id from public.estoque_lotes where produto_id = '${p}' and codigo = 'VELHO';`);
    perda(p, 2, lote);
    reconciliar();
    expect(abertos(p, "lote_vencido")).toBe(0);
    expect(central(p, "resolved")).toBe(1);
  });
});

describe("travas", () => {
  it("atendente não define mínimo; máximo precisa passar do mínimo", () => {
    const p = produtoNovo();
    expect(erro(`select public.fn_estoque_nivel_salvar('${ORG}', '${p}', 5, null);`, ATENDENTE)).toMatch(/clinica_sem_permissao/);
    expect(erro(`select public.fn_estoque_nivel_salvar('${ORG}', '${p}', 5, 5);`, GERENTE)).toMatch(/estoque_nivel_invalido/);
  });

  it("produto de outra org não aceita mínimo", () => {
    const outro = produtoNovo({ org: ORG_SEM });
    expect(erro(`select public.fn_estoque_nivel_salvar('${ORG}', '${outro}', 5, null);`, GERENTE)).toMatch(/estoque_produto_nao_encontrado/);
  });

  it("reconciliação é só do serviço; org sem o módulo é pulada", () => {
    expect(erro(`select public.fn_estoque_reconciliar_alertas('${ORG}');`, GERENTE)).toMatch(/permission denied/);
    expect(reconciliar(ORG_SEM).pulado).toBe("modulo_inativo");
    expect(erro(`select public.fn_estoque_nivel_salvar('${ORG_SEM}', '${randomUUID()}', 5, null);`, DONO_SEM)).toMatch(/clinica_modulo_inativo/);
  });

  it("ninguém escreve direto nas tabelas de nível e alerta", () => {
    const p = produtoNovo();
    expect(
      erro(
        `insert into public.estoque_alertas (organization_id, deposito_id, produto_id, tipo, quantidade)
         select '${ORG}', id, '${p}', 'abaixo_minimo', 0 from public.estoque_depositos where organization_id = '${ORG}' and padrao;`,
        GERENTE,
      ),
    ).toMatch(/permission denied/);
    expect(erro(`update public.estoque_niveis set minimo = 99 where organization_id = '${ORG}';`, GERENTE)).toMatch(/permission denied/);
  });

  it("gerente lê os alertas e níveis da própria org", () => {
    const p = produtoNovo();
    nivel(p, 3);
    expect(Number(comoUsuario(GERENTE, `select count(*) from public.estoque_alertas where produto_id = '${p}';`))).toBe(1);
    expect(Number(comoUsuario(DONO_SEM, `select count(*) from public.estoque_niveis where organization_id = '${ORG}';`))).toBe(0);
  });
});
