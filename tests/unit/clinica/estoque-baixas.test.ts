import { describe, expect, it, vi } from "vitest";

import { baixarInsumosDaSessao, baixarVenda } from "@/lib/clinica/estoque/baixas.handler";
import { avisoDeSaldo, fichaTecnicaSchema } from "@/lib/clinica/estoque";
import type { EventRow } from "@/lib/event-log/dispatcher";

/**
 * Fase 4b — consumidores dos fatos de venda e sessão. O banco (FEFO,
 * idempotência, estorno) está provado em tests/invariants/estoque-baixas; aqui:
 * a chave que garante "não baixa duas vezes", o que é erro (o dreno repete) e o
 * que não é (sem saldo segue — R-EST-02), e a proteção contra consumir depois
 * do estorno.
 */

vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));

const ORG = "org-1";

function evento(event_type: string, payload: Record<string, unknown>): EventRow {
  return {
    id: "ev-1",
    organization_id: ORG,
    event_type,
    entity_kind: "x",
    entity_id: null,
    payload,
    metadata: {},
    consumed_by: [],
    attempts: 0,
  } as unknown as EventRow;
}

type Rpc = (fn: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: { message: string } | null }>;

function adminFalso(opts: { rpc: Rpc; estornada?: boolean; ficha?: Array<{ produto_id: string; quantidade: number }> }) {
  const consulta = (tabela: string) => {
    const q = {
      select: () => q,
      eq: () => q,
      order: async () => ({ data: tabela === "estoque_fichas_tecnicas" ? (opts.ficha ?? []) : [], error: null }),
      limit: async () => ({ data: opts.estornada ? [{ id: "e" }] : [], error: null }),
    };
    return q;
  };
  return { rpc: vi.fn(opts.rpc), from: vi.fn(consulta) } as never;
}

describe("venda de produto → baixa", () => {
  it("uma baixa por item, com chave derivada do item (reprocessar não baixa em dobro)", async () => {
    const chamadas: Array<Record<string, unknown>> = [];
    const admin = adminFalso({
      rpc: async (_fn, args) => {
        chamadas.push(args);
        return { data: { ja_existia: false, saldo_depois: -1 }, error: null };
      },
    });
    const r = await baixarVenda(
      evento("clinica_venda.produtos_confirmados", {
        itens: [
          { item_id: "i1", produto_id: "p1", quantidade: 2 },
          { item_id: "i2", produto_id: "p2", quantidade: 1 },
        ],
      }),
      admin,
    );
    expect(r.status).toBe("ok");
    expect(r.detail).toContain("saldo_negativo=2");
    expect(chamadas.map((c) => c.p_chave)).toEqual(["venda:i1", "venda:i2"]);
    expect(chamadas.every((c) => c.p_tipo === "venda" && c.p_ref_tipo === "clinica_venda_item")).toBe(true);
  });

  it("erro de banco → error (o dreno tenta de novo)", async () => {
    const admin = adminFalso({ rpc: async () => ({ data: null, error: { message: "timeout" } }) });
    const r = await baixarVenda(evento("clinica_venda.produtos_confirmados", { itens: [{ item_id: "i", produto_id: "p", quantidade: 1 }] }), admin);
    expect(r.status).toBe("error");
  });

  it("org que desligou o módulo → skipped", async () => {
    const admin = adminFalso({ rpc: async () => ({ data: { pulado: "modulo_inativo" }, error: null }) });
    const r = await baixarVenda(evento("clinica_venda.produtos_confirmados", { itens: [{ item_id: "i", produto_id: "p", quantidade: 1 }] }), admin);
    expect(r.status).toBe("skipped");
  });
});

describe("sessão → insumos da ficha técnica", () => {
  it("confirmada: baixa cada insumo da ficha como consumo da sessão", async () => {
    const chamadas: Array<Record<string, unknown>> = [];
    const admin = adminFalso({
      ficha: [
        { produto_id: "luva", quantidade: 2 },
        { produto_id: "gel", quantidade: 0.05 },
      ],
      rpc: async (_fn, args) => {
        chamadas.push(args);
        return { data: { ja_existia: false, saldo_depois: 10 }, error: null };
      },
    });
    const r = await baixarInsumosDaSessao(evento("clinica_sessao.confirmada", { sessao_id: "s1", event_type_id: "svc" }), admin);
    expect(r.status).toBe("ok");
    expect(chamadas.map((c) => [c.p_chave, c.p_quantidade])).toEqual([
      ["consumo:s1:luva", 2],
      ["consumo:s1:gel", 0.05],
    ]);
  });

  it("serviço sem ficha → skipped, nada baixa", async () => {
    const rpc = vi.fn();
    const r = await baixarInsumosDaSessao(evento("clinica_sessao.confirmada", { sessao_id: "s1", event_type_id: "svc" }), adminFalso({ rpc }));
    expect(r.status).toBe("skipped");
    expect(rpc).not.toHaveBeenCalled();
  });

  it("⭐ confirmação reprocessada DEPOIS do estorno não consome", async () => {
    const rpc = vi.fn();
    const r = await baixarInsumosDaSessao(
      evento("clinica_sessao.confirmada", { sessao_id: "s1", event_type_id: "svc" }),
      adminFalso({ rpc, estornada: true, ficha: [{ produto_id: "luva", quantidade: 1 }] }),
    );
    expect(r.detail).toBe("sessao_estornada");
    expect(rpc).not.toHaveBeenCalled();
  });

  it("estornada: devolve tudo o que a sessão consumiu", async () => {
    const chamadas: string[] = [];
    const admin = adminFalso({
      rpc: async (fn) => {
        chamadas.push(fn);
        return { data: 2, error: null };
      },
    });
    const r = await baixarInsumosDaSessao(evento("clinica_sessao.estornada", { sessao_id: "s1", event_type_id: "svc" }), admin);
    expect(r.status).toBe("ok");
    expect(chamadas).toEqual(["fn_estoque_estornar_referencia"]);
  });
});

describe("aviso de saldo na venda (R-EST-02, permitir com alerta)", () => {
  it("avisa quando falta; cala quando há saldo ou o estoque não é usado", () => {
    expect(avisoDeSaldo(5, 2)).toBeNull();
    expect(avisoDeSaldo(undefined, 2)).toBeNull();
    expect(avisoDeSaldo(1, 2)).toMatch(/Só 1 em estoque/);
    expect(avisoDeSaldo(0, 1)).toMatch(/Sem estoque/);
  });
});

describe("fichaTecnicaSchema", () => {
  const P = "0b1c2d3e-4f50-4a61-8b72-c3d4e5f60718";
  it("aceita lista vazia (serviço sem insumo) e fração", () => {
    expect(fichaTecnicaSchema.safeParse({ itens: [] }).success).toBe(true);
    expect(fichaTecnicaSchema.safeParse({ itens: [{ produto_id: P, quantidade: 0.25 }] }).success).toBe(true);
  });
  it("recusa insumo repetido e quantidade zero", () => {
    expect(fichaTecnicaSchema.safeParse({ itens: [{ produto_id: P, quantidade: 1 }, { produto_id: P, quantidade: 2 }] }).success).toBe(false);
    expect(fichaTecnicaSchema.safeParse({ itens: [{ produto_id: P, quantidade: 0 }] }).success).toBe(false);
  });
});
