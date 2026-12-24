/**
 * Horário PERSONALIZADO — a recepção digita a hora exata (14:20) em vez de escolher um dos
 * botões da grade. Função PURA, sem banco e sem relógio implícito (`agora` é injetado), como o
 * motor de `horarios-livres.ts`, de quem reusa as janelas do dia (`janelasDoDia`).
 *
 * Duas coisas são DIFERENTES de propósito:
 *  - CONFLITO (sala ocupada, bloqueio pontual, hora que já passou) é recusa sem exceção;
 *  - FORA DO EXPEDIENTE é só um aviso — encaixe antes de abrir ou depois de fechar acontece, e
 *    quem decide é a pessoa (a tela pede a confirmação; o servidor confere de novo).
 */
import { janelasDoDia, type ExcecaoDeDisponibilidade } from "./horarios-livres";
import { diaDaSemana, hhmmParaMinutos } from "./grade";
import { momentoLocal } from "./fuso";
import { candidatoOcupado } from "./ocupados";
import type { IntervaloOcupado, JanelaSemanal } from "./tipos";

export type SituacaoDoHorario =
  | "livre"
  | "fora_do_expediente"
  | "ocupado"
  | "bloqueado"
  | "passado"
  | "atravessa_o_dia";

export interface ParametrosDoHorarioPersonalizado {
  agora: Date;
  timezone: string;
  windows: JanelaSemanal[];
  excecoes: ExcecaoDeDisponibilidade[];
  ocupados: IntervaloOcupado[];
  inicio: Date;
  duracaoMinutos: number;
  bufferBeforeMinutes: number;
  bufferAfterMinutes: number;
}

/** Ordem de gravidade — quando nenhuma sala serve, a pessoa vê o motivo MAIS provável de ser resolvível. */
export const GRAVIDADE_DA_SITUACAO: Record<SituacaoDoHorario, number> = {
  livre: 0,
  fora_do_expediente: 1,
  ocupado: 2,
  bloqueado: 3,
  atravessa_o_dia: 4,
  passado: 5,
};

function sobrepoeIntervalo(exc: ExcecaoDeDisponibilidade, inicioMin: number, fimMin: number): boolean {
  if (!exc.start_time || !exc.end_time) return true; // o dia inteiro
  return hhmmParaMinutos(exc.start_time) < fimMin && inicioMin < hhmmParaMinutos(exc.end_time);
}

export function avaliarHorarioPersonalizado(p: ParametrosDoHorarioPersonalizado): SituacaoDoHorario {
  // Comparação por MINUTO: agora = 14:00:40 ainda aceita marcar 14:00 (é o minuto corrente).
  const agoraNoMinuto = Math.floor(p.agora.getTime() / 60_000) * 60_000;
  if (p.inicio.getTime() < agoraNoMinuto) return "passado";

  const local = momentoLocal(p.inicio, p.timezone);
  const inicioMin = hhmmParaMinutos(local.hhmm);
  const fimMin = inicioMin + p.duracaoMinutos;
  if (fimMin > 24 * 60) return "atravessa_o_dia";

  const doDia = p.excecoes.filter((e) => e.date === local.data);
  if (doDia.some((e) => e.kind === "unavailable" && sobrepoeIntervalo(e, inicioMin, fimMin))) return "bloqueado";

  const fim = new Date(p.inicio.getTime() + p.duracaoMinutos * 60_000);
  const inflado: IntervaloOcupado = {
    starts_at: new Date(p.inicio.getTime() - p.bufferBeforeMinutes * 60_000).toISOString(),
    ends_at: new Date(fim.getTime() + p.bufferAfterMinutes * 60_000).toISOString(),
  };
  if (candidatoOcupado(inflado, p.ocupados)) return "ocupado";

  const janelas = janelasDoDia(diaDaSemana(local.data), p.windows, doDia);
  const dentro = janelas.some((j) => j.inicio <= inicioMin && fimMin <= j.fim);
  return dentro ? "livre" : "fora_do_expediente";
}
