/**
 * POST /api/v1/clinica/estoque/inventarios/[id]/contagem — grava contagens (e
 * lotes achados). Atendente+: `estoque.contar`. O banco fotografa o saldo do
 * sistema no mesmo instante; recontar substitui. Auditado.
 */
import { randomUUID } from "node:crypto";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { contagemInventarioSchema } from "@/lib/clinica/estoque";
import { MENSAGENS_ESTOQUE, contarInventario } from "@/lib/clinica/estoque/server";
import { createClient } from "@/lib/supabase/server";

import { exigirClinica, falhaDoBanco, lerCorpo } from "../../../../_gate";

export const dynamic = "force-dynamic";

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const requestId = randomUUID();
  const { id: inventarioId } = await params;
  const gate = await exigirClinica({ acao: "estoque.contar", modulo: "clinica_estoque", requestId, recurso: "estoque_inventarios" });
  if (!gate.ok) return gate.response;
  if (!z.uuid().safeParse(inventarioId).success) return fail("not_found", "Inventário não encontrado.", 404, { requestId });
  const corpo = await lerCorpo(contagemInventarioSchema, req, requestId);
  if (!corpo.ok) return corpo.response;

  const r = await contarInventario(await createClient(), gate.org.orgId, inventarioId, corpo.data);
  if (!r.ok) return falhaDoBanco(r.error, requestId, MENSAGENS_ESTOQUE);
  await audit({
    action: "estoque.inventory_counted",
    organizationId: gate.org.orgId,
    actorUserId: gate.user.id,
    resourceType: "estoque_inventario",
    resourceId: inventarioId,
    requestId,
    metadata: { linhas: r.data.linhas, itens: corpo.data.itens, novos_lotes: corpo.data.novos_lotes },
  });
  return ok(r.data, { requestId });
}
