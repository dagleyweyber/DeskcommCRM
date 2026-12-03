/**
 * POST /api/v1/clinica/contratos/[id]/enviar — manda o link de assinatura pelo
 * número escolhido (`{ canal_id }`). Atendente+: `contrato.gerar`. Reenviar
 * invalida o link anterior. A mensagem fica na conversa do contato (inbox).
 */
import { randomUUID } from "node:crypto";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { enviarContratoSchema } from "@/lib/clinica/assinatura";
import { MENSAGENS_ASSINATURA, enviarParaAssinatura } from "@/lib/clinica/assinatura/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";

import { exigirClinica, falhaDoBanco, lerCorpo } from "../../../_gate";

export const dynamic = "force-dynamic";

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const requestId = randomUUID();
  const { id } = await params;
  const gate = await exigirClinica({ acao: "contrato.gerar", modulo: "clinica_pacotes", requestId, recurso: "clinica_contrato" });
  if (!gate.ok) return gate.response;
  if (!z.uuid().safeParse(id).success) return fail("not_found", "Contrato não encontrado.", 404, { requestId });

  const corpo = await lerCorpo(enviarContratoSchema, req, requestId);
  if (!corpo.ok) return corpo.response;

  const r = await enviarParaAssinatura(
    await createClient(),
    createAdminClient(),
    { orgId: gate.org.orgId, userId: gate.user.id, requestId },
    id,
    corpo.data.canal_id,
  );
  if (!r.ok) return falhaDoBanco(r.error, requestId, MENSAGENS_ASSINATURA);

  const contratoId = id;
  await audit({
    action: "clinica_contrato.sent",
    organizationId: gate.org.orgId,
    actorUserId: gate.user.id,
    resourceType: "clinica_contrato",
    resourceId: contratoId,
    requestId,
    metadata: { assinatura_id: r.data.assinatura_id, canal_id: corpo.data.canal_id, enviado: r.data.enviado, erro: r.data.erro },
  });
  return ok(r.data, { status: 201, requestId });
}
