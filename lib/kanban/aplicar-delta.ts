/**
 * Encaixa um delta (poucos leads, já enriquecidos) no board que a aba já tem.
 *
 * Camada 2 da queda de 2026-12-03: cada evento do Realtime recarregava os 1000+
 * leads do board com os 5 enriquecimentos. Agora a aba pede só o lead que mudou
 * e o encaixa aqui. Pura, para ser testada sem React Query.
 *
 * Regras:
 *   - lead do delta substitui o de mesmo id, ou entra se é novo no board;
 *   - mas NÃO volta no tempo: se o que já está na tela tem `updated_at` mais
 *     novo (uma recarga completa chegou antes do delta, ou dois deltas
 *     chegaram fora de ordem), fica o que está;
 *   - `ausentes` saem da tela;
 *   - a ordem final é por `position_in_stage`, como o servidor entrega.
 */
import type { BoardData, BoardDelta } from "@/lib/kanban/types";
import type { Lead } from "@/lib/types/leads";

/**
 * Mais leads que isto mudando numa janela = recarga completa. Uma ação em massa
 * (mover 200 cards) não vira 4 deltas; e a rota recusa pedido acima do teto.
 */
export const MAX_LEADS_NO_DELTA = 50;

export function aplicarDelta(board: BoardData, delta: BoardDelta): BoardData {
  if (delta.leads.length === 0 && delta.ausentes.length === 0) return board;

  const porId = new Map<string, Lead>(board.leads.map((l) => [l.id, l]));
  for (const id of delta.ausentes) porId.delete(id);
  for (const novo of delta.leads) {
    const atual = porId.get(novo.id);
    if (atual && (atual.updated_at ?? "") > (novo.updated_at ?? "")) continue;
    porId.set(novo.id, novo);
  }

  const leads = [...porId.values()].sort((a, b) => a.position_in_stage - b.position_in_stage);
  return { ...board, leads };
}

/** Os leads do board ligados a um contato — para eventos da Agenda, que chegam pelo contato. */
export function leadsDoContato(board: BoardData | undefined, contactId: string): string[] {
  if (!board) return [];
  return board.leads.filter((l) => l.contact_id === contactId).map((l) => l.id);
}
