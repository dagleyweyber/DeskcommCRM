import { describe, expect, it } from "vitest";

import { montarDre } from "@/lib/financeiro/dre";
import {
  classificar,
  desvios,
  executivoDaRede,
  indicadores,
  mesesDoPeriodo,
  montarExecutivo,
  rankingUnidades,
  serieMensal,
  temOrcamento,
  variacao,
} from "@/lib/financeiro/executivo";
import type { ConsolidadoRedeBruto, ResumoAnual } from "@/lib/financeiro";

const cat = (id: string, codigo: string, tipo: "receita" | "despesa", natureza: string, parent: string | null) => ({
  id,
  parent_id: parent,
  codigo,
  nome: codigo,
  tipo,
  natureza,
  ativa: true,
});

/**
 * Março: vende 100.000; DAS 6.000; material 10.000 e taxa de cartão 4.000;
 * aluguel 15.000; salários 20.000 e pró-labore 5.000; fatura não detalhada 3.000;
 * juros 1.000; amortização de empréstimo 8.000; equipamento novo 12.000;
 * retirada de sócio 10.000; despesa sem categoria 2.000; grupo próprio fixo
 * ("7 Franquia") 4.000.
 */
function resumo(): ResumoAnual {
  return {
    ano: 2026,
    regime: "caixa",
    categorias: [
      cat("g1", "1", "despesa", "fixa", null),
      cat("aluguel", "1.01", "despesa", "fixa", "g1"),
      cat("g2", "2", "despesa", "variavel", null),
      cat("material", "2.01", "despesa", "variavel", "g2"),
      cat("taxa", "2.05", "despesa", "variavel", "g2"),
      cat("g3", "3", "despesa", "variavel", null),
      cat("emprestimo", "3.02", "despesa", "fixa", "g3"),
      cat("fatura", "3.04", "despesa", "variavel", "g3"),
      cat("juros", "3.05", "despesa", "variavel", "g3"),
      cat("equip", "3.06", "despesa", "variavel", "g3"),
      cat("g4", "4", "despesa", "fixa", null),
      cat("salarios", "4.01", "despesa", "fixa", "g4"),
      cat("prolabore", "4.09", "despesa", "fixa", "g4"),
      cat("das", "4.10", "despesa", "fixa", "g4"),
      cat("g5", "5", "despesa", "variavel", null),
      cat("retirada", "5.01", "despesa", "variavel", "g5"),
      cat("g6", "6", "receita", "variavel", null),
      cat("vendas", "6.01", "receita", "variavel", "g6"),
      cat("g7", "7", "despesa", "fixa", null),
      cat("royalty", "7.01", "despesa", "fixa", "g7"),
    ],
    realizado: [
      { categoria_id: "vendas", tipo: "receita", mes: 3, valor_cents: 10_000_000 },
      { categoria_id: "das", tipo: "despesa", mes: 3, valor_cents: 600_000 },
      { categoria_id: "material", tipo: "despesa", mes: 3, valor_cents: 1_000_000 },
      { categoria_id: "taxa", tipo: "despesa", mes: 3, valor_cents: 400_000 },
      { categoria_id: "aluguel", tipo: "despesa", mes: 3, valor_cents: 1_500_000 },
      { categoria_id: "salarios", tipo: "despesa", mes: 3, valor_cents: 2_000_000 },
      { categoria_id: "prolabore", tipo: "despesa", mes: 3, valor_cents: 500_000 },
      { categoria_id: "fatura", tipo: "despesa", mes: 3, valor_cents: 300_000 },
      { categoria_id: "juros", tipo: "despesa", mes: 3, valor_cents: 100_000 },
      { categoria_id: "emprestimo", tipo: "despesa", mes: 3, valor_cents: 800_000 },
      { categoria_id: "equip", tipo: "despesa", mes: 3, valor_cents: 1_200_000 },
      { categoria_id: "retirada", tipo: "despesa", mes: 3, valor_cents: 1_000_000 },
      { categoria_id: null, tipo: "despesa", mes: 3, valor_cents: 200_000 },
      { categoria_id: "royalty", tipo: "despesa", mes: 3, valor_cents: 400_000 },
      { categoria_id: "vendas", tipo: "receita", mes: 2, valor_cents: 5_000_000 },
    ],
    previsto: [
      { categoria_id: "vendas", mes: 3, valor_cents: 12_000_000 },
      { categoria_id: "aluguel", mes: 3, valor_cents: 1_500_000 },
      { categoria_id: "material", mes: 3, valor_cents: 800_000 },
    ],
  };
}

describe("classificar", () => {
  it("usa o código exato antes do grupo", () => {
    expect(classificar("4.10", "despesa", "fixa")).toBe("impostos");
    expect(classificar("4.01", "despesa", "fixa")).toBe("folha");
    expect(classificar("3.05", "despesa", "variavel")).toBe("juros");
    expect(classificar("3.02", "despesa", "fixa")).toBe("amortizacao");
    expect(classificar("3.03", "despesa", "fixa")).toBe("amortizacao");
    expect(classificar("3.01", "despesa", "fixa")).toBe("amortizacao");
    expect(classificar("3.06", "despesa", "variavel")).toBe("investimento");
    expect(classificar("3.04", "despesa", "variavel")).toBe("outras");
    expect(classificar("5.01", "despesa", "variavel")).toBe("retirada");
    expect(classificar("5.02", "despesa", "variavel")).toBe("outras");
  });

  it("subcategoria nova de um grupo do padrão segue o grupo", () => {
    expect(classificar("1.11", "despesa", "variavel")).toBe("fixas");
    expect(classificar("2.08", "despesa", "fixa")).toBe("variaveis");
    expect(classificar("3.07", "despesa", "fixa")).toBe("outras");
    // Linha "outras subcategorias" do consolidado.
    expect(classificar("1.*", "despesa", "fixa")).toBe("fixas");
  });

  it("grupo próprio da empresa vai pela natureza; receita é sempre receita; sem categoria é operacional", () => {
    expect(classificar("7.01", "despesa", "fixa")).toBe("fixas");
    expect(classificar("8", "despesa", "variavel")).toBe("variaveis");
    expect(classificar("8.01", "receita", "variavel")).toBe("receita");
    expect(classificar(null, "despesa", null)).toBe("outras");
    expect(classificar(null, "receita", null)).toBe("receita");
  });
});

describe("indicadores", () => {
  const exec = montarExecutivo(resumo());
  const marco = indicadores(exec.realizado, [2]);

  it("monta a cascata receita → EBITDA → lucro → caixa", () => {
    expect(marco.receitaBruta).toBe(10_000_000);
    expect(marco.impostos).toBe(600_000);
    expect(marco.receitaLiquida).toBe(9_400_000);
    expect(marco.variaveis).toBe(1_400_000);
    expect(marco.margemContribuicao).toBe(8_000_000);
    expect(marco.fixas).toBe(1_900_000); // aluguel + grupo próprio fixo
    expect(marco.folha).toBe(2_500_000);
    expect(marco.outras).toBe(500_000); // fatura + sem categoria
    expect(marco.ebitda).toBe(3_100_000);
    expect(marco.lucroLiquido).toBe(3_000_000);
    expect(marco.geracaoCaixa).toBe(3_000_000 - 800_000 - 1_200_000 - 1_000_000);
    expect(marco.margemEbitda).toBeCloseTo(0.31);
    expect(marco.margemContribuicaoPct).toBeCloseTo(0.8);
  });

  it("a geração de caixa bate com o resultado da DRE", () => {
    const dre = montarDre(resumo());
    for (let i = 0; i < 12; i++) {
      expect(indicadores(exec.realizado, [i]).geracaoCaixa).toBe(dre.resultado[i]);
    }
  });

  it("ponto de equilíbrio = despesas operacionais ÷ margem de contribuição %", () => {
    // 4.900.000 / 0,8
    expect(marco.pontoEquilibrio).toBe(6_125_000);
    const semReceita = indicadores(exec.realizado, [5]);
    expect(semReceita.pontoEquilibrio).toBeNull();
    expect(semReceita.margemEbitda).toBeNull();
  });

  it("acumulado soma de janeiro até o mês", () => {
    expect(mesesDoPeriodo(3, true)).toEqual([0, 1, 2]);
    expect(mesesDoPeriodo(3, false)).toEqual([2]);
    expect(mesesDoPeriodo(15, false)).toEqual([11]);
    expect(indicadores(exec.realizado, mesesDoPeriodo(3, true)).receitaBruta).toBe(15_000_000);
  });

  it("série mensal para o gráfico", () => {
    const s = serieMensal(exec);
    expect(s).toHaveLength(12);
    expect(s[2]!.ebitda).toBe(3_100_000);
    expect(s[1]!.receitaLiquida).toBe(5_000_000);
    expect(s[0]!.margemEbitda).toBeNull();
  });
});

describe("variacao", () => {
  it("relativa à base; base zero não tem variação; base negativa melhora para positivo", () => {
    expect(variacao(120, 100)).toBeCloseTo(0.2);
    expect(variacao(80, 100)).toBeCloseTo(-0.2);
    expect(variacao(10, 0)).toBeNull();
    expect(variacao(-50, -100)).toBeCloseTo(0.5);
  });
});

describe("desvios", () => {
  it("compara orçado e realizado por linha e marca o que é favorável", () => {
    const exec = montarExecutivo(resumo());
    expect(temOrcamento(exec)).toBe(true);
    const d = desvios(exec, [2]);
    const receita = d.find((x) => x.classe === "receita")!;
    expect(receita.desvio).toBe(-2_000_000);
    expect(receita.pct).toBeCloseTo(-1 / 6);
    expect(receita.favoravel).toBe(false);
    const variaveis = d.find((x) => x.classe === "variaveis")!;
    expect(variaveis.previsto).toBe(800_000);
    expect(variaveis.favoravel).toBe(false);
    const fixas = d.find((x) => x.classe === "fixas")!;
    expect(fixas.desvio).toBe(400_000);
    const juros = d.find((x) => x.classe === "juros")!;
    expect(juros.pct).toBeNull();
    expect(juros.favoravel).toBeNull();
    // Período sem orçamento nem movimento some.
    expect(desvios(exec, [6])).toEqual([]);
  });
});

describe("rede", () => {
  const A = "a0000000-0000-4000-8000-000000000001";
  const B = "a0000000-0000-4000-8000-000000000002";
  const bruto: ConsolidadoRedeBruto = {
    rede: { id: "r", nome: "Rede" },
    ano: 2026,
    regime: "caixa",
    lojas: [
      { organization_id: A, nome: "Central", papel: "franchisor", saiu_em: null },
      { organization_id: B, nome: "Loja", papel: "franchisee", saiu_em: null },
    ],
    categorias: [
      { codigo: "1", parent_codigo: null, nome: "Fixas", tipo: "despesa", natureza: "fixa" },
      { codigo: "1.01", parent_codigo: "1", nome: "Aluguel", tipo: "despesa", natureza: "fixa" },
      { codigo: "3", parent_codigo: null, nome: "Extras", tipo: "despesa", natureza: "variavel" },
      { codigo: "3.05", parent_codigo: "3", nome: "Juros", tipo: "despesa", natureza: "variavel" },
      { codigo: "6", parent_codigo: null, nome: "Receitas", tipo: "receita", natureza: "variavel" },
      { codigo: "6.01", parent_codigo: "6", nome: "Vendas", tipo: "receita", natureza: "variavel" },
    ],
    realizado: [
      { organization_id: B, codigo: "6.01", tipo: "receita", mes: 1, valor_cents: 1_000_000, intercompany_cents: 0 },
      { organization_id: B, codigo: "1", tipo: "despesa", mes: 1, valor_cents: 100_000, intercompany_cents: 100_000 },
      { organization_id: B, codigo: "3.05", tipo: "despesa", mes: 1, valor_cents: 50_000, intercompany_cents: 0 },
      { organization_id: A, codigo: "6.01", tipo: "receita", mes: 1, valor_cents: 100_000, intercompany_cents: 100_000 },
      { organization_id: A, codigo: "1.01", tipo: "despesa", mes: 1, valor_cents: 300_000, intercompany_cents: 0 },
    ],
    previsto: [{ organization_id: B, codigo: "1.01", mes: 1, valor_cents: 80_000 }],
    intercompany: [],
  };

  it("ranking pelo EBITDA, cada loja com o royalty como custo e juros abaixo do EBITDA", () => {
    const r = rankingUnidades(bruto, [0]);
    expect(r.map((l) => l.nome)).toEqual(["Loja", "Central"]);
    expect(r[0]!.ind.ebitda).toBe(900_000);
    expect(r[0]!.ind.lucroLiquido).toBe(850_000);
    expect(r[0]!.desvioDespesa).toBe(20_000);
    expect(r[0]!.desvioDespesaPct).toBeCloseTo(0.25);
    expect(r[1]!.ind.ebitda).toBe(-200_000);
    expect(r[1]!.desvioDespesa).toBeNull();
  });

  it("consolidado tira o que uma unidade paga à outra", () => {
    const ind = indicadores(executivoDaRede(bruto).realizado, [0]);
    expect(ind.receitaBruta).toBe(1_000_000);
    expect(ind.fixas).toBe(300_000);
    expect(ind.ebitda).toBe(700_000);
  });
});
