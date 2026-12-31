import { describe, expect, it } from "vitest";

import {
  calcularCronograma,
  criarEmprestimoSchema,
  taxaDaParcela,
  vencimentoDaParcela,
  type ParcelaCronograma,
} from "@/lib/financeiro/emprestimos";

const soma = (ps: ParcelaCronograma[], k: "principal_cents" | "juros_cents") => ps.reduce((s, p) => s + p[k], 0);

describe("vencimentoDaParcela", () => {
  it("mantém o dia e vira o ano", () => {
    expect(vencimentoDaParcela("2027-11-10", 1)).toBe("2027-11-10");
    expect(vencimentoDaParcela("2027-11-10", 3)).toBe("2028-01-10");
  });

  it("dia 31 vira o último dia do mês curto e volta a 31 depois", () => {
    expect(vencimentoDaParcela("2027-01-31", 2)).toBe("2027-02-28");
    expect(vencimentoDaParcela("2027-01-31", 3)).toBe("2027-03-31");
  });
});

describe("calcularCronograma — Price", () => {
  // R$ 10.000 em 12x a 2% a.m. → prestação ≈ R$ 945,60
  const r = calcularCronograma({
    sistema: "price",
    principalCents: 1_000_000,
    n: 12,
    taxaMensalPct: 2,
    primeiroVencimento: "2027-02-10",
  });

  it("fecha o principal exato e parcelas iguais (menos centavos na última)", () => {
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(soma(r.parcelas, "principal_cents")).toBe(1_000_000);
    const valores = r.parcelas.map((p) => p.principal_cents + p.juros_cents);
    expect(valores[0]).toBe(94560);
    expect(Math.abs(valores[11]! - 94560)).toBeLessThanOrEqual(5);
    expect(r.parcelas[0]!.juros_cents).toBe(20000);
  });

  it("juros caem e amortização sobe", () => {
    if (!r.ok) return;
    expect(r.parcelas[11]!.juros_cents).toBeLessThan(r.parcelas[0]!.juros_cents);
    expect(r.parcelas[11]!.principal_cents).toBeGreaterThan(r.parcelas[0]!.principal_cents);
  });

  it("taxa zero divide o principal", () => {
    const z = calcularCronograma({ sistema: "price", principalCents: 1000, n: 3, taxaMensalPct: 0, primeiroVencimento: "2027-01-05" });
    expect(z.ok && z.parcelas.map((p) => [p.principal_cents, p.juros_cents])).toEqual([[333, 0], [333, 0], [334, 0]]);
  });
});

describe("calcularCronograma — SAC", () => {
  it("amortização constante e juros sobre o saldo", () => {
    const r = calcularCronograma({ sistema: "sac", principalCents: 120_000, n: 12, taxaMensalPct: 1, primeiroVencimento: "2027-01-05" });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.parcelas.every((p) => p.principal_cents === 10_000)).toBe(true);
    expect(r.parcelas[0]!.juros_cents).toBe(1200);
    expect(r.parcelas[11]!.juros_cents).toBe(100);
  });

  it("sobra de centavos na última", () => {
    const r = calcularCronograma({ sistema: "sac", principalCents: 1000, n: 3, taxaMensalPct: 0, primeiroVencimento: "2027-01-05" });
    expect(r.ok && r.parcelas.map((p) => p.principal_cents)).toEqual([333, 333, 334]);
  });
});

describe("calcularCronograma — parcela informada", () => {
  it("acha a taxa e todas as parcelas têm o valor do contrato", () => {
    const r = calcularCronograma({
      sistema: "parcela_fixa",
      principalCents: 1_000_000,
      n: 12,
      parcelaCents: 94560,
      primeiroVencimento: "2027-02-10",
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.taxaMensalPct).toBeCloseTo(2, 2);
    expect(soma(r.parcelas, "principal_cents")).toBe(1_000_000);
    for (const p of r.parcelas) expect(p.principal_cents + p.juros_cents).toBeGreaterThanOrEqual(94555);
    expect(r.parcelas.every((p) => p.juros_cents >= 0)).toBe(true);
  });

  it("parcelas que não cobrem o valor são recusadas", () => {
    expect(taxaDaParcela(100_000, 8000, 12)).toBeNull();
    const r = calcularCronograma({ sistema: "parcela_fixa", principalCents: 100_000, n: 12, parcelaCents: 8000, primeiroVencimento: "2027-02-10" });
    expect(r.ok).toBe(false);
  });

  it("parcela × n = principal → sem juros", () => {
    expect(taxaDaParcela(120_000, 10_000, 12)).toBe(0);
  });

  it("financiamento longo (Milesman 60x) fecha", () => {
    const r = calcularCronograma({ sistema: "parcela_fixa", principalCents: 45_000_000, n: 60, parcelaCents: 1_050_000, primeiroVencimento: "2027-03-15" });
    expect(r.ok).toBe(true);
    if (r.ok) expect(soma(r.parcelas, "principal_cents")).toBe(45_000_000);
  });
});

describe("criarEmprestimoSchema", () => {
  const K = "33333333-3333-4333-8333-333333333333";
  const A = "11111111-1111-4111-8111-111111111111";
  const base = {
    idempotency_key: K,
    credor: "Unicred",
    modalidade: "emprestimo" as const,
    valor_contratado_cents: 1000,
    sistema: "price" as const,
    conta_pagamento_id: A,
    categoria_principal_id: A,
    primeira_em_aberto: 1,
    parcelas: [
      { numero: 1, vencimento: "2027-01-05", principal_cents: 500, juros_cents: 10 },
      { numero: 2, vencimento: "2027-02-05", principal_cents: 500, juros_cents: 5 },
    ],
  };

  it("aceita cronograma que fecha", () => {
    expect(criarEmprestimoSchema.safeParse(base).success).toBe(true);
  });

  it("recusa principal que não fecha com o contratado", () => {
    expect(criarEmprestimoSchema.safeParse({ ...base, valor_contratado_cents: 1001 }).success).toBe(false);
  });

  it("recusa primeira parcela em aberto além do total", () => {
    expect(criarEmprestimoSchema.safeParse({ ...base, primeira_em_aberto: 3 }).success).toBe(false);
  });
});
