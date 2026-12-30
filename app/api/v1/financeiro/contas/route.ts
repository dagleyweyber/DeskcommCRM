/**
 * GET  /api/v1/financeiro/contas — contas ativas (?todas=1 inclui inativas e traz o saldo atual).
 * POST /api/v1/financeiro/contas — cria ou edita conta (manager+, checado no banco).
 */
import { randomUUID } from "node:crypto";

import { ok } from "@/lib/api/wrappers";
import { salvarContaSchema } from "@/lib/financeiro";
import { listarContas, salvarConta } from "@/lib/financeiro/server";
import { createClient } from "@/lib/supabase/server";

import { exigirFinanceiro, falhaDoBanco, lerCorpo } from "../_gate";

export const dynamic = "force-dynamic";

export async function GET(req: Request): Promise<Response> {
  const requestId = randomUUID();
  const gate = await exigirFinanceiro({ requestId, recurso: "fin_contas_bancarias" });
  if (!gate.ok) return gate.response;

  const todas = new URL(req.url).searchParams.get("todas") === "1";
  const supabase = await createClient();
  const r = await listarContas(supabase, gate.org.orgId, { incluirInativas: todas, comSaldo: todas });
  if (!r.ok) return falhaDoBanco(r.error, requestId);
  return ok(r.data, { requestId });
}

export async function POST(req: Request): Promise<Response> {
  const requestId = randomUUID();
  const gate = await exigirFinanceiro({ requestId, recurso: "fin_contas_bancarias" });
  if (!gate.ok) return gate.response;

  const corpo = await lerCorpo(salvarContaSchema, req, requestId);
  if (!corpo.ok) return corpo.response;

  const supabase = await createClient();
  const r = await salvarConta(supabase, gate.org.orgId, corpo.data);
  if (!r.ok) return falhaDoBanco(r.error, requestId);
  return ok(r.data, { requestId });
}
