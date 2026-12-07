import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";

import { beforeAll, describe, expect, it } from "vitest";

/**
 * Módulos Clínica, Fase 4c (migration 0242): fornecedores e pedidos de compra.
 *
 * O que não pode quebrar: recebido = soma do livro-razão (não é coluna) e o
 * status do pedido sai dela; não se recebe além do pedido; o recebimento entra
 * no custo médio (R-EST-08); pedido registra quando foi pedido e recebido
 * (R-EST-09); itens só mudam no rascunho; estorno do recebimento reabre o
 * pedido; papéis e isolamento.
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

const ORG = "e5701242-0000-4000-8000-000000000001";
const ORG_B = "e5701242-0000-4000-8000-000000000002";
const GERENTE = "e5701242-1111-4000-8000-000000000001";
const ATENDENTE = "e5701242-1111-4000-8000-000000000002";
const B_DONO = "e5701242-1111-4000-8000-000000000003";

let FORNECEDOR = "";

function produtoNovo(lote = false): string {
  const id = randomUUID();
  sql(`
    insert into public.clinica_produtos (id, organization_id, nome, revenda, preco_venda_cents, controla_lote)
    values ('${id}', '${ORG}', 'Compra ${id.slice(0, 8)}', true, 5000, ${lote ? "true" : "false"});
  `);
  return id;
}

function pedido(itens: Array<{ produto_id: string; quantidade: number; custo_unitario_cents: number }>, chave = randomUUID()) {
  const dados = { idempotency_key: chave, fornecedor_id: FORNECEDOR, itens };
  return JSON.parse(comoUsuario(GERENTE, `select public.fn_estoque_pedido_salvar('${ORG}', null, '${JSON.stringify(dados)}'::jsonb);`)) as {
    id: string;
    ja_existia: boolean;
  };
}

const enviar = (id: string) => comoUsuario(GERENTE, `select public.fn_estoque_pedido_enviar('${ORG}', '${id}');`);
const item = (pedidoId: string, produto: string) =>
  sql(`select id from public.estoque_pedido_compra_itens where pedido_id = '${pedidoId}' and produto_id = '${produto}';`);
const status = (id: string) => sql(`select status from public.estoque_pedidos_compra where id = '${id}';`);
const posicao = (produto: string) =>
  sql(`select quantidade::numeric(14,0) || '|' || round(custo_medio_cents, 0) from public.estoque_posicoes where produto_id = '${produto}';`);

function receber(pedidoId: string, itens: unknown[], usuario = ATENDENTE, chave = randomUUID()) {
  const dados = { idempotency_key: chave, itens };
  return JSON.parse(
    comoUsuario(usuario, `select public.fn_estoque_pedido_receber('${ORG}', '${pedidoId}', '${JSON.stringify(dados)}'::jsonb);`),
  ) as { status: string; ja_existia: boolean };
}

beforeAll(() => {
  sql(`
    insert into auth.users (id, email) values
      ('${GERENTE}', 'estoque-compra-gerente@invariant.test'),
      ('${ATENDENTE}', 'estoque-compra-atendente@invariant.test'),
      ('${B_DONO}', 'estoque-compra-b@invariant.test')
      on conflict (id) do nothing;
    insert into public.organizations (id, slug, legal_name, display_name) values
      ('${ORG}', 'estoque-compra-inv', 'Estoque Compra', 'Estoque Compra'),
      ('${ORG_B}', 'estoque-compra-inv-b', 'Estoque Compra B', 'Estoque Compra B')
      on conflict (id) do nothing;
    insert into public.user_organizations (user_id, organization_id, role, accepted_at) values
      ('${GERENTE}', '${ORG}', 'manager', now()),
      ('${ATENDENTE}', '${ORG}', 'agent', now()),
      ('${B_DONO}', '${ORG_B}', 'admin', now())
      on conflict do nothing;
    insert into public.organization_modules (organization_id, module) values
      ('${ORG}', 'clinica_estoque'), ('${ORG_B}', 'clinica_estoque')
      on conflict (organization_id, module) do nothing;
  `);
  FORNECEDOR = comoUsuario(
    GERENTE,
    `select public.fn_estoque_fornecedor_salvar('${ORG}', null, '{"nome":"Distribuidora Teste","cnpj":"12345678000199"}'::jsonb);`,
  );
});

describe("fornecedor", () => {
  it("gerente cadastra; atendente não; CNPJ só com 14 dígitos", () => {
    expect(FORNECEDOR).toMatch(/^[0-9a-f-]{36}$/);
    expect(erro(`select public.fn_estoque_fornecedor_salvar('${ORG}', null, '{"nome":"Outro"}'::jsonb);`, ATENDENTE)).toContain(
      "clinica_sem_permissao",
    );
    expect(erro(`select public.fn_estoque_fornecedor_salvar('${ORG}', null, '{"nome":"Ruim","cnpj":"123"}'::jsonb);`, GERENTE)).toMatch(
      /check constraint|violates/,
    );
  });
});

describe("pedido de compra", () => {
  it("número sequencial por org; idempotente pela chave; nasce rascunho com data do pedido (R-EST-09)", () => {
    const p = produtoNovo();
    const chave = randomUUID();
    const a = pedido([{ produto_id: p, quantidade: 5, custo_unitario_cents: 1000 }], chave);
    const b = pedido([{ produto_id: p, quantidade: 5, custo_unitario_cents: 1000 }], chave);
    expect(b.ja_existia).toBe(true);
    expect(b.id).toBe(a.id);
    const c = pedido([{ produto_id: p, quantidade: 1, custo_unitario_cents: 1000 }]);
    expect(Number(sql(`select numero from public.estoque_pedidos_compra where id = '${c.id}';`))).toBe(
      Number(sql(`select numero from public.estoque_pedidos_compra where id = '${a.id}';`)) + 1,
    );
    expect(sql(`select status || '|' || (solicitado_em is not null) from public.estoque_pedidos_compra where id = '${a.id}';`)).toBe("rascunho|true");
  });

  it("itens só mudam no rascunho (nem o service role mexe depois de enviado)", () => {
    const p = produtoNovo();
    const { id } = pedido([{ produto_id: p, quantidade: 2, custo_unitario_cents: 100 }]);
    enviar(id);
    expect(erro(`update public.estoque_pedido_compra_itens set quantidade = 50 where pedido_id = '${id}';`)).toContain(
      "estoque_pedido_nao_editavel",
    );
    const dados = { fornecedor_id: FORNECEDOR, itens: [{ produto_id: p, quantidade: 9, custo_unitario_cents: 1 }] };
    expect(erro(`select public.fn_estoque_pedido_salvar('${ORG}', '${id}', '${JSON.stringify(dados)}'::jsonb);`, GERENTE)).toContain(
      "estoque_pedido_nao_editavel",
    );
  });

  it("rascunho não recebe; atendente não cria pedido", () => {
    const p = produtoNovo();
    const { id } = pedido([{ produto_id: p, quantidade: 2, custo_unitario_cents: 100 }]);
    expect(
      erro(
        `select public.fn_estoque_pedido_receber('${ORG}', '${id}', '${JSON.stringify({ idempotency_key: randomUUID(), itens: [{ item_id: item(id, p), quantidade: 1 }] })}'::jsonb);`,
        ATENDENTE,
      ),
    ).toContain("estoque_pedido_estado_invalido");
    const dados = { idempotency_key: randomUUID(), fornecedor_id: FORNECEDOR, itens: [{ produto_id: p, quantidade: 1, custo_unitario_cents: 1 }] };
    expect(erro(`select public.fn_estoque_pedido_salvar('${ORG}', null, '${JSON.stringify(dados)}'::jsonb);`, ATENDENTE)).toContain(
      "clinica_sem_permissao",
    );
  });
});

describe("recebimento", () => {
  it("⭐ parcial → recebido; entra no custo médio; recebido_em só ao fechar", () => {
    const p = produtoNovo();
    const { id } = pedido([{ produto_id: p, quantidade: 10, custo_unitario_cents: 2000 }]);
    enviar(id);
    const it = item(id, p);
    expect(receber(id, [{ item_id: it, quantidade: 4 }]).status).toBe("recebido_parcial");
    expect(sql(`select recebido_em is null from public.estoque_pedidos_compra where id = '${id}';`)).toBe("t");
    // A nota veio mais cara no resto: custo informado no recebimento.
    expect(receber(id, [{ item_id: it, quantidade: 6, custo_unitario_cents: 3000 }]).status).toBe("recebido");
    expect(sql(`select recebido_em is not null from public.estoque_pedidos_compra where id = '${id}';`)).toBe("t");
    // (4×2000 + 6×3000) / 10 = 2600
    expect(posicao(p)).toBe("10|2600");
    expect(sql(`select recebido::numeric(14,0) from public.estoque_pedido_itens_recebidos where item_id = '${it}';`)).toBe("10");
  });

  it("não recebe além do pedido; reenvio com a mesma chave não grava de novo", () => {
    const p = produtoNovo();
    const { id } = pedido([{ produto_id: p, quantidade: 3, custo_unitario_cents: 100 }]);
    enviar(id);
    const it = item(id, p);
    expect(
      erro(
        `select public.fn_estoque_pedido_receber('${ORG}', '${id}', '${JSON.stringify({ idempotency_key: randomUUID(), itens: [{ item_id: it, quantidade: 4 }] })}'::jsonb);`,
        ATENDENTE,
      ),
    ).toContain("estoque_recebimento_excede");
    const chave = randomUUID();
    receber(id, [{ item_id: it, quantidade: 2 }], ATENDENTE, chave);
    expect(receber(id, [{ item_id: it, quantidade: 2 }], ATENDENTE, chave).ja_existia).toBe(true);
    expect(posicao(p)).toBe("2|100");
  });

  it("produto com lote exige o código no recebimento", () => {
    const p = produtoNovo(true);
    const { id } = pedido([{ produto_id: p, quantidade: 2, custo_unitario_cents: 100 }]);
    enviar(id);
    const it = item(id, p);
    expect(
      erro(
        `select public.fn_estoque_pedido_receber('${ORG}', '${id}', '${JSON.stringify({ idempotency_key: randomUUID(), itens: [{ item_id: it, quantidade: 2 }] })}'::jsonb);`,
        ATENDENTE,
      ),
    ).toContain("estoque_lote_obrigatorio");
    receber(id, [{ item_id: it, quantidade: 2, lote_codigo: "NF-9", validade: "2028-01-31" }]);
    expect(sql(`select quantidade::numeric(14,0) from public.estoque_lote_saldos where produto_id = '${p}' and codigo = 'NF-9';`)).toBe("2");
  });

  it("estorno do recebimento reabre o pedido e desfaz a média", () => {
    const p = produtoNovo();
    const { id } = pedido([{ produto_id: p, quantidade: 4, custo_unitario_cents: 500 }]);
    enviar(id);
    receber(id, [{ item_id: item(id, p), quantidade: 4 }]);
    expect(status(id)).toBe("recebido");
    const mov = sql(`select id from public.estoque_movimentos where referencia_id = '${item(id, p)}' and tipo = 'compra';`);
    comoUsuario(GERENTE, `select public.fn_estoque_estornar('${ORG}', '${mov}', 'Recebido no pedido errado');`);
    expect(status(id)).toBe("enviado");
    expect(sql(`select recebido_em is null from public.estoque_pedidos_compra where id = '${id}';`)).toBe("t");
    expect(posicao(p)).toBe("0|500");
  });

  it("cancelar: gerente com motivo; pedido recebido não cancela", () => {
    const p = produtoNovo();
    const a = pedido([{ produto_id: p, quantidade: 1, custo_unitario_cents: 1 }]);
    comoUsuario(GERENTE, `select public.fn_estoque_pedido_cancelar('${ORG}', '${a.id}', 'Fornecedor sem prazo');`);
    expect(status(a.id)).toBe("cancelado");
    const b = pedido([{ produto_id: p, quantidade: 1, custo_unitario_cents: 1 }]);
    enviar(b.id);
    receber(b.id, [{ item_id: item(b.id, p), quantidade: 1 }]);
    expect(erro(`select public.fn_estoque_pedido_cancelar('${ORG}', '${b.id}', 'Tarde demais');`, GERENTE)).toContain(
      "estoque_pedido_estado_invalido",
    );
  });

  it("⭐ posição continua = soma do livro-razão", () => {
    expect(sql(`select count(*) from public.fn_estoque_conferir_posicoes('${ORG}');`)).toBe("0");
  });
});

describe("isolamento", () => {
  it("outra org não vê fornecedor nem pedido, e não recebe pedido alheio", () => {
    expect(comoUsuario(B_DONO, `select count(*) from public.estoque_fornecedores where organization_id = '${ORG}';`)).toBe("0");
    expect(comoUsuario(B_DONO, `select count(*) from public.estoque_pedidos_compra where organization_id = '${ORG}';`)).toBe("0");
    expect(comoUsuario(B_DONO, `select count(*) from public.estoque_pedido_itens_recebidos where organization_id = '${ORG}';`)).toBe("0");
    const p = produtoNovo();
    const { id } = pedido([{ produto_id: p, quantidade: 1, custo_unitario_cents: 1 }]);
    enviar(id);
    expect(
      erro(
        `select public.fn_estoque_pedido_receber('${ORG}', '${id}', '${JSON.stringify({ idempotency_key: randomUUID(), itens: [{ item_id: item(id, p), quantidade: 1 }] })}'::jsonb);`,
        B_DONO,
      ),
    ).toContain("clinica_sem_permissao");
  });
});
