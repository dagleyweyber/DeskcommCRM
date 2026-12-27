import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it, vi } from "vitest";

import {
  abaixoDoMinimo,
  itensParaRepor,
  nivelEstoqueSchema,
  sugestaoDeCompra,
  type PosicaoProduto,
} from "@/lib/clinica/estoque";
import { passadaDeAlertas } from "@/lib/clinica/estoque/server";

/** Fase 4d (migration 0245): regra pura dos alertas e a passada do cron. */

function produto(p: Partial<PosicaoProduto> & { produto_id: string }): PosicaoProduto {
  return {
    nome: p.produto_id,
    sku: null,
    unidade: "un",
    controla_lote: false,
    revenda: true,
    insumo: false,
    quantidade: 0,
    custo_medio_cents: 1000,
    valor_cents: 0,
    ultimo_movimento_em: null,
    lotes: [],
    minimo: 0,
    maximo: null,
    ...p,
  };
}

describe("abaixo do mínimo e sugestão de compra", () => {
  it("abaixo = saldo MENOR que o mínimo; mínimo 0 nunca alerta", () => {
    expect(abaixoDoMinimo(4, 5)).toBe(true);
    expect(abaixoDoMinimo(5, 5)).toBe(false);
    expect(abaixoDoMinimo(-2, 0)).toBe(false);
  });

  it("repõe até o máximo; sem máximo, até 2× o mínimo; arredonda para cima; nunca negativo", () => {
    expect(sugestaoDeCompra(3, 5, null)).toBe(7);
    expect(sugestaoDeCompra(2.5, 4, null)).toBe(6);
    expect(sugestaoDeCompra(-3, 4, 10)).toBe(13);
    expect(sugestaoDeCompra(50, 4, 10)).toBe(0);
  });

  it("a regra do TypeScript é a mesma do banco (fn_estoque_sugestao_compra)", () => {
    const mig = readFileSync(
      path.resolve(__dirname, "../../../supabase/migrations/20261212160000_0245_estoque_alertas.sql"),
      "utf8",
    );
    expect(mig).toContain("greatest(0, ceil(coalesce(p_maximo, 2 * p_minimo) - p_saldo))");
    // e o "abaixo" do banco é estrito, como o daqui
    expect(mig).toContain("and coalesce(p.quantidade, 0) < n.minimo");
  });
});

describe("itens para repor", () => {
  it("só o que está abaixo do mínimo, o mais crítico primeiro, com a sugestão", () => {
    const lista = itensParaRepor([
      produto({ produto_id: "ok", quantidade: 10, minimo: 5 }),
      produto({ produto_id: "metade", quantidade: 5, minimo: 10 }),
      produto({ produto_id: "zerado", quantidade: 0, minimo: 2, maximo: 6 }),
      produto({ produto_id: "sem-minimo", quantidade: -1 }),
    ]);
    expect(lista.map((i) => i.produto_id)).toEqual(["zerado", "metade"]);
    expect(lista[0]?.sugestao).toBe(6);
    expect(lista[1]?.sugestao).toBe(15);
  });
});

describe("nivelEstoqueSchema", () => {
  it("aceita mínimo sem máximo e mínimo 0 (desliga)", () => {
    expect(nivelEstoqueSchema.safeParse({ minimo: 5, maximo: null }).success).toBe(true);
    expect(nivelEstoqueSchema.safeParse({ minimo: 0, maximo: null }).success).toBe(true);
  });

  it("recusa máximo que não passa do mínimo, negativo e mais de 3 casas", () => {
    expect(nivelEstoqueSchema.safeParse({ minimo: 5, maximo: 5 }).success).toBe(false);
    expect(nivelEstoqueSchema.safeParse({ minimo: -1, maximo: null }).success).toBe(false);
    expect(nivelEstoqueSchema.safeParse({ minimo: 1.2345, maximo: null }).success).toBe(false);
    expect(nivelEstoqueSchema.safeParse({ minimo: 1, maximo: null, extra: 1 }).success).toBe(false);
  });
});

describe("passadaDeAlertas", () => {
  it("chama a reconciliação da org e devolve a contagem", async () => {
    const rpc = vi.fn(async () => ({ data: { abertos: 2, resolvidos: 1 }, error: null }));
    const r = await passadaDeAlertas({ rpc } as never, "org-1", new Date("2026-12-14T12:00:00Z"));
    expect(rpc).toHaveBeenCalledWith("fn_estoque_reconciliar_alertas", { p_org: "org-1", p_agora: "2026-12-14T12:00:00.000Z" });
    expect(r).toEqual({ abertos: 2, resolvidos: 1 });
  });

  it("repassa o motivo de ter pulado", async () => {
    const rpc = vi.fn(async () => ({ data: { abertos: 0, resolvidos: 0, pulado: "em_andamento" }, error: null }));
    expect((await passadaDeAlertas({ rpc } as never, "org-1")).pulado).toBe("em_andamento");
  });

  it("erro do banco vira exceção (o cron loga com a org e segue para a próxima)", async () => {
    const rpc = vi.fn(async () => ({ data: null, error: { message: "boom" } }));
    await expect(passadaDeAlertas({ rpc } as never, "org-1")).rejects.toThrow(/reconciliar_alertas: boom/);
  });
});
