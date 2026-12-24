/**
 * POST /api/v1/clinica/caixa/[id]/fechar — fecha com a contagem da gaveta. O
 * banco calcula o esperado, exige motivo se houver diferença e congela o resumo.
 */
import { randomUUID } from "node:crypto";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { fecharCaixaSchema } from "@/lib/clinica/caixa";
import { MENSAGENS_CAIXA, fecharCaixa } from "@/lib/clinica/caixa/server";
import { createClient } from "@/lib/supabase/server";

import { exigirClinica, falhaDoBanco, lerCorpo } from "../../../_gate";

export const dynamic = "force-dynamic";

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const requestId = randomUUID();
  const { id } = await params;
  const gate = await exigirClinica({ acao: "caixa.operar", modulo: "clinica_pacotes", requestId, recurso: "clinica_caixas" });
  if (!gate.ok) return gate.response;
  if (!z.uuid().safeParse(id).success) return fail("not_found", "Caixa não encontrado.", 404, { requestId });

  const corpo = await lerCorpo(fecharCaixaSchema, req, requestId);
  if (!corpo.ok) return corpo.response;

  const r = await fecharCaixa(await createClient(), gate.org.orgId, id, corpo.data);
  if (!r.ok) return falhaDoBanco(r.error, requestId, MENSAGENS_CAIXA);

  await audit({
    action: "clinica_caixa.closed",
    organizationId: gate.org.orgId,
    actorUserId: gate.user.id,
    resourceType: "clinica_caixas",
    resourceId: id,
    requestId,
    metadata: {
      data: r.data.data,
      esperado_cents: r.data.esperado_cents,
      contado_cents: r.data.contado_cents,
      diferenca_cents: r.data.diferenca_cents,
      justificativa: corpo.data.justificativa ?? null,
    },
  });
  return ok(r.data, { requestId });
}
