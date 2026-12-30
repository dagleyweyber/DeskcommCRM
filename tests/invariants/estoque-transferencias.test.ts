import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";

import { beforeAll, describe, expect, it } from "vitest";

/**
 * Rede de franquia (0252) e pedidos de transferência central ↔ loja (0253).
 *
 * R-EST-06 no banco: saída (`transferencia_saida`) no DESPACHO, por FEFO e sem
 * lote vencido, sem deixar a central negativa; entrada (`transferencia_entrada`)
 * só no RECEBIMENTO conferido (≤ enviado), com custo = custo da central + frete
 * rateado; diferença marca o pedido divergente. R-EST-11: cada lado só age no
 * próprio papel (loja pede/cancela/recebe; central aceita/separa/despacha/recusa).
 * Rede: uma central por rede, uma rede por org, pedido em andamento trava a saída;
 * quem é de fora (ou de outra loja) não vê o pedido.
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

const id = (n: number) => `e5701253-0000-4000-8000-${String(n).padStart(12, "0")}`;
const uid = (n: number) => `e5701253-1111-4000-8000-${String(n).padStart(12, "0")}`;

const CENTRAL = id(1);
const LOJA = id(2);
const LOJA2 = id(3);
const FORA = id(4);
const OUTRA_CENTRAL = id(5);

const GER_CENTRAL = uid(1);
const AT_CENTRAL = uid(2);
const AT_LOJA = uid(3);
const GER_LOJA = uid(4);
const AT_LOJA2 = uid(5);
const AT_FORA = uid(6);

let REDE = "";

const json = <T>(s: string) => JSON.parse(s) as T;
const dia = (dias: number) => sql(`select (current_date + ${dias})::text;`);

function produtoCentral(opts: { lote?: boolean; nome?: string; sku?: string } = {}): string {
  const p = randomUUID();
  const nome = opts.nome ?? `Transf ${p.slice(0, 8)}`;
  sql(`
    insert into public.clinica_produtos (id, organization_id, nome, sku, revenda, insumo, preco_venda_cents, controla_lote)
    values ('${p}', '${CENTRAL}', '${nome}', ${opts.sku ? `'${opts.sku}'` : "null"}, true, false, 5000, ${opts.lote ? "true" : "false"});
  `);
  return p;
}

function entradaCentral(produto: string, quantidade: number, custo: number, lote?: { codigo: string; validade: string }): void {
  const corpo = {
    idempotency_key: randomUUID(),
    produto_id: produto,
    quantidade,
    custo_unitario_cents: custo,
    ...(lote ? { lote_codigo: lote.codigo, validade: lote.validade } : {}),
  };
  comoUsuario(AT_CENTRAL, `select public.fn_estoque_entrada('${CENTRAL}', '${JSON.stringify(corpo)}'::jsonb);`);
}

type Pedido = { id: string; numero: number; ja_existia: boolean };
const solicitar = (itens: Array<{ produto_id: string; quantidade: number }>, chave = randomUUID(), usuario = AT_LOJA, org = LOJA): Pedido =>
  json<Pedido>(
    comoUsuario(usuario, `select public.fn_estoque_transferencia_solicitar('${org}', '${JSON.stringify({ idempotency_key: chave, itens })}'::jsonb);`),
  );
const passo = (fn: string, org: string, t: string, usuario: string, extra = "") =>
  comoUsuario(usuario, `select public.fn_estoque_transferencia_${fn}('${org}', '${t}'${extra});`);
const despachar = (t: string, dados: object, usuario = AT_CENTRAL) =>
  json<{ status: string; linhas: number }>(passo("despachar", CENTRAL, t, usuario, `, '${JSON.stringify(dados)}'::jsonb`));
const receber = (t: string, dados: object, usuario = AT_LOJA) =>
  json<{ status: string; divergente: boolean; faltou: number }>(passo("receber", LOJA, t, usuario, `, '${JSON.stringify(dados)}'::jsonb`));

const status = (t: string) => sql(`select status from public.estoque_transferencias where id = '${t}';`);
const itensDe = (t: string) =>
  json<Array<{ id: string; produto: string; pedido: number; enviado: number | null }>>(
    sql(`select coalesce(json_agg(json_build_object('id', id, 'produto', produto_central_id, 'pedido', quantidade_solicitada, 'enviado', quantidade_enviada) order by posicao), '[]') from public.estoque_transferencia_itens where transferencia_id = '${t}';`),
  );
const enviosDe = (t: string) =>
  json<Array<{ id: string; item: string; lote: string | null; qtd: number; custo: number; frete: number; recebido: number | null }>>(
    sql(`
      select coalesce(json_agg(json_build_object('id', e.id, 'item', e.item_id, 'lote', e.lote_codigo, 'qtd', e.quantidade_enviada,
                                                 'custo', e.custo_unitario_cents, 'frete', e.frete_unitario_cents, 'recebido', e.quantidade_recebida)
                               order by i.posicao, e.validade nulls last), '[]')
        from public.estoque_transferencia_envios e join public.estoque_transferencia_itens i on i.id = e.item_id
       where e.transferencia_id = '${t}';
    `),
  );
const saldo = (org: string, produto: string) =>
  Number(sql(`select coalesce(sum(quantidade), 0) from public.estoque_movimentos where organization_id = '${org}' and produto_id = '${produto}';`));
const produtoNaLoja = (produtoCentralId: string) =>
  sql(`select produto_id from public.estoque_produto_vinculos where organization_id = '${LOJA}' and produto_central_id = '${produtoCentralId}';`);
const avisosAbertos = (org: string, t: string) =>
  Number(sql(`select count(*) from public.agent_inbox_items where organization_id = '${org}' and ref_id = '${t}' and status <> 'resolved';`));

beforeAll(() => {
  sql(`
    insert into auth.users (id, email) values
      ('${GER_CENTRAL}', 'transf-ger-central@invariant.test'),
      ('${AT_CENTRAL}', 'transf-at-central@invariant.test'),
      ('${AT_LOJA}', 'transf-at-loja@invariant.test'),
      ('${GER_LOJA}', 'transf-ger-loja@invariant.test'),
      ('${AT_LOJA2}', 'transf-at-loja2@invariant.test'),
      ('${AT_FORA}', 'transf-at-fora@invariant.test')
      on conflict (id) do nothing;
    insert into public.organizations (id, slug, legal_name, display_name) values
      ('${CENTRAL}', 'transf-central', 'Transf Central', 'Transf Central'),
      ('${LOJA}', 'transf-loja', 'Transf Loja', 'Transf Loja'),
      ('${LOJA2}', 'transf-loja2', 'Transf Loja 2', 'Transf Loja 2'),
      ('${FORA}', 'transf-fora', 'Transf Fora', 'Transf Fora'),
      ('${OUTRA_CENTRAL}', 'transf-outra-central', 'Transf Outra Central', 'Transf Outra Central')
      on conflict (id) do nothing;
    insert into public.user_organizations (user_id, organization_id, role, accepted_at) values
      ('${GER_CENTRAL}', '${CENTRAL}', 'manager', now()),
      ('${AT_CENTRAL}', '${CENTRAL}', 'agent', now()),
      ('${AT_LOJA}', '${LOJA}', 'agent', now()),
      ('${GER_LOJA}', '${LOJA}', 'manager', now()),
      ('${AT_LOJA2}', '${LOJA2}', 'agent', now()),
      ('${AT_FORA}', '${FORA}', 'agent', now())
      on conflict do nothing;
    insert into public.organization_modules (organization_id, module) values
      ('${CENTRAL}', 'clinica_estoque'), ('${LOJA}', 'clinica_estoque'), ('${LOJA2}', 'clinica_estoque'),
      ('${FORA}', 'clinica_estoque'), ('${OUTRA_CENTRAL}', 'clinica_estoque')
      on conflict (organization_id, module) do nothing;
  `);
  REDE = json<{ id: string }>(sql(`select public.fn_rede_admin_criar('Rede Transf ${randomUUID().slice(0, 6)}', '${CENTRAL}', null);`)).id;
  sql(`
    select public.fn_rede_admin_incluir('${REDE}', '${LOJA}', null);
    select public.fn_rede_admin_incluir('${REDE}', '${LOJA2}', null);
  `);
});

describe("rede (0252)", () => {
  it("a loja vê a rede e a central, não os outros franqueados; a central vê os franqueados", () => {
    const daLoja = json<{ papel: string; central: { id: string }; unidades: unknown[] }>(comoUsuario(AT_LOJA, `select public.fn_rede_minha('${LOJA}');`));
    expect(daLoja.papel).toBe("franchisee");
    expect(daLoja.central.id).toBe(CENTRAL);
    expect(daLoja.unidades).toEqual([]);
    const daCentral = json<{ papel: string; unidades: Array<{ id: string }> }>(comoUsuario(AT_CENTRAL, `select public.fn_rede_minha('${CENTRAL}');`));
    expect(daCentral.papel).toBe("franchisor");
    expect(daCentral.unidades.map((u) => u.id).sort()).toEqual([LOJA, LOJA2].sort());
  });

  it("quem não é membro da org não lê a rede dela; org fora de rede recebe rede null", () => {
    expect(erro(`select public.fn_rede_minha('${LOJA}');`, AT_FORA)).toMatch(/clinica_sem_permissao/);
    expect(json<{ rede: null }>(comoUsuario(AT_FORA, `select public.fn_rede_minha('${FORA}');`)).rede).toBeNull();
  });

  it("uma central por rede, uma rede por org; mover traz de outra rede numa transação; a central não sai", () => {
    expect(erro(`select public.fn_rede_admin_criar('Outra ${randomUUID().slice(0, 6)}', '${LOJA}', null);`)).toMatch(/rede_org_ja_em_rede/);
    const outra = json<{ id: string }>(sql(`select public.fn_rede_admin_criar('Outra ${randomUUID().slice(0, 6)}', '${OUTRA_CENTRAL}', null);`)).id;
    expect(erro(`select public.fn_rede_admin_incluir('${outra}', '${FORA}', null); select public.fn_rede_admin_incluir('${REDE}', '${FORA}', null);`)).toMatch(
      /rede_org_ja_em_rede/,
    );
    const movido = json<{ saiu_de: string }>(sql(`select public.fn_rede_admin_incluir('${REDE}', '${FORA}', null, true);`));
    expect(movido.saiu_de).toBe(outra);
    expect(Number(sql(`select count(*) from public.org_network_members where organization_id = '${FORA}' and left_at is null;`))).toBe(1);
    expect(Number(sql(`select count(*) from public.org_network_members where organization_id = '${FORA}';`))).toBe(2); // histórico
    sql(`select public.fn_rede_admin_remover('${REDE}', '${FORA}', null);`);
    expect(erro(`select public.fn_rede_admin_remover('${REDE}', '${CENTRAL}', null);`)).toMatch(/rede_central_nao_sai/);
  });

  it("usuário autenticado não escreve nas tabelas da rede nem executa as funções do admin", () => {
    expect(erro(`delete from public.org_network_members where organization_id = '${CENTRAL}';`, GER_CENTRAL)).toMatch(/permission denied/);
    expect(erro(`select public.fn_rede_admin_incluir('${REDE}', '${FORA}', '${GER_CENTRAL}');`, GER_CENTRAL)).toMatch(/permission denied/);
  });
});

describe("pedido completo: solicitar → aceitar → separar → despachar (FEFO) → receber conferido", () => {
  it("fluxo feliz com divergência, custo + frete, lote e produto criado na loja", () => {
    const comLote = produtoCentral({ lote: true });
    const semLote = produtoCentral({ sku: `SKU-${randomUUID().slice(0, 6)}` });
    entradaCentral(comLote, 3, 1000, { codigo: "A", validade: dia(20) });
    entradaCentral(comLote, 5, 2000, { codigo: "B", validade: dia(200) });
    entradaCentral(comLote, 4, 500, { codigo: "VENCIDO", validade: dia(-1) });
    entradaCentral(semLote, 10, 300);

    // Catálogo da central visto da loja
    const cat = json<{ central: { id: string }; produtos: Array<{ id: string; disponivel: boolean }> }>(
      comoUsuario(AT_LOJA, `select public.fn_estoque_rede_catalogo('${LOJA}');`),
    );
    expect(cat.central.id).toBe(CENTRAL);
    expect(cat.produtos.find((p) => p.id === comLote)?.disponivel).toBe(true);

    // Solicitar (idempotente) → aviso + evento para a CENTRAL
    const chave = randomUUID();
    const pedido = solicitar([{ produto_id: comLote, quantidade: 5 }, { produto_id: semLote, quantidade: 4 }], chave);
    expect(solicitar([{ produto_id: comLote, quantidade: 5 }], chave).ja_existia).toBe(true);
    expect(status(pedido.id)).toBe("solicitado");
    expect(avisosAbertos(CENTRAL, pedido.id)).toBe(1);
    expect(Number(sql(`select count(*) from public.event_log where organization_id = '${CENTRAL}' and entity_id = '${pedido.id}' and event_type = 'estoque_transferencia.status';`))).toBe(1);
    expect(sql(`select solicitado_por_nome from public.estoque_transferencias where id = '${pedido.id}';`)).toBe("transf-at-loja@invariant.test");

    // A loja não age do lado da central (nem vê como "central")
    expect(erro(`select public.fn_estoque_transferencia_aceitar('${LOJA}', '${pedido.id}');`, AT_LOJA)).toMatch(/estoque_transferencia_nao_encontrada/);

    // Aceitar ("Receber pedido") → aviso passa para a loja
    expect(json<{ status: string }>(passo("aceitar", CENTRAL, pedido.id, AT_CENTRAL)).status).toBe("aceito");
    expect(avisosAbertos(CENTRAL, pedido.id)).toBe(0);
    expect(avisosAbertos(LOJA, pedido.id)).toBe(1);
    expect(json<{ ja_estava: boolean }>(passo("aceitar", CENTRAL, pedido.id, AT_CENTRAL)).ja_estava).toBe(true);
    passo("separar", CENTRAL, pedido.id, AT_CENTRAL);

    // Despachar: manda 4 do produto com lote (pediu 5) → FEFO A(3) + B(1), vencido não sai
    const [itemLote, itemSem] = itensDe(pedido.id);
    const d = despachar(pedido.id, {
      itens: [{ item_id: itemLote?.id, quantidade: 4 }],
      frete_cents: 1000,
      previsao_entrega: dia(3),
    });
    expect(d.status).toBe("despachado");
    const envios = enviosDe(pedido.id);
    expect(envios.map((e) => [e.lote, e.qtd])).toEqual([
      ["A", 3],
      ["B", 1],
      [null, 4],
    ]);
    expect(itensDe(pedido.id).map((i) => i.enviado)).toEqual([4, 4]);
    expect(saldo(CENTRAL, comLote)).toBe(12 - 4);
    expect(saldo(CENTRAL, semLote)).toBe(10 - 4);
    // Custo carimbado = custo médio do momento; frete rateado pelo valor soma o total
    expect(envios.every((e) => e.custo > 0)).toBe(true);
    const freteTotal = envios.reduce((s, e) => s + e.frete * e.qtd, 0);
    expect(Math.abs(freteTotal - 1000)).toBeLessThan(0.05);
    expect(itemSem).toBeDefined();

    // Conferência incompleta e quantidade acima do enviado são recusadas
    expect(erro(`select public.fn_estoque_transferencia_receber('${LOJA}', '${pedido.id}', '${JSON.stringify({ linhas: [{ envio_id: envios[0]?.id, quantidade_recebida: 3 }] })}'::jsonb);`, AT_LOJA)).toMatch(
      /estoque_transferencia_conferencia_incompleta/,
    );
    expect(
      erro(
        `select public.fn_estoque_transferencia_receber('${LOJA}', '${pedido.id}', '${JSON.stringify({ linhas: envios.map((e) => ({ envio_id: e.id, quantidade_recebida: e.qtd + 1 })) })}'::jsonb);`,
        AT_LOJA,
      ),
    ).toMatch(/estoque_transferencia_recebida_invalida/);
    // A central não dá o recebimento da loja
    expect(erro(`select public.fn_estoque_transferencia_receber('${CENTRAL}', '${pedido.id}', '{"linhas":[]}'::jsonb);`, AT_CENTRAL)).toMatch(
      /estoque_transferencia_nao_encontrada/,
    );

    // Receber: lote B chegou 0 (quebrou) → divergente; o resto entra
    const r = receber(pedido.id, {
      linhas: envios.map((e) => ({ envio_id: e.id, quantidade_recebida: e.lote === "B" ? 0 : e.qtd, ...(e.lote === "B" ? { observacao: "frasco quebrado" } : {}) })),
    });
    expect(r.status).toBe("recebido");
    expect(r.divergente).toBe(true);
    expect(r.faltou).toBe(1);

    // Produto criado na loja com os dados da central, vinculado; lote A chegou com a mesma validade
    const pLojaLote = produtoNaLoja(comLote);
    const pLojaSem = produtoNaLoja(semLote);
    expect(pLojaLote).not.toBe("");
    expect(sql(`select controla_lote from public.clinica_produtos where id = '${pLojaLote}' and organization_id = '${LOJA}';`)).toBe("t");
    expect(saldo(LOJA, pLojaLote)).toBe(3);
    expect(saldo(LOJA, pLojaSem)).toBe(4);
    expect(sql(`select validade::text from public.estoque_lotes where organization_id = '${LOJA}' and produto_id = '${pLojaLote}' and codigo = 'A';`)).toBe(dia(20));
    // Custo de entrada = custo da central + frete por unidade
    const envioA = envios.find((e) => e.lote === "A");
    const custoEntrada = Number(
      sql(`select custo_unitario_cents from public.estoque_movimentos where organization_id = '${LOJA}' and produto_id = '${pLojaLote}' and tipo = 'transferencia_entrada';`),
    );
    expect(Math.abs(custoEntrada - ((envioA?.custo ?? 0) + (envioA?.frete ?? 0)))).toBeLessThan(0.001);
    // Divergência avisa a central; os avisos da loja fecham
    expect(avisosAbertos(CENTRAL, pedido.id)).toBe(1);
    expect(avisosAbertos(LOJA, pedido.id)).toBe(0);
    // Linha do tempo com cada passo
    expect(sql(`select string_agg(status, ',' order by em, status) from public.estoque_transferencia_eventos where transferencia_id = '${pedido.id}';`)).toBe(
      "solicitado,aceito,em_separacao,despachado,recebido",
    );
    // Receber de novo não lança duas vezes
    expect(json<{ ja_estava: boolean }>(passo("receber", LOJA, pedido.id, AT_LOJA, `, '{"linhas":[]}'::jsonb`)).ja_estava).toBe(true);
    expect(saldo(LOJA, pLojaSem)).toBe(4);

    // Segundo pedido do mesmo produto usa o vínculo (não cria outro produto)
    const p2 = solicitar([{ produto_id: semLote, quantidade: 1 }]);
    passo("aceitar", CENTRAL, p2.id, AT_CENTRAL);
    despachar(p2.id, {});
    receber(p2.id, { linhas: enviosDe(p2.id).map((e) => ({ envio_id: e.id, quantidade_recebida: e.qtd })) });
    expect(produtoNaLoja(semLote)).toBe(pLojaSem);
    expect(saldo(LOJA, pLojaSem)).toBe(5);
    expect(Number(sql(`select count(*) from public.clinica_produtos where organization_id = '${LOJA}' and id = '${pLojaSem}';`))).toBe(1);
    // Numeração única e sequencial por rede
    expect(p2.numero).toBe(pedido.numero + 1);
  });

  it("produto da loja com o mesmo SKU é reaproveitado (não duplica o cadastro)", () => {
    const sku = `SKU-${randomUUID().slice(0, 6)}`;
    const pc = produtoCentral({ sku });
    entradaCentral(pc, 5, 100);
    const pl = randomUUID();
    sql(`insert into public.clinica_produtos (id, organization_id, nome, sku, revenda, insumo, preco_venda_cents) values ('${pl}', '${LOJA}', 'Nome local ${pl.slice(0, 6)}', '${sku}', true, false, 100);`);
    const p = solicitar([{ produto_id: pc, quantidade: 2 }]);
    passo("aceitar", CENTRAL, p.id, AT_CENTRAL);
    despachar(p.id, {});
    receber(p.id, { linhas: enviosDe(p.id).map((e) => ({ envio_id: e.id, quantidade_recebida: e.qtd })) });
    expect(produtoNaLoja(pc)).toBe(pl);
    expect(saldo(LOJA, pl)).toBe(2);
  });
});

describe("travas de estado, papel e saldo", () => {
  it("sem saldo na central o despacho é recusado e nada sai", () => {
    const p = produtoCentral();
    entradaCentral(p, 2, 100);
    const t = solicitar([{ produto_id: p, quantidade: 5 }]);
    passo("aceitar", CENTRAL, t.id, AT_CENTRAL);
    expect(erro(`select public.fn_estoque_transferencia_despachar('${CENTRAL}', '${t.id}', '{}'::jsonb);`, AT_CENTRAL)).toMatch(/estoque_transferencia_sem_saldo/);
    expect(saldo(CENTRAL, p)).toBe(2);
    expect(status(t.id)).toBe("aceito");
    expect(Number(sql(`select count(*) from public.estoque_transferencia_envios where transferencia_id = '${t.id}';`))).toBe(0);
  });

  it("só lote vencido também é sem saldo (vencido não sai)", () => {
    const p = produtoCentral({ lote: true });
    entradaCentral(p, 5, 100, { codigo: "V1", validade: dia(-3) });
    const t = solicitar([{ produto_id: p, quantidade: 1 }]);
    passo("aceitar", CENTRAL, t.id, AT_CENTRAL);
    expect(erro(`select public.fn_estoque_transferencia_despachar('${CENTRAL}', '${t.id}', '{}'::jsonb);`, AT_CENTRAL)).toMatch(/estoque_transferencia_sem_saldo/);
  });

  it("recusar é de gerente da central, com motivo; depois não há mais passo", () => {
    const p = produtoCentral();
    const t = solicitar([{ produto_id: p, quantidade: 1 }]);
    expect(erro(`select public.fn_estoque_transferencia_recusar('${CENTRAL}', '${t.id}', 'sem estoque');`, AT_CENTRAL)).toMatch(/clinica_sem_permissao/);
    expect(erro(`select public.fn_estoque_transferencia_recusar('${CENTRAL}', '${t.id}', 'x');`, GER_CENTRAL)).toMatch(/clinica_motivo_obrigatorio/);
    expect(json<{ status: string }>(passo("recusar", CENTRAL, t.id, GER_CENTRAL, `, 'sem estoque no momento'`)).status).toBe("recusado");
    expect(avisosAbertos(LOJA, t.id)).toBe(1);
    expect(erro(`select public.fn_estoque_transferencia_aceitar('${CENTRAL}', '${t.id}');`, AT_CENTRAL)).toMatch(/estoque_transferencia_estado_invalido/);
  });

  it("a loja cancela só antes de a central aceitar", () => {
    const p = produtoCentral();
    const t1 = solicitar([{ produto_id: p, quantidade: 1 }]);
    expect(json<{ status: string }>(passo("cancelar", LOJA, t1.id, AT_LOJA, `, 'pedi errado'`)).status).toBe("cancelado");
    const t2 = solicitar([{ produto_id: p, quantidade: 1 }]);
    passo("aceitar", CENTRAL, t2.id, AT_CENTRAL);
    expect(erro(`select public.fn_estoque_transferencia_cancelar('${LOJA}', '${t2.id}', 'pedi errado');`, AT_LOJA)).toMatch(/estoque_transferencia_estado_invalido/);
    passo("recusar", CENTRAL, t2.id, GER_CENTRAL, `, 'limpando o teste'`);
  });

  it("a central não faz pedido; org fora de rede não faz pedido; produto que não é da central é recusado", () => {
    const p = produtoCentral();
    expect(erro(`select public.fn_estoque_transferencia_solicitar('${CENTRAL}', '${JSON.stringify({ idempotency_key: randomUUID(), itens: [{ produto_id: p, quantidade: 1 }] })}'::jsonb);`, AT_CENTRAL)).toMatch(
      /estoque_transferencia_central_nao_pede/,
    );
    expect(erro(`select public.fn_estoque_transferencia_solicitar('${FORA}', '${JSON.stringify({ idempotency_key: randomUUID(), itens: [{ produto_id: p, quantidade: 1 }] })}'::jsonb);`, AT_FORA)).toMatch(
      /estoque_transferencia_sem_rede/,
    );
    const daLoja = randomUUID();
    sql(`insert into public.clinica_produtos (id, organization_id, nome, revenda, insumo, preco_venda_cents) values ('${daLoja}', '${LOJA}', 'Da loja ${daLoja.slice(0, 6)}', true, false, 100);`);
    expect(erro(`select public.fn_estoque_transferencia_solicitar('${LOJA}', '${JSON.stringify({ idempotency_key: randomUUID(), itens: [{ produto_id: daLoja, quantidade: 1 }] })}'::jsonb);`, AT_LOJA)).toMatch(
      /estoque_produto_nao_encontrado/,
    );
  });

  it("loja com pedido em andamento não sai da rede", () => {
    const p = produtoCentral();
    const t = solicitar([{ produto_id: p, quantidade: 1 }], randomUUID(), AT_LOJA2, LOJA2);
    expect(erro(`select public.fn_rede_admin_remover('${REDE}', '${LOJA2}', null);`)).toMatch(/rede_org_com_pendencia/);
    passo("cancelar", LOJA2, t.id, AT_LOJA2, `, 'fim do teste'`);
  });
});

describe("isolamento (RLS)", () => {
  it("só a loja e a central do pedido leem; outra loja da rede e quem é de fora não", () => {
    const p = produtoCentral();
    const t = solicitar([{ produto_id: p, quantidade: 1 }]);
    const conta = (u: string, tabela: string, col = "transferencia_id") =>
      Number(comoUsuario(u, `select count(*) from public.${tabela} where ${col} = '${t.id}';`));
    expect(conta(AT_LOJA, "estoque_transferencias", "id")).toBe(1);
    expect(conta(AT_CENTRAL, "estoque_transferencias", "id")).toBe(1);
    expect(conta(AT_CENTRAL, "estoque_transferencia_itens")).toBe(1);
    expect(conta(AT_CENTRAL, "estoque_transferencia_eventos")).toBe(1);
    expect(conta(AT_LOJA2, "estoque_transferencias", "id")).toBe(0);
    expect(conta(AT_LOJA2, "estoque_transferencia_itens")).toBe(0);
    expect(conta(AT_LOJA2, "estoque_transferencia_eventos")).toBe(0);
    expect(conta(AT_FORA, "estoque_transferencias", "id")).toBe(0);
    // A loja 2 também não age no pedido da loja 1
    expect(erro(`select public.fn_estoque_transferencia_cancelar('${LOJA2}', '${t.id}', 'tentando burlar');`, AT_LOJA2)).toMatch(
      /estoque_transferencia_nao_encontrada/,
    );
    passo("cancelar", LOJA, t.id, AT_LOJA, `, 'fim do teste'`);
  });

  it("usuário autenticado não escreve direto nas tabelas do pedido", () => {
    expect(erro(`update public.estoque_transferencias set status = 'recebido' where destino_org_id = '${LOJA}';`, GER_LOJA)).toMatch(/permission denied/);
    expect(erro(`delete from public.estoque_transferencia_eventos;`, GER_CENTRAL)).toMatch(/permission denied/);
  });
});
