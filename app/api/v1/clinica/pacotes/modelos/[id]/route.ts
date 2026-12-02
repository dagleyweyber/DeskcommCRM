/**
 * GET   /api/v1/clinica/pacotes/modelos/[id] — um modelo com itens.
 * PATCH /api/v1/clinica/pacotes/modelos/[id] — substitui dados + itens
 *       (`dados`) e/ou arquiva/restaura (`arquivado`). Vendas já feitas não
 *       mudam: guardam cópia do modelo (R-PAC-10).
 */
import { randomUUID } from "node:crypto";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { pacoteModeloPatchSchema } from "@/lib/clinica/catalogo";
import { arquivarModelo, lerModelo, salvarModelo } from "@/lib/clinica/catalogo/server";
import { createClient } from "@/lib/supabase/server";

import { exigirClinica, falhaDoBanco, lerCorpo } from "../../../_gate";

export const dynamic = "force-dynamic";

const naoEncontrado = (requestId: string) => fail("not_found", "Pacote não encontrado.", 404, { requestId });

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const requestId = randomUUID();
  const { id } = await params;
  const gate = await exigirClinica({
    acao: "pacote.ver",
    modulo: "clinica_pacotes",
    requestId,
    recurso: "clinica_pacote_modelo",
  });
  if (!gate.ok) return gate.response;
  if (!z.string().uuid().safeParse(id).success) return naoEncontrado(requestId);

  const r = await lerModelo(await createClient(), gate.org.orgId, id);
  if (!r.ok) return falhaDoBanco(r.error, requestId);
  if (!r.data) return naoEncontrado(requestId);
  return ok(r.data, { requestId });
}

export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const requestId = randomUUID();
  const { id } = await params;
  const gate = await exigirClinica({
    acao: "catalogo.editar",
    modulo: "clinica_pacotes",
    requestId,
    recurso: "clinica_pacote_modelo",
  });
  if (!gate.ok) return gate.response;
  if (!z.string().uuid().safeParse(id).success) return naoEncontrado(requestId);

  const corpo = await lerCorpo(pacoteModeloPatchSchema, req, requestId);
  if (!corpo.ok) return corpo.response;

  const sb = await createClient();
  const org = gate.org.orgId;

  // Restaurar ANTES de salvar dados: a função só edita modelo não arquivado.
  if (corpo.data.arquivado === false) {
    const r = await arquivarModelo(sb, org, id, false);
    if (!r.ok) return falhaDoBanco(r.error, requestId, { duplicado: "Já existe um pacote ativo com este nome." });
    if (!r.data) return naoEncontrado(requestId);
  }
  if (corpo.data.dados) {
    const r = await salvarModelo(sb, org, id, corpo.data.dados);
    if (!r.ok) {
      return falhaDoBanco(r.error, requestId, {
        duplicado: "Já existe um pacote ativo com este nome.",
        invalido: "Algum serviço do pacote não pertence a esta clínica ou foi removido.",
      });
    }
  }
  if (corpo.data.arquivado === true) {
    const r = await arquivarModelo(sb, org, id, true);
    if (!r.ok) return falhaDoBanco(r.error, requestId);
    if (!r.data) return naoEncontrado(requestId);
  }

  const modelo = await lerModelo(sb, org, id);
  if (!modelo.ok) return falhaDoBanco(modelo.error, requestId);
  if (!modelo.data) return naoEncontrado(requestId);

  const acao =
    corpo.data.arquivado === true
      ? "clinica_pacote_modelo.archived"
      : corpo.data.arquivado === false && !corpo.data.dados
        ? "clinica_pacote_modelo.restored"
        : "clinica_pacote_modelo.updated";
  await audit({
    action: acao,
    organizationId: org,
    actorUserId: gate.user.id,
    resourceType: "clinica_pacote_modelo",
    resourceId: id,
    requestId,
    metadata: { nome: modelo.data.nome, total_cents: modelo.data.total_cents, itens: modelo.data.itens.length },
  });

  return ok(modelo.data, { requestId });
}
