/** POST /api/v1/financeiro/emprestimos/parcelas/[id]/pagar — paga principal e juros da parcela juntos (agent+). */
import { randomUUID } from "node:crypto";

import { fail, ok } from "@/lib/api/wrappers";
import { pagarParcelaSchema } from "@/lib/financeiro/emprestimos";
import { pagarParcelaEmprestimo } from "@/lib/financeiro/server";
import { createClient } from "@/lib/supabase/server";

import { exigirFinanceiro, falhaDoBanco, lerCorpo } from "../../../../_gate";

export const dynamic = "force-dynamic";

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const requestId = randomUUID();
  const gate = await exigirFinanceiro({ requestId, recurso: "fin_emprestimos" });
  if (!gate.ok) return gate.response;

  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) return fail("validation_failed", "Parcela inválida.", 422, { requestId });

  const corpo = await lerCorpo(pagarParcelaSchema, req, requestId);
  if (!corpo.ok) return corpo.response;

  const supabase = await createClient();
  const r = await pagarParcelaEmprestimo(supabase, gate.org.orgId, id, corpo.data);
  if (!r.ok) return falhaDoBanco(r.error, requestId);
  return ok(r.data, { requestId });
}
