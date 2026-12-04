import { beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "@/lib/api/types";
import type { EventRow } from "@/lib/event-log/dispatcher";

/**
 * `clinica_sessao.registrada` → agendamento "Compareceu"/"Faltou" pelo MESMO
 * caminho do botão da Agenda (`alterarAgendamentoHandler`). Prova: o status
 * certo por tipo, em nome de quem registrou; importado e já decidido não são
 * tocados; sessão estornada não marca presença; conflito de revisão e erro de
 * banco RETENTAM; org sem o módulo não é tocada.
 */

vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/app/api/v1/agenda/agendamentos/_handler", () => ({ alterarAgendamentoHandler: vi.fn() }));

import { alterarAgendamentoHandler } from "@/app/api/v1/agenda/agendamentos/_handler";
import { atualizarAgendaDaSessao } from "@/lib/clinica/pacotes/agenda.handler";

const ORG = "11111111-1111-4111-8111-111111111111";
const AG = "22222222-2222-4222-8222-222222222222";
const USUARIO = "33333333-3333-4333-8333-333333333333";
const SESSAO = "55555555-5555-4555-8555-555555555555";

type Resp = { data: unknown; error: unknown };

/** Admin falso: cada tabela devolve a sua resposta em `maybeSingle`. */
function admin(o: { modulo?: Resp; sessao?: Resp; agendamento?: Resp }) {
  const respostas: Record<string, Resp> = {
    organization_modules: o.modulo ?? { data: { status: "active" }, error: null },
    clinica_sessoes: o.sessao ?? { data: { status: "confirmada" }, error: null },
    calendar_appointments: o.agendamento ?? { data: { status: "pending", revision: 3, external_provider: null }, error: null },
  };
  return {
    from: vi.fn((tabela: string) => {
      const q = { select: () => q, eq: () => q, maybeSingle: async () => respostas[tabela] };
      return q;
    }),
  } as never;
}

function evento(payload: Record<string, unknown>): EventRow {
  return {
    id: "44444444-4444-4444-8444-444444444444",
    organization_id: ORG,
    event_type: "clinica_sessao.registrada",
    entity_kind: "clinica_sessao",
    entity_id: SESSAO,
    payload,
    metadata: {},
    consumed_by: [],
    attempts: 0,
  };
}

const FEZ = { sessao_id: SESSAO, appointment_id: AG, tipo: "realizada", registrado_por: USUARIO };

beforeEach(() => {
  vi.mocked(alterarAgendamentoHandler).mockReset();
  vi.mocked(alterarAgendamentoHandler).mockResolvedValue({} as never);
});

describe("sessão registrada → status do agendamento", () => {
  it("fez a sessão: agendamento vira Compareceu, na revisão atual, em nome de quem registrou", async () => {
    const r = await atualizarAgendaDaSessao(evento(FEZ), admin({}));
    expect(r.status).toBe("ok");
    expect(alterarAgendamentoHandler).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ organization_id: ORG, actor: { type: "user", id: USUARIO } }),
      AG,
      { revision: 3, status: "completed" },
    );
  });

  it("falta: agendamento vira Faltou", async () => {
    await atualizarAgendaDaSessao(evento({ ...FEZ, tipo: "falta" }), admin({}));
    expect(vi.mocked(alterarAgendamentoHandler).mock.calls[0]![3]).toEqual({ revision: 3, status: "no_show" });
  });

  it("agendamento importado (Belle/Uno/Zandu): não toca", async () => {
    const r = await atualizarAgendaDaSessao(
      evento(FEZ),
      admin({ agendamento: { data: { status: "pending", revision: 1, external_provider: "belle" }, error: null } }),
    );
    expect(r).toMatchObject({ status: "skipped", detail: "agendamento_importado" });
    expect(alterarAgendamentoHandler).not.toHaveBeenCalled();
  });

  it.each(["completed", "no_show", "cancelled"])("agendamento já %s: a recepção já decidiu, não toca", async (status) => {
    const r = await atualizarAgendaDaSessao(evento(FEZ), admin({ agendamento: { data: { status, revision: 2, external_provider: null }, error: null } }));
    expect(r.status).toBe("skipped");
    expect(alterarAgendamentoHandler).not.toHaveBeenCalled();
  });

  it("sessão estornada antes do dreno: não marca presença", async () => {
    const r = await atualizarAgendaDaSessao(evento(FEZ), admin({ sessao: { data: { status: "estornada" }, error: null } }));
    expect(r).toMatchObject({ status: "skipped", detail: "sessao_estornada" });
    expect(alterarAgendamentoHandler).not.toHaveBeenCalled();
  });

  it("org sem o módulo: não toca", async () => {
    const r = await atualizarAgendaDaSessao(evento(FEZ), admin({ modulo: { data: { status: "suspended" }, error: null } }));
    expect(r).toMatchObject({ status: "skipped", detail: "modulo_inativo" });
    expect(alterarAgendamentoHandler).not.toHaveBeenCalled();
  });

  it("erro ao ler o módulo ou o agendamento RETENTA", async () => {
    expect((await atualizarAgendaDaSessao(evento(FEZ), admin({ modulo: { data: null, error: { message: "timeout" } } }))).status).toBe("error");
    expect((await atualizarAgendaDaSessao(evento(FEZ), admin({ agendamento: { data: null, error: { message: "timeout" } } }))).status).toBe("error");
  });

  it("conflito de revisão (alguém mexeu no meio) RETENTA; erro permanente não fica em loop", async () => {
    vi.mocked(alterarAgendamentoHandler).mockRejectedValueOnce(new ApiError(409, "conflict", undefined, "r"));
    expect((await atualizarAgendaDaSessao(evento(FEZ), admin({}))).status).toBe("error");
    vi.mocked(alterarAgendamentoHandler).mockRejectedValueOnce(new ApiError(422, "unprocessable_entity", undefined, "r"));
    expect((await atualizarAgendaDaSessao(evento(FEZ), admin({}))).status).toBe("skipped");
  });

  it("sessão sem agendamento (registrada pela tela do pacote): nada a fazer", async () => {
    const r = await atualizarAgendaDaSessao(evento({ ...FEZ, appointment_id: null }), admin({}));
    expect(r).toMatchObject({ status: "skipped", detail: "sessao_sem_agendamento" });
  });
});
