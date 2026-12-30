/**
 * "RESPONDER COM IA" ACORDA O AGENTE PELA MESMA PORTA DA INGESTÃO — E SÓ QUANDO DEVE.
 *
 * Prende três coisas:
 *   1. cada trava de boa prática recusa, e na ORDEM certa (bloqueio antes de tudo);
 *   2. aprovado, o evento emitido é o MESMO de `pos-entrada.ts`, campo a campo —
 *      o drain é um consumidor só e não pode adivinhar de onde veio;
 *   3. as travas da passagem para humano só são soltas DEPOIS de aprovar, e pela
 *      regra existente (`devolverAtendimentoAoAgente`), nunca por cópia.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  avaliarPedidoDeResposta,
  pedirRespostaDaIA,
  type EstadoParaResponder,
} from "@/lib/escalacao/responder-com-ia";
import type { Actor } from "@/lib/api/handlers/types";

vi.mock("@/lib/audit", () => ({ audit: vi.fn().mockResolvedValue(undefined) }));
const devolver = vi.fn();
vi.mock("@/lib/escalacao/retomada", () => ({
  devolverAtendimentoAoAgente: (...a: unknown[]) => devolver(...a),
}));

const ORG = "22222222-2222-4222-8222-222222222222";
const CONV = "44444444-4444-4444-8444-444444444444";
const CONTATO = "55555555-5555-4555-8555-555555555555";
const SESSAO = "77777777-7777-4777-8777-777777777777";
const MSG = "88888888-8888-4888-8888-888888888888";
const USUARIO: Actor = { type: "user", id: "11111111-1111-4111-8111-111111111111", role: "agent" };

const AGORA = new Date("2026-12-24T14:00:00Z");

const BASE: EstadoParaResponder = {
  status: "open",
  isGroup: false,
  contatoBloqueado: false,
  direcaoDaUltima: "inbound",
  provider: "meta_cloud",
  lastInboundAt: "2026-12-24T13:38:00Z",
  temQuemAtenda: true,
  turnoEmAndamento: false,
};

describe("avaliarPedidoDeResposta — as travas", () => {
  it("aprova a conversa típica: cliente escreveu, ninguém respondeu, agente ligado", () => {
    expect(avaliarPedidoDeResposta(BASE, AGORA)).toEqual({ ok: true });
  });

  it.each([
    [{ status: "closed" }, "conversa_encerrada"],
    [{ status: "archived" }, "conversa_encerrada"],
    [{ isGroup: true }, "conversa_de_grupo"],
    [{ contatoBloqueado: true }, "contato_bloqueado"],
    [{ direcaoDaUltima: "outbound" }, "nada_para_responder"],
    [{ direcaoDaUltima: null }, "nada_para_responder"],
    [{ lastInboundAt: "2026-12-23T10:00:00Z" }, "janela_fechada"],
    [{ temQuemAtenda: false }, "sem_agente_publicado"],
    [{ turnoEmAndamento: true }, "ja_em_andamento"],
  ] as Array<[Partial<EstadoParaResponder>, string]>)("%o → %s", (mudanca, motivo) => {
    expect(avaliarPedidoDeResposta({ ...BASE, ...mudanca }, AGORA)).toEqual({ ok: false, motivo });
  });

  it("bloqueio vence qualquer outra condição — quem pediu para sair nunca recebe", () => {
    const r = avaliarPedidoDeResposta(
      { ...BASE, contatoBloqueado: true, temQuemAtenda: true, direcaoDaUltima: "inbound" },
      AGORA,
    );
    expect(r).toEqual({ ok: false, motivo: "contato_bloqueado" });
  });

  it("número por QR não tem janela: mensagem de ontem ainda pode ser respondida", () => {
    const r = avaliarPedidoDeResposta(
      { ...BASE, provider: "waha", lastInboundAt: "2026-12-22T10:00:00Z" },
      AGORA,
    );
    expect(r).toEqual({ ok: true });
  });
});

// ─── IO ──────────────────────────────────────────────────────────────────────

interface Cenario {
  conversa: Record<string, unknown> | null;
  contato?: Record<string, unknown>;
  ultima?: Record<string, unknown> | null;
  provider?: string;
  versaoPublicada?: boolean;
  jobEmAndamento?: boolean;
}

function fazerClient(c: Cenario, rpcs: Array<{ fn: string; args: Record<string, unknown> }>) {
  const from = (tabela: string) => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const chain: any = {
      select: () => chain,
      eq: () => chain,
      is: () => chain,
      not: () => chain,
      neq: () => chain,
      in: () => chain,
      order: () => chain,
      limit: () => chain,
      maybeSingle: () => {
        const dados: Record<string, unknown> = {
          conversations: c.conversa,
          contacts: c.contato ?? { is_blocked: false, force_human: false },
          messages: c.ultima === undefined ? { id: MSG, direction: "inbound" } : c.ultima,
          channel_sessions: { provider: c.provider ?? "meta_cloud" },
          ai_agent_versions: c.versaoPublicada === false ? null : { id: "v10" },
          ai_router_members: null,
          job_queue: c.jobEmAndamento ? { id: "job-1" } : null,
        };
        return Promise.resolve({ data: dados[tabela] ?? null, error: null });
      },
      then: (res: (v: unknown) => unknown) => {
        const listas: Record<string, unknown[]> = {
          ai_agents: c.versaoPublicada === false ? [] : [{ published_version_id: "v10" }],
          ai_routers: [],
        };
        return Promise.resolve({ data: listas[tabela] ?? [], error: null }).then(res);
      },
    };
    return chain;
  };
  return {
    from,
    rpc: (fn: string, args: Record<string, unknown>) => {
      rpcs.push({ fn, args });
      return Promise.resolve({ data: null, error: null });
    },
  };
}

const CONVERSA_LIVRE = {
  id: CONV,
  contact_id: CONTATO,
  channel_session_id: SESSAO,
  status: "open",
  is_group: false,
  assigned_to_user_id: null,
  assignee_kind: null,
  bot_silenced_until: null,
  // relativo a "agora" de verdade: a função usa new Date()
  last_inbound_at: new Date(Date.now() - 10 * 60_000).toISOString(),
};

function rodar(c: Cenario) {
  const rpcs: Array<{ fn: string; args: Record<string, unknown> }> = [];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const client = fazerClient(c, rpcs) as any;
  const promessa = pedirRespostaDaIA(
    { supabase: client, admin: client, organizationId: ORG, actor: USUARIO, requestId: "req-1" },
    { conversationId: CONV },
  );
  return { promessa, rpcs };
}

describe("pedirRespostaDaIA — efeitos", () => {
  beforeEach(() => {
    devolver.mockReset();
    devolver.mockResolvedValue({ ok: true });
  });

  it("aprovado: emite o MESMO evento da ingestão, para a última mensagem do cliente", async () => {
    const { promessa, rpcs } = rodar({ conversa: CONVERSA_LIVRE });
    const r = await promessa;
    expect(r).toEqual({ ok: true, inboundMessageId: MSG, travasSoltas: false });

    const emit = rpcs.filter((x) => x.fn === "emit_event");
    expect(emit).toHaveLength(1);
    expect(emit[0]!.args).toMatchObject({
      p_event_type: "ai_agent.dispatch_requested",
      p_entity_kind: "message",
      p_entity_id: MSG,
      p_organization_id: ORG,
      p_payload: {
        organization_id: ORG,
        conversation_id: CONV,
        contact_id: CONTATO,
        channel_session_id: SESSAO,
        inbound_message_id: MSG,
      },
    });
    // Conversa livre: nada de mexer em dono/travas.
    expect(devolver).not.toHaveBeenCalled();
  });

  it("o payload tem exatamente as chaves que pos-entrada.ts emite", () => {
    const fonte = readFileSync(join(process.cwd(), "lib/channels/pos-entrada.ts"), "utf8");
    for (const chave of [
      "organization_id",
      "conversation_id",
      "contact_id",
      "channel_session_id",
      "inbound_message_id",
    ]) {
      expect(fonte).toContain(`${chave}:`);
    }
    expect(fonte).toContain('p_event_type: "ai_agent.dispatch_requested"');
  });

  it("conversa em atendimento humano: solta as travas pela regra existente ANTES de acionar", async () => {
    const { promessa, rpcs } = rodar({
      conversa: { ...CONVERSA_LIVRE, assigned_to_user_id: "outra", assignee_kind: "user" },
      contato: { is_blocked: false, force_human: true },
    });
    const r = await promessa;
    expect(r).toMatchObject({ ok: true, travasSoltas: true });
    expect(devolver).toHaveBeenCalledTimes(1);
    expect(rpcs.some((x) => x.fn === "emit_event")).toBe(true);
  });

  it("recusado: não solta trava nenhuma e não emite nada", async () => {
    const { promessa, rpcs } = rodar({
      conversa: { ...CONVERSA_LIVRE, assigned_to_user_id: "outra", assignee_kind: "user" },
      contato: { is_blocked: true, force_human: true },
    });
    expect(await promessa).toEqual({ ok: false, motivo: "contato_bloqueado" });
    expect(devolver).not.toHaveBeenCalled();
    expect(rpcs).toHaveLength(0);
  });

  it("sem agente publicado para o número: recusa explicando, sem emitir", async () => {
    const { promessa, rpcs } = rodar({ conversa: CONVERSA_LIVRE, versaoPublicada: false });
    expect(await promessa).toEqual({ ok: false, motivo: "sem_agente_publicado" });
    expect(rpcs).toHaveLength(0);
  });

  it("turno já na fila: não duplica", async () => {
    const { promessa, rpcs } = rodar({ conversa: CONVERSA_LIVRE, jobEmAndamento: true });
    expect(await promessa).toEqual({ ok: false, motivo: "ja_em_andamento" });
    expect(rpcs).toHaveLength(0);
  });

  it("última mensagem é nossa: nada a responder", async () => {
    const { promessa } = rodar({ conversa: CONVERSA_LIVRE, ultima: { id: "m2", direction: "outbound" } });
    expect(await promessa).toEqual({ ok: false, motivo: "nada_para_responder" });
  });

  it("conversa de outra org / inexistente: 404 sem ler mais nada", async () => {
    const { promessa, rpcs } = rodar({ conversa: null });
    expect(await promessa).toEqual({ ok: false, motivo: "conversation_not_found" });
    expect(rpcs).toHaveLength(0);
  });
});
