/**
 * POST /api/v1/financeiro/cartoes/compras/[id]/cancelar — cancela as parcelas
 * ainda não pagas de uma compra (id = qualquer parcela dela). manager+.
 */
import { randomUUID } from "node:crypto";

import { fail, ok } from "@/lib/api/wrappers";
import { motivoSchema } from "@/lib/financeiro/cartoes";
import { cancelarCompraCartao } from "@/lib/financeiro/server";
import { createClient } from "@/lib/supabase/server";

import { exigirFinanceiro, falhaDoBanco, lerCorpo } from "../../../../_gate";

export const dynamic = "force-dynamic";

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const requestId = randomUUID();
  const gate = await exigirFinanceiro({ requestId, recurso: "fin_cartoes" });
  if (!gate.ok) return gate.response;

  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) return fail("validation_failed", "Compra inválida.", 422, { requestId });

  const corpo = await lerCorpo(motivoSchema, req, requestId);
  if (!corpo.ok) return corpo.response;

  const supabase = await createClient();
  const r = await cancelarCompraCartao(supabase, gate.org.orgId, id, corpo.data.motivo);
  if (!r.ok) return falhaDoBanco(r.error, requestId);
  return ok(r.data, { requestId });
}
