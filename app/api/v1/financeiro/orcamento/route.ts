/**
 * POST /api/v1/financeiro/orcamento — grava o previsto de uma categoria num mês (manager+).
 * A leitura vem junto do realizado em /api/v1/financeiro/relatorios/resumo.
 */
import { randomUUID } from "node:crypto";

import { ok } from "@/lib/api/wrappers";
import { salvarOrcamentoSchema } from "@/lib/financeiro";
import { salvarOrcamento } from "@/lib/financeiro/server";
import { createClient } from "@/lib/supabase/server";

import { exigirFinanceiro, falhaDoBanco, lerCorpo } from "../_gate";

export const dynamic = "force-dynamic";

export async function POST(req: Request): Promise<Response> {
  const requestId = randomUUID();
  const gate = await exigirFinanceiro({ requestId, recurso: "fin_orcamento" });
  if (!gate.ok) return gate.response;

  const corpo = await lerCorpo(salvarOrcamentoSchema, req, requestId);
  if (!corpo.ok) return corpo.response;

  const supabase = await createClient();
  const r = await salvarOrcamento(supabase, gate.org.orgId, corpo.data);
  if (!r.ok) return falhaDoBanco(r.error, requestId);
  return ok(r.data, { requestId });
}
