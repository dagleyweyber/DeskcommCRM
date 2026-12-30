/**
 * POST /api/v1/clinica/caixa/[id]/reabrir — gerente+ reabre o ÚLTIMO caixa
 * fechado, com motivo (ação sensível, auditada).
 */
import { randomUUID } from "node:crypto";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { reabrirCaixaSchema } from "@/lib/clinica/caixa";
import { MENSAGENS_CAIXA, reabrirCaixa } from "@/lib/clinica/caixa/server";
import { createClient } from "@/lib/supabase/server";

import { exigirClinica, falhaDoBanco, lerCorpo } from "../../../_gate";

export const dynamic = "force-dynamic";

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const requestId = randomUUID();
  const { id } = await params;
  const gate = await exigirClinica({ acao: "caixa.reabrir", modulo: "clinica_pacotes", requestId, recurso: "clinica_caixas" });
  if (!gate.ok) return gate.response;
  if (!z.uuid().safeParse(id).success) return fail("not_found", "Caixa não encontrado.", 404, { requestId });

  const corpo = await lerCorpo(reabrirCaixaSchema, req, requestId);
  if (!corpo.ok) return corpo.response;

  const r = await reabrirCaixa(await createClient(), gate.org.orgId, id, corpo.data.motivo);
  if (!r.ok) return falhaDoBanco(r.error, requestId, MENSAGENS_CAIXA);

  await audit({
    action: "clinica_caixa.reopened",
    organizationId: gate.org.orgId,
    actorUserId: gate.user.id,
    resourceType: "clinica_caixas",
    resourceId: id,
    requestId,
    metadata: { motivo: corpo.data.motivo },
  });
  return ok({ id }, { requestId });
}
