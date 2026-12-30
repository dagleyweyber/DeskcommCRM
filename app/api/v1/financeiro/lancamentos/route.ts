/**
 * GET  /api/v1/financeiro/lancamentos — lista lançamentos (?status=, ?mes=YYYY-MM).
 * POST /api/v1/financeiro/lancamentos — cria lançamento manual.
 */
import { randomUUID } from "node:crypto";

import { ok } from "@/lib/api/wrappers";
import { criarLancamentoSchema } from "@/lib/financeiro";
import { criarLancamento, listarLancamentos } from "@/lib/financeiro/server";
import { createClient } from "@/lib/supabase/server";

import { exigirFinanceiro, falhaDoBanco, lerCorpo } from "../_gate";

export const dynamic = "force-dynamic";

export async function GET(req: Request): Promise<Response> {
  const requestId = randomUUID();
  const gate = await exigirFinanceiro({ requestId, recurso: "fin_lancamentos" });
  if (!gate.ok) return gate.response;

  const params = new URL(req.url).searchParams;
  const mes = params.get("mes");
  const supabase = await createClient();
  const r = await listarLancamentos(supabase, gate.org.orgId, {
    status: params.get("status") ?? undefined,
    mes: mes && /^\d{4}-\d{2}$/.test(mes) ? mes : undefined,
  });
  if (!r.ok) return falhaDoBanco(r.error, requestId);
  return ok(r.data, { requestId });
}

export async function POST(req: Request): Promise<Response> {
  const requestId = randomUUID();
  const gate = await exigirFinanceiro({ requestId, recurso: "fin_lancamentos" });
  if (!gate.ok) return gate.response;

  const corpo = await lerCorpo(criarLancamentoSchema, req, requestId);
  if (!corpo.ok) return corpo.response;

  const supabase = await createClient();
  const r = await criarLancamento(supabase, gate.org.orgId, corpo.data);
  if (!r.ok) return falhaDoBanco(r.error, requestId);
  return ok(r.data, { requestId });
}
