/**
 * GET  /api/v1/financeiro/emprestimos — contratos com saldo devedor e próxima parcela.
 * POST /api/v1/financeiro/emprestimos — cadastra o contrato e gera as parcelas a pagar (manager+).
 */
import { randomUUID } from "node:crypto";

import { ok } from "@/lib/api/wrappers";
import { criarEmprestimoSchema } from "@/lib/financeiro/emprestimos";
import { criarEmprestimo, listarEmprestimos } from "@/lib/financeiro/server";
import { createClient } from "@/lib/supabase/server";

import { exigirFinanceiro, falhaDoBanco, lerCorpo } from "../_gate";

export const dynamic = "force-dynamic";

export async function GET(): Promise<Response> {
  const requestId = randomUUID();
  const gate = await exigirFinanceiro({ requestId, recurso: "fin_emprestimos" });
  if (!gate.ok) return gate.response;

  const supabase = await createClient();
  const r = await listarEmprestimos(supabase, gate.org.orgId);
  if (!r.ok) return falhaDoBanco(r.error, requestId);
  return ok(r.data, { requestId });
}

export async function POST(req: Request): Promise<Response> {
  const requestId = randomUUID();
  const gate = await exigirFinanceiro({ requestId, recurso: "fin_emprestimos" });
  if (!gate.ok) return gate.response;

  const corpo = await lerCorpo(criarEmprestimoSchema, req, requestId);
  if (!corpo.ok) return corpo.response;

  const supabase = await createClient();
  const r = await criarEmprestimo(supabase, gate.org.orgId, corpo.data);
  if (!r.ok) return falhaDoBanco(r.error, requestId);
  return ok(r.data, { requestId });
}
