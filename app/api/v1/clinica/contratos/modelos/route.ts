/**
 * GET  /api/v1/clinica/contratos/modelos — modelos com as versões (`?incluir_arquivados=true`).
 * POST /api/v1/clinica/contratos/modelos — cria modelo + versão 1 em rascunho
 *      (gerente: `contrato_modelo.editar`). Publicar é rota própria, só do dono.
 */
import { randomUUID } from "node:crypto";

import { ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { rascunhoContratoSchema } from "@/lib/clinica/contratos";
import { MENSAGENS_CONTRATO, listarModelosContrato, salvarRascunhoContrato } from "@/lib/clinica/contratos/server";
import { createClient } from "@/lib/supabase/server";

import { exigirClinica, falhaDoBanco, lerCorpo } from "../../_gate";

export const dynamic = "force-dynamic";

export async function GET(req: Request): Promise<Response> {
  const requestId = randomUUID();
  const gate = await exigirClinica({
    acao: "pacote.ver",
    modulo: "clinica_pacotes",
    requestId,
    recurso: "clinica_contrato_modelos",
  });
  if (!gate.ok) return gate.response;

  const incluirArquivados = new URL(req.url).searchParams.get("incluir_arquivados") === "true";
  const r = await listarModelosContrato(await createClient(), gate.org.orgId, { incluirArquivados });
  if (!r.ok) return falhaDoBanco(r.error, requestId);
  return ok(r.data, { requestId });
}

export async function POST(req: Request): Promise<Response> {
  const requestId = randomUUID();
  const gate = await exigirClinica({
    acao: "contrato_modelo.editar",
    modulo: "clinica_pacotes",
    requestId,
    recurso: "clinica_contrato_modelos",
  });
  if (!gate.ok) return gate.response;

  const corpo = await lerCorpo(rascunhoContratoSchema, req, requestId);
  if (!corpo.ok) return corpo.response;

  const r = await salvarRascunhoContrato(await createClient(), gate.org.orgId, null, corpo.data);
  if (!r.ok) return falhaDoBanco(r.error, requestId, MENSAGENS_CONTRATO);

  const modeloId = r.data.modelo_id;
  await audit({
    action: "clinica_contrato_modelo.draft_saved",
    organizationId: gate.org.orgId,
    actorUserId: gate.user.id,
    resourceType: "clinica_contrato_modelo",
    resourceId: modeloId,
    requestId,
    metadata: { nome: corpo.data.nome, versao: r.data.versao, novo: true },
  });
  return ok(r.data, { status: 201, requestId });
}
