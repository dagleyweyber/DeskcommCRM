import { describe, expect, it } from "vitest";

import { conciliar, paraResumoAnual, porLoja, ranking, SUFIXO_OUTRAS } from "@/lib/financeiro/consolidado";
import { montarDre, somaMeses } from "@/lib/financeiro/dre";
import type { ConsolidadoRedeBruto } from "@/lib/financeiro";

const CENTRAL = "c0000000-0000-4000-8000-000000000001";
const LOJA = "c0000000-0000-4000-8000-000000000002";

/**
 * Rede com a central e uma loja. Em março a loja vende 10.000, gasta 2.000 de
 * aluguel e paga 1.000 de royalties à central; a central recebe esses 1.000 e
 * gasta 500 com sistema. Em abril a loja paga mais 300 de royalties que a
 * central ainda não lançou.
 */
function rede(): ConsolidadoRedeBruto {
  return {
    rede: { id: "r", nome: "Rede Teste" },
    ano: 2026,
    regime: "caixa",
    lojas: [
      { organization_id: CENTRAL, nome: "Central", papel: "franchisor", saiu_em: null },
      { organization_id: LOJA, nome: "Loja Norte", papel: "franchisee", saiu_em: null },
    ],
    categorias: [
      { codigo: "1", parent_codigo: null, nome: "Despesas Fixas", tipo: "despesa", natureza: "fixa" },
      { codigo: "1.01", parent_codigo: "1", nome: "Aluguel", tipo: "despesa", natureza: "fixa" },
      { codigo: "1.08", parent_codigo: "1", nome: "Sistema", tipo: "despesa", natureza: "fixa" },
      { codigo: "6", parent_codigo: null, nome: "Receitas", tipo: "receita", natureza: "variavel" },
      { codigo: "6.01", parent_codigo: "6", nome: "Vendas", tipo: "receita", natureza: "variavel" },
      { codigo: "6.07", parent_codigo: "6", nome: "Outras Receitas", tipo: "receita", natureza: "variavel" },
    ],
    realizado: [
      { organization_id: LOJA, codigo: "6.01", tipo: "receita", mes: 3, valor_cents: 1_000_000, intercompany_cents: 0 },
      { organization_id: LOJA, codigo: "1.01", tipo: "despesa", mes: 3, valor_cents: 200_000, intercompany_cents: 0 },
      // Royalties: subcategoria própria da loja → veio mapeada para o grupo "1".
      { organization_id: LOJA, codigo: "1", tipo: "despesa", mes: 3, valor_cents: 100_000, intercompany_cents: 100_000 },
      { organization_id: LOJA, codigo: "1", tipo: "despesa", mes: 4, valor_cents: 30_000, intercompany_cents: 30_000 },
      { organization_id: CENTRAL, codigo: "6.07", tipo: "receita", mes: 3, valor_cents: 100_000, intercompany_cents: 100_000 },
      { organization_id: CENTRAL, codigo: "1.08", tipo: "despesa", mes: 3, valor_cents: 50_000, intercompany_cents: 0 },
    ],
    previsto: [{ organization_id: LOJA, codigo: "1.01", mes: 3, valor_cents: 150_000 }],
    intercompany: [
      { organization_id: LOJA, contraparte_org_id: CENTRAL, tipo: "despesa", valor_cents: 130_000 },
      { organization_id: CENTRAL, contraparte_org_id: LOJA, tipo: "receita", valor_cents: 100_000 },
    ],
  };
}

describe("porLoja", () => {
  it("cada unidade fica com os próprios números, inclusive o que pagou à rede", () => {
    const { lojas } = porLoja(rede());
    const loja = lojas.find((l) => l.organization_id === LOJA)!;
    expect(loja.receita).toBe(1_000_000);
    expect(loja.despesa).toBe(330_000);
    expect(loja.resultado).toBe(670_000);
    expect(loja.margem).toBeCloseTo(0.67);
    expect(loja.despesaIntercompany).toBe(130_000);
  });

  it("o consolidado elimina as duas pontas do que circulou entre unidades", () => {
    const { totais } = porLoja(rede());
    expect(totais.receitaBruta).toBe(1_100_000);
    expect(totais.despesaBruta).toBe(380_000);
    expect(totais.eliminacaoReceita).toBe(100_000);
    expect(totais.eliminacaoDespesa).toBe(130_000);
    expect(totais.receita).toBe(1_000_000);
    expect(totais.despesa).toBe(250_000);
    // A diferença não conciliada (300 de abril) aparece no resultado.
    expect(totais.resultado).toBe(750_000);
  });

  it("filtra por mês", () => {
    const { totais, lojas } = porLoja(rede(), 4);
    expect(totais.despesaBruta).toBe(30_000);
    expect(totais.receita).toBe(0);
    expect(lojas.find((l) => l.organization_id === CENTRAL)!.margem).toBeNull();
  });

  it("orçamento só de despesa, por loja", () => {
    const loja = porLoja(rede()).lojas.find((l) => l.organization_id === LOJA)!;
    expect(loja.previsto).toBe(150_000);
  });

  it("participação soma 100% entre as unidades", () => {
    const soma = porLoja(rede()).lojas.reduce((s, l) => s + (l.participacao ?? 0), 0);
    expect(soma).toBeCloseTo(1);
  });

  it("unidade sem lançamento aparece zerada, não some", () => {
    const c = rede();
    c.realizado = c.realizado.filter((r) => r.organization_id !== CENTRAL);
    const central = porLoja(c).lojas.find((l) => l.organization_id === CENTRAL)!;
    expect(central.receita).toBe(0);
    expect(central.resultado).toBe(0);
  });
});

describe("ranking", () => {
  it("maior resultado primeiro", () => {
    expect(ranking(porLoja(rede()).lojas).map((l) => l.nome)).toEqual(["Loja Norte", "Central"]);
  });
});

describe("paraResumoAnual + montarDre", () => {
  it("DRE da rede sem o intercompany", () => {
    const dre = montarDre(paraResumoAnual(rede(), { eliminar: true }));
    expect(somaMeses(dre.totalReceitas)).toBe(1_000_000);
    expect(somaMeses(dre.totalDespesas)).toBe(250_000);
    expect(somaMeses(dre.resultado)).toBe(750_000);
  });

  it("DRE de uma unidade mantém o que ela pagou à rede", () => {
    const dre = montarDre(paraResumoAnual(rede(), { eliminar: false, lojas: new Set([LOJA]) }));
    expect(somaMeses(dre.totalDespesas)).toBe(330_000);
  });

  it("valor lançado direto no grupo vira a linha de subcategorias das unidades", () => {
    const dre = montarDre(paraResumoAnual(rede(), { eliminar: false }));
    const fixas = dre.despesas.find((g) => g.codigo === "1")!;
    const outras = fixas.filhas.find((f) => f.id === `1${SUFIXO_OUTRAS}`)!;
    expect(outras.total).toBe(130_000);
    expect(fixas.total).toBe(200_000 + 50_000 + 130_000);
  });

  it("sem o grupo eliminado, a linha de outras some", () => {
    const dre = montarDre(paraResumoAnual(rede(), { eliminar: true }));
    const fixas = dre.despesas.find((g) => g.codigo === "1")!;
    expect(fixas.filhas.some((f) => f.id === `1${SUFIXO_OUTRAS}`)).toBe(false);
  });

  it("lançamento sem categoria vai para 'sem categoria'", () => {
    const c = rede();
    c.realizado.push({ organization_id: LOJA, codigo: null, tipo: "despesa", mes: 5, valor_cents: 7_00, intercompany_cents: 0 });
    const dre = montarDre(paraResumoAnual(c, { eliminar: true }));
    expect(somaMeses(dre.semCategoria.despesa)).toBe(7_00);
  });
});

describe("conciliar", () => {
  it("aponta a diferença entre o que uma pagou e a outra recebeu", () => {
    const [par] = conciliar(rede());
    expect(par).toMatchObject({ pagador: LOJA, recebedor: CENTRAL, despesa: 130_000, receita: 100_000, diferenca: 30_000 });
  });

  it("pontas iguais conferem", () => {
    const c = rede();
    c.intercompany[1]!.valor_cents = 130_000;
    expect(conciliar(c)[0]!.diferenca).toBe(0);
  });

  it("vazio sem lançamento entre unidades", () => {
    const c = rede();
    c.intercompany = [];
    expect(conciliar(c)).toEqual([]);
  });
});
