/**
 * POST /api/v1/clinica/estoque/compras/[id]/receber — registra o que chegou
 * (total ou parcial), com custo da nota e lote/validade quando o produto
 * controla lote. Vira entrada `compra` no livro-razão e no custo médio.
 * Atendente+: `estoque.receber`. Idempotente pelo `idempotency_key`. Auditado.
 */
import { randomUUID } from "node:crypto";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { recebimentoSchema } from "@/lib/clinica/estoque";
import { MENSAGENS_ESTOQUE, receberPedido } from "@/lib/clinica/estoque/server";
import { createClient } from "@/lib/supabase/server";

import { exigirClinica, falhaDoBanco, lerCorpo } from "../../../../_gate";

export const dynamic = "force-dynamic";

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const requestId = randomUUID();
  const { id } = await params;
  const gate = await exigirClinica({ acao: "estoque.receber", modulo: "clinica_estoque", requestId, recurso: "estoque_pedido_compra" });
  if (!gate.ok) return gate.response;
  if (!z.uuid().safeParse(id).success) return fail("not_found", "Pedido não encontrado.", 404, { requestId });
  const corpo = await lerCorpo(recebimentoSchema, req, requestId);
  if (!corpo.ok) return corpo.response;

  const r = await receberPedido(await createClient(), gate.org.orgId, id, corpo.data);
  if (!r.ok) return falhaDoBanco(r.error, requestId, MENSAGENS_ESTOQUE);
  if (!r.data.ja_existia) {
    await audit({
      action: "estoque.purchase_order_received",
      organizationId: gate.org.orgId,
      actorUserId: gate.user.id,
      resourceType: "estoque_pedido_compra",
      resourceId: id,
      requestId,
      metadata: { ...corpo.data, resultado: r.data },
    });
  }
  return ok(r.data, { requestId, status: r.data.ja_existia ? 200 : 201 });
}
