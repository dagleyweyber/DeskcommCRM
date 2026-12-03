/**
 * GET   /api/v1/clinica/contratos/modelos/[id] — modelo com todas as versões.
 * PUT   /api/v1/clinica/contratos/modelos/[id] — salva o RASCUNHO (abre a próxima
 *       versão se só houver publicadas). Gerente: `contrato_modelo.editar`.
 * PATCH /api/v1/clinica/contratos/modelos/[id] — arquiva/restaura (`{ arquivado }`).
 * Sem DELETE: versão publicada é imutável e contratos apontam para ela.
 */
import { randomUUID } from "node:crypto";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { modeloContratoPatchSchema, rascunhoContratoSchema } from "@/lib/clinica/contratos";
import {
  MENSAGENS_CONTRATO,
  arquivarModeloContrato,
  lerModeloContrato,
  salvarRascunhoContrato,
} from "@/lib/clinica/contratos/server";
import { createClient } from "@/lib/supabase/server";

import { exigirClinica, falhaDoBanco, lerCorpo } from "../../../_gate";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };
const naoEncontrado = (requestId: string) => fail("not_found", "Modelo não encontrado.", 404, { requestId });

export async function GET(_req: Request, { params }: Ctx): Promise<Response> {
  const requestId = randomUUID();
  const { id } = await params;
  const gate = await exigirClinica({ acao: "pacote.ver", modulo: "clinica_pacotes", requestId, recurso: "clinica_contrato_modelo" });
  if (!gate.ok) return gate.response;
  if (!z.uuid().safeParse(id).success) return naoEncontrado(requestId);

  const r = await lerModeloContrato(await createClient(), gate.org.orgId, id);
  if (!r.ok) return falhaDoBanco(r.error, requestId);
  if (!r.data) return naoEncontrado(requestId);
  return ok(r.data, { requestId });
}

export async function PUT(req: Request, { params }: Ctx): Promise<Response> {
  const requestId = randomUUID();
  const { id } = await params;
  const gate = await exigirClinica({
    acao: "contrato_modelo.editar",
    modulo: "clinica_pacotes",
    requestId,
    recurso: "clinica_contrato_modelo",
  });
  if (!gate.ok) return gate.response;
  if (!z.uuid().safeParse(id).success) return naoEncontrado(requestId);

  const corpo = await lerCorpo(rascunhoContratoSchema, req, requestId);
  if (!corpo.ok) return corpo.response;

  const r = await salvarRascunhoContrato(await createClient(), gate.org.orgId, id, corpo.data);
  if (!r.ok) return falhaDoBanco(r.error, requestId, MENSAGENS_CONTRATO);

  const modeloId = r.data.modelo_id;
  await audit({
    action: "clinica_contrato_modelo.draft_saved",
    organizationId: gate.org.orgId,
    actorUserId: gate.user.id,
    resourceType: "clinica_contrato_modelo",
    resourceId: modeloId,
    requestId,
    metadata: { nome: corpo.data.nome, versao: r.data.versao },
  });
  return ok(r.data, { requestId });
}

export async function PATCH(req: Request, { params }: Ctx): Promise<Response> {
  const requestId = randomUUID();
  const { id } = await params;
  const gate = await exigirClinica({
    acao: "contrato_modelo.editar",
    modulo: "clinica_pacotes",
    requestId,
    recurso: "clinica_contrato_modelo",
  });
  if (!gate.ok) return gate.response;
  if (!z.uuid().safeParse(id).success) return naoEncontrado(requestId);

  const corpo = await lerCorpo(modeloContratoPatchSchema, req, requestId);
  if (!corpo.ok) return corpo.response;

  const r = await arquivarModeloContrato(await createClient(), gate.org.orgId, id, corpo.data.arquivado);
  if (!r.ok) return falhaDoBanco(r.error, requestId, MENSAGENS_CONTRATO);
  if (!r.data) return naoEncontrado(requestId);

  const modeloId = id;
  await audit({
    action: corpo.data.arquivado ? "clinica_contrato_modelo.archived" : "clinica_contrato_modelo.restored",
    organizationId: gate.org.orgId,
    actorUserId: gate.user.id,
    resourceType: "clinica_contrato_modelo",
    resourceId: modeloId,
    requestId,
  });
  return ok({ id: modeloId, arquivado: corpo.data.arquivado }, { requestId });
}
