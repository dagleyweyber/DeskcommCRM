/**
 * POST /api/v1/clinica/migracao/lotes/[id]/desfazer — cancela os pacotes do
 * lote (movimento de cancelamento; nada é apagado). Recusa se algum pacote já
 * foi usado no CRM. Motivo obrigatório.
 */
import { randomUUID } from "node:crypto";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { desfazerLoteSchema } from "@/lib/clinica/migracao";
import { MENSAGENS_MIGRACAO, desfazerLote } from "@/lib/clinica/migracao/server";
import { createClient } from "@/lib/supabase/server";

import { exigirClinica, falhaDoBanco, lerCorpo } from "../../../../_gate";

export const dynamic = "force-dynamic";

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const requestId = randomUUID();
  const { id } = await params;
  const gate = await exigirClinica({ acao: "migracao.importar", modulo: "clinica_pacotes", requestId, recurso: "clinica_migracao" });
  if (!gate.ok) return gate.response;
  if (!z.uuid().safeParse(id).success) return fail("not_found", "Migração não encontrada.", 404, { requestId });

  const corpo = await lerCorpo(desfazerLoteSchema, req, requestId);
  if (!corpo.ok) return corpo.response;

  const r = await desfazerLote(await createClient(), gate.org.orgId, id, corpo.data.motivo);
  if (!r.ok) return falhaDoBanco(r.error, requestId, MENSAGENS_MIGRACAO);

  const loteId = id;
  await audit({
    action: "clinica_migracao.undone",
    organizationId: gate.org.orgId,
    actorUserId: gate.user.id,
    resourceType: "clinica_migracao",
    resourceId: loteId,
    requestId,
    metadata: { motivo: corpo.data.motivo, ...r.data },
  });
  return ok(r.data, { requestId });
}
