import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";

import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  ajusteEstoqueSchema,
  entradaEstoqueSchema,
  formatarQuantidade,
  loteVencendo,
  valorDaPosicaoCents,
} from "@/lib/clinica/estoque";

/**
 * Estoque, Fase 4a — o lado TypeScript (a regra de verdade vive no banco, nos
 * invariantes de tests/invariants/estoque-fundacao.test.ts). Aqui: o que a tela
 * e a rota recusam antes de chegar ao banco, e as quatro travas do módulo nas
 * rotas (ADR-0003).
 */

const CHAVE = "7d8f3c1e-5a2b-4c9d-8e7f-1a2b3c4d5e6f";
const PRODUTO = "0b1c2d3e-4f50-4a61-8b72-c3d4e5f60718";

describe("entradaEstoqueSchema", () => {
  const base = { idempotency_key: CHAVE, produto_id: PRODUTO, quantidade: 10, custo_unitario_cents: 1500 };

  it("aceita entrada simples e com lote + validade", () => {
    expect(entradaEstoqueSchema.safeParse(base).success).toBe(true);
    expect(entradaEstoqueSchema.safeParse({ ...base, lote_codigo: "L1", validade: "2027-03-31" }).success).toBe(true);
  });

  it("aceita fração de até 3 casas (ml, g) e recusa mais que isso", () => {
    expect(entradaEstoqueSchema.safeParse({ ...base, quantidade: 0.125 }).success).toBe(true);
    expect(entradaEstoqueSchema.safeParse({ ...base, quantidade: 0.1255 }).success).toBe(false);
  });

  it("recusa quantidade zero/negativa, custo negativo e falta da chave de idempotência", () => {
    expect(entradaEstoqueSchema.safeParse({ ...base, quantidade: 0 }).success).toBe(false);
    expect(entradaEstoqueSchema.safeParse({ ...base, quantidade: -1 }).success).toBe(false);
    expect(entradaEstoqueSchema.safeParse({ ...base, custo_unitario_cents: -1 }).success).toBe(false);
    const { idempotency_key: _, ...semChave } = base;
    expect(entradaEstoqueSchema.safeParse(semChave).success).toBe(false);
  });

  it("validade sem lote não faz sentido", () => {
    expect(entradaEstoqueSchema.safeParse({ ...base, validade: "2027-03-31" }).success).toBe(false);
  });

  it("campo desconhecido é recusado (strict)", () => {
    expect(entradaEstoqueSchema.safeParse({ ...base, organization_id: PRODUTO }).success).toBe(false);
  });
});

describe("ajusteEstoqueSchema (R-EST-07: correção com motivo)", () => {
  const base = { idempotency_key: CHAVE, produto_id: PRODUTO, tipo: "ajuste" as const, quantidade: -2, motivo: "Contagem física" };

  it("ajuste aceita + e −; exige motivo de verdade", () => {
    expect(ajusteEstoqueSchema.safeParse(base).success).toBe(true);
    expect(ajusteEstoqueSchema.safeParse({ ...base, quantidade: 3 }).success).toBe(true);
    expect(ajusteEstoqueSchema.safeParse({ ...base, motivo: "  ok " }).success).toBe(false);
  });

  it("perda é sempre saída", () => {
    expect(ajusteEstoqueSchema.safeParse({ ...base, tipo: "perda" }).success).toBe(true);
    expect(ajusteEstoqueSchema.safeParse({ ...base, tipo: "perda", quantidade: 2 }).success).toBe(false);
  });

  it("quantidade zero é recusada", () => {
    expect(ajusteEstoqueSchema.safeParse({ ...base, quantidade: 0 }).success).toBe(false);
  });
});

describe("helpers", () => {
  it("valor da posição: só a parte positiva vale dinheiro", () => {
    expect(valorDaPosicaoCents(4, 1750)).toBe(7000);
    expect(valorDaPosicaoCents(-2, 1750)).toBe(0);
    expect(valorDaPosicaoCents(0.5, 1234.5678)).toBe(617);
  });

  it("formata quantidade sem zeros sobrando", () => {
    expect(formatarQuantidade(12)).toBe("12");
    expect(formatarQuantidade(0.125)).toBe("0,125");
  });

  it("lote vencendo: até 30 dias (R-EST-05) ou já vencido; sem validade nunca", () => {
    const hoje = new Date("2027-01-01T12:00:00");
    expect(loteVencendo("2027-01-20", hoje)).toBe(true);
    expect(loteVencendo("2026-12-01", hoje)).toBe(true);
    expect(loteVencendo("2027-03-01", hoje)).toBe(false);
    expect(loteVencendo(null, hoje)).toBe(false);
  });
});

describe("rotas /api/v1/clinica/estoque — travas do módulo (ADR-0003)", () => {
  const RAIZ = path.resolve(__dirname, "../../../app/api/v1/clinica/estoque");
  const rotas: string[] = [];
  (function varrer(dir: string) {
    for (const nome of readdirSync(dir)) {
      const p = path.join(dir, nome);
      if (statSync(p).isDirectory()) varrer(p);
      else if (nome === "route.ts") rotas.push(p);
    }
  })(RAIZ);

  it("existem as vinte e quatro rotas (4a + ficha técnica da 4b + compras da 4c + níveis da 4d + inventário da 4e + rede/pedidos da 4f)", () => {
    expect(rotas).toHaveLength(24);
  });

  it.each(rotas.map((r) => [path.relative(RAIZ, r), r]))("%s passa pelo gate com o módulo de estoque", (_nome, arquivo) => {
    const fonte = readFileSync(arquivo, "utf8");
    expect(fonte).toContain("exigirClinica(");
    expect(fonte).toMatch(/modulo: "clinica_estoque"/);
    expect(fonte).not.toMatch(/createAdminClient/);
  });
});

// ---------------------------------------------------------------------------
// Rota de entrada: reenvio idempotente não audita de novo
// ---------------------------------------------------------------------------

vi.mock("@/app/api/v1/clinica/_gate", async (original) => {
  const real = await original<typeof import("@/app/api/v1/clinica/_gate")>();
  return {
    ...real,
    exigirClinica: vi.fn(async () => ({ ok: true, user: { id: "u1" }, org: { orgId: "org-1", role: "agent" } })),
  };
});
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn(async () => ({})) }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));
const registrar = vi.fn();
vi.mock("@/lib/clinica/estoque/server", async (original) => {
  const real = await original<typeof import("@/lib/clinica/estoque/server")>();
  return { ...real, registrarEntrada: (...a: unknown[]) => registrar(...a) };
});

describe("POST /entradas", () => {
  beforeEach(() => vi.clearAllMocks());

  const pedido = () =>
    new Request("http://t/api/v1/clinica/estoque/entradas", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ idempotency_key: CHAVE, produto_id: PRODUTO, quantidade: 2, custo_unitario_cents: 100 }),
    });

  it("primeira vez: 201 e audit; reenvio: 200 sem audit novo", async () => {
    const { POST } = await import("@/app/api/v1/clinica/estoque/entradas/route");
    const { audit } = await import("@/lib/audit");
    const resultado = { movimento_id: "m1", produto_id: PRODUTO, quantidade: 2, custo_medio_cents: 100 };

    registrar.mockResolvedValueOnce({ ok: true, data: { ...resultado, ja_existia: false } });
    expect((await POST(pedido())).status).toBe(201);
    expect(audit).toHaveBeenCalledTimes(1);

    registrar.mockResolvedValueOnce({ ok: true, data: { ...resultado, ja_existia: true } });
    expect((await POST(pedido())).status).toBe(200);
    expect(audit).toHaveBeenCalledTimes(1);
  });

  it("erro nomeado do banco vira mensagem amigável, sem vazar o texto do banco", async () => {
    const { POST } = await import("@/app/api/v1/clinica/estoque/entradas/route");
    registrar.mockResolvedValueOnce({ ok: false, error: { code: "23514", message: "estoque_lote_obrigatorio" } });
    const res = await POST(pedido());
    expect(res.status).toBe(422);
    const corpo = (await res.json()) as { error: { message: string } };
    expect(corpo.error.message).toMatch(/controla lote/);
    expect(corpo.error.message).not.toContain("estoque_lote_obrigatorio");
  });
});
