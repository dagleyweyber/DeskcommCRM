import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";

import { beforeAll, describe, expect, it } from "vitest";

/**
 * Módulos Clínica, Fase 4e (migration 0249): inventário.
 *
 * R-EST-07 no banco: a conclusão lança UM movimento `inventario` por linha com
 * diferença (`contado − saldo do sistema no instante da contagem`), nunca
 * sobrescreve saldo; o que saiu depois da contagem continua valendo; produto com
 * lote conta por lote (e a parte "sem lote" só aceita 0); linha não contada não
 * ajusta; travas de papel, estado, org; e os alertas da 0245 acompanham.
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

const ORG = "e5701249-0000-4000-8000-000000000001";
const ORG_SEM = "e5701249-0000-4000-8000-000000000002";
const GERENTE = "e5701249-1111-4000-8000-000000000001";
const ATENDENTE = "e5701249-1111-4000-8000-000000000002";
const DONO_SEM = "e5701249-1111-4000-8000-000000000003";

function produtoNovo(opts: { lote?: boolean; org?: string } = {}): string {
  const id = randomUUID();
  sql(`
    insert into public.clinica_produtos (id, organization_id, nome, revenda, insumo, preco_venda_cents, controla_lote)
    values ('${id}', '${opts.org ?? ORG}', 'Inv ${id.slice(0, 8)}', true, false, 5000, ${opts.lote ? "true" : "false"});
  `);
  return id;
}

function entrada(produto: string, quantidade: number, lote?: { codigo: string; validade: string }): void {
  const corpo = {
    idempotency_key: randomUUID(),
    produto_id: produto,
    quantidade,
    custo_unitario_cents: 1000,
    ...(lote ? { lote_codigo: lote.codigo, validade: lote.validade } : {}),
  };
  comoUsuario(ATENDENTE, `select public.fn_estoque_entrada('${ORG}', '${JSON.stringify(corpo)}'::jsonb);`);
}

/** Saída pela baixa automática (venda) — no produto com lote, o que falta sai SEM lote. */
const vender = (produto: string, quantidade: number) =>
  sql(`select public.fn_estoque_baixar('${ORG}', '${produto}', ${quantidade}, 'venda', 'teste', '${randomUUID()}', 'inv:${randomUUID()}');`);

type Aberto = { id: string; numero: number; itens: number; ja_existia: boolean };
const abrir = (produtos: string[] | null, chave = randomUUID(), usuario = GERENTE): Aberto =>
  JSON.parse(
    comoUsuario(
      usuario,
      `select public.fn_estoque_inventario_abrir('${ORG}', '${JSON.stringify({ idempotency_key: chave, ...(produtos ? { produto_ids: produtos } : {}) })}'::jsonb);`,
    ),
  ) as Aberto;

const itens = (inv: string) =>
  JSON.parse(
    sql(`
      select coalesce(json_agg(json_build_object('id', i.id, 'produto', i.produto_id, 'lote', l.codigo, 'contado', i.contado,
                                                 'sistema', i.saldo_sistema, 'movimento', i.movimento_id) order by i.posicao), '[]')
        from public.estoque_inventario_itens i left join public.estoque_lotes l on l.id = i.lote_id
       where i.inventario_id = '${inv}';
    `),
  ) as Array<{ id: string; produto: string; lote: string | null; contado: number | null; sistema: number | null; movimento: string | null }>;

const contar = (inv: string, dados: object, usuario = ATENDENTE) =>
  comoUsuario(usuario, `select public.fn_estoque_inventario_contar('${ORG}', '${inv}', '${JSON.stringify(dados)}'::jsonb);`);

const concluir = (inv: string) =>
  JSON.parse(comoUsuario(GERENTE, `select public.fn_estoque_inventario_concluir('${ORG}', '${inv}');`)) as {
    ajustes: number;
    contados: number;
    sem_contagem: number;
    diferenca_cents: number;
  };

const cancelar = (inv: string) => comoUsuario(GERENTE, `select public.fn_estoque_inventario_cancelar('${ORG}', '${inv}', 'fim do teste');`);

const saldo = (produto: string) => Number(sql(`select coalesce(quantidade, 0) from public.estoque_posicoes where produto_id = '${produto}';`) || "0");
const saldoLote = (produto: string, codigo: string | null) =>
  Number(
    sql(`
      select coalesce(sum(m.quantidade), 0) from public.estoque_movimentos m
        left join public.estoque_lotes l on l.id = m.lote_id
       where m.produto_id = '${produto}' and ${codigo === null ? "m.lote_id is null" : `l.codigo = '${codigo}'`};
    `),
  );
const dia = (dias: number) => sql(`select (current_date + ${dias})::text;`);

beforeAll(() => {
  sql(`
    insert into auth.users (id, email) values
      ('${GERENTE}', 'estoque-inv-gerente@invariant.test'),
      ('${ATENDENTE}', 'estoque-inv-atendente@invariant.test'),
      ('${DONO_SEM}', 'estoque-inv-sem@invariant.test')
      on conflict (id) do nothing;
    insert into public.organizations (id, slug, legal_name, display_name) values
      ('${ORG}', 'estoque-inv-inv', 'Estoque Inv', 'Estoque Inv'),
      ('${ORG_SEM}', 'estoque-inv-inv-sem', 'Estoque Inv Sem', 'Estoque Inv Sem')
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

describe("abrir", () => {
  it("uma linha por produto; idempotente; só um em contagem por vez", () => {
    const p = produtoNovo();
    entrada(p, 10);
    const chave = randomUUID();
    const inv = abrir([p], chave);
    expect(inv.itens).toBe(1);
    expect(abrir([p], chave).ja_existia).toBe(true);
    expect(erro(`select public.fn_estoque_inventario_abrir('${ORG}', '{"idempotency_key":"${randomUUID()}"}'::jsonb);`, GERENTE)).toMatch(
      /estoque_inventario_ja_aberto/,
    );
    cancelar(inv.id);
  });

  it("produto com lote: uma linha por lote com saldo e uma 'sem lote' quando essa parte existe", () => {
    const p = produtoNovo({ lote: true });
    entrada(p, 3, { codigo: "A", validade: dia(200) });
    entrada(p, 2, { codigo: "B", validade: dia(300) });
    vender(p, 7); // 5 saem dos lotes, 2 saem sem lote (saldo sem lote = −2)
    expect(saldoLote(p, null)).toBe(-2);
    const inv = abrir([p]);
    const linhas = itens(inv.id);
    expect(linhas).toHaveLength(1); // A e B zerados não entram; só a parte sem lote
    expect(linhas[0]?.lote).toBeNull();
    cancelar(inv.id);
  });
});

describe("contar e concluir (R-EST-07)", () => {
  it("diferença vira UM movimento `inventario` com motivo; o saldo fica igual ao contado", () => {
    const p = produtoNovo();
    entrada(p, 10);
    const inv = abrir([p]);
    const [linha] = itens(inv.id);
    contar(inv.id, { itens: [{ item_id: linha?.id, contado: 7 }] });
    const r = concluir(inv.id);
    expect(r.ajustes).toBe(1);
    expect(r.diferenca_cents).toBe(-3000);
    expect(saldo(p)).toBe(7);
    expect(
      sql(`select tipo || '|' || quantidade::numeric(14,0) || '|' || motivo from public.estoque_movimentos where referencia_id = '${linha?.id}';`),
    ).toBe(`inventario|-3|Inventário nº ${inv.numero}`);
    expect(sql(`select status from public.estoque_inventarios where id = '${inv.id}';`)).toBe("concluido");
    expect(erro(`select public.fn_estoque_inventario_concluir('${ORG}', '${inv.id}');`, GERENTE)).toMatch(/estoque_inventario_estado_invalido/);
  });

  it("saída DEPOIS da contagem continua valendo (ajuste é contado − sistema na contagem)", () => {
    const p = produtoNovo();
    entrada(p, 10);
    const inv = abrir([p]);
    const [linha] = itens(inv.id);
    contar(inv.id, { itens: [{ item_id: linha?.id, contado: 9 }] }); // faltou 1
    vender(p, 2); // venda depois de contar
    concluir(inv.id);
    expect(saldo(p)).toBe(7); // 9 contados − 2 vendidos
  });

  it("recontar substitui; sem diferença não lança nada; não contado fica sem ajuste", () => {
    const a = produtoNovo();
    const b = produtoNovo();
    entrada(a, 5);
    entrada(b, 5);
    const inv = abrir([a, b]);
    const linhas = itens(inv.id);
    const la = linhas.find((l) => l.produto === a);
    contar(inv.id, { itens: [{ item_id: la?.id, contado: 1 }] });
    contar(inv.id, { itens: [{ item_id: la?.id, contado: 5 }] });
    const r = concluir(inv.id);
    expect(r).toMatchObject({ ajustes: 0, contados: 1, sem_contagem: 1 });
    expect(saldo(a)).toBe(5);
    expect(saldo(b)).toBe(5);
  });

  it("produto com lote: ajusta por lote, inclui lote achado e zera a parte sem lote", () => {
    const p = produtoNovo({ lote: true });
    entrada(p, 4, { codigo: "L1", validade: dia(100) });
    vender(p, 6); // L1 zera e 2 saem sem lote
    entrada(p, 5, { codigo: "L2", validade: dia(150) });
    const inv = abrir([p]);
    const linhas = itens(inv.id);
    const semLote = linhas.find((l) => l.lote === null);
    const l2 = linhas.find((l) => l.lote === "L2");
    expect(erro(`select public.fn_estoque_inventario_contar('${ORG}', '${inv.id}', '${JSON.stringify({ itens: [{ item_id: semLote?.id, contado: 1 }] })}'::jsonb);`, ATENDENTE)).toMatch(
      /estoque_inventario_sem_lote_conta_zero/,
    );
    contar(inv.id, {
      itens: [
        { item_id: semLote?.id, contado: 0 },
        { item_id: l2?.id, contado: 4 },
      ],
      novos_lotes: [{ produto_id: p, lote_codigo: "ACHADO", validade: dia(90), contado: 3 }],
    });
    const r = concluir(inv.id);
    expect(r.ajustes).toBe(3);
    expect(saldoLote(p, null)).toBe(0);
    expect(saldoLote(p, "L2")).toBe(4);
    expect(saldoLote(p, "ACHADO")).toBe(3);
    expect(saldo(p)).toBe(7);
  });

  it("concluir reconcilia os alertas de mínimo (0245)", () => {
    const p = produtoNovo();
    entrada(p, 10);
    comoUsuario(GERENTE, `select public.fn_estoque_nivel_salvar('${ORG}', '${p}', 5, null);`);
    expect(Number(sql(`select count(*) from public.estoque_alertas where produto_id = '${p}' and resolvido_em is null;`))).toBe(0);
    const inv = abrir([p]);
    const [linha] = itens(inv.id);
    contar(inv.id, { itens: [{ item_id: linha?.id, contado: 2 }] });
    concluir(inv.id);
    expect(Number(sql(`select count(*) from public.estoque_alertas where produto_id = '${p}' and resolvido_em is null;`))).toBe(1);
  });
});

describe("travas", () => {
  it("atendente conta, mas não abre nem conclui nem cancela", () => {
    const p = produtoNovo();
    entrada(p, 1);
    expect(erro(`select public.fn_estoque_inventario_abrir('${ORG}', '{"idempotency_key":"${randomUUID()}"}'::jsonb);`, ATENDENTE)).toMatch(
      /clinica_sem_permissao/,
    );
    const inv = abrir([p]);
    const [linha] = itens(inv.id);
    contar(inv.id, { itens: [{ item_id: linha?.id, contado: 1 }] });
    expect(erro(`select public.fn_estoque_inventario_concluir('${ORG}', '${inv.id}');`, ATENDENTE)).toMatch(/clinica_sem_permissao/);
    expect(erro(`select public.fn_estoque_inventario_cancelar('${ORG}', '${inv.id}', 'motivo ok');`, ATENDENTE)).toMatch(/clinica_sem_permissao/);
    expect(erro(`select public.fn_estoque_inventario_cancelar('${ORG}', '${inv.id}', 'x');`, GERENTE)).toMatch(/clinica_motivo_obrigatorio/);
    cancelar(inv.id);
    expect(erro(`select public.fn_estoque_inventario_contar('${ORG}', '${inv.id}', '${JSON.stringify({ itens: [{ item_id: linha?.id, contado: 1 }] })}'::jsonb);`, ATENDENTE)).toMatch(
      /estoque_inventario_estado_invalido/,
    );
  });

  it("outra org e org sem módulo não enxergam nem mexem", () => {
    const p = produtoNovo();
    const inv = abrir([p]);
    expect(Number(comoUsuario(DONO_SEM, `select count(*) from public.estoque_inventarios where id = '${inv.id}';`))).toBe(0);
    expect(erro(`select public.fn_estoque_inventario_contar('${ORG_SEM}', '${inv.id}', '{"itens":[]}'::jsonb);`, DONO_SEM)).toMatch(
      /clinica_modulo_inativo/,
    );
    const outro = produtoNovo({ org: ORG_SEM });
    expect(
      erro(`select public.fn_estoque_inventario_abrir('${ORG}', '${JSON.stringify({ idempotency_key: randomUUID(), produto_ids: [outro] })}'::jsonb);`, GERENTE),
    ).toMatch(/estoque_produto_nao_encontrado|estoque_inventario_ja_aberto/);
    cancelar(inv.id);
  });

  it("ninguém escreve direto nas tabelas do inventário", () => {
    expect(erro(`update public.estoque_inventarios set status = 'concluido' where organization_id = '${ORG}';`, GERENTE)).toMatch(/permission denied/);
    expect(erro(`update public.estoque_inventario_itens set contado = 1 where organization_id = '${ORG}';`, GERENTE)).toMatch(/permission denied/);
  });
});
