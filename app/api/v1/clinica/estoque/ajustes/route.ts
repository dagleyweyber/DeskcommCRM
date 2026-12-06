/**
 * POST /api/v1/clinica/estoque/ajustes — ajuste (±) ou perda (−) com motivo
 * obrigatório (R-EST-07: correção é movimento novo, nunca edição). Saída manual
 * não deixa o saldo negativo. Gerente+: `estoque.ajustar`. Idempotente pelo
 * `idempotency_key` do corpo, no banco. Auditado.
 */
import { randomUUID } from "node:crypto";

import { ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { ajusteEstoqueSchema } from "@/lib/clinica/estoque";
import { MENSAGENS_ESTOQUE, ajustarEstoque } from "@/lib/clinica/estoque/server";
import { createClient } from "@/lib/supabase/server";

import { exigirClinica, falhaDoBanco, lerCorpo } from "../../_gate";

export const dynamic = "force-dynamic";

export async function POST(req: Request): Promise<Response> {
  const requestId = randomUUID();
  const gate = await exigirClinica({ acao: "estoque.ajustar", modulo: "clinica_estoque", requestId, recurso: "estoque_movimentos" });
  if (!gate.ok) return gate.response;

  const corpo = await lerCorpo(ajusteEstoqueSchema, req, requestId);
  if (!corpo.ok) return corpo.response;

  const r = await ajustarEstoque(await createClient(), gate.org.orgId, corpo.data);
  if (!r.ok) return falhaDoBanco(r.error, requestId, MENSAGENS_ESTOQUE);

  if (!r.data.ja_existia) {
    await audit({
      action: "estoque.adjusted",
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
