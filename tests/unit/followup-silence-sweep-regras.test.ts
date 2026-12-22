import { describe, expect, it } from "vitest";

import {
  runSilenceSweep,
  type SilenceSweepDb,
  type SilencePointer,
  type SilentContact,
  type SilentContactsQuery,
} from "@/lib/followup/silence-sweep";
import { triggerConfigSchema } from "@/lib/followup/api-schemas";
import type { FollowupGateDb } from "@/lib/followup/agent-followup-gate";

const ORG = "org-1";
const POINTER = "ptr-1";
const AGENT = "agent-1";
// 13/12/2026 13:00 UTC = 10:00 em Brasília.
const AGORA = new Date("2026-12-13T13:00:00.000Z");

function pointer(extra: Partial<SilencePointer> = {}): SilencePointer {
  return {
    id: POINTER,
    organization_id: ORG,
    active_version_id: "v1",
    threshold_minutes: 1320,
    segments: [],
    max_silence_minutes: 1410,
    awaiting_agent_reply: true,
    send_hours: { start: 8, end: 20 },
    ...extra,
  };
}

function fakes(opts: { pointer: SilencePointer; silent: SilentContact[]; ultimos?: Record<string, string>; hour?: Date }) {
  const consultas: SilentContactsQuery[] = [];
  const inseridos: string[] = [];
  const db: SilenceSweepDb = {
    loadActiveSilencePointers: async () => [opts.pointer],
    loadSilentContacts: async (q) => {
      consultas.push(q);
      return opts.silent;
    },
    loadOrgTimezone: async () => "America/Sao_Paulo",
    loadLastEnrollmentStart: async () => new Map(Object.entries(opts.ultimos ?? {})),
    loadTriggerNodeId: async () => "trigger",
    insertEnrollment: async (i) => {
      inseridos.push(i.contact_id);
      return { inserted: true };
    },
  };
  const gateDb: FollowupGateDb = {
    loadEnabledPublishedFollowupAgents: async () => [{ agentId: AGENT, pointerIds: [POINTER] }],
  };
  return { db, gateDb, consultas, inseridos };
}

describe("silence-sweep: lead sumiu", () => {
  it("manda a faixa [teto, corte] e o agente que arma o fluxo ao banco", async () => {
    const f = fakes({ pointer: pointer(), silent: [] });
    await runSilenceSweep({ db: f.db, gateDb: f.gateDb, clock: () => AGORA });
    const q = f.consultas[0]!;
    expect(q.cutoffIso).toBe(new Date(AGORA.getTime() - 1320 * 60_000).toISOString());
    expect(q.floorIso).toBe(new Date(AGORA.getTime() - 1410 * 60_000).toISOString());
    expect(q.awaitingAgentId).toBe(AGENT);
  });

  it("sem os novos parâmetros mantém o comportamento antigo (sem teto, sem agente)", async () => {
    const f = fakes({
      pointer: pointer({ max_silence_minutes: null, awaiting_agent_reply: false, send_hours: null }),
      silent: [],
    });
    await runSilenceSweep({ db: f.db, gateDb: f.gateDb, clock: () => AGORA });
    expect(f.consultas[0]!.floorIso).toBeNull();
    expect(f.consultas[0]!.awaitingAgentId).toBeNull();
  });

  it("inscreve o contato do episódio novo", async () => {
    const f = fakes({ pointer: pointer(), silent: [{ contactId: "c1", lastInboundAt: "2026-12-12T14:00:00.000Z" }] });
    const r = await runSilenceSweep({ db: f.db, gateDb: f.gateDb, clock: () => AGORA });
    expect(f.inseridos).toEqual(["c1"]);
    expect(r.enrolled).toBe(1);
  });

  it("não inscreve de novo no MESMO episódio de silêncio", async () => {
    const f = fakes({
      pointer: pointer(),
      silent: [{ contactId: "c1", lastInboundAt: "2026-12-12T14:00:00.000Z" }],
      ultimos: { c1: "2026-12-12T20:00:00.000Z" }, // inscrito depois da última fala
    });
    const r = await runSilenceSweep({ db: f.db, gateDb: f.gateDb, clock: () => AGORA });
    expect(f.inseridos).toEqual([]);
    expect(r.skipped_same_episode).toBe(1);
  });

  it("inscreve de novo quando o lead respondeu depois da última inscrição (episódio novo)", async () => {
    const f = fakes({
      pointer: pointer(),
      silent: [{ contactId: "c1", lastInboundAt: "2026-12-12T14:00:00.000Z" }],
      ultimos: { c1: "2026-11-20T10:00:00.000Z" }, // inscrição antiga, lead falou de novo depois
    });
    await runSilenceSweep({ db: f.db, gateDb: f.gateDb, clock: () => AGORA });
    expect(f.inseridos).toEqual(["c1"]);
  });

  it("fora do horário de envio não consulta nem inscreve ninguém", async () => {
    const noite = new Date("2026-12-13T02:00:00.000Z"); // 23h em Brasília
    const f = fakes({ pointer: pointer(), silent: [{ contactId: "c1", lastInboundAt: "2026-12-12T01:00:00.000Z" }] });
    const r = await runSilenceSweep({ db: f.db, gateDb: f.gateDb, clock: () => noite });
    expect(f.consultas).toHaveLength(0);
    expect(f.inseridos).toEqual([]);
    expect(r.pointers_outside_send_hours).toBe(1);
  });
});

describe("triggerConfigSchema: silêncio", () => {
  const base = { kind: "silence", params: { threshold_minutes: 1320 } };
  it("aceita teto, 'aguardando resposta' e horário de envio", () => {
    const r = triggerConfigSchema.safeParse({
      kind: "silence",
      params: {
        threshold_minutes: 1320,
        max_silence_minutes: 1410,
        awaiting_agent_reply: true,
        send_hours: { start: 8, end: 20 },
      },
      cancel_on_reply: true,
    });
    expect(r.success).toBe(true);
  });
  it("recusa teto menor ou igual ao corte", () => {
    expect(triggerConfigSchema.safeParse({ ...base, params: { threshold_minutes: 1320, max_silence_minutes: 1320 } }).success).toBe(false);
  });
  it("recusa horário de envio invertido", () => {
    expect(triggerConfigSchema.safeParse({ ...base, params: { threshold_minutes: 60, send_hours: { start: 20, end: 8 } } }).success).toBe(false);
  });
  it("continua aceitando o formato antigo", () => {
    expect(triggerConfigSchema.safeParse(base).success).toBe(true);
  });
});
