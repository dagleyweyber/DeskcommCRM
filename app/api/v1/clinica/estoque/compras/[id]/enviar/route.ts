/** POST /api/v1/clinica/estoque/compras/[id]/enviar — rascunho → enviado (registra a data do envio). Gerente+: `estoque.compra`. Auditado. */
import { randomUUID } from "node:crypto";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { MENSAGENS_ESTOQUE, enviarPedido } from "@/lib/clinica/estoque/server";
import { createClient } from "@/lib/supabase/server";

import { exigirClinica, falhaDoBanco } from "../../../../_gate";

export const dynamic = "force-dynamic";

export async function POST(_req: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const requestId = randomUUID();
  const { id } = await params;
  const gate = await exigirClinica({ acao: "estoque.compra", modulo: "clinica_estoque", requestId, recurso: "estoque_pedido_compra" });
  if (!gate.ok) return gate.response;
  if (!z.uuid().safeParse(id).success) return fail("not_found", "Pedido não encontrado.", 404, { requestId });

  const r = await enviarPedido(await createClient(), gate.org.orgId, id);
  if (!r.ok) return falhaDoBanco(r.error, requestId, MENSAGENS_ESTOQUE);
  await audit({
    action: "estoque.purchase_order_sent",
    organizationId: gate.org.orgId,
    actorUserId: gate.user.id,
    resourceType: "estoque_pedido_compra",
    resourceId: id,
    requestId,
  });
  return ok(r.data, { requestId });
}
