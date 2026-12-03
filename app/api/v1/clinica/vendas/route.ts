/**
 * GET  /api/v1/clinica/vendas — vendas da org (`?status=`, `?contact_id=`).
 * POST /api/v1/clinica/vendas — cria a venda (atendente+: `venda.criar`).
 *
 * O corpo traz só ESCOLHAS (itens, quantidades, desconto, pagamentos): preço,
 * rateio do desconto, limite por papel e estado saem de `fn_clinica_criar_venda`
 * (migration 0229). Idempotente pelo `idempotency_key` do corpo, no banco — o
 * reenvio devolve a mesma venda (200) em vez de criar outra.
 */
import { randomUUID } from "node:crypto";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { STATUS_VENDA, vendaInputSchema } from "@/lib/clinica/vendas";
import { MENSAGENS_VENDA, criarVenda, listarVendas } from "@/lib/clinica/vendas/server";
import { cpfCifragemDisponivel } from "@/lib/contacts/cpf";
import { createClient } from "@/lib/supabase/server";

import { exigirClinica, falhaDoBanco, lerCorpo } from "../_gate";

export const dynamic = "force-dynamic";

const filtroSchema = z.object({
  status: z.enum(STATUS_VENDA).optional(),
  contact_id: z.uuid().optional(),
});

export async function GET(req: Request): Promise<Response> {
  const requestId = randomUUID();
  const gate = await exigirClinica({
    acao: "pacote.ver",
    modulo: "clinica_pacotes",
    requestId,
    recurso: "clinica_vendas",
  });
  if (!gate.ok) return gate.response;

  const params = new URL(req.url).searchParams;
  const filtro = filtroSchema.safeParse({
    status: params.get("status") ?? undefined,
    contact_id: params.get("contact_id") ?? undefined,
  });
  if (!filtro.success) return fail("validation_failed", "Filtro inválido.", 422, { requestId });

  const r = await listarVendas(await createClient(), gate.org.orgId, {
    status: filtro.data.status,
    contactId: filtro.data.contact_id,
  });
  if (!r.ok) return falhaDoBanco(r.error, requestId);
  return ok(r.data, { requestId });
}

export async function POST(req: Request): Promise<Response> {
  const requestId = randomUUID();
  const gate = await exigirClinica({
    acao: "venda.criar",
    modulo: "clinica_pacotes",
    requestId,
    recurso: "clinica_vendas",
  });
  if (!gate.ok) return gate.response;

  const corpo = await lerCorpo(vendaInputSchema, req, requestId);
  if (!corpo.ok) return corpo.response;

  if (corpo.data.documento?.cpf && !cpfCifragemDisponivel()) {
    return fail(
      "cpf_encryption_unavailable",
      "O cadastro de CPF não está configurado nesta instalação (CPF_ENCRYPTION_KEY).",
      503,
      { requestId },
    );
  }

  const r = await criarVenda(await createClient(), gate.org.orgId, corpo.data);
  if (!r.ok) return falhaDoBanco(r.error, requestId, MENSAGENS_VENDA);

  const vendaId = r.data.id;
  if (r.data.ja_existia) return ok(r.data, { status: 200, requestId });

  await audit({
    action: "clinica_venda.created",
    organizationId: gate.org.orgId,
    actorUserId: gate.user.id,
    resourceType: "clinica_venda",
    resourceId: vendaId,
    requestId,
    metadata: {
      status: r.data.status,
      contact_id: corpo.data.contact_id,
      itens: corpo.data.itens.length,
      desconto: corpo.data.desconto ?? null,
      gravou_documento: !!corpo.data.documento?.cpf || !!corpo.data.documento?.nascimento,
    },
  });

  return ok(r.data, { status: 201, requestId });
}
