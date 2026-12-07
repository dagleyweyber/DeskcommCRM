import { describe, expect, it } from "vitest";

import {
  STATUS_QUE_CANCELAM,
  STATUS_QUE_RECEBEM,
  faltaReceber,
  fornecedorSchema,
  pedidoCompraSchema,
  recebimentoSchema,
  totalDoPedidoCents,
} from "@/lib/clinica/estoque";

/**
 * Compras (Fase 4c) — o lado TS. Recebido, status e custo médio vivem no banco
 * (tests/invariants/estoque-compras); aqui o que a tela e a rota recusam antes.
 */

const U = "0b1c2d3e-4f50-4a61-8b72-c3d4e5f60718";
const U2 = "1b1c2d3e-4f50-4a61-8b72-c3d4e5f60718";
const CHAVE = "7d8f3c1e-5a2b-4c9d-8e7f-1a2b3c4d5e6f";

describe("fornecedorSchema", () => {
  it("normaliza CNPJ com máscara e exige 14 dígitos", () => {
    const r = fornecedorSchema.safeParse({ nome: "Dist", cnpj: "12.345.678/0001-99" });
    expect(r.success && r.data.cnpj).toBe("12345678000199");
    expect(fornecedorSchema.safeParse({ nome: "Dist", cnpj: "123" }).success).toBe(false);
  });
  it("campo vazio vira ausente; e-mail inválido é recusado", () => {
    const r = fornecedorSchema.safeParse({ nome: "Dist", telefone: "  ", email: "" });
    expect(r.success && r.data.telefone).toBeUndefined();
    expect(fornecedorSchema.safeParse({ nome: "Dist", email: "sem-arroba" }).success).toBe(false);
  });
});

describe("pedidoCompraSchema", () => {
  const base = { idempotency_key: CHAVE, fornecedor_id: U, itens: [{ produto_id: U, quantidade: 2, custo_unitario_cents: 1000 }] };
  it("aceita pedido válido; exige ao menos um item e produto sem repetir", () => {
    expect(pedidoCompraSchema.safeParse(base).success).toBe(true);
    expect(pedidoCompraSchema.safeParse({ ...base, itens: [] }).success).toBe(false);
    expect(
      pedidoCompraSchema.safeParse({ ...base, itens: [...base.itens, { produto_id: U, quantidade: 1, custo_unitario_cents: 1 }] }).success,
    ).toBe(false);
  });
  it("total = soma de quantidade × custo", () => {
    expect(
      totalDoPedidoCents([
        { quantidade: 2, custo_unitario_cents: 1000 },
        { quantidade: 0.5, custo_unitario_cents: 333 },
      ]),
    ).toBe(2167);
  });
});

describe("recebimento", () => {
  it("schema exige item e quantidade positiva; custo e lote são opcionais", () => {
    expect(recebimentoSchema.safeParse({ idempotency_key: CHAVE, itens: [{ item_id: U2, quantidade: 1 }] }).success).toBe(true);
    expect(recebimentoSchema.safeParse({ idempotency_key: CHAVE, itens: [{ item_id: U2, quantidade: 0 }] }).success).toBe(false);
    expect(recebimentoSchema.safeParse({ idempotency_key: CHAVE, itens: [] }).success).toBe(false);
  });
  it("falta receber nunca fica negativo e respeita frações", () => {
    expect(faltaReceber({ quantidade: 10, recebido: 4 })).toBe(6);
    expect(faltaReceber({ quantidade: 1, recebido: 0.3 })).toBe(0.7);
    expect(faltaReceber({ quantidade: 2, recebido: 3 })).toBe(0);
  });
  it("só enviado/parcial recebem; recebido não cancela (espelho da função do banco)", () => {
    expect([...STATUS_QUE_RECEBEM].sort()).toEqual(["enviado", "recebido_parcial"]);
    expect(STATUS_QUE_CANCELAM.has("recebido")).toBe(false);
    expect(STATUS_QUE_CANCELAM.has("rascunho")).toBe(true);
  });
});
