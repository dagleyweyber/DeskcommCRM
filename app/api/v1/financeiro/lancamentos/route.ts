/**
 * GET  /api/v1/financeiro/lancamentos — lista lançamentos (?status=, ?mes=YYYY-MM).
 * POST /api/v1/financeiro/lancamentos — cria lançamento manual.
 */
import { randomUUID } from "node:crypto";

import { fail, ok } from "@/lib/api/wrappers";
import { criarLancamentoSchema } from "@/lib/financeiro";
import { criarLancamento, listarLancamentos } from "@/lib/financeiro/server";
import { createClient } from "@/lib/supabase/server";

import { exigirFinanceiro, falhaDoBanco } from "../_gate";

export const dynamic = "force-dynamic";

export async function GET(req: Request): Promise<Response> {
  const requestId = randomUUID();
  const gate = await exigirFinanceiro({ requestId, recurso: "fin_lancamentos" });
  if (!gate.ok) return gate.response;

  const params = new URL(req.url).searchParams;
  const supabase = await createClient();
  const r = await listarLancamentos(supabase, gate.org.orgId, {
    status: params.get("status") ?? undefined,
    mes: params.get("mes") ?? undefined,
  });
  if (!r.ok) return falhaDoBanco(r.error, requestId);
  return ok(r.data, { requestId });
}

export async function POST(req: Request): Promise<Response> {
  const requestId = randomUUID();
  const gate = await exigirFinanceiro({ requestId, recurso: "fin_lancamentos" });
  if (!gate.ok) return gate.response;

  let body;
  try {
    body = criarLancamentoSchema.parse(await req.json());
  } catch {
    return fail("validation_failed", "Dados inválidos.", 422, { requestId });
  }

  const supabase = await createClient();
  const r = await criarLancamento(supabase, gate.org.orgId, body);
  if (!r.ok)
    return falhaDoBanco(r.error, requestId, {
      fin_conta_invalida: "Selecione uma conta bancária válida.",
      fin_categoria_invalida: "Selecione uma categoria válida.",
    });
  return ok(r.data, { requestId });
}
