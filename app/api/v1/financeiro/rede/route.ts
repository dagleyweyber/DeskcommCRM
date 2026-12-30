/**
 * GET /api/v1/financeiro/rede — redes cujo consolidado financeiro o usuário
 * pode abrir. Negado por padrão: só o admin da plataforma e quem recebeu acesso
 * em /admin/redes (fn_fin_redes_visiveis, migration 0281).
 */
import { randomUUID } from "node:crypto";

import { ok } from "@/lib/api/wrappers";
import { redesVisiveis } from "@/lib/financeiro/server";
import { createClient } from "@/lib/supabase/server";

import { exigirFinanceiro, falhaDoBanco } from "../_gate";

export const dynamic = "force-dynamic";

export async function GET(): Promise<Response> {
  const requestId = randomUUID();
  const gate = await exigirFinanceiro({ requestId, recurso: "fin_consolidado_rede" });
  if (!gate.ok) return gate.response;

  const supabase = await createClient();
  const r = await redesVisiveis(supabase);
  if (!r.ok) return falhaDoBanco(r.error, requestId);
  return ok(r.data, { requestId });
}
