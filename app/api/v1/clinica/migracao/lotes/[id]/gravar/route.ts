/**
 * POST /api/v1/clinica/migracao/lotes/[id]/gravar — grava os pacotes do lote,
 * tudo numa transação. O banco reconfere cada item e pula os com bloqueio.
 */
import { randomUUID } from "node:crypto";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { MENSAGENS_MIGRACAO, gravarLote } from "@/lib/clinica/migracao/server";
import { createClient } from "@/lib/supabase/server";

import { exigirClinica, falhaDoBanco } from "../../../../_gate";

export const dynamic = "force-dynamic";

export async function POST(_req: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const requestId = randomUUID();
  const { id } = await params;
  const gate = await exigirClinica({ acao: "migracao.importar", modulo: "clinica_pacotes", requestId, recurso: "clinica_migracao" });
  if (!gate.ok) return gate.response;
  if (!z.uuid().safeParse(id).success) return fail("not_found", "Migração não encontrada.", 404, { requestId });

  const r = await gravarLote(await createClient(), gate.org.orgId, id);
  if (!r.ok) return falhaDoBanco(r.error, requestId, MENSAGENS_MIGRACAO);

  const loteId = id;
  await audit({
    action: "clinica_migracao.recorded",
    organizationId: gate.org.orgId,
    actorUserId: gate.user.id,
    resourceType: "clinica_migracao",
    resourceId: loteId,
    requestId,
    metadata: r.data,
  });
  return ok(r.data, { requestId });
}
