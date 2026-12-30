/**
 * GET /api/v1/clinica/estoque/rede — a rede vista da org ativa (Fase 4f):
 *   { rede, papel, central, unidades (só para a central), catalogo (só para a
 *     loja: produtos da central e se há saldo), pendencias { novos, a_caminho } }.
 * Org fora de rede → { rede: null }: a aba de pedidos explica e não mostra nada.
 * `estoque.ver`.
 */
import { randomUUID } from "node:crypto";

import { ok } from "@/lib/api/wrappers";
import { catalogoDaCentral, minhaRede, pendenciasDaRede } from "@/lib/clinica/estoque/server";
import { createClient } from "@/lib/supabase/server";

import { exigirClinica, falhaDoBanco } from "../../_gate";

export const dynamic = "force-dynamic";

export async function GET(): Promise<Response> {
  const requestId = randomUUID();
  const gate = await exigirClinica({ acao: "estoque.ver", modulo: "clinica_estoque", requestId, recurso: "org_networks" });
  if (!gate.ok) return gate.response;
  const sb = await createClient();
  const orgId = gate.org.orgId;

  const rede = await minhaRede(sb, orgId);
  if (!rede.ok) return falhaDoBanco(rede.error, requestId);
  if (!rede.data.rede) return ok({ ...rede.data, catalogo: null, pendencias: { novos: 0, a_caminho: 0 } }, { requestId });

  const pend = await pendenciasDaRede(sb, orgId);
  if (!pend.ok) return falhaDoBanco(pend.error, requestId);

  let catalogo = null;
  if (rede.data.papel === "franchisee") {
    const c = await catalogoDaCentral(sb, orgId);
    if (!c.ok) return falhaDoBanco(c.error, requestId);
    catalogo = c.data;
  }
  return ok({ ...rede.data, catalogo, pendencias: pend.data }, { requestId });
}
