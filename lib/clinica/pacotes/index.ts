/**
 * Pacote do cliente — vocabulário, situação calculada e validação. Puro (sem
 * banco): tela e servidor usam o mesmo código.
 *
 * O banco grava só o estado que é DECISÃO (ativo, congelado, cancelado). Vencido
 * e concluído são CALCULADOS aqui e no banco a partir de `expira_em` e do saldo
 * (soma do livro-razão) — nada de rotina noturna que possa falhar e deixar o
 * estado mentindo (migration 0232).
 */
import { z } from "zod";

// ---------------------------------------------------------------------------
// Vocabulário (pareado com os CHECKs da 0232)
// ---------------------------------------------------------------------------

export const STATUS_PACOTE = ["ativo", "congelado", "cancelado"] as const;
export type StatusPacote = (typeof STATUS_PACOTE)[number];

export const TIPOS_MOVIMENTO_PACOTE = ["compra", "consumo", "estorno", "ajuste", "bonus", "expiracao", "cancelamento"] as const;
export type TipoMovimentoPacote = (typeof TIPOS_MOVIMENTO_PACOTE)[number];

export const TIPOS_EVENTO_PACOTE = ["ativado", "congelado", "descongelado", "prorrogado", "ajustado", "cancelado"] as const;
export type TipoEventoPacote = (typeof TIPOS_EVENTO_PACOTE)[number];

export const ROTULO_MOVIMENTO: Record<TipoMovimentoPacote, string> = {
  compra: "Compra",
  consumo: "Sessão",
  estorno: "Estorno",
  ajuste: "Ajuste",
  bonus: "Bônus",
  expiracao: "Expiração",
  cancelamento: "Cancelamento",
};

export const ROTULO_EVENTO_PACOTE: Record<TipoEventoPacote, string> = {
  ativado: "Ativado (contrato assinado)",
  congelado: "Congelado",
  descongelado: "Descongelado",
  prorrogado: "Validade prorrogada",
  ajustado: "Saldo ajustado",
  cancelado: "Cancelado",
};

// ---------------------------------------------------------------------------
// Situação (calculada)
// ---------------------------------------------------------------------------

export type SituacaoPacote = "ativo" | "vencendo" | "vencido" | "congelado" | "concluido" | "cancelado";

export const ROTULO_SITUACAO: Record<SituacaoPacote, string> = {
  ativo: "Ativo",
  vencendo: "Vence em breve",
  vencido: "Vencido",
  congelado: "Congelado",
  concluido: "Concluído",
  cancelado: "Cancelado",
};

/** Janela de "vence em breve" (spec §6.4: avisos 30 e 7 dias antes). */
export const DIAS_VENCENDO = 30;

export function situacaoDoPacote(
  p: { status: StatusPacote; expira_em: string; saldo_total: number },
  agora: Date = new Date(),
): SituacaoPacote {
  if (p.status === "cancelado") return "cancelado";
  if (p.status === "congelado") return "congelado";
  if (p.saldo_total <= 0) return "concluido";
  const expira = new Date(p.expira_em).getTime();
  if (expira <= agora.getTime()) return "vencido";
  if (expira - agora.getTime() <= DIAS_VENCENDO * 86_400_000) return "vencendo";
  return "ativo";
}

/** Dias inteiros até vencer (negativo = vencido há N dias). */
export function diasParaVencer(expiraEm: string, agora: Date = new Date()): number {
  return Math.ceil((new Date(expiraEm).getTime() - agora.getTime()) / 86_400_000);
}

// ---------------------------------------------------------------------------
// Entrada da API
// ---------------------------------------------------------------------------

const motivo = z.string().trim().min(5, "Escreva o motivo (mínimo 5 caracteres).").max(500);

export const motivoPacoteSchema = z.object({ motivo }).strict();
export const prorrogarSchema = z.object({ dias: z.number().int().min(1).max(3650), motivo }).strict();
export const ajustarSaldoSchema = z
  .object({ quantidade: z.number().int().min(-1000).max(1000).refine((n) => n !== 0, "Informe uma quantidade."), motivo })
  .strict();

// ---------------------------------------------------------------------------
// Leitura
// ---------------------------------------------------------------------------

export interface SaldoDoPacote {
  saldo_id: string;
  event_type_id: string | null;
  servico_nome: string;
  quantidade_contratada: number;
  valor_unitario_cents: number;
  saldo: number;
  usadas: number;
  posicao: number;
}

export interface PacoteDoCliente {
  id: string;
  contact_id: string;
  contato_nome: string;
  venda_id: string;
  contrato_id: string | null;
  nome: string;
  status: StatusPacote;
  situacao: SituacaoPacote;
  ativado_em: string;
  expira_em: string;
  congelavel: boolean;
  max_congelamento_dias: number | null;
  congelado_desde: string | null;
  dias_congelados: number;
  saldos: SaldoDoPacote[];
  saldo_total: number;
  contratado_total: number;
}

export interface MovimentoDoPacote {
  id: string;
  saldo_id: string;
  tipo: TipoMovimentoPacote;
  quantidade: number;
  motivo: string | null;
  created_at: string;
}

export interface EventoDoPacote {
  id: string;
  tipo: TipoEventoPacote;
  motivo: string | null;
  payload: Record<string, unknown>;
  ocorrido_em: string;
}

export interface PacoteDetalhe extends PacoteDoCliente {
  movimentos: MovimentoDoPacote[];
  eventos: EventoDoPacote[];
}
