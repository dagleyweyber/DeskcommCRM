/**
 * POST /api/v1/clinica/estoque/movimentos/[id]/estornar — movimento oposto que
 * anula uma entrada, ajuste ou perda (uma vez só). Estornar entrada cuja
 * mercadoria já saiu é recusado. Gerente+: `estoque.ajustar`; motivo
 * obrigatório; auditado.
 */
import { randomUUID } from "node:crypto";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { estornoEstoqueSchema } from "@/lib/clinica/estoque";
import { MENSAGENS_ESTOQUE, estornarMovimento } from "@/lib/clinica/estoque/server";
import { createClient } from "@/lib/supabase/server";

import { exigirClinica, falhaDoBanco, lerCorpo } from "../../../../_gate";

export const dynamic = "force-dynamic";

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const requestId = randomUUID();
  const { id } = await params;
  const gate = await exigirClinica({ acao: "estoque.ajustar", modulo: "clinica_estoque", requestId, recurso: "estoque_movimento" });
  if (!gate.ok) return gate.response;
  if (!z.uuid().safeParse(id).success) return fail("not_found", "Movimento não encontrado.", 404, { requestId });

  const corpo = await lerCorpo(estornoEstoqueSchema, req, requestId);
  if (!corpo.ok) return corpo.response;

  const r = await estornarMovimento(await createClient(), gate.org.orgId, id, corpo.data.motivo);
  if (!r.ok) return falhaDoBanco(r.error, requestId, MENSAGENS_ESTOQUE);

  await audit({
    action: "estoque.reversed",
    organizationId: gate.org.orgId,
    actorUserId: gate.user.id,
    resourceType: "estoque_movimento",
    resourceId: id,
    requestId,
    metadata: { motivo: corpo.data.motivo, estorno_id: r.data.movimento_id, resultado: r.data },
  });
  return ok(r.data, { requestId, status: 201 });
}
