/**
 * GET  /api/v1/clinica/estoque/compras — pedidos de compra (100 mais recentes) com
 *      itens e o recebido de cada um (soma do livro-razão). `estoque.ver`.
 * POST /api/v1/clinica/estoque/compras — cria o pedido como rascunho. Gerente+:
 *      `estoque.compra`. Idempotente pelo `idempotency_key` do corpo. Auditado.
 */
import { randomUUID } from "node:crypto";

import { ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { pedidoCompraSchema } from "@/lib/clinica/estoque";
import { MENSAGENS_ESTOQUE, listarPedidos, salvarPedido } from "@/lib/clinica/estoque/server";
import { createClient } from "@/lib/supabase/server";

import { exigirClinica, falhaDoBanco, lerCorpo } from "../../_gate";

export const dynamic = "force-dynamic";

export async function GET(): Promise<Response> {
  const requestId = randomUUID();
  const gate = await exigirClinica({ acao: "estoque.ver", modulo: "clinica_estoque", requestId, recurso: "estoque_pedidos_compra" });
  if (!gate.ok) return gate.response;
  const r = await listarPedidos(await createClient(), gate.org.orgId);
  if (!r.ok) return falhaDoBanco(r.error, requestId);
  return ok(r.data, { requestId });
}

export async function POST(req: Request): Promise<Response> {
  const requestId = randomUUID();
  const gate = await exigirClinica({ acao: "estoque.compra", modulo: "clinica_estoque", requestId, recurso: "estoque_pedidos_compra" });
  if (!gate.ok) return gate.response;
  const corpo = await lerCorpo(pedidoCompraSchema, req, requestId);
  if (!corpo.ok) return corpo.response;

  const r = await salvarPedido(await createClient(), gate.org.orgId, null, corpo.data);
  if (!r.ok) return falhaDoBanco(r.error, requestId, MENSAGENS_ESTOQUE);
  if (!r.data.ja_existia) {
    await audit({
      action: "estoque.purchase_order_saved",
      organizationId: gate.org.orgId,
      actorUserId: gate.user.id,
      resourceType: "estoque_pedido_compra",
      resourceId: r.data.id,
      requestId,
      metadata: { ...corpo.data },
    });
  }
  return ok(r.data, { requestId, status: r.data.ja_existia ? 200 : 201 });
}
