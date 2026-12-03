/**
 * GET /api/v1/clinica/vendas/[id] — a venda com itens (cópia do catálogo) e
 * pagamentos. Não há PATCH nem DELETE: venda é imutável; muda só de situação
 * pelas rotas `aprovar` e `cancelar`.
 */
import { randomUUID } from "node:crypto";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { lerVenda } from "@/lib/clinica/vendas/server";
import { createClient } from "@/lib/supabase/server";

import { exigirClinica, falhaDoBanco } from "../../_gate";

export const dynamic = "force-dynamic";

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const requestId = randomUUID();
  const { id } = await params;
  const gate = await exigirClinica({
    acao: "pacote.ver",
    modulo: "clinica_pacotes",
    requestId,
    recurso: "clinica_venda",
  });
  if (!gate.ok) return gate.response;
  if (!z.uuid().safeParse(id).success) return fail("not_found", "Venda não encontrada.", 404, { requestId });

  const r = await lerVenda(await createClient(), gate.org.orgId, id);
  if (!r.ok) return falhaDoBanco(r.error, requestId);
  if (!r.data) return fail("not_found", "Venda não encontrada.", 404, { requestId });
  return ok(r.data, { requestId });
}
