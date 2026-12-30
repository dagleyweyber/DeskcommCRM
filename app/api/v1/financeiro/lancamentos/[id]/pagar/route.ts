/**
 * POST /api/v1/financeiro/lancamentos/[id]/pagar — marca como pago.
 */
import { randomUUID } from "node:crypto";

import { fail, ok } from "@/lib/api/wrappers";
import { pagarLancamento } from "@/lib/financeiro/server";
import { createClient } from "@/lib/supabase/server";

import { exigirFinanceiro, falhaDoBanco } from "../../../_gate";

export const dynamic = "force-dynamic";

export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const requestId = randomUUID();
  const gate = await exigirFinanceiro({ requestId, recurso: "fin_lancamentos" });
  if (!gate.ok) return gate.response;

  const { id } = await params;
  let dataPagamento: string | undefined;
  try {
    const body = await req.json();
    dataPagamento = body?.data_pagamento;
  } catch { /* corpo vazio = data de hoje */ }

  const supabase = await createClient();
  const r = await pagarLancamento(supabase, gate.org.orgId, id, dataPagamento);
  if (!r.ok) return falhaDoBanco(r.error, requestId);
  return ok(r.data, { requestId });
}
