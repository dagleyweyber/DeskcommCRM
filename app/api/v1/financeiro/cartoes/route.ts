/**
 * GET  /api/v1/financeiro/cartoes — cartões com as faturas (abertas + últimos 6 meses).
 * POST /api/v1/financeiro/cartoes — cria ou edita um cartão (manager+).
 */
import { randomUUID } from "node:crypto";

import { ok } from "@/lib/api/wrappers";
import { salvarCartaoSchema } from "@/lib/financeiro/cartoes";
import { painelCartoes, salvarCartao } from "@/lib/financeiro/server";
import { createClient } from "@/lib/supabase/server";

import { exigirFinanceiro, falhaDoBanco, lerCorpo } from "../_gate";

export const dynamic = "force-dynamic";

export async function GET(): Promise<Response> {
  const requestId = randomUUID();
  const gate = await exigirFinanceiro({ requestId, recurso: "fin_cartoes" });
  if (!gate.ok) return gate.response;

  const supabase = await createClient();
  const r = await painelCartoes(supabase, gate.org.orgId);
  if (!r.ok) return falhaDoBanco(r.error, requestId);
  return ok(r.data, { requestId });
}

export async function POST(req: Request): Promise<Response> {
  const requestId = randomUUID();
  const gate = await exigirFinanceiro({ requestId, recurso: "fin_cartoes" });
  if (!gate.ok) return gate.response;

  const corpo = await lerCorpo(salvarCartaoSchema, req, requestId);
  if (!corpo.ok) return corpo.response;

  const supabase = await createClient();
  const r = await salvarCartao(supabase, gate.org.orgId, corpo.data);
  if (!r.ok) return falhaDoBanco(r.error, requestId);
  return ok(r.data, { requestId });
}
