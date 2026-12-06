/**
 * GET /api/v1/clinica/estoque/fichas — todos os serviços da Agenda com os
 * insumos que cada sessão consome (ficha técnica, R-EST-03). Leitura:
 * `estoque.ver` (módulo `clinica_estoque`).
 */
import { randomUUID } from "node:crypto";

import { ok } from "@/lib/api/wrappers";
import { listarFichas } from "@/lib/clinica/estoque/server";
import { createClient } from "@/lib/supabase/server";

import { exigirClinica, falhaDoBanco } from "../../_gate";

export const dynamic = "force-dynamic";

export async function GET(): Promise<Response> {
  const requestId = randomUUID();
  const gate = await exigirClinica({ acao: "estoque.ver", modulo: "clinica_estoque", requestId, recurso: "estoque_fichas_tecnicas" });
  if (!gate.ok) return gate.response;

  const r = await listarFichas(await createClient(), gate.org.orgId);
  if (!r.ok) return falhaDoBanco(r.error, requestId);
  return ok(r.data, { requestId });
}
