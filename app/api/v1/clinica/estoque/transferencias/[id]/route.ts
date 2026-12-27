/**
 * GET /api/v1/clinica/estoque/transferencias/[id] — a guia do pedido: cabeçalho,
 * itens (pedido x enviado), linhas despachadas por lote com a conferência e a
 * linha do tempo. A loja e a central do pedido leem (RLS). `estoque.ver`.
 */
import { randomUUID } from "node:crypto";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { obterTransferencia } from "@/lib/clinica/estoque/server";
import { createClient } from "@/lib/supabase/server";

import { exigirClinica, falhaDoBanco } from "../../../_gate";

export const dynamic = "force-dynamic";

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const requestId = randomUUID();
  const { id } = await params;
  const gate = await exigirClinica({ acao: "estoque.ver", modulo: "clinica_estoque", requestId, recurso: "estoque_transferencias" });
  if (!gate.ok) return gate.response;
  if (!z.uuid().safeParse(id).success) return fail("not_found", "Pedido não encontrado.", 404, { requestId });

  const r = await obterTransferencia(await createClient(), gate.org.orgId, id);
  if (!r.ok) return falhaDoBanco(r.error, requestId);
  if (!r.data) return fail("not_found", "Pedido não encontrado.", 404, { requestId });
  return ok(r.data, { requestId });
}
