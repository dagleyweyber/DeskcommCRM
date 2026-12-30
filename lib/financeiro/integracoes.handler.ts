/**
 * Financeiro ← venda e caixa (migration 0279).
 *
 * A venda e o caixa não chamam o financeiro (ADR-0002/0005): publicam fatos no
 * `event_log` e estes consumidores lançam pelas funções do banco, que relêem o
 * documento filtrando pela organização da linha do evento e são idempotentes
 * pela chave derivada do documento. O dreno pode entregar de novo sem duplicar.
 *
 *   clinica_venda.confirmada        → fn_fin_lancar_venda      (parcelas a receber)
 *   clinica_venda.cancelada         → fn_fin_cancelar_venda    (cancela/estorna)
 *   clinica_caixa.sangria           → fn_fin_lancar_sangria    (retirada ou depósito)
 *   clinica_caixa.sangria_excluida  → fn_fin_desfazer_sangria
 *
 * Organização SEMPRE da linha do event_log (gravada pelo trigger a partir da
 * própria venda/movimento), nunca do payload.
 *
 * Função ainda não criada no banco (imagem no ar antes da 0279) → `retry` sem
 * contar tentativa, para a venda não ser descartada. Motivo permanente
 * (módulo inativo, venda cancelada, sem conta) → `skipped`. Erro de banco →
 * `error`, e o dreno tenta de novo.
 */
import type { EventHandler, EventRow, HandlerResult } from "@/lib/event-log/dispatcher";
import { createAdminClient } from "@/lib/supabase/admin";

export const FINANCEIRO_VENDA_KEY = "financeiro-venda";
export const FINANCEIRO_SANGRIA_KEY = "financeiro-sangria";

type Admin = Pick<ReturnType<typeof createAdminClient>, "rpc">;

const ESPERA_FUNCAO_MS = 5 * 60_000;

const ROTAS: Record<string, { fn: string; arg: "p_venda_id" | "p_movimento_id"; campo: string }> = {
  "clinica_venda.confirmada": { fn: "fn_fin_lancar_venda", arg: "p_venda_id", campo: "venda_id" },
  "clinica_venda.cancelada": { fn: "fn_fin_cancelar_venda", arg: "p_venda_id", campo: "venda_id" },
  "clinica_caixa.sangria": { fn: "fn_fin_lancar_sangria", arg: "p_movimento_id", campo: "movimento_id" },
  "clinica_caixa.sangria_excluida": { fn: "fn_fin_desfazer_sangria", arg: "p_movimento_id", campo: "movimento_id" },
};

/** PostgREST não achou a função (schema cache) ou o Postgres não a conhece. */
function funcaoAusente(error: { code?: string; message?: string }): boolean {
  return error.code === "PGRST202" || error.code === "42883" || /could not find the function/i.test(error.message ?? "");
}

export async function lancarNoFinanceiro(
  row: EventRow,
  admin: Admin,
  key: string,
  agora: () => number = Date.now,
): Promise<HandlerResult> {
  const r = (status: HandlerResult["status"], detail?: string, retry_at?: string): HandlerResult => ({
    consumer_key: key,
    status,
    detail,
    ...(retry_at ? { retry_at } : {}),
  });

  const rota = ROTAS[row.event_type];
  if (!rota) return r("skipped", "evento_desconhecido");

  const documento = row.entity_id ?? (row.payload as Record<string, unknown>)[rota.campo];
  if (typeof documento !== "string" || !documento) return r("skipped", "sem_documento");

  const { data, error } = await admin.rpc(rota.fn, { p_org: row.organization_id, [rota.arg]: documento });
  if (error) {
    if (funcaoAusente(error)) return r("retry", "funcao_ausente", new Date(agora() + ESPERA_FUNCAO_MS).toISOString());
    return r("error", error.message);
  }

  const res = (data ?? {}) as Record<string, unknown>;
  if (typeof res.pulado === "string") return r("skipped", res.pulado);
  const detalhe = Object.entries(res)
    .map(([k, v]) => `${k}=${String(v)}`)
    .join(" ");
  return r("ok", detalhe || undefined);
}

export const financeiroVendaHandler: EventHandler = {
  key: FINANCEIRO_VENDA_KEY,
  events: ["clinica_venda.confirmada", "clinica_venda.cancelada"],
  async handle(row) {
    return lancarNoFinanceiro(row, createAdminClient(), FINANCEIRO_VENDA_KEY);
  },
};

export const financeiroSangriaHandler: EventHandler = {
  key: FINANCEIRO_SANGRIA_KEY,
  events: ["clinica_caixa.sangria", "clinica_caixa.sangria_excluida"],
  async handle(row) {
    return lancarNoFinanceiro(row, createAdminClient(), FINANCEIRO_SANGRIA_KEY);
  },
};
