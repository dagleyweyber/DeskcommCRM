/** GET /api/v1/clinica/migracao/lotes/[id] — o lote e seus itens, para conferir (gerente+). */
import { randomUUID } from "node:crypto";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { MENSAGENS_MIGRACAO, lerLote } from "@/lib/clinica/migracao/server";
import { createClient } from "@/lib/supabase/server";

import { exigirClinica, falhaDoBanco } from "../../../_gate";

export const dynamic = "force-dynamic";

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const requestId = randomUUID();
  const { id } = await params;
  const gate = await exigirClinica({ acao: "migracao.importar", modulo: "clinica_pacotes", requestId, recurso: "clinica_migracao" });
  if (!gate.ok) return gate.response;
  if (!z.uuid().safeParse(id).success) return fail("not_found", "Migração não encontrada.", 404, { requestId });

  const r = await lerLote(await createClient(), gate.org.orgId, id);
  if (!r.ok) return falhaDoBanco(r.error, requestId, MENSAGENS_MIGRACAO);
  if (!r.data) return fail("not_found", "Migração não encontrada.", 404, { requestId });
  return ok(r.data, { requestId });
}
