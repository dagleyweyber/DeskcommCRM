/**
 * GET /api/v1/financeiro/relatorios/fluxo?inicio=YYYY-MM-DD&fim=YYYY-MM-DD
 * Entradas e saídas por dia (realizadas e previstas), saldo inicial e vencidos.
 */
import { randomUUID } from "node:crypto";

import { fail, ok } from "@/lib/api/wrappers";
import { fluxoCaixa } from "@/lib/financeiro/server";
import { createClient } from "@/lib/supabase/server";

import { exigirFinanceiro, falhaDoBanco } from "../../_gate";

export const dynamic = "force-dynamic";

const DATA = /^\d{4}-\d{2}-\d{2}$/;

export async function GET(req: Request): Promise<Response> {
  const requestId = randomUUID();
  const gate = await exigirFinanceiro({ requestId, recurso: "fin_relatorios" });
  if (!gate.ok) return gate.response;

  const params = new URL(req.url).searchParams;
  const inicio = params.get("inicio") ?? "";
  const fim = params.get("fim") ?? "";
  if (!DATA.test(inicio) || !DATA.test(fim)) {
    return fail("validation_failed", "Informe início e fim (AAAA-MM-DD).", 422, { requestId });
  }

  const supabase = await createClient();
  const r = await fluxoCaixa(supabase, gate.org.orgId, inicio, fim);
  if (!r.ok) return falhaDoBanco(r.error, requestId);
  return ok(r.data, { requestId });
}
