/**
 * POST /api/v1/clinica/estoque/entradas — entrada de mercadoria (estoque inicial
 * na primeira vez, depois "entrada"), com custo unitário e lote/validade quando o
 * produto controla lote. Atendente+: `estoque.receber`. Idempotente pelo
 * `idempotency_key` do corpo, no banco. Auditado.
 */
import { randomUUID } from "node:crypto";

import { ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { entradaEstoqueSchema } from "@/lib/clinica/estoque";
import { MENSAGENS_ESTOQUE, registrarEntrada } from "@/lib/clinica/estoque/server";
import { createClient } from "@/lib/supabase/server";

import { exigirClinica, falhaDoBanco, lerCorpo } from "../../_gate";

export const dynamic = "force-dynamic";

export async function POST(req: Request): Promise<Response> {
  const requestId = randomUUID();
  const gate = await exigirClinica({ acao: "estoque.receber", modulo: "clinica_estoque", requestId, recurso: "estoque_movimentos" });
  if (!gate.ok) return gate.response;

  const corpo = await lerCorpo(entradaEstoqueSchema, req, requestId);
  if (!corpo.ok) return corpo.response;

  const r = await registrarEntrada(await createClient(), gate.org.orgId, corpo.data);
  if (!r.ok) return falhaDoBanco(r.error, requestId, MENSAGENS_ESTOQUE);

  if (!r.data.ja_existia) {
    await audit({
      action: "estoque.entry_recorded",
      organizationId: gate.org.orgId,
      actorUserId: gate.user.id,
      resourceType: "estoque_movimento",
      resourceId: r.data.movimento_id,
      requestId,
      metadata: { ...corpo.data, resultado: r.data },
    });
  }
  return ok(r.data, { requestId, status: r.data.ja_existia ? 200 : 201 });
}
