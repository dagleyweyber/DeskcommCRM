/**
 * POST /api/v1/financeiro/cartoes/faturas/[id]/pagar — paga a fatura inteira (agent+).
 * Todos os itens viram pagos na data; diferença para o total informado vira
 * "não detalhado" na categoria padrão do cartão.
 */
import { randomUUID } from "node:crypto";

import { fail, ok } from "@/lib/api/wrappers";
import { pagarFaturaSchema } from "@/lib/financeiro/cartoes";
import { pagarFatura } from "@/lib/financeiro/server";
import { createClient } from "@/lib/supabase/server";

import { exigirFinanceiro, falhaDoBanco, lerCorpo } from "../../../../_gate";

export const dynamic = "force-dynamic";

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const requestId = randomUUID();
  const gate = await exigirFinanceiro({ requestId, recurso: "fin_cartoes" });
  if (!gate.ok) return gate.response;

  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) return fail("validation_failed", "Fatura inválida.", 422, { requestId });

  const corpo = await lerCorpo(pagarFaturaSchema, req, requestId);
  if (!corpo.ok) return corpo.response;

  const supabase = await createClient();
  const r = await pagarFatura(supabase, gate.org.orgId, id, corpo.data);
  if (!r.ok) return falhaDoBanco(r.error, requestId);
  return ok(r.data, { requestId });
}
