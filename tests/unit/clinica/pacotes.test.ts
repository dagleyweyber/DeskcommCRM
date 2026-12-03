import { describe, expect, it } from "vitest";

import { ajustarSaldoSchema, diasParaVencer, prorrogarSchema, situacaoDoPacote } from "@/lib/clinica/pacotes";

/**
 * Situação do pacote é CALCULADA (migration 0232): vencido e concluído não são
 * gravados. A ordem importa — decisão gravada (cancelado, congelado) vence o
 * cálculo; saldo zero é "concluído" mesmo dentro da validade.
 */
const agora = new Date("2026-12-03T12:00:00Z");
const daqui = (dias: number) => new Date(agora.getTime() + dias * 86_400_000).toISOString();

describe("situacaoDoPacote", () => {
  it("ativo, vence em breve (≤30 dias) e vencido", () => {
    expect(situacaoDoPacote({ status: "ativo", expira_em: daqui(90), saldo_total: 5 }, agora)).toBe("ativo");
    expect(situacaoDoPacote({ status: "ativo", expira_em: daqui(10), saldo_total: 5 }, agora)).toBe("vencendo");
    expect(situacaoDoPacote({ status: "ativo", expira_em: daqui(-1), saldo_total: 5 }, agora)).toBe("vencido");
  });

  it("saldo zero é concluído, mesmo dentro da validade", () => {
    expect(situacaoDoPacote({ status: "ativo", expira_em: daqui(90), saldo_total: 0 }, agora)).toBe("concluido");
  });

  it("decisão gravada vence o cálculo", () => {
    expect(situacaoDoPacote({ status: "congelado", expira_em: daqui(-5), saldo_total: 5 }, agora)).toBe("congelado");
    expect(situacaoDoPacote({ status: "cancelado", expira_em: daqui(90), saldo_total: 5 }, agora)).toBe("cancelado");
  });
});

describe("diasParaVencer", () => {
  it("positivo no futuro, negativo no passado", () => {
    expect(diasParaVencer(daqui(10), agora)).toBe(10);
    expect(diasParaVencer(daqui(-3), agora)).toBe(-3);
  });
});

describe("validação das ações", () => {
  it("prorrogar: 1 a 3650 dias e motivo", () => {
    expect(prorrogarSchema.safeParse({ dias: 30, motivo: "Cliente fidelizada" }).success).toBe(true);
    expect(prorrogarSchema.safeParse({ dias: 0, motivo: "Cliente fidelizada" }).success).toBe(false);
    expect(prorrogarSchema.safeParse({ dias: 30, motivo: "ok" }).success).toBe(false);
  });

  it("ajustar: quantidade diferente de zero", () => {
    expect(ajustarSaldoSchema.safeParse({ quantidade: -2, motivo: "Sessão de cortesia" }).success).toBe(true);
    expect(ajustarSaldoSchema.safeParse({ quantidade: 0, motivo: "Sessão de cortesia" }).success).toBe(false);
  });
});
