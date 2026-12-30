import { describe, expect, it } from "vitest";

import { pernaDaTransferencia, transferenciaDesfazivel, transferirSchema } from "@/lib/financeiro";

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const K = "33333333-3333-4333-8333-333333333333";

describe("transferirSchema", () => {
  const base = { idempotency_key: K, conta_origem: A, conta_destino: B, valor_cents: 5000, data_competencia: "2026-12-30" };

  it("aceita uma transferência entre contas diferentes", () => {
    expect(transferirSchema.safeParse(base).success).toBe(true);
  });

  it("recusa a mesma conta nos dois lados", () => {
    expect(transferirSchema.safeParse({ ...base, conta_destino: A }).success).toBe(false);
  });

  it("recusa valor zero ou negativo", () => {
    expect(transferirSchema.safeParse({ ...base, valor_cents: 0 }).success).toBe(false);
    expect(transferirSchema.safeParse({ ...base, valor_cents: -10 }).success).toBe(false);
  });

  it("exige a chave de idempotência", () => {
    const { idempotency_key: _, ...semChave } = base;
    expect(transferirSchema.safeParse(semChave).success).toBe(false);
  });
});

describe("transferenciaDesfazivel", () => {
  const perna = { tipo: "transferencia" as const, status: "pago" as const, origem_tipo: "manual", origem_id: K };

  it("só a manual paga com par", () => {
    expect(transferenciaDesfazivel(perna)).toBe(true);
    expect(transferenciaDesfazivel({ ...perna, origem_tipo: "sangria" })).toBe(false);
    expect(transferenciaDesfazivel({ ...perna, origem_id: null })).toBe(false);
    expect(transferenciaDesfazivel({ ...perna, status: "cancelado" })).toBe(false);
    expect(transferenciaDesfazivel({ ...perna, tipo: "despesa" })).toBe(false);
  });
});

describe("pernaDaTransferencia", () => {
  it("lê o sentido gravado pelo banco", () => {
    expect(pernaDaTransferencia("Depósito (saída)")).toBe("saida");
    expect(pernaDaTransferencia("Depósito (entrada)")).toBe("entrada");
    expect(pernaDaTransferencia("Aluguel")).toBeNull();
  });
});
