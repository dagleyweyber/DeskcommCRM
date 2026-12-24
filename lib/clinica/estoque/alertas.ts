/**
 * Alertas de estoque — a passada do cron (Fase 4d, migration 0245).
 *
 * Toda a regra mora no banco (`fn_estoque_reconciliar_alertas`): compara o que
 * vale agora (produto abaixo do mínimo, lote vencendo em até 30 dias ou vencido)
 * com os alertas abertos, abre o que passou a valer e fecha o que deixou de
 * valer — com o item da Central na MESMA transação. Aqui só se chama a função
 * por clínica e se devolve a contagem; rodar duas vezes não abre nada a mais.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

export interface ResultadoDosAlertas {
  abertos: number;
  resolvidos: number;
  /** A função não rodou nesta clínica (`modulo_inativo`, `em_andamento`). */
  pulado?: string;
}

export async function passadaDeAlertas(
  admin: SupabaseClient,
  orgId: string,
  agora: Date = new Date(),
): Promise<ResultadoDosAlertas> {
  const { data, error } = await admin.rpc("fn_estoque_reconciliar_alertas" as never, {
    p_org: orgId,
    p_agora: agora.toISOString(),
  } as never);
  if (error) throw new Error(`reconciliar_alertas: ${error.message}`);
  const r = (data ?? {}) as { abertos?: number; resolvidos?: number; pulado?: string };
  return {
    abertos: Number(r.abertos ?? 0),
    resolvidos: Number(r.resolvidos ?? 0),
    ...(r.pulado ? { pulado: r.pulado } : {}),
  };
}
