/**
 * PUT /api/v1/financeiro/agente/canal { canal_id: uuid | null }
 * Escolhe (ou tira) o número privado do financeiro. Só admin (o banco confere).
 */
import { randomUUID } from "node:crypto";

import { ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { definirCanalSchema } from "@/lib/financeiro/agente/tipos";
import { definirCanalDoAgente } from "@/lib/financeiro/server";
import { createClient } from "@/lib/supabase/server";

import { exigirFinanceiro, falhaDoBanco, lerCorpo } from "../../_gate";

export const dynamic = "force-dynamic";

export async function PUT(req: Request): Promise<Response> {
  const requestId = randomUUID();
  const gate = await exigirFinanceiro({ requestId, recurso: "fin_agente" });
  if (!gate.ok) return gate.response;

  const corpo = await lerCorpo(definirCanalSchema, req, requestId);
  if (!corpo.ok) return corpo.response;

  const supabase = await createClient();
  const r = await definirCanalDoAgente(supabase, gate.org.orgId, corpo.data.canal_id);
  if (!r.ok) return falhaDoBanco(r.error, requestId);

  await audit({
    action: corpo.data.canal_id ? "financeiro.agente.canal_definido" : "financeiro.agente.canal_removido",
    actorUserId: gate.user.id,
    organizationId: gate.org.orgId,
    resourceType: "channel_session",
    resourceId: corpo.data.canal_id,
    requestId,
  });
  return ok({ ok: true }, { requestId });
}
