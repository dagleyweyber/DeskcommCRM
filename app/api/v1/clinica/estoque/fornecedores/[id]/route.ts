/** PATCH /api/v1/clinica/estoque/fornecedores/[id] — edita ou desativa (`ativo: false`). Gerente+: `estoque.compra`. Auditado. */
import { randomUUID } from "node:crypto";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { fornecedorSchema } from "@/lib/clinica/estoque";
import { MENSAGENS_ESTOQUE, salvarFornecedor } from "@/lib/clinica/estoque/server";
import { createClient } from "@/lib/supabase/server";

import { exigirClinica, falhaDoBanco, lerCorpo } from "../../../_gate";

export const dynamic = "force-dynamic";

export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const requestId = randomUUID();
  const { id } = await params;
  const gate = await exigirClinica({ acao: "estoque.compra", modulo: "clinica_estoque", requestId, recurso: "estoque_fornecedor" });
  if (!gate.ok) return gate.response;
  if (!z.uuid().safeParse(id).success) return fail("not_found", "Fornecedor não encontrado.", 404, { requestId });
  const corpo = await lerCorpo(fornecedorSchema, req, requestId);
  if (!corpo.ok) return corpo.response;

  const r = await salvarFornecedor(await createClient(), gate.org.orgId, id, corpo.data);
  if (!r.ok) return falhaDoBanco(r.error, requestId, MENSAGENS_ESTOQUE);
  await audit({
    action: "estoque.supplier_saved",
    organizationId: gate.org.orgId,
    actorUserId: gate.user.id,
    resourceType: "estoque_fornecedor",
    resourceId: id,
    requestId,
    metadata: { ...corpo.data },
  });
  return ok({ id }, { requestId });
}
