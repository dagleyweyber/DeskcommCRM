/**
 * GET /api/v1/financeiro/contas — lista contas bancárias ativas da org.
 */
import { randomUUID } from "node:crypto";

import { ok } from "@/lib/api/wrappers";
import { listarContas } from "@/lib/financeiro/server";
import { createClient } from "@/lib/supabase/server";

import { exigirFinanceiro, falhaDoBanco } from "../_gate";

export const dynamic = "force-dynamic";

export async function GET(): Promise<Response> {
  const requestId = randomUUID();
  const gate = await exigirFinanceiro({ requestId, recurso: "fin_contas_bancarias" });
  if (!gate.ok) return gate.response;

  const supabase = await createClient();
  const r = await listarContas(supabase, gate.org.orgId);
  if (!r.ok) return falhaDoBanco(r.error, requestId);
  return ok(r.data, { requestId });
}
