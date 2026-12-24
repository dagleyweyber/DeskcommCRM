/**
 * GET /api/v1/clinica/vendas/painel — o painel de vendas do mês da unidade.
 *
 * Uma chamada, uma consulta (`fn_clinica_painel_vendas`, migration 0259). Leitura:
 * quem vê vendas vê o painel (`pacote.ver`).
 */
import { randomUUID } from "node:crypto";

import { fail, ok } from "@/lib/api/wrappers";
import { lerPainelVendas } from "@/lib/clinica/vendas/server";
import { createClient } from "@/lib/supabase/server";

import { exigirClinica, falhaDoBanco } from "../../_gate";

export const dynamic = "force-dynamic";

export async function GET(): Promise<Response> {
  const requestId = randomUUID();
  const gate = await exigirClinica({
    acao: "pacote.ver",
    modulo: "clinica_pacotes",
    requestId,
    recurso: "clinica_vendas",
  });
  if (!gate.ok) return gate.response;

  const r = await lerPainelVendas(await createClient(), gate.org.orgId);
  if (!r.ok) return falhaDoBanco(r.error, requestId);
  if (!r.data) return fail("not_found", "Unidade não encontrada.", 404, { requestId });
  return ok(r.data, { requestId });
}
