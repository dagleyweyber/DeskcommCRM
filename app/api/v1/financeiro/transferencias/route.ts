/**
 * POST /api/v1/financeiro/transferencias — transfere entre duas contas da
 * empresa (manager+, checado no banco). Grava duas pernas pagas; reenvio com a
 * mesma idempotency_key devolve as mesmas pernas.
 */
import { randomUUID } from "node:crypto";

import { ok } from "@/lib/api/wrappers";
import { transferirSchema } from "@/lib/financeiro";
import { transferir } from "@/lib/financeiro/server";
import { createClient } from "@/lib/supabase/server";

import { exigirFinanceiro, falhaDoBanco, lerCorpo } from "../_gate";

export const dynamic = "force-dynamic";

export async function POST(req: Request): Promise<Response> {
  const requestId = randomUUID();
  const gate = await exigirFinanceiro({ requestId, recurso: "fin_lancamentos" });
  if (!gate.ok) return gate.response;

  const corpo = await lerCorpo(transferirSchema, req, requestId);
  if (!corpo.ok) return corpo.response;

  const supabase = await createClient();
  const r = await transferir(supabase, gate.org.orgId, corpo.data);
  if (!r.ok) return falhaDoBanco(r.error, requestId);
  return ok(r.data, { requestId });
}
