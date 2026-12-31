/**
 * GET /api/v1/financeiro/agente — painel do Agente Financeiro no WhatsApp:
 * número escolhido, o meu vínculo e (admin) quem está vinculado. Nunca traz
 * mensagens: a conversa é privada de cada gestor (migration 0284).
 */
import { randomUUID } from "node:crypto";

import { ok } from "@/lib/api/wrappers";
import { painelDoAgente } from "@/lib/financeiro/server";
import { createClient } from "@/lib/supabase/server";

import { exigirFinanceiro, falhaDoBanco } from "../_gate";

export const dynamic = "force-dynamic";

export async function GET(): Promise<Response> {
  const requestId = randomUUID();
  const gate = await exigirFinanceiro({ requestId, recurso: "fin_agente" });
  if (!gate.ok) return gate.response;

  const supabase = await createClient();
  const r = await painelDoAgente(supabase, gate.org.orgId);
  if (!r.ok) return falhaDoBanco(r.error, requestId);
  return ok(r.data, { requestId });
}
