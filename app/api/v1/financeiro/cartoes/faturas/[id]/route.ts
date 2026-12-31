/** GET /api/v1/financeiro/cartoes/faturas/[id] — compras (itens) da fatura. */
import { randomUUID } from "node:crypto";

import { fail, ok } from "@/lib/api/wrappers";
import { itensDaFatura } from "@/lib/financeiro/server";
import { createClient } from "@/lib/supabase/server";

import { exigirFinanceiro, falhaDoBanco } from "../../../_gate";

export const dynamic = "force-dynamic";

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const requestId = randomUUID();
  const gate = await exigirFinanceiro({ requestId, recurso: "fin_cartoes" });
  if (!gate.ok) return gate.response;

  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) return fail("validation_failed", "Fatura inválida.", 422, { requestId });

  const supabase = await createClient();
  const r = await itensDaFatura(supabase, gate.org.orgId, id);
  if (!r.ok) return falhaDoBanco(r.error, requestId);
  return ok(r.data, { requestId });
}
