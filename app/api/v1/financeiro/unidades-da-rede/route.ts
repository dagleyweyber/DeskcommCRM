/**
 * GET /api/v1/financeiro/unidades-da-rede — as outras empresas da rede da org
 * ativa (só nome e papel), para marcar um lançamento como intercompany.
 */
import { randomUUID } from "node:crypto";

import { ok } from "@/lib/api/wrappers";
import { unidadesDaRede } from "@/lib/financeiro/server";
import { createClient } from "@/lib/supabase/server";

import { exigirFinanceiro, falhaDoBanco } from "../_gate";

export const dynamic = "force-dynamic";

export async function GET(): Promise<Response> {
  const requestId = randomUUID();
  const gate = await exigirFinanceiro({ requestId, recurso: "fin_lancamentos" });
  if (!gate.ok) return gate.response;

  const supabase = await createClient();
  const r = await unidadesDaRede(supabase, gate.org.orgId);
  if (!r.ok) return falhaDoBanco(r.error, requestId);
  return ok(r.data, { requestId });
}
