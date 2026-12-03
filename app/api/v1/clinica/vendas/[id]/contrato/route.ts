/**
 * GET  /api/v1/clinica/vendas/[id]/contrato — contratos da venda (o vivo e os
 *      cancelados, mais novo primeiro).
 * POST /api/v1/clinica/vendas/[id]/contrato — gera o contrato a partir de uma
 *      versão PUBLICADA (`{ versao_id }`). Atendente+: `contrato.gerar`.
 *
 * O PDF é gerado aqui (servidor), vai para o bucket privado `contratos` com nome
 * = SHA-256, e o banco registra (fn_clinica_registrar_contrato) conferindo que o
 * arquivo existe. Gerar de novo antes do envio cancela o anterior.
 */
import { randomUUID } from "node:crypto";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { gerarContratoSchema } from "@/lib/clinica/contratos";
import { MENSAGENS_CONTRATO, gerarContrato, listarContratosDaVenda } from "@/lib/clinica/contratos/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";

import { exigirClinica, falhaDoBanco, lerCorpo } from "../../../_gate";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export async function GET(_req: Request, { params }: Ctx): Promise<Response> {
  const requestId = randomUUID();
  const { id } = await params;
  const gate = await exigirClinica({ acao: "pacote.ver", modulo: "clinica_pacotes", requestId, recurso: "clinica_contratos" });
  if (!gate.ok) return gate.response;
  if (!z.uuid().safeParse(id).success) return fail("not_found", "Venda não encontrada.", 404, { requestId });

  const r = await listarContratosDaVenda(await createClient(), gate.org.orgId, id);
  if (!r.ok) return falhaDoBanco(r.error, requestId);
  return ok(r.data, { requestId });
}

export async function POST(req: Request, { params }: Ctx): Promise<Response> {
  const requestId = randomUUID();
  const { id } = await params;
  const gate = await exigirClinica({ acao: "contrato.gerar", modulo: "clinica_pacotes", requestId, recurso: "clinica_contratos" });
  if (!gate.ok) return gate.response;
  if (!z.uuid().safeParse(id).success) return fail("not_found", "Venda não encontrada.", 404, { requestId });

  const corpo = await lerCorpo(gerarContratoSchema, req, requestId);
  if (!corpo.ok) return corpo.response;

  const r = await gerarContrato(await createClient(), createAdminClient(), gate.org.orgId, id, corpo.data.versao_id);
  if (!r.ok) return falhaDoBanco(r.error, requestId, MENSAGENS_CONTRATO);

  const contratoId = r.data.id;
  await audit({
    action: "clinica_contrato.generated",
    organizationId: gate.org.orgId,
    actorUserId: gate.user.id,
    resourceType: "clinica_contrato",
    resourceId: contratoId,
    requestId,
    // O PDF tem CPF: gerar implica decifrá-lo para este fim (LGPD).
    metadata: { venda_id: id, versao_id: corpo.data.versao_id, pdf_sha256: r.data.pdf_sha256, cpf_decifrado_para: "contrato" },
  });
  return ok(r.data, { status: 201, requestId });
}
