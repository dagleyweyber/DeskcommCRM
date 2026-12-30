/**
 * GET  /api/v1/financeiro/categorias — plano de contas ativo (?todas=1 inclui inativas).
 * POST /api/v1/financeiro/categorias — cria grupo/subcategoria ou edita (manager+, checado no banco).
 */
import { randomUUID } from "node:crypto";

import { ok } from "@/lib/api/wrappers";
import { salvarCategoriaSchema } from "@/lib/financeiro";
import { listarCategorias, salvarCategoria } from "@/lib/financeiro/server";
import { createClient } from "@/lib/supabase/server";

import { exigirFinanceiro, falhaDoBanco, lerCorpo } from "../_gate";

export const dynamic = "force-dynamic";

export async function GET(req: Request): Promise<Response> {
  const requestId = randomUUID();
  const gate = await exigirFinanceiro({ requestId, recurso: "fin_plano_contas" });
  if (!gate.ok) return gate.response;

  const todas = new URL(req.url).searchParams.get("todas") === "1";
  const supabase = await createClient();
  const r = await listarCategorias(supabase, gate.org.orgId, todas);
  if (!r.ok) return falhaDoBanco(r.error, requestId);
  return ok(r.data, { requestId });
}

export async function POST(req: Request): Promise<Response> {
  const requestId = randomUUID();
  const gate = await exigirFinanceiro({ requestId, recurso: "fin_plano_contas" });
  if (!gate.ok) return gate.response;

  const corpo = await lerCorpo(salvarCategoriaSchema, req, requestId);
  if (!corpo.ok) return corpo.response;

  const supabase = await createClient();
  const r = await salvarCategoria(supabase, gate.org.orgId, corpo.data);
  if (!r.ok) return falhaDoBanco(r.error, requestId);
  return ok(r.data, { requestId });
}
