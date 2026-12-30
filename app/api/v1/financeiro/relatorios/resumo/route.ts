/**
 * GET /api/v1/financeiro/relatorios/resumo?ano=2026&regime=caixa|competencia
 * Realizado por categoria e mês + orçamento do ano. Base da DRE e do Orçamento.
 */
import { randomUUID } from "node:crypto";

import { fail, ok } from "@/lib/api/wrappers";
import { REGIMES, type Regime } from "@/lib/financeiro";
import { resumoAnual } from "@/lib/financeiro/server";
import { createClient } from "@/lib/supabase/server";

import { exigirFinanceiro, falhaDoBanco } from "../../_gate";

export const dynamic = "force-dynamic";

export async function GET(req: Request): Promise<Response> {
  const requestId = randomUUID();
  const gate = await exigirFinanceiro({ requestId, recurso: "fin_relatorios" });
  if (!gate.ok) return gate.response;

  const params = new URL(req.url).searchParams;
  const ano = Number(params.get("ano"));
  const regime = (params.get("regime") ?? "caixa") as Regime;
  if (!Number.isInteger(ano) || ano < 2020 || ano > 2099 || !REGIMES.includes(regime)) {
    return fail("validation_failed", "Ano ou regime inválido.", 422, { requestId });
  }

  const supabase = await createClient();
  const r = await resumoAnual(supabase, gate.org.orgId, ano, regime);
  if (!r.ok) return falhaDoBanco(r.error, requestId);
  return ok(r.data, { requestId });
}
