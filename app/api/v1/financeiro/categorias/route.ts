/**
 * GET /api/v1/financeiro/categorias — lista o plano de contas da org.
 */
import { randomUUID } from "node:crypto";

import { ok } from "@/lib/api/wrappers";
import { listarCategorias } from "@/lib/financeiro/server";
import { createClient } from "@/lib/supabase/server";

import { exigirFinanceiro, falhaDoBanco } from "../_gate";

export const dynamic = "force-dynamic";

export async function GET(): Promise<Response> {
  const requestId = randomUUID();
  const gate = await exigirFinanceiro({ requestId, recurso: "fin_plano_contas" });
  if (!gate.ok) return gate.response;

  const supabase = await createClient();
  const r = await listarCategorias(supabase, gate.org.orgId);
  if (!r.ok) return falhaDoBanco(r.error, requestId);
  return ok(r.data, { requestId });
}
