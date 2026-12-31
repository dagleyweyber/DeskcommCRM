/**
 * DELETE /api/v1/financeiro/agente/vinculos/[id] — desvincula um WhatsApp.
 * O próprio usuário, ou um admin da empresa (o banco confere).
 */
import { randomUUID } from "node:crypto";

import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { desvincularDoAgente } from "@/lib/financeiro/server";
import { createClient } from "@/lib/supabase/server";

import { exigirFinanceiro, falhaDoBanco } from "../../../_gate";

export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function DELETE(_req: Request, ctx: { params: Promise<{ id: string }> }): Promise<Response> {
  const requestId = randomUUID();
  const { id } = await ctx.params;
  if (!UUID.test(id)) return fail("validation_failed", "Vínculo inválido.", 422, { requestId });

  const gate = await exigirFinanceiro({ requestId, recurso: "fin_agente" });
  if (!gate.ok) return gate.response;

  const supabase = await createClient();
  const r = await desvincularDoAgente(supabase, gate.org.orgId, id);
  if (!r.ok) return falhaDoBanco(r.error, requestId);

  await audit({
    action: "financeiro.agente.desvinculado",
    actorUserId: gate.user.id,
    organizationId: gate.org.orgId,
    resourceType: "fin_agente_vinculo",
    resourceId: id,
    requestId,
  });
  return ok({ ok: true }, { requestId });
}
