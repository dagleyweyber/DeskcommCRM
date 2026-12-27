import { describe, expect, it, vi } from "vitest";

import { runFollowupTick, type AdminClient } from "./engine";
import { MAX_ACTION_RECHECKS } from "./node-handlers";

const NO = "a1";
const AGORA = new Date("2026-12-27T12:00:00Z");

/** Enrollment parado num envio que nunca concluiu, já no limite de rechecagens. */
function banco(loadLastTurnError?: AdminClient["loadLastTurnError"]) {
  const updateEnrollment = vi.fn(async () => undefined);
  const insertDeadInboxItem = vi.fn(async () => undefined);
  const passos = MAX_ACTION_RECHECKS + 1;
  const db = {
    claimDueEnrollments: async () => [
      { id: "e1", organization_id: "o1", pointer_id: "p1", version_id: "v1", contact_id: "c1", current_node_id: NO,
        status: "active", steps_taken: passos, attempts: 0, max_attempts: 5 },
    ],
    loadHandoffGate: async () => ({ emHandoff: false, handoffPolicy: "pause" }),
    loadFlowGraph: async () => ({
      nodes: [{ id: NO, type: "action", label: "Envio", position: { x: 0, y: 0 }, config: { mode: "text", text: "Oi" } }],
      edges: [],
    }),
    loadLeadFacts: async () => ({ lead_stage: null, tags: [] }),
    loadEnrollmentEvents: async () =>
      Array.from({ length: passos + 1 }, (_, i) => ({ node_id: NO, idempotency_key: `${NO}:${i}` })),
    loadFlowPointerName: async () => "Retorno",
    insertEnrollmentEvent: async () => ({ inserted: true }),
    updateEnrollment,
    insertDeadInboxItem,
    ...(loadLastTurnError ? { loadLastTurnError } : {}),
  } as unknown as AdminClient;
  return { deps: { db, clock: () => AGORA, enqueueJob: vi.fn() } as never, updateEnrollment, insertDeadInboxItem };
}

describe("envio que nunca concluiu", () => {
  it("⭐ o aviso e o last_error trazem o motivo real do job; o código em cancel_reason não muda", async () => {
    const b = banco(async () => "modelo não aprovado");
    expect((await runFollowupTick(b.deps)).dead).toBe(1);
    expect(b.updateEnrollment).toHaveBeenCalledWith(
      "e1",
      "o1",
      expect.objectContaining({ status: "dead", cancel_reason: "action_turn_never_completed", last_error: "modelo não aprovado" }),
    );
    expect(b.insertDeadInboxItem).toHaveBeenCalledWith(
      expect.objectContaining({ body: expect.stringContaining("Motivo do envio: modelo não aprovado") }),
    );
  });

  it("não conseguir ler o motivo não impede o encerramento", async () => {
    const b = banco(async () => Promise.reject(new Error("fora do ar")));
    expect((await runFollowupTick(b.deps)).dead).toBe(1);
    expect(b.updateEnrollment).toHaveBeenCalledWith("e1", "o1", expect.objectContaining({ last_error: "action_turn_never_completed" }));
  });
});
