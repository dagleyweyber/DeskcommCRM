import { describe, expect, it } from "vitest";

import {
  abrirInventarioSchema,
  contagemInventarioSchema,
  diferencaDaLinha,
  linhaSemLoteDeProdutoComLote,
  resumoDoInventario,
  type ItemDoInventario,
} from "@/lib/clinica/estoque";

/** Fase 4e (migration 0249): regra pura do inventário. */

const UUID = "00000000-0000-4000-8000-000000000001";

function item(p: Partial<ItemDoInventario>): ItemDoInventario {
  return {
    item_id: UUID,
    produto_id: UUID,
    nome: "Produto",
    unidade: "un",
    controla_lote: false,
    lote_id: null,
    lote_codigo: null,
    validade: null,
    contado: null,
    saldo_sistema: null,
    custo_medio_cents: 1000,
    contado_em: null,
    movimento_id: null,
    ...p,
  };
}

describe("diferença e resumo", () => {
  it("diferença = contado − sistema na contagem; não contado = null; sem erro de vírgula flutuante", () => {
    expect(diferencaDaLinha({ contado: 7, saldo_sistema: 10 })).toBe(-3);
    expect(diferencaDaLinha({ contado: 0.3, saldo_sistema: 0.1 })).toBe(0.2);
    expect(diferencaDaLinha({ contado: null, saldo_sistema: null })).toBeNull();
  });

  it("resumo conta sobra, falta, não contados e o valor ao custo médio", () => {
    const r = resumoDoInventario([
      item({ contado: 7, saldo_sistema: 10 }), // −3 × 1000
      item({ contado: 12, saldo_sistema: 10, custo_medio_cents: 500 }), // +2 × 500
      item({ contado: 5, saldo_sistema: 5 }),
      item({}),
    ]);
    expect(r).toEqual({ contados: 3, faltam: 1, comDiferenca: 2, sobra: 1, falta: 1, diferencaCents: -2000 });
  });

  it("linha 'sem lote' só existe no produto com lote", () => {
    expect(linhaSemLoteDeProdutoComLote({ controla_lote: true, lote_id: null })).toBe(true);
    expect(linhaSemLoteDeProdutoComLote({ controla_lote: true, lote_id: UUID })).toBe(false);
    expect(linhaSemLoteDeProdutoComLote({ controla_lote: false, lote_id: null })).toBe(false);
  });
});

describe("schemas", () => {
  it("abrir: geral (sem lista) ou com produtos; lista vazia não", () => {
    expect(abrirInventarioSchema.safeParse({ idempotency_key: UUID }).success).toBe(true);
    expect(abrirInventarioSchema.safeParse({ idempotency_key: UUID, produto_ids: [UUID] }).success).toBe(true);
    expect(abrirInventarioSchema.safeParse({ idempotency_key: UUID, produto_ids: [] }).success).toBe(false);
  });

  it("contagem: não negativa, até 3 casas, ao menos uma linha", () => {
    expect(contagemInventarioSchema.safeParse({ itens: [{ item_id: UUID, contado: 0 }] }).success).toBe(true);
    expect(contagemInventarioSchema.safeParse({ itens: [{ item_id: UUID, contado: -1 }] }).success).toBe(false);
    expect(contagemInventarioSchema.safeParse({ itens: [{ item_id: UUID, contado: 1.2345 }] }).success).toBe(false);
    expect(contagemInventarioSchema.safeParse({}).success).toBe(false);
    expect(
      contagemInventarioSchema.safeParse({ novos_lotes: [{ produto_id: UUID, lote_codigo: "L9", validade: "2027-01-31", contado: 3 }] }).success,
    ).toBe(true);
  });
});
