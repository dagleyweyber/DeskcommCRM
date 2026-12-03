/**
 * GET /api/v1/clinica/contratos/[id]/assinatura — números disponíveis para o
 * envio (com o motivo quando um não serve) e os pedidos de assinatura do contrato.
 */
import { randomUUID } from "node:crypto";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { canaisParaEnvio, listarPedidosDoContrato } from "@/lib/clinica/assinatura/server";
import { createClient } from "@/lib/supabase/server";

import { exigirClinica, falhaDoBanco } from "../../../_gate";

export const dynamic = "force-dynamic";

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const requestId = randomUUID();
  const { id } = await params;
  const gate = await exigirClinica({ acao: "contrato.gerar", modulo: "clinica_pacotes", requestId, recurso: "clinica_contrato" });
  if (!gate.ok) return gate.response;
  if (!z.uuid().safeParse(id).success) return fail("not_found", "Contrato não encontrado.", 404, { requestId });

  const sb = await createClient();
  const [canais, pedidos] = await Promise.all([canaisParaEnvio(sb, gate.org.orgId), listarPedidosDoContrato(sb, gate.org.orgId, id)]);
  if (!canais.ok) return falhaDoBanco(canais.error, requestId);
  if (!pedidos.ok) return falhaDoBanco(pedidos.error, requestId);
  return ok({ canais: canais.data, pedidos: pedidos.data }, { requestId });
}
