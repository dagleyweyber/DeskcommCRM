/**
 * POST /api/v1/financeiro/agente/codigo — gera o código de vínculo do PRÓPRIO
 * usuário (gestor). O código volta uma vez só, aqui; o banco guarda o hash. A
 * auditoria registra que foi gerado, nunca o código.
 */
import { randomUUID } from "node:crypto";

import { ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { gerarCodigoDoAgente } from "@/lib/financeiro/server";
import { createClient } from "@/lib/supabase/server";

import { exigirFinanceiro, falhaDoBanco } from "../../_gate";

export const dynamic = "force-dynamic";

export async function POST(): Promise<Response> {
  const requestId = randomUUID();
  const gate = await exigirFinanceiro({ requestId, recurso: "fin_agente" });
  if (!gate.ok) return gate.response;

  const supabase = await createClient();
  const r = await gerarCodigoDoAgente(supabase, gate.org.orgId);
  if (!r.ok) return falhaDoBanco(r.error, requestId);

  await audit({
    action: "financeiro.agente.codigo_gerado",
    actorUserId: gate.user.id,
    organizationId: gate.org.orgId,
    resourceType: "fin_agente_vinculo",
    requestId,
  });
  return ok(r.data, { requestId, headers: { "Cache-Control": "no-store" } });
}
