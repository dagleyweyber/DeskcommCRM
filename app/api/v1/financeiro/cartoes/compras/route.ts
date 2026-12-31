/**
 * POST /api/v1/financeiro/cartoes/compras — lança uma compra no cartão (agent+).
 * Parcelada: uma parcela em cada fatura. Reenvio com a mesma chave não duplica.
 */
import { randomUUID } from "node:crypto";

import { ok } from "@/lib/api/wrappers";
import { lancarCompraSchema } from "@/lib/financeiro/cartoes";
import { lancarCompraCartao } from "@/lib/financeiro/server";
import { createClient } from "@/lib/supabase/server";

import { exigirFinanceiro, falhaDoBanco, lerCorpo } from "../../_gate";

export const dynamic = "force-dynamic";

export async function POST(req: Request): Promise<Response> {
  const requestId = randomUUID();
  const gate = await exigirFinanceiro({ requestId, recurso: "fin_cartoes" });
  if (!gate.ok) return gate.response;

  const corpo = await lerCorpo(lancarCompraSchema, req, requestId);
  if (!corpo.ok) return corpo.response;

  const supabase = await createClient();
  const r = await lancarCompraCartao(supabase, gate.org.orgId, corpo.data);
  if (!r.ok) return falhaDoBanco(r.error, requestId);
  return ok(r.data, { requestId });
}
