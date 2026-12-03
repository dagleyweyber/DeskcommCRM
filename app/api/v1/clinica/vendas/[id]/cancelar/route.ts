/**
 * POST /api/v1/clinica/vendas/[id]/cancelar — cancela venda ainda não
 * confirmada (aguardando aprovação ou contrato). Gerente+, motivo obrigatório,
 * auditado. Venda confirmada cancela por distrato (fase futura) — o banco recusa.
 */
import { randomUUID } from "node:crypto";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { motivoSchema } from "@/lib/clinica/vendas";
import { MENSAGENS_VENDA, cancelarVenda } from "@/lib/clinica/vendas/server";
import { createClient } from "@/lib/supabase/server";

import { exigirClinica, falhaDoBanco, lerCorpo } from "../../../_gate";

export const dynamic = "force-dynamic";

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const requestId = randomUUID();
  const { id } = await params;
  const gate = await exigirClinica({
    acao: "venda.cancelar",
    modulo: "clinica_pacotes",
    requestId,
    recurso: "clinica_venda",
  });
  if (!gate.ok) return gate.response;
  if (!z.uuid().safeParse(id).success) return fail("not_found", "Venda não encontrada.", 404, { requestId });

  const corpo = await lerCorpo(motivoSchema, req, requestId);
  if (!corpo.ok) return corpo.response;

  const r = await cancelarVenda(await createClient(), gate.org.orgId, id, corpo.data.motivo);
  if (!r.ok) return falhaDoBanco(r.error, requestId, MENSAGENS_VENDA);

  const vendaId = r.data.id;
  await audit({
    action: "clinica_venda.cancelled",
    organizationId: gate.org.orgId,
    actorUserId: gate.user.id,
    resourceType: "clinica_venda",
    resourceId: vendaId,
    requestId,
    metadata: { motivo: corpo.data.motivo },
  });

  return ok(r.data, { requestId });
}
