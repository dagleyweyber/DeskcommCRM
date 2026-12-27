import { describe, expect, it } from "vitest";

import { avaliarHorarioPersonalizado, type ParametrosDoHorarioPersonalizado } from "./horario-personalizado";

/**
 * Horário digitado pela recepção — função pura, relógio injetado. Convenção do motor da grade:
 * instantes fixos com o horário local ao lado (America/Sao_Paulo = UTC-3).
 */

// Seg 2026-07-13 08:00 BRT = 11:00Z. Seg–sex 08–18.
const AGORA = new Date("2026-07-13T11:00:00Z");
const SEG_A_SEX = [1, 2, 3, 4, 5].map((dow) => ({ dow, start: "08:00", end: "18:00" }));

/** Horário local de uma terça (2026-07-14) → instante UTC. */
const terca = (hhmm: string) => new Date(`2026-07-14T${hhmm}:00-03:00`);

function base(over: Partial<ParametrosDoHorarioPersonalizado> = {}): ParametrosDoHorarioPersonalizado {
  return {
    agora: AGORA,
    timezone: "America/Sao_Paulo",
    windows: SEG_A_SEX,
    excecoes: [],
    ocupados: [],
    inicio: terca("14:20"),
    duracaoMinutos: 60,
    bufferBeforeMinutes: 0,
    bufferAfterMinutes: 0,
    ...over,
  };
}

describe("avaliarHorarioPersonalizado", () => {
  it("⭐ 14:20 (fora da grade de 30 em 30) dentro do expediente e sem conflito: livre", () => {
    expect(avaliarHorarioPersonalizado(base())).toBe("livre");
  });

  it("hora que já passou: passado (compara pelo minuto — o minuto corrente ainda vale)", () => {
    expect(avaliarHorarioPersonalizado(base({ inicio: new Date("2026-07-13T10:59:00Z") }))).toBe("passado");
    expect(avaliarHorarioPersonalizado(base({ agora: new Date("2026-07-13T11:00:40Z"), inicio: new Date("2026-07-13T11:00:00Z") }))).toBe("livre");
  });

  it("⭐ antes de abrir ou depois de fechar: fora_do_expediente (aviso, não recusa)", () => {
    expect(avaliarHorarioPersonalizado(base({ inicio: terca("07:30") }))).toBe("fora_do_expediente");
    expect(avaliarHorarioPersonalizado(base({ inicio: terca("17:30"), duracaoMinutos: 60 }))).toBe("fora_do_expediente"); // termina 18:30
  });

  it("termina exatamente no fechamento: ainda é livre", () => {
    expect(avaliarHorarioPersonalizado(base({ inicio: terca("17:00"), duracaoMinutos: 60 }))).toBe("livre");
  });

  it("domingo (sem janela): fora_do_expediente — a equipe pode encaixar", () => {
    expect(avaliarHorarioPersonalizado(base({ inicio: new Date("2026-07-19T14:00:00-03:00") }))).toBe("fora_do_expediente");
  });

  it("⭐ sala ocupada (sobreposição parcial): ocupado — recusa sem exceção", () => {
    const ocupados = [{ starts_at: terca("15:00").toISOString(), ends_at: terca("16:00").toISOString() }];
    expect(avaliarHorarioPersonalizado(base({ ocupados }))).toBe("ocupado"); // 14:20–15:20 invade 15:00
  });

  it("encostar na borda do outro agendamento não é conflito", () => {
    const ocupados = [{ starts_at: terca("15:20").toISOString(), ends_at: terca("16:00").toISOString() }];
    expect(avaliarHorarioPersonalizado(base({ ocupados }))).toBe("livre"); // 14:20–15:20
  });

  it("a folga depois do serviço também conta contra o próximo agendamento", () => {
    const ocupados = [{ starts_at: terca("15:20").toISOString(), ends_at: terca("16:00").toISOString() }];
    expect(avaliarHorarioPersonalizado(base({ ocupados, bufferAfterMinutes: 10 }))).toBe("ocupado");
  });

  it("⭐ bloqueio pontual (almoço 12–13) que a duração atravessa: bloqueado", () => {
    const excecoes = [{ date: "2026-07-14", kind: "unavailable" as const, start_time: "12:00", end_time: "13:00" }];
    expect(avaliarHorarioPersonalizado(base({ excecoes, inicio: terca("11:30"), duracaoMinutos: 60 }))).toBe("bloqueado");
    expect(avaliarHorarioPersonalizado(base({ excecoes, inicio: terca("13:00"), duracaoMinutos: 60 }))).toBe("livre");
  });

  it("dia inteiro bloqueado (feriado): bloqueado", () => {
    const excecoes = [{ date: "2026-07-14", kind: "unavailable" as const, start_time: null, end_time: null }];
    expect(avaliarHorarioPersonalizado(base({ excecoes }))).toBe("bloqueado");
  });

  it("plantão extra ('available') redefine o expediente do dia", () => {
    const excecoes = [{ date: "2026-07-14", kind: "available" as const, start_time: "19:00", end_time: "21:00" }];
    expect(avaliarHorarioPersonalizado(base({ excecoes, inicio: terca("19:30"), duracaoMinutos: 30 }))).toBe("livre");
    expect(avaliarHorarioPersonalizado(base({ excecoes, inicio: terca("10:00") }))).toBe("fora_do_expediente");
  });

  it("passaria da meia-noite: atravessa_o_dia", () => {
    expect(avaliarHorarioPersonalizado(base({ inicio: terca("23:30"), duracaoMinutos: 60 }))).toBe("atravessa_o_dia");
  });

  it("⭐ a hora é lida no fuso da CLÍNICA, não no do servidor", () => {
    // 20:30Z = 17:30 em São Paulo (terça): 30min cabem até o fechamento das 18:00. Lida em UTC (20:30)
    // seria "fora do expediente".
    expect(avaliarHorarioPersonalizado(base({ inicio: new Date("2026-07-14T20:30:00Z"), duracaoMinutos: 30 }))).toBe("livre");
  });

  it("termina exatamente à meia-noite não atravessa o dia", () => {
    expect(avaliarHorarioPersonalizado(base({ inicio: terca("23:00"), duracaoMinutos: 60 }))).toBe("fora_do_expediente");
  });
});
