/**
 * GET /api/v1/clinica/estoque/movimentos — livro-razão, mais recentes primeiro
 * (`?produto_id=`, `?antes=<created_at do último da página>`). Leitura:
 * `estoque.ver` (módulo `clinica_estoque`).
 */
import { randomUUID } from "node:crypto";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { listarMovimentos } from "@/lib/clinica/estoque/server";
import { createClient } from "@/lib/supabase/server";

import { exigirClinica, falhaDoBanco } from "../../_gate";

export const dynamic = "force-dynamic";

const filtroSchema = z.object({
  produto_id: z.uuid().optional(),
  antes: z.iso.datetime({ offset: true }).optional(),
});

export async function GET(req: Request): Promise<Response> {
  const requestId = randomUUID();
  const gate = await exigirClinica({ acao: "estoque.ver", modulo: "clinica_estoque", requestId, recurso: "estoque_movimentos" });
  if (!gate.ok) return gate.response;

  const q = new URL(req.url).searchParams;
  const filtro = filtroSchema.safeParse({ produto_id: q.get("produto_id") ?? undefined, antes: q.get("antes") ?? undefined });
  if (!filtro.success) return fail("validation_failed", "Filtro inválido.", 422, { requestId });

  const r = await listarMovimentos(await createClient(), gate.org.orgId, { produtoId: filtro.data.produto_id, antes: filtro.data.antes });
  if (!r.ok) return falhaDoBanco(r.error, requestId);
  return ok(r.data.movimentos, { requestId, meta: { cursor: r.data.proximo, has_more: r.data.proximo !== null } });
}
