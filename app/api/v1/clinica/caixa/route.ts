/**
 * GET /api/v1/clinica/caixa?data=AAAA-MM-DD — o caixa do dia (hoje se omitido):
 * caixa, lançamentos, conta ao vivo, último fechamento e histórico, numa
 * consulta (`fn_clinica_caixa_dia`, migration 0260).
 */
import { randomUUID } from "node:crypto";

import { fail, ok } from "@/lib/api/wrappers";
import { dataCaixaSchema } from "@/lib/clinica/caixa";
import { lerDiaDoCaixa } from "@/lib/clinica/caixa/server";
import { createClient } from "@/lib/supabase/server";

import { exigirClinica, falhaDoBanco } from "../_gate";

export const dynamic = "force-dynamic";

export async function GET(req: Request): Promise<Response> {
  const requestId = randomUUID();
  const gate = await exigirClinica({
    acao: "caixa.operar",
    modulo: "clinica_pacotes",
    requestId,
    recurso: "clinica_caixas",
  });
  if (!gate.ok) return gate.response;

  const bruto = new URL(req.url).searchParams.get("data");
  let data: string | undefined;
  if (bruto) {
    const p = dataCaixaSchema.safeParse(bruto);
    if (!p.success) return fail("validation_failed", "Data inválida.", 422, { requestId });
    data = p.data;
  }

  const r = await lerDiaDoCaixa(await createClient(), gate.org.orgId, data);
  if (!r.ok) return falhaDoBanco(r.error, requestId);
  if (!r.data) return fail("not_found", "Unidade não encontrada.", 404, { requestId });
  return ok(r.data, { requestId });
}
