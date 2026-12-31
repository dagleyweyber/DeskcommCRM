/** POST /api/v1/financeiro/cartoes/faturas/[id]/total — informa o total que veio do banco (agent+). */
import { randomUUID } from "node:crypto";

import { fail, ok } from "@/lib/api/wrappers";
import { informarTotalSchema } from "@/lib/financeiro/cartoes";
import { informarTotalFatura } from "@/lib/financeiro/server";
import { createClient } from "@/lib/supabase/server";

import { exigirFinanceiro, falhaDoBanco, lerCorpo } from "../../../../_gate";

export const dynamic = "force-dynamic";

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const requestId = randomUUID();
  const gate = await exigirFinanceiro({ requestId, recurso: "fin_cartoes" });
  if (!gate.ok) return gate.response;

  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) return fail("validation_failed", "Fatura inválida.", 422, { requestId });

  const corpo = await lerCorpo(informarTotalSchema, req, requestId);
  if (!corpo.ok) return corpo.response;

  const supabase = await createClient();
  const r = await informarTotalFatura(supabase, gate.org.orgId, id, corpo.data.valor_informado_cents);
  if (!r.ok) return falhaDoBanco(r.error, requestId);
  return ok(r.data, { requestId });
}
