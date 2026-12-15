/**
 * GET  /api/v1/clinica/estoque/transferencias — pedidos de transferência da org,
 *      dos dois lados (os que a loja fez; os que a central recebeu): todos em
 *      andamento + os 50 encerrados mais recentes. `estoque.ver`.
 * POST /api/v1/clinica/estoque/transferencias — a loja faz o pedido à central da
 *      rede (guia com número único por rede). `estoque.pedir_reposicao`.
 *      Idempotente pelo `idempotency_key`. Auditado.
 */
import { randomUUID } from "node:crypto";

import { ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { solicitarTransferenciaSchema } from "@/lib/clinica/estoque";
import {
  MENSAGENS_ESTOQUE,
  MENSAGENS_TRANSFERENCIA,
  listarTransferencias,
  mensagensComDetalhe,
  solicitarTransferencia,
} from "@/lib/clinica/estoque/server";
import { createClient } from "@/lib/supabase/server";

import { exigirClinica, falhaDoBanco, lerCorpo } from "../../_gate";

export const dynamic = "force-dynamic";

export async function GET(): Promise<Response> {
  const requestId = randomUUID();
  const gate = await exigirClinica({ acao: "estoque.ver", modulo: "clinica_estoque", requestId, recurso: "estoque_transferencias" });
  if (!gate.ok) return gate.response;
  const r = await listarTransferencias(await createClient(), gate.org.orgId);
  if (!r.ok) return falhaDoBanco(r.error, requestId);
  return ok(r.data, { requestId });
}

export async function POST(req: Request): Promise<Response> {
  const requestId = randomUUID();
  const gate = await exigirClinica({ acao: "estoque.pedir_reposicao", modulo: "clinica_estoque", requestId, recurso: "estoque_transferencias" });
  if (!gate.ok) return gate.response;
  const corpo = await lerCorpo(solicitarTransferenciaSchema, req, requestId);
  if (!corpo.ok) return corpo.response;

  const r = await solicitarTransferencia(await createClient(), gate.org.orgId, corpo.data);
  if (!r.ok) {
    return falhaDoBanco(r.error, requestId, mensagensComDetalhe(r.error, { ...MENSAGENS_ESTOQUE, ...MENSAGENS_TRANSFERENCIA }));
  }
  if (!r.data.ja_existia) {
    await audit({
      action: "estoque.transfer_requested",
      organizationId: gate.org.orgId,
      actorUserId: gate.user.id,
      resourceType: "estoque_transferencia",
      resourceId: r.data.id,
      requestId,
      metadata: { numero: r.data.numero, itens: corpo.data.itens.length },
    });
  }
  return ok(r.data, { requestId, status: r.data.ja_existia ? 200 : 201 });
}
