/**
 * GET  /api/v1/financeiro/recorrencias — recorrências ativas.
 * POST /api/v1/financeiro/recorrencias — cria recorrência e já gera o mês corrente e o seguinte (manager+).
 */
import { randomUUID } from "node:crypto";

import { ok } from "@/lib/api/wrappers";
import { criarRecorrenciaSchema } from "@/lib/financeiro";
import { criarRecorrencia, listarRecorrencias } from "@/lib/financeiro/server";
import { createClient } from "@/lib/supabase/server";

import { exigirFinanceiro, falhaDoBanco, lerCorpo } from "../_gate";

export const dynamic = "force-dynamic";

export async function GET(): Promise<Response> {
  const requestId = randomUUID();
  const gate = await exigirFinanceiro({ requestId, recurso: "fin_recorrencias" });
  if (!gate.ok) return gate.response;

  const supabase = await createClient();
  const r = await listarRecorrencias(supabase, gate.org.orgId);
  if (!r.ok) return falhaDoBanco(r.error, requestId);
  return ok(r.data, { requestId });
}

export async function POST(req: Request): Promise<Response> {
  const requestId = randomUUID();
  const gate = await exigirFinanceiro({ requestId, recurso: "fin_recorrencias" });
  if (!gate.ok) return gate.response;

  const corpo = await lerCorpo(criarRecorrenciaSchema, req, requestId);
  if (!corpo.ok) return corpo.response;

  const supabase = await createClient();
  const r = await criarRecorrencia(supabase, gate.org.orgId, corpo.data);
  if (!r.ok) return falhaDoBanco(r.error, requestId);
  return ok(r.data, { requestId });
}
