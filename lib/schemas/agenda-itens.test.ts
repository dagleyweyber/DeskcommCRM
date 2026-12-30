import { describe, expect, it } from "vitest";

import { alterarAgendamentoSchema, lerItensDaQuery, marcarAgendamentoSchema } from "./agenda";

const U1 = "11111111-1111-4111-8111-111111111111";
const U2 = "22222222-2222-4222-8222-222222222222";
const U3 = "33333333-3333-4333-8333-333333333333";
const BASE = { contact_id: U3, starts_at: "2026-07-14T17:20:00-03:00" };

describe("marcarAgendamentoSchema — serviços", () => {
  it("⭐ um serviço só (IA, Kanban, integrações) continua válido", () => {
    expect(marcarAgendamentoSchema.safeParse({ ...BASE, event_type_id: U1 }).success).toBe(true);
  });

  it("vários serviços, com duração ajustada e pacote", () => {
    const r = marcarAgendamentoSchema.safeParse({
      ...BASE,
      itens: [{ event_type_id: U1, duration_minutes: 40 }, { event_type_id: U2, saldo_id: U3 }],
    });
    expect(r.success).toBe(true);
  });

  it("sem serviço nenhum: recusa com mensagem", () => {
    const r = marcarAgendamentoSchema.safeParse(BASE);
    expect(r.success).toBe(false);
    expect(JSON.stringify(r.error?.issues)).toContain("ao menos um serviço");
  });

  it("lista vazia, acima do teto e duração fora da faixa: recusa", () => {
    expect(marcarAgendamentoSchema.safeParse({ ...BASE, itens: [] }).success).toBe(false);
    expect(marcarAgendamentoSchema.safeParse({ ...BASE, itens: Array.from({ length: 9 }, () => ({ event_type_id: U1 })) }).success).toBe(false);
    expect(marcarAgendamentoSchema.safeParse({ ...BASE, itens: [{ event_type_id: U1, duration_minutes: 4 }] }).success).toBe(false);
    expect(marcarAgendamentoSchema.safeParse({ ...BASE, itens: [{ event_type_id: U1, duration_minutes: 481 }] }).success).toBe(false);
  });
});

describe("alterarAgendamentoSchema — serviços e horário digitado", () => {
  it("aceita a lista de serviços e as marcas do horário digitado", () => {
    const r = alterarAgendamentoSchema.safeParse({
      revision: 3,
      itens: [{ event_type_id: U1 }],
      horario_personalizado: true,
      fora_do_expediente_ok: true,
    });
    expect(r.success).toBe(true);
  });
});

describe("lerItensDaQuery", () => {
  const sp = (q: string) => new URLSearchParams(q);

  it("⭐ event_type_id (um) continua valendo", () => {
    expect(lerItensDaQuery(sp(`event_type_id=${U1}`))).toEqual({ ok: true, itens: [{ event_type_id: U1, duration_minutes: null }] });
  });

  it("event_type_ids com durações, na mesma ordem", () => {
    expect(lerItensDaQuery(sp(`event_type_ids=${U1},${U2}&duracoes=30,45`))).toEqual({
      ok: true,
      itens: [
        { event_type_id: U1, duration_minutes: 30 },
        { event_type_id: U2, duration_minutes: 45 },
      ],
    });
  });

  it("recusa: sem serviço, uuid inválido, quantidade de durações diferente, duração fora da faixa", () => {
    expect(lerItensDaQuery(sp("")).ok).toBe(false);
    expect(lerItensDaQuery(sp("event_type_ids=abc")).ok).toBe(false);
    expect(lerItensDaQuery(sp(`event_type_ids=${U1},${U2}&duracoes=30`)).ok).toBe(false);
    expect(lerItensDaQuery(sp(`event_type_ids=${U1}&duracoes=2`)).ok).toBe(false);
  });
});
