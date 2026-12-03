/**
 * GET /api/v1/clinica/contratos/[id]/pdf-assinado — contrato assinado (original
 * + relatório de assinatura). Atendente+; hash conferido; download auditado.
 */
import { randomUUID } from "node:crypto";
import { z } from "zod";

import { fail } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { pdfAssinadoDaClinica } from "@/lib/clinica/assinatura/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";

import { exigirClinica, falhaDoBanco } from "../../../_gate";

export const dynamic = "force-dynamic";

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const requestId = randomUUID();
  const { id } = await params;
  const gate = await exigirClinica({ acao: "contrato.gerar", modulo: "clinica_pacotes", requestId, recurso: "clinica_contrato" });
  if (!gate.ok) return gate.response;
  if (!z.uuid().safeParse(id).success) return fail("not_found", "Contrato não encontrado.", 404, { requestId });

  const r = await pdfAssinadoDaClinica(await createClient(), createAdminClient(), gate.org.orgId, id);
  if (!r.ok) return falhaDoBanco(r.error, requestId);
  if (!r.data) return fail("not_found", "Contrato ainda não assinado.", 404, { requestId });

  const contratoId = id;
  await audit({
    action: "clinica_contrato.downloaded",
    organizationId: gate.org.orgId,
    actorUserId: gate.user.id,
    resourceType: "clinica_contrato",
    resourceId: contratoId,
    requestId,
    metadata: { versao: "assinado" },
  });
  return new Response(new Uint8Array(r.data), {
    status: 200,
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `attachment; filename="contrato-${contratoId.slice(0, 8)}-assinado.pdf"`,
      "Cache-Control": "no-store",
      "X-Request-Id": requestId,
    },
  });
}
