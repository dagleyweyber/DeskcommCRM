/**
 * POST /api/v1/clinica/contratos/modelos/[id]/publicar — publica o rascunho.
 * Só o dono (`contrato_modelo.publicar`; o banco confere de novo). Publicada
 * nunca muda: é o texto que vale para os contratos gerados a partir dela.
 */
import { randomUUID } from "node:crypto";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { MENSAGENS_CONTRATO, publicarModeloContrato } from "@/lib/clinica/contratos/server";
import { createClient } from "@/lib/supabase/server";

import { exigirClinica, falhaDoBanco } from "../../../../_gate";

export const dynamic = "force-dynamic";

export async function POST(_req: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const requestId = randomUUID();
  const { id } = await params;
  const gate = await exigirClinica({
    acao: "contrato_modelo.publicar",
    modulo: "clinica_pacotes",
    requestId,
    recurso: "clinica_contrato_modelo",
  });
  if (!gate.ok) return gate.response;
  if (!z.uuid().safeParse(id).success) return fail("not_found", "Modelo não encontrado.", 404, { requestId });

  const r = await publicarModeloContrato(await createClient(), gate.org.orgId, id);
  if (!r.ok) return falhaDoBanco(r.error, requestId, MENSAGENS_CONTRATO);

  const modeloId = id;
  await audit({
    action: "clinica_contrato_modelo.published",
    organizationId: gate.org.orgId,
    actorUserId: gate.user.id,
    resourceType: "clinica_contrato_modelo",
    resourceId: modeloId,
    requestId,
    metadata: { versao: r.data.versao, versao_id: r.data.versao_id },
  });
  return ok(r.data, { requestId });
}
