import { describe, expect, it } from "vitest";

import { montarDre } from "@/lib/financeiro/dre";
import { acumularFluxo } from "@/lib/financeiro/fluxo";
import type { ResumoAnual } from "@/lib/financeiro";

const cat = (id: string, codigo: string, tipo: "receita" | "despesa", parent_id: string | null = null, ativa = true) => ({
  id, codigo, nome: `Cat ${codigo}`, tipo, parent_id, natureza: "fixa", ativa,
});

const resumo: ResumoAnual = {
  ano: 2026,
  regime: "caixa",
  categorias: [
    cat("g1", "1", "despesa"),
    cat("s11", "1.01", "despesa", "g1"),
    cat("s12", "1.02", "despesa", "g1"),
    cat("s13", "1.03", "despesa", "g1", false),
    cat("g6", "6", "receita"),
    cat("s61", "6.01", "receita", "g6"),
  ],
  realizado: [
    { categoria_id: "s11", tipo: "despesa", mes: 12, valor_cents: 350000 },
    { categoria_id: "s12", tipo: "despesa", mes: 11, valor_cents: 10000 },
    { categoria_id: "s61", tipo: "receita", mes: 12, valor_cents: 1000000 },
    { categoria_id: null, tipo: "despesa", mes: 12, valor_cents: 500 },
  ],
  previsto: [{ categoria_id: "s11", mes: 12, valor_cents: 300000 }],
};

describe("montarDre", () => {
  const dre = montarDre(resumo);

  it("soma subcategorias no grupo e mês certo", () => {
    const g1 = dre.despesas[0]!;
    expect(g1.meses[11]).toBe(350000);
    expect(g1.meses[10]).toBe(10000);
    expect(g1.total).toBe(360000);
    expect(g1.totalPrevisto).toBe(300000);
  });

  it("esconde subcategoria inativa sem movimento", () => {
    expect(dre.despesas[0]!.filhas.map((f) => f.codigo)).toEqual(["1.01", "1.02"]);
  });

  it("resultado = receitas − despesas, incluindo lançamento sem categoria", () => {
    expect(dre.totalDespesas[11]).toBe(350500);
    expect(dre.resultado[11]).toBe(1000000 - 350500);
    expect(dre.resultado[10]).toBe(-10000);
    expect(dre.semCategoria.despesa[11]).toBe(500);
  });
});

describe("acumularFluxo", () => {
  it("acumula realizado e projetado a partir do saldo inicial", () => {
    const r = acumularFluxo({
      inicio: "2026-12-01",
      fim: "2026-12-31",
      hoje: "2026-12-15",
      saldo_inicial_cents: 1000,
      vencidos: { receber_cents: 0, pagar_cents: 0, quantidade: 0 },
      dias: [
        { dia: "2026-12-05", entradas_cents: 500, saidas_cents: 200, entradas_previstas_cents: 0, saidas_previstas_cents: 0 },
        { dia: "2026-12-20", entradas_cents: 0, saidas_cents: 0, entradas_previstas_cents: 100, saidas_previstas_cents: 900 },
      ],
    });
    expect(r.linhas.map((l) => [l.saldoRealizado, l.saldoProjetado])).toEqual([
      [1300, 1300],
      [1300, 500],
    ]);
    expect(r.saldoFinalProjetado).toBe(500);
    expect(r.totais).toEqual({ entradas: 500, saidas: 200, entradasPrevistas: 100, saidasPrevistas: 900 });
  });
});
