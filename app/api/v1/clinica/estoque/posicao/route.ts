/**
 * GET /api/v1/clinica/estoque/posicao — todos os produtos ativos do catálogo com
 * a quantidade em estoque (soma do livro-razão), custo médio, valor e saldo por
 * lote. Leitura: `estoque.ver` (módulo `clinica_estoque`).
 */
import { randomUUID } from "node:crypto";

import { ok } from "@/lib/api/wrappers";
import { listarPosicao } from "@/lib/clinica/estoque/server";
import { createClient } from "@/lib/supabase/server";

import { exigirClinica, falhaDoBanco } from "../../_gate";

export const dynamic = "force-dynamic";

export async function GET(): Promise<Response> {
  const requestId = randomUUID();
  const gate = await exigirClinica({ acao: "estoque.ver", modulo: "clinica_estoque", requestId, recurso: "estoque_posicoes" });
  if (!gate.ok) return gate.response;

  const r = await listarPosicao(await createClient(), gate.org.orgId);
  if (!r.ok) return falhaDoBanco(r.error, requestId);
  return ok(r.data, { requestId });
}
