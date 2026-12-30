import { describe, expect, it, vi } from "vitest";

import type { EventRow } from "@/lib/event-log/dispatcher";

/**
 * Financeiro ← venda/caixa. Prova: a organização vem da linha do evento (nunca
 * do payload), função ausente RETENTA sem perder a venda, motivo permanente não
 * fica em loop e erro de banco conta tentativa.
 */

vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));

import {
  FINANCEIRO_SANGRIA_KEY,
  FINANCEIRO_VENDA_KEY,
  financeiroSangriaHandler,
  financeiroVendaHandler,
  lancarNoFinanceiro,
} from "@/lib/financeiro/integracoes.handler";

const ORG = "11111111-1111-4111-8111-111111111111";
const OUTRA_ORG = "99999999-9999-4999-8999-999999999999";
const VENDA = "55555555-5555-4555-8555-555555555555";
const MOV = "66666666-6666-4666-8666-666666666666";

function evento(event_type: string, entity_id: string | null, payload: Record<string, unknown> = {}): EventRow {
  return {
    id: "44444444-4444-4444-8444-444444444444",
    organization_id: ORG,
    event_type,
    entity_kind: "x",
    entity_id,
    payload,
    metadata: {},
    consumed_by: [],
    attempts: 0,
  };
}

function admin(resposta: { data: unknown; error: unknown }) {
  return { rpc: vi.fn(async () => resposta) };
}

describe("lancarNoFinanceiro", () => {
  it("venda confirmada chama fn_fin_lancar_venda com a org da linha, não a do payload", async () => {
    const a = admin({ data: { gerados: 3, duplicados: 0 }, error: null });
    const r = await lancarNoFinanceiro(
      evento("clinica_venda.confirmada", VENDA, { organization_id: OUTRA_ORG }),
      a as never,
      FINANCEIRO_VENDA_KEY,
    );
    expect(a.rpc).toHaveBeenCalledWith("fn_fin_lancar_venda", { p_org: ORG, p_venda_id: VENDA });
    expect(r).toEqual({ consumer_key: FINANCEIRO_VENDA_KEY, status: "ok", detail: "gerados=3 duplicados=0" });
  });

  it.each([
    ["clinica_venda.cancelada", "fn_fin_cancelar_venda", "p_venda_id"],
    ["clinica_caixa.sangria", "fn_fin_lancar_sangria", "p_movimento_id"],
    ["clinica_caixa.sangria_excluida", "fn_fin_desfazer_sangria", "p_movimento_id"],
  ])("%s → %s", async (tipo, fn, arg) => {
    const a = admin({ data: {}, error: null });
    await lancarNoFinanceiro(evento(tipo, MOV), a as never, "k");
    expect(a.rpc).toHaveBeenCalledWith(fn, { p_org: ORG, [arg]: MOV });
  });

  it("sem entity_id usa o id do documento no payload", async () => {
    const a = admin({ data: {}, error: null });
    await lancarNoFinanceiro(evento("clinica_caixa.sangria", null, { movimento_id: MOV }), a as never, "k");
    expect(a.rpc).toHaveBeenCalledWith("fn_fin_lancar_sangria", { p_org: ORG, p_movimento_id: MOV });
  });

  it("sem documento é skipped e não chama o banco", async () => {
    const a = admin({ data: {}, error: null });
    const r = await lancarNoFinanceiro(evento("clinica_venda.confirmada", null), a as never, "k");
    expect(r.status).toBe("skipped");
    expect(a.rpc).not.toHaveBeenCalled();
  });

  it("motivo permanente vira skipped com o motivo", async () => {
    const r = await lancarNoFinanceiro(
      evento("clinica_venda.confirmada", VENDA),
      admin({ data: { pulado: "modulo_inativo" }, error: null }) as never,
      "k",
    );
    expect(r).toEqual({ consumer_key: "k", status: "skipped", detail: "modulo_inativo" });
  });

  it("função ainda não criada no banco → retry em 5 min (não perde a venda)", async () => {
    const r = await lancarNoFinanceiro(
      evento("clinica_venda.confirmada", VENDA),
      admin({ data: null, error: { code: "PGRST202", message: "Could not find the function" } }) as never,
      "k",
      () => Date.UTC(2026, 11, 30, 12, 0, 0),
    );
    expect(r.status).toBe("retry");
    expect(r.retry_at).toBe("2026-12-30T12:05:00.000Z");
  });

  it("erro de banco vira error (conta tentativa)", async () => {
    const r = await lancarNoFinanceiro(
      evento("clinica_venda.confirmada", VENDA),
      admin({ data: null, error: { code: "57014", message: "statement timeout" } }) as never,
      "k",
    );
    expect(r).toEqual({ consumer_key: "k", status: "error", detail: "statement timeout" });
  });
});

describe("assinaturas dos consumidores", () => {
  it("venda e sangria em chaves separadas", () => {
    expect(financeiroVendaHandler.key).toBe(FINANCEIRO_VENDA_KEY);
    expect(financeiroVendaHandler.events).toEqual(["clinica_venda.confirmada", "clinica_venda.cancelada"]);
    expect(financeiroSangriaHandler.key).toBe(FINANCEIRO_SANGRIA_KEY);
    expect(financeiroSangriaHandler.events).toEqual(["clinica_caixa.sangria", "clinica_caixa.sangria_excluida"]);
  });
});
