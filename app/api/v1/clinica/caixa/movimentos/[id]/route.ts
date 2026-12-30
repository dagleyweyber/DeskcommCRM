/**
 * DELETE /api/v1/clinica/caixa/movimentos/[id] — desfaz um lançamento do caixa
 * ainda aberto (exclusão lógica; fica no banco e no audit).
 */
import { randomUUID } from "node:crypto";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { MENSAGENS_CAIXA, excluirMovimento } from "@/lib/clinica/caixa/server";
import { createClient } from "@/lib/supabase/server";

import { exigirClinica, falhaDoBanco } from "../../../_gate";

export const dynamic = "force-dynamic";

export async function DELETE(_req: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const requestId = randomUUID();
  const { id } = await params;
  const gate = await exigirClinica({ acao: "caixa.operar", modulo: "clinica_pacotes", requestId, recurso: "clinica_caixas" });
  if (!gate.ok) return gate.response;
  if (!z.uuid().safeParse(id).success) return fail("not_found", "Lançamento não encontrado.", 404, { requestId });

  const r = await excluirMovimento(await createClient(), gate.org.orgId, id);
  if (!r.ok) return falhaDoBanco(r.error, requestId, MENSAGENS_CAIXA);

  await audit({
    action: "clinica_caixa.movement_removed",
    organizationId: gate.org.orgId,
    actorUserId: gate.user.id,
    resourceType: "clinica_caixa_movimentos",
    resourceId: id,
    requestId,
  });
  return ok({ id }, { requestId });
}
