import { beforeEach, describe, expect, it, vi } from "vitest";

import type { EventRow } from "@/lib/event-log/dispatcher";

/**
 * Sessões (Fase 3b): o handler da resposta do cliente e as regras puras da fila.
 * A DECISÃO (SIM/NÃO, inbound, conversa, janela) é do banco e está provada no
 * invariante clinica-sessoes; aqui se prova o que o handler faz em volta dela:
 * pula o que não é resposta, respeita o módulo, retenta erro de banco, não chama
 * a função quando não há pedido pendente e devolve o saldo ao cliente.
 */

vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/app/api/v1/messages/_handler", () => ({ sendMessageHandler: vi.fn(async () => ({ id: "m", status: "sent" })) }));

import { sendMessageHandler } from "@/app/api/v1/messages/_handler";
import { HORAS_SEM_CONFIRMACAO, precisaDaGerencia, textoPedidoConfirmacao } from "@/lib/clinica/pacotes";
import { tratarRespostaDoCliente } from "@/lib/clinica/pacotes/sessoes";

const ORG = "11111111-1111-4111-8111-111111111111";

function evento(payload: Record<string, unknown>, org = ORG): EventRow {
  return {
    id: "e1",
    organization_id: org,
    event_type: "message.received",
    entity_kind: "message",
    entity_id: null,
    payload,
    metadata: {},
    consumed_by: [],
    attempts: 0,
  };
}

/** Admin falso: organization_modules → `modulo`; count de pendentes → `pendentes`; rpc → `resposta`. */
function adminFalso(o: {
  modulo?: { data: unknown; error: unknown };
  pendentes?: number;
  resposta?: unknown;
  rpcErro?: unknown;
  equivalentes?: string[];
}) {
  const rpc = vi.fn(async (nome: string, args?: { p_conversation?: string }) =>
    nome === "fn_conversas_equivalentes"
      ? { data: o.equivalentes ?? [args?.p_conversation ?? ""], error: null }
      : { data: o.resposta ?? { decisao: null, sessoes: [] }, error: o.rpcErro ?? null },
  );
  const ins: Array<{ tabela: string; coluna: string; valores: unknown }> = [];
  const from = vi.fn((tabela: string) => {
    const q: Record<string, unknown> = {};
    const encadear = () => q;
    Object.assign(q, {
      select: encadear,
      eq: encadear,
      in: (coluna: string, valores: unknown) => {
        ins.push({ tabela, coluna, valores });
        return q;
      },
      maybeSingle: async () => o.modulo ?? { data: { status: "active" }, error: null },
      then: (r: (v: unknown) => void) =>
        r(
          tabela === "clinica_sessoes"
            ? { count: o.pendentes ?? 0, data: [{ saldo_id: "s1" }], error: null }
            : { data: [{ servico_nome: "Laser", saldo: 7, quantidade_contratada: 10 }], error: null },
        ),
    });
    return q;
  });
  return { admin: { from, rpc } as never, rpc, ins };
}

const PROCESSAR = "fn_clinica_sessoes_processar_resposta";

beforeEach(() => vi.mocked(sendMessageHandler).mockClear());

describe("handler da resposta do cliente", () => {
  it("mensagem enviada pela clínica não é resposta", async () => {
    const { admin, rpc } = adminFalso({});
    const r = await tratarRespostaDoCliente(evento({ direction: "outbound", message_id: "m1" }), admin);
    expect(r.status).toBe("skipped");
    expect(rpc).not.toHaveBeenCalled();
  });

  it("org sem o módulo: não toca nada", async () => {
    const { admin, rpc } = adminFalso({ modulo: { data: { status: "suspended" }, error: null } });
    const r = await tratarRespostaDoCliente(evento({ direction: "inbound", message_id: "m1" }, "22222222-2222-4222-8222-222222222222"), admin);
    expect(r).toMatchObject({ status: "skipped", detail: "modulo_inativo" });
    expect(rpc).not.toHaveBeenCalled();
  });

  it("erro ao ler o módulo RETENTA (não descarta a resposta do cliente)", async () => {
    const { admin } = adminFalso({ modulo: { data: null, error: { message: "timeout" } } });
    const r = await tratarRespostaDoCliente(evento({ direction: "inbound", message_id: "m1" }, "33333333-3333-4333-8333-333333333333"), admin);
    expect(r.status).toBe("error");
  });

  it("sem pedido pendente na conversa: nem chama a função do banco", async () => {
    const { admin, rpc } = adminFalso({ pendentes: 0 });
    const r = await tratarRespostaDoCliente(evento({ direction: "inbound", message_id: "m1", conversation_id: "c1" }), admin);
    expect(r).toMatchObject({ status: "skipped", detail: "sem_pedido_pendente" });
    expect(rpc).not.toHaveBeenCalledWith(PROCESSAR, expect.anything());
  });

  it("0236: o pedido pendente é procurado nas conversas EQUIVALENTES (gêmeo do nono dígito)", async () => {
    // O SIM chegou pela conversa c2 (contato gravado sem o 9), mas o pedido foi
    // enviado pela c1 (contato com o 9). Olhar só a c2 descartava a resposta.
    const { admin, rpc, ins } = adminFalso({
      pendentes: 1,
      equivalentes: ["c2", "c1"],
      resposta: { decisao: "confirmar", sessoes: ["s1"], conversation_id: "c2" },
    });
    const r = await tratarRespostaDoCliente(evento({ direction: "inbound", message_id: "m1", conversation_id: "c2" }), admin);
    expect(rpc).toHaveBeenCalledWith("fn_conversas_equivalentes", { p_conversation: "c2" });
    expect(ins).toContainEqual({ tabela: "clinica_sessoes", coluna: "pedido_conversation_id", valores: ["c2", "c1"] });
    expect(rpc).toHaveBeenCalledWith(PROCESSAR, { p_mensagem: "m1" });
    expect(r).toMatchObject({ status: "ok", detail: "confirmar" });
  });

  it("SIM confirmado pelo banco: devolve o saldo ao cliente na mesma conversa", async () => {
    const { admin } = adminFalso({ pendentes: 1, resposta: { decisao: "confirmar", sessoes: ["s1"], conversation_id: "c1" } });
    const r = await tratarRespostaDoCliente(evento({ direction: "inbound", message_id: "m1", conversation_id: "c1" }), admin);
    expect(r).toMatchObject({ status: "ok", detail: "confirmar" });
    const [, , input] = vi.mocked(sendMessageHandler).mock.calls[0]!;
    expect(input).toMatchObject({ conversation_id: "c1", type: "text" });
    expect((input as { body: string }).body).toContain("restam 7 de 10");
  });

  it("resposta que não é SIM/NÃO: não responde nada", async () => {
    const { admin } = adminFalso({ pendentes: 1, resposta: { decisao: null, sessoes: [] } });
    const r = await tratarRespostaDoCliente(evento({ direction: "inbound", message_id: "m1", conversation_id: "c1" }), admin);
    expect(r.status).toBe("ok");
    expect(sendMessageHandler).not.toHaveBeenCalled();
  });
});

describe("fila da gerência (calculada)", () => {
  const agora = new Date("2026-12-03T12:00:00Z");
  const ha = (h: number) => new Date(agora.getTime() - h * 3_600_000).toISOString();

  it(`pendente só entra depois de ${HORAS_SEM_CONFIRMACAO} h; contestada entra sempre`, () => {
    expect(precisaDaGerencia({ status: "pendente", created_at: ha(2) }, agora)).toBe(false);
    expect(precisaDaGerencia({ status: "pendente", created_at: ha(25) }, agora)).toBe(true);
    expect(precisaDaGerencia({ status: "contestada", created_at: ha(1) }, agora)).toBe(true);
    expect(precisaDaGerencia({ status: "confirmada", created_at: ha(48) }, agora)).toBe(false);
  });
});

describe("texto do pedido de confirmação", () => {
  it("serviço, data, saldo e a instrução SIM/NÃO", () => {
    const t = textoPedidoConfirmacao({ nome: "Maria Silva", servico: "Laser", quando: "03/12 14:00", clinica: "Clínica X", saldo: 7, total: 10, falta: false });
    expect(t).toContain("Olá, Maria!");
    expect(t).toContain("sua sessão de Laser de 03/12 14:00");
    expect(t).toContain("7 de 10");
    expect(t).toContain("*SIM*");
  });

  it("falta: o texto diz que foi registrada a falta", () => {
    const t = textoPedidoConfirmacao({ nome: "Maria", servico: "Laser", quando: "03/12 14:00", clinica: "X", saldo: 9, total: 10, falta: true });
    expect(t).toContain("a falta na sessão de Laser");
  });
});
