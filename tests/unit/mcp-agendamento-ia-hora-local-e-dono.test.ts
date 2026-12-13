import { beforeEach, describe, expect, it, vi } from "vitest";

const marcar = vi.fn();
const livres = vi.fn();

vi.mock("@/app/api/v1/agenda/agendamentos/_handler", () => ({
  marcarAgendamentoHandler: (...a: unknown[]) => marcar(...a),
  alterarAgendamentoHandler: vi.fn(),
  cancelarAgendamentoHandler: vi.fn(),
}));
vi.mock("@/lib/agenda/consulta", () => ({
  SalaInvalida: class extends Error {},
  TipoDeCompromissoInvalido: class extends Error {},
  horariosLivresDaOrg: (...a: unknown[]) => livres(...a),
  horarioPadraoDaClinica: async () => ({ timezone: "America/Fortaleza", windows: [] }),
}));

import { crmBookAppointment, crmGetAvailableSlots } from "@/lib/mcp/tools/agendamento";

const ids = {
  event: "bd670c9b-37f4-4add-a64c-ebc64e2046c9",
  contato: "f12e2266-8c4a-44d1-a446-27705ae55cde",
  sala: "7dd98c41-810e-4138-8ef7-67e3eeb28283",
  dono: "11111111-1111-4111-8111-111111111111",
};

function ctx(tipo: "ai_agent" | "user") {
  return {
    supabase: {},
    organizationId: "org",
    requestId: "r",
    actor: { type: tipo, id: "a" },
  } as never;
}

beforeEach(() => {
  marcar.mockReset();
  livres.mockReset();
});

describe("crm_book_appointment", () => {
  it("ignora o profissional inventado pelo agente de IA", async () => {
    marcar.mockResolvedValue({ id: "ag1", starts_at: "x", room_id: ids.sala, status: "scheduled" });
    await crmBookAppointment.handler(
      { event_type_id: ids.event, contact_id: ids.contato, starts_at: "2026-12-14T13:00:00.000Z", owner_user_id: ids.dono, room_id: undefined, notes: undefined },
      ctx("ai_agent"),
    );
    expect(marcar.mock.calls[0]![2].owner_user_id).toBeNull();
  });

  it("mantém o profissional quando quem marca é a equipe", async () => {
    marcar.mockResolvedValue({ id: "ag1", starts_at: "x", room_id: ids.sala, status: "scheduled" });
    await crmBookAppointment.handler(
      { event_type_id: ids.event, contact_id: ids.contato, starts_at: "2026-12-14T13:00:00.000Z", owner_user_id: ids.dono, room_id: undefined, notes: undefined },
      ctx("user"),
    );
    expect(marcar.mock.calls[0]![2].owner_user_id).toBe(ids.dono);
  });
});

describe("crm_get_available_slots", () => {
  it("devolve a hora local da clínica ao lado do instante UTC", async () => {
    livres.mockResolvedValue({
      horarios: [{ starts_at: "2026-12-14T13:00:00.000Z", ends_at: "2026-12-14T13:30:00.000Z", room_id: ids.sala, room_name: "Avaliação" }],
    });
    const r = (await crmGetAvailableSlots.handler({ event_type_id: ids.event, date: undefined, room_id: undefined }, ctx("ai_agent"))) as {
      fuso: string;
      slots: Array<{ data_local: string; hora_local: string; starts_at: string }>;
    };
    expect(r.fuso).toBe("America/Fortaleza");
    expect(r.slots[0]).toMatchObject({ data_local: "2026-12-14", hora_local: "10:00", starts_at: "2026-12-14T13:00:00.000Z" });
  });
});
