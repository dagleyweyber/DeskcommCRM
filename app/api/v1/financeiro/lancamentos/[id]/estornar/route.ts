/**
 * POST /api/v1/financeiro/lancamentos/[id]/estornar — cria estorno (manager+).
 */
import { randomUUID } from "node:crypto";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { estornarLancamento } from "@/lib/financeiro/server";
import { createClient } from "@/lib/supabase/server";

import { exigirFinanceiro, falhaDoBanco } from "../../../_gate";

export const dynamic = "force-dynamic";

const bodySchema = z.object({ motivo: z.string().trim().min(5).max(500) });

export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const requestId = randomUUID();
  const gate = await exigirFinanceiro({ requestId, recurso: "fin_lancamentos" });
  if (!gate.ok) return gate.response;

  const { id } = await params;
  let body;
  try {
    body = bodySchema.parse(await req.json());
  } catch {
    return fail("validation_failed", "Informe um motivo (mínimo 5 caracteres).", 422, { requestId });
  }

  const supabase = await createClient();
  const r = await estornarLancamento(supabase, gate.org.orgId, id, body.motivo);
  if (!r.ok) return falhaDoBanco(r.error, requestId);
  return ok(r.data, { requestId });
}
