/** POST /api/v1/clinica/estoque/compras/[id]/cancelar — cancela (o que já chegou fica no estoque). Gerente+: `estoque.compra`; motivo; auditado. */
import { randomUUID } from "node:crypto";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { cancelarPedidoSchema } from "@/lib/clinica/estoque";
import { MENSAGENS_ESTOQUE, cancelarPedido } from "@/lib/clinica/estoque/server";
import { createClient } from "@/lib/supabase/server";

import { exigirClinica, falhaDoBanco, lerCorpo } from "../../../../_gate";

export const dynamic = "force-dynamic";

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const requestId = randomUUID();
  const { id } = await params;
  const gate = await exigirClinica({ acao: "estoque.compra", modulo: "clinica_estoque", requestId, recurso: "estoque_pedido_compra" });
  if (!gate.ok) return gate.response;
  if (!z.uuid().safeParse(id).success) return fail("not_found", "Pedido não encontrado.", 404, { requestId });
  const corpo = await lerCorpo(cancelarPedidoSchema, req, requestId);
  if (!corpo.ok) return corpo.response;

  const r = await cancelarPedido(await createClient(), gate.org.orgId, id, corpo.data.motivo);
  if (!r.ok) return falhaDoBanco(r.error, requestId, MENSAGENS_ESTOQUE);
  await audit({
    action: "estoque.purchase_order_cancelled",
    organizationId: gate.org.orgId,
    actorUserId: gate.user.id,
    resourceType: "estoque_pedido_compra",
    resourceId: id,
    requestId,
    metadata: { motivo: corpo.data.motivo },
  });
  return ok(r.data, { requestId });
}
