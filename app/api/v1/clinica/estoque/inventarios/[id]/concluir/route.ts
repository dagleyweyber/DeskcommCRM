/**
 * POST /api/v1/clinica/estoque/inventarios/[id]/concluir — fecha a contagem e
 * lança um movimento `inventario` por linha com diferença (R-EST-07: nunca
 * sobrescreve saldo). Gerente+: `estoque.inventario`. Auditado.
 */
import { randomUUID } from "node:crypto";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { MENSAGENS_ESTOQUE, concluirInventario } from "@/lib/clinica/estoque/server";
import { createClient } from "@/lib/supabase/server";

import { exigirClinica, falhaDoBanco } from "../../../../_gate";

export const dynamic = "force-dynamic";

export async function POST(_req: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const requestId = randomUUID();
  const { id: inventarioId } = await params;
  const gate = await exigirClinica({ acao: "estoque.inventario", modulo: "clinica_estoque", requestId, recurso: "estoque_inventarios" });
  if (!gate.ok) return gate.response;
  if (!z.uuid().safeParse(inventarioId).success) return fail("not_found", "Inventário não encontrado.", 404, { requestId });

  const r = await concluirInventario(await createClient(), gate.org.orgId, inventarioId);
  if (!r.ok) return falhaDoBanco(r.error, requestId, MENSAGENS_ESTOQUE);
  await audit({
    action: "estoque.inventory_concluded",
    organizationId: gate.org.orgId,
    actorUserId: gate.user.id,
    resourceType: "estoque_inventario",
    resourceId: inventarioId,
    requestId,
    metadata: { ajustes: r.data.ajustes, contados: r.data.contados, sem_contagem: r.data.sem_contagem, diferenca_cents: r.data.diferenca_cents },
  });
  return ok(r.data, { requestId });
}
