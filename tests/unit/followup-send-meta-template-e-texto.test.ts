/**
 * `followup_turn` purposes 'send_meta_template' (modelo aprovado pela Meta) e 'send_text'
 * (texto digitado no nó). Os dois são determinísticos: NUNCA chamam `runAgentTurn` — o que
 * sai é o que o usuário configurou, não o que a IA decidiu escrever.
 */
import { beforeAll, describe, expect, it, vi } from "vitest";

import type * as InboundTurnModule from "@/lib/agent-engine/agent/inbound-turn";
import type * as SendMessageModule from "@/lib/agent-engine/edge/crm/send-message";
import type { JobRow } from "@/lib/agent-engine/queue/queue";

const runAgentTurn = vi.fn(async () => undefined);
const sendTurnMessage = vi.fn();

vi.mock("@/lib/agent-engine/agent/inbound-turn", async (original) => {
  const real = await original<typeof InboundTurnModule>();
  return { ...real, runAgentTurn };
});
vi.mock("@/lib/agent-engine/edge/crm/send-message", async (original) => {
  const real = await original<typeof SendMessageModule>();
  return { ...real, sendTurnMessage };
});

const ORG = "org-1";
const ENROLLMENT = "33333333-3333-4333-8333-333333333333";
const NODE = "action-1";

function job(payload: Record<string, unknown>): JobRow {
  return {
    id: "job-1",
    organization_id: ORG,
    contact_id: "lead-1",
    kind: "followup_turn",
    source_event_id: null,
    payload: { followup_enrollment_id: ENROLLMENT, node_id: NODE, ...payload },
    status: "running",
    priority: 0,
    run_after: new Date(),
    attempts: 1,
    max_attempts: 3,
    last_error: null,
    locked_by: "w1",
    locked_at: new Date(),
    created_at: new Date(),
  } as JobRow;
}

const COMPONENTS = [{ type: "BODY", text: "Oi {{1}}, voltamos a falar?" }];

function fakePool(opts: { modelo?: { status: string } | null; segue?: boolean } = {}) {
  const query = vi.fn(async (sql: string) => {
    if (/from followup_enrollments e/.test(sql)) return { rows: [{ segue: opts.segue ?? true }] };
    if (/from conversations\b/.test(sql) && /channel_archived_at|channel_session_id/.test(sql) && !/join contacts/.test(sql)) {
      return { rows: [{ id: "conversa-1", channel_session_id: "canal-1", channel_archived_at: null }] };
    }
    if (/from meta_templates/.test(sql)) {
      const m = opts.modelo === undefined ? { status: "APPROVED" } : opts.modelo;
      return { rows: m ? [{ components: COMPONENTS, parameter_format: "positional", status: m.status }] : [] };
    }
    if (/join contacts/.test(sql)) return { rows: [{ display_name: "Maria Souza" }] };
    throw new Error(`fakePool: consulta inesperada — ${sql}`);
  });
  return { pool: { query } as never, query };
}

const ctx = { workerId: "w1" };
let criarHandler: typeof import("@/lib/agent-engine/agent/followup-turn").createFollowupTurnHandler;

beforeAll(async () => {
  ({ createFollowupTurnHandler: criarHandler } = await import("@/lib/agent-engine/agent/followup-turn"));
}, 60_000);

const enviado = { kind: "sent", idempotencyKey: "k1", crmMessageId: "m1" };

describe("followup_turn — send_text", () => {
  it("⭐ manda o texto digitado, sem IA, e completa o passo", async () => {
    runAgentTurn.mockClear();
    sendTurnMessage.mockReset().mockResolvedValue(enviado);
    const { pool } = fakePool();
    const completeFollowupTurn = vi.fn(async () => undefined);
    const run = criarHandler({ completeFollowupTurn } as never);

    await run(job({ purpose: "send_text", text: "Oi! Posso ajudar?" }), pool, ctx);

    expect(runAgentTurn).not.toHaveBeenCalled();
    expect(sendTurnMessage.mock.calls[0]?.[2]).toMatchObject({ body: "Oi! Posso ajudar?" });
    expect(sendTurnMessage.mock.calls[0]?.[2]).not.toHaveProperty("template");
    expect(completeFollowupTurn).toHaveBeenCalledOnce();
  });

  it("falha de envio (ex.: fora das 24h) não completa o passo: lança para o dead-letter", async () => {
    sendTurnMessage.mockReset().mockResolvedValue({ kind: "failed", idempotencyKey: "k1", crmMessageId: null });
    const { pool } = fakePool();
    const completeFollowupTurn = vi.fn(async () => undefined);
    const run = criarHandler({ completeFollowupTurn } as never);
    await expect(run(job({ purpose: "send_text", text: "Oi" }), pool, ctx)).rejects.toThrow(/envio não concluiu/i);
    expect(completeFollowupTurn).not.toHaveBeenCalled();
  });
});

describe("followup_turn — fluxo encerrado enquanto o job esperava na fila", () => {
  it("⭐ quem respondeu ou saiu do fluxo NÃO recebe a mensagem que já estava na fila", async () => {
    sendTurnMessage.mockReset().mockResolvedValue(enviado);
    const { pool } = fakePool({ segue: false });
    const completeFollowupTurn = vi.fn(async () => undefined);
    const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const run = criarHandler({ completeFollowupTurn, log } as never);

    await run(job({ purpose: "send_text", text: "Oi" }), pool, ctx);

    expect(sendTurnMessage).not.toHaveBeenCalled();
    expect(completeFollowupTurn).not.toHaveBeenCalled();
  });
});

describe("followup_turn — send_meta_template", () => {
  const payload = {
    purpose: "send_meta_template",
    template_name: "retorno",
    template_language: "pt_BR",
    variable_mapping: { "1": { kind: "contact_first_name" } },
  };

  it("⭐ resolve a variável pelo contato e manda template + texto renderizado, sem IA", async () => {
    runAgentTurn.mockClear();
    sendTurnMessage.mockReset().mockResolvedValue(enviado);
    const { pool } = fakePool();
    const completeFollowupTurn = vi.fn(async () => undefined);
    const run = criarHandler({ completeFollowupTurn } as never);

    await run(job(payload), pool, ctx);

    expect(runAgentTurn).not.toHaveBeenCalled();
    expect(sendTurnMessage.mock.calls[0]?.[2]).toMatchObject({
      body: expect.stringContaining("Oi Maria, voltamos a falar?"),
      template: { name: "retorno", language: "pt_BR", values: { "1": "Maria" } },
    });
    expect(completeFollowupTurn).toHaveBeenCalledOnce();
  });

  it("modelo que não está aprovado na Meta ⇒ lança e nada é enviado", async () => {
    sendTurnMessage.mockReset();
    const { pool } = fakePool({ modelo: { status: "REJECTED" } });
    const completeFollowupTurn = vi.fn(async () => undefined);
    const run = criarHandler({ completeFollowupTurn } as never);
    await expect(run(job(payload), pool, ctx)).rejects.toThrow(/REJECTED/);
    expect(sendTurnMessage).not.toHaveBeenCalled();
    expect(completeFollowupTurn).not.toHaveBeenCalled();
  });

  it("modelo inexistente no número da conversa ⇒ lança e nada é enviado", async () => {
    sendTurnMessage.mockReset();
    const { pool } = fakePool({ modelo: null });
    const run = criarHandler({ completeFollowupTurn: vi.fn() } as never);
    await expect(run(job(payload), pool, ctx)).rejects.toThrow(/não existe no número/i);
    expect(sendTurnMessage).not.toHaveBeenCalled();
  });
});
