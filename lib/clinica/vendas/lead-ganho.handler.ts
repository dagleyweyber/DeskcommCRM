/**
 * `clinica_venda.confirmada` → o negócio (lead) do contato vira GANHO, com o
 * valor da venda.
 *
 * É a única escrita do módulo em tabela do CRM, e por isso mora num handler do
 * `event_log` (regra do módulo — ADR-0002): a venda não toca `crm_leads`; ela
 * emite o evento (trigger da migration 0229) e este consumidor fecha o negócio
 * pela MESMA regra do CRM (`encerraDemanda`), que já grava a timeline, o audit e
 * emite `lead.won` — e daí o resto do CRM reage sozinho (Meta CAPI Purchase,
 * "cliente existente"). Reimplementar o fechamento aqui faria a venda da
 * clínica e o botão "Ganhar" divergirem sobre o que "ganho" significa.
 *
 * Trava 4 do ADR-0003: org que suspendeu o módulo depois da venda não é tocada.
 * Erros permanentes (lead sumiu, funil sem etapa de ganho) viram `skipped` com
 * o motivo — repetir não muda o resultado. Erro de banco vira `error` (retenta).
 */
import { ApiError } from "@/lib/api/types";
import type { EventHandler, EventRow, HandlerResult } from "@/lib/event-log/dispatcher";
import { encerraDemanda } from "@/lib/leads/encerramento";
import { createAdminClient } from "@/lib/supabase/admin";

export const CLINICA_VENDA_LEAD_GANHO_KEY = "clinica-venda-lead-ganho";

type Deps = { admin: ReturnType<typeof createAdminClient> };

/**
 * O módulo está ativo na org? `null` = não deu para saber (erro de banco).
 * Não usa `modulosAtivosDaOrg` de propósito: ele falha FECHADO (lista vazia),
 * o que aqui viraria `skipped` — e um soluço do banco descartaria o evento
 * para sempre. Aqui a dúvida vira `error`, e o dreno tenta de novo.
 */
async function moduloAtivo(admin: Deps["admin"], orgId: string): Promise<boolean | null> {
  const { data, error } = await admin
    .from("organization_modules")
    .select("status")
    .eq("organization_id", orgId)
    .eq("module", "clinica_pacotes")
    .maybeSingle();
  if (error) return null;
  return (data as { status?: string } | null)?.status === "active";
}

export async function tratarVendaConfirmada(row: EventRow, deps: Deps): Promise<HandlerResult> {
  const r = (status: HandlerResult["status"], detail?: string): HandlerResult => ({
    consumer_key: CLINICA_VENDA_LEAD_GANHO_KEY,
    status,
    detail,
  });

  const ativo = await moduloAtivo(deps.admin, row.organization_id);
  if (ativo === null) return r("error", "falha_ao_ler_modulo");
  if (!ativo) return r("skipped", "modulo_inativo");

  const p = row.payload as { lead_id?: string | null; total_cents?: number; vendedor_user_id?: string | null };
  if (!p.lead_id) return r("skipped", "venda_sem_lead");
  if (!p.total_cents || p.total_cents <= 0) return r("skipped", "venda_sem_valor");
  if (!p.vendedor_user_id) return r("skipped", "venda_sem_vendedor");

  try {
    const { jaEstava } = await encerraDemanda(
      deps.admin,
      {
        organization_id: row.organization_id,
        actor: { type: "user", id: p.vendedor_user_id },
        requestId: row.id,
      },
      { leadId: p.lead_id, desfecho: "won", valueCents: p.total_cents },
    );
    return r("ok", jaEstava ? "lead_ja_ganho" : undefined);
  } catch (err) {
    if (err instanceof ApiError && err.status < 500) return r("skipped", err.code);
    return r("error", err instanceof Error ? err.message : String(err));
  }
}

export const clinicaVendaLeadGanhoHandler: EventHandler = {
  key: CLINICA_VENDA_LEAD_GANHO_KEY,
  events: ["clinica_venda.confirmada"],
  async handle(row) {
    return tratarVendaConfirmada(row, { admin: createAdminClient() });
  },
};
