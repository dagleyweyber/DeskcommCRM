/**
 * GET /api/v1/clinica/contratos/[id]/pdf — baixa o PDF do contrato.
 *
 * Atendente+ (`contrato.gerar`): o PDF tem CPF, então quem só lê (viewer) não
 * baixa, e todo download fica no audit. O hash é conferido em TODA leitura
 * (ADR-0006): arquivo trocado no bucket não sai.
 */
import { randomUUID } from "node:crypto";
import { z } from "zod";

import { fail } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { MENSAGENS_CONTRATO, baixarPdfDoContrato } from "@/lib/clinica/contratos/server";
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

  const r = await baixarPdfDoContrato(await createClient(), createAdminClient(), gate.org.orgId, id);
  if (!r.ok) return falhaDoBanco(r.error, requestId, MENSAGENS_CONTRATO);
  if (!r.data) return fail("not_found", "Contrato não encontrado.", 404, { requestId });

  const contratoId = id;
  await audit({
    action: "clinica_contrato.downloaded",
    organizationId: gate.org.orgId,
    actorUserId: gate.user.id,
    resourceType: "clinica_contrato",
    resourceId: contratoId,
    requestId,
    metadata: { venda_id: r.data.venda_id, pdf_sha256: r.data.sha256 },
  });

  return new Response(new Uint8Array(r.data.pdf), {
    status: 200,
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `attachment; filename="contrato-${contratoId.slice(0, 8)}.pdf"`,
      "Cache-Control": "no-store",
      "X-Request-Id": requestId,
    },
  });
}
