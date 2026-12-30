/**
 * POST /api/v1/financeiro/lancamentos/[id]/intercompany — marca (ou desmarca,
 * com null) a outra empresa da rede num lançamento. Só classificação: valor,
 * data e situação não mudam. manager+, checado no banco.
 */
import { randomUUID } from "node:crypto";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { marcarIntercompanySchema } from "@/lib/financeiro";
import { marcarIntercompany } from "@/lib/financeiro/server";
import { createClient } from "@/lib/supabase/server";

import { exigirFinanceiro, falhaDoBanco, lerCorpo } from "../../../_gate";

export const dynamic = "force-dynamic";

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const requestId = randomUUID();
  const gate = await exigirFinanceiro({ requestId, recurso: "fin_lancamentos" });
  if (!gate.ok) return gate.response;

  const { id } = await params;
  if (!z.string().uuid().safeParse(id).success) {
    return fail("validation_failed", "Lançamento inválido.", 422, { requestId });
  }
  const corpo = await lerCorpo(marcarIntercompanySchema, req, requestId);
  if (!corpo.ok) return corpo.response;

  const supabase = await createClient();
  const r = await marcarIntercompany(supabase, gate.org.orgId, id, corpo.data.contraparte_org_id);
  if (!r.ok) return falhaDoBanco(r.error, requestId);
  return ok(r.data, { requestId });
}
