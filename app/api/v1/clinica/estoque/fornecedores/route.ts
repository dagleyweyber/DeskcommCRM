/**
 * GET  /api/v1/clinica/estoque/fornecedores — fornecedores (ativos primeiro). `estoque.ver`.
 * POST /api/v1/clinica/estoque/fornecedores — cadastra. Gerente+: `estoque.compra`. Auditado.
 */
import { randomUUID } from "node:crypto";

import { ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { fornecedorSchema } from "@/lib/clinica/estoque";
import { MENSAGENS_ESTOQUE, listarFornecedores, salvarFornecedor } from "@/lib/clinica/estoque/server";
import { createClient } from "@/lib/supabase/server";

import { exigirClinica, falhaDoBanco, lerCorpo } from "../../_gate";

export const dynamic = "force-dynamic";

export async function GET(): Promise<Response> {
  const requestId = randomUUID();
  const gate = await exigirClinica({ acao: "estoque.ver", modulo: "clinica_estoque", requestId, recurso: "estoque_fornecedores" });
  if (!gate.ok) return gate.response;
  const r = await listarFornecedores(await createClient(), gate.org.orgId);
  if (!r.ok) return falhaDoBanco(r.error, requestId);
  return ok(r.data, { requestId });
}

export async function POST(req: Request): Promise<Response> {
  const requestId = randomUUID();
  const gate = await exigirClinica({ acao: "estoque.compra", modulo: "clinica_estoque", requestId, recurso: "estoque_fornecedores" });
  if (!gate.ok) return gate.response;
  const corpo = await lerCorpo(fornecedorSchema, req, requestId);
  if (!corpo.ok) return corpo.response;

  const r = await salvarFornecedor(await createClient(), gate.org.orgId, null, corpo.data);
  if (!r.ok) return falhaDoBanco(r.error, requestId, MENSAGENS_ESTOQUE);
  const fornecedorId = r.data;
  await audit({
    action: "estoque.supplier_saved",
    organizationId: gate.org.orgId,
    actorUserId: gate.user.id,
    resourceType: "estoque_fornecedor",
    resourceId: fornecedorId,
    requestId,
    metadata: { ...corpo.data },
  });
  return ok({ id: fornecedorId }, { requestId, status: 201 });
}
