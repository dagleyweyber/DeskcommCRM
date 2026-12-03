import { beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "@/lib/api/types";
import type { EventRow } from "@/lib/event-log/dispatcher";

/**
 * `clinica_venda.confirmada` → lead ganho pela regra do CRM (`encerraDemanda`).
 * Prova: a trava do módulo (ADR-0003, trava 4), que erro de banco RETENTA em vez
 * de descartar, e que erro permanente não fica em loop.
 */

vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/leads/encerramento", () => ({ encerraDemanda: vi.fn() }));

import { encerraDemanda } from "@/lib/leads/encerramento";
import { tratarVendaConfirmada } from "@/lib/clinica/vendas/lead-ganho.handler";

const ORG = "11111111-1111-4111-8111-111111111111";
const LEAD = "22222222-2222-4222-8222-222222222222";
const VENDEDOR = "33333333-3333-4333-8333-333333333333";

function adminCom(modulo: { data: unknown; error: unknown }) {
  const q = {
    select: () => q,
    eq: () => q,
    maybeSingle: async () => modulo,
  };
  return { from: vi.fn(() => q) } as never;
}

function evento(payload: Record<string, unknown>): EventRow {
  return {
    id: "44444444-4444-4444-8444-444444444444",
    organization_id: ORG,
    event_type: "clinica_venda.confirmada",
    entity_kind: "clinica_venda",
    entity_id: "55555555-5555-4555-8555-555555555555",
    payload,
    metadata: {},
    consumed_by: [],
    attempts: 0,
  };
}

const ATIVO = { data: { status: "active" }, error: null };
const PAYLOAD = { lead_id: LEAD, total_cents: 210000, vendedor_user_id: VENDEDOR };

beforeEach(() => {
  vi.mocked(encerraDemanda).mockReset();
  vi.mocked(encerraDemanda).mockResolvedValue({ lead: {}, jaEstava: false });
});

describe("venda confirmada → lead ganho", () => {
  it("fecha o lead como GANHO com o valor da venda, em nome de quem vendeu", async () => {
    const r = await tratarVendaConfirmada(evento(PAYLOAD), { admin: adminCom(ATIVO) });
    expect(r.status).toBe("ok");
    expect(encerraDemanda).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ organization_id: ORG, actor: { type: "user", id: VENDEDOR } }),
      { leadId: LEAD, desfecho: "won", valueCents: 210000 },
    );
  });

  it("módulo suspenso depois da venda: não toca o CRM", async () => {
    const r = await tratarVendaConfirmada(evento(PAYLOAD), {
      admin: adminCom({ data: { status: "suspended" }, error: null }),
    });
    expect(r).toMatchObject({ status: "skipped", detail: "modulo_inativo" });
    expect(encerraDemanda).not.toHaveBeenCalled();
  });

  it("erro ao ler o módulo: RETENTA (não descarta o evento)", async () => {
    const r = await tratarVendaConfirmada(evento(PAYLOAD), {
      admin: adminCom({ data: null, error: { message: "timeout" } }),
    });
    expect(r.status).toBe("error");
    expect(encerraDemanda).not.toHaveBeenCalled();
  });

  it("venda sem lead (contato sem negócio aberto): nada a fechar", async () => {
    const r = await tratarVendaConfirmada(evento({ ...PAYLOAD, lead_id: null }), { admin: adminCom(ATIVO) });
    expect(r).toMatchObject({ status: "skipped", detail: "venda_sem_lead" });
  });

  it("venda de valor zero não marca ganho (o CRM exige valor)", async () => {
    const r = await tratarVendaConfirmada(evento({ ...PAYLOAD, total_cents: 0 }), { admin: adminCom(ATIVO) });
    expect(r).toMatchObject({ status: "skipped", detail: "venda_sem_valor" });
  });

  it("erro permanente do CRM (funil sem etapa de ganho) vira skipped, não loop", async () => {
    vi.mocked(encerraDemanda).mockRejectedValue(new ApiError(422, "pipeline_no_won_stage", undefined, "r"));
    const r = await tratarVendaConfirmada(evento(PAYLOAD), { admin: adminCom(ATIVO) });
    expect(r).toMatchObject({ status: "skipped", detail: "pipeline_no_won_stage" });
  });

  it("erro de banco no CRM retenta", async () => {
    vi.mocked(encerraDemanda).mockRejectedValue(new ApiError(500, "internal_error", undefined, "r", "falhou"));
    const r = await tratarVendaConfirmada(evento(PAYLOAD), { admin: adminCom(ATIVO) });
    expect(r.status).toBe("error");
  });
});
