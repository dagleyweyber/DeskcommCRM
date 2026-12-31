import { describe, expect, it } from "vitest";

import {
  competenciaMais,
  datasDaFatura,
  dividirEmParcelas,
  faturaDaCompra,
  lancarCompraSchema,
  salvarCartaoSchema,
  totalAPagar,
} from "@/lib/financeiro/cartoes";

const A = "11111111-1111-4111-8111-111111111111";
const K = "33333333-3333-4333-8333-333333333333";

describe("datasDaFatura — espelho de fn_fin_fatura_datas (casos conferidos no Postgres)", () => {
  it.each([
    [25, 5, "2027-02-01", "2027-01-25", "2027-02-05"],
    [5, 15, "2027-02-01", "2027-02-05", "2027-02-15"],
    [31, 10, "2027-03-01", "2027-02-28", "2027-03-10"],
    [30, 28, "2027-02-01", "2027-01-30", "2027-02-28"],
    [31, 31, "2027-02-01", "2027-01-31", "2027-02-28"],
  ])("fecha dia %i, vence dia %i, competência %s", (df, dv, comp, fech, venc) => {
    expect(datasDaFatura(df, dv, comp)).toEqual({ fechamento: fech, vencimento: venc });
  });
});

describe("faturaDaCompra", () => {
  it("compra antes do fechamento cai na fatura que fecha no mês", () => {
    // fecha 25, vence 5 do mês seguinte
    expect(faturaDaCompra(25, 5, "2027-01-10")).toBe("2027-02-01");
  });

  it("compra no dia do fechamento já vai para a fatura seguinte", () => {
    expect(faturaDaCompra(25, 5, "2027-01-25")).toBe("2027-03-01");
  });

  it("fechamento e vencimento no mesmo mês", () => {
    // fecha 5, vence 15
    expect(faturaDaCompra(5, 15, "2027-02-04")).toBe("2027-02-01");
    expect(faturaDaCompra(5, 15, "2027-02-05")).toBe("2027-03-01");
  });

  it("dia 31 em mês curto vira o último dia", () => {
    // fecha 31 → em fevereiro fecha dia 28; compra em 28/02 vai para a seguinte
    expect(faturaDaCompra(31, 10, "2027-02-27")).toBe("2027-03-01");
    expect(faturaDaCompra(31, 10, "2027-02-28")).toBe("2027-04-01");
  });

  it("vira o ano", () => {
    expect(faturaDaCompra(25, 5, "2026-12-26")).toBe("2027-02-01");
    expect(competenciaMais("2026-12-01", 1)).toBe("2027-01-01");
  });
});

describe("dividirEmParcelas", () => {
  it("sobra de centavos na primeira, como o banco", () => {
    expect(dividirEmParcelas(1000, 3)).toEqual([334, 333, 333]);
    expect(dividirEmParcelas(1000, 1)).toEqual([1000]);
  });

  it("soma sempre o total", () => {
    for (const [v, n] of [[99999, 7], [12345, 12], [24, 24]] as const) {
      expect(dividirEmParcelas(v, n).reduce((a, b) => a + b, 0)).toBe(v);
    }
  });
});

describe("totalAPagar", () => {
  it("sem total informado paga a soma dos itens", () => {
    expect(totalAPagar({ valor_informado_cents: null, itens_cents: 5000 })).toEqual({
      total: 5000,
      naoDetalhado: 0,
      faltaItens: 0,
    });
  });

  it("total maior que os itens: diferença vai como não detalhado", () => {
    expect(totalAPagar({ valor_informado_cents: 8000, itens_cents: 5000 }).naoDetalhado).toBe(3000);
  });

  it("total menor que os itens: avisa (o banco recusa)", () => {
    expect(totalAPagar({ valor_informado_cents: 4000, itens_cents: 5000 }).faltaItens).toBe(1000);
  });
});

describe("schemas", () => {
  const cartao = {
    nome: "Sicoob Cabo",
    titular: "empresa" as const,
    conta_pagamento_id: A,
    dia_fechamento: 25,
    dia_vencimento: 5,
  };

  it("cartão de terceiro exige o nome do titular", () => {
    expect(salvarCartaoSchema.safeParse({ ...cartao, titular: "terceiro" }).success).toBe(false);
    expect(salvarCartaoSchema.safeParse({ ...cartao, titular: "terceiro", titular_nome: "Juliana" }).success).toBe(true);
  });

  it("final do cartão são 4 dígitos", () => {
    expect(salvarCartaoSchema.safeParse({ ...cartao, final: "123" }).success).toBe(false);
    expect(salvarCartaoSchema.safeParse({ ...cartao, final: "1234" }).success).toBe(true);
  });

  it("compra: até 24 parcelas e valor que cubra as parcelas", () => {
    const compra = {
      idempotency_key: K,
      cartao_id: A,
      descricao: "Material",
      valor_cents: 12000,
      parcelas: 3,
      data_compra: "2027-01-10",
      categoria_id: A,
    };
    expect(lancarCompraSchema.safeParse(compra).success).toBe(true);
    expect(lancarCompraSchema.safeParse({ ...compra, parcelas: 25 }).success).toBe(false);
    expect(lancarCompraSchema.safeParse({ ...compra, valor_cents: 2 }).success).toBe(false);
  });
});
