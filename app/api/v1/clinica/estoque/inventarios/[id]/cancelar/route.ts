/**
 * POST /api/v1/clinica/estoque/inventarios/[id]/cancelar — cancela a contagem em
 * aberto (nada foi lançado no estoque). Gerente+: `estoque.inventario`, com
 * motivo. Auditado.
 */
import { randomUUID } from "node:crypto";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { cancelarInventarioSchema } from "@/lib/clinica/estoque";
import { MENSAGENS_ESTOQUE, cancelarInventario } from "@/lib/clinica/estoque/server";
import { createClient } from "@/lib/supabase/server";

import { exigirClinica, falhaDoBanco, lerCorpo } from "../../../../_gate";

export const dynamic = "force-dynamic";

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const requestId = randomUUID();
  const { id: inventarioId } = await params;
  const gate = await exigirClinica({ acao: "estoque.inventario", modulo: "clinica_estoque", requestId, recurso: "estoque_inventarios" });
  if (!gate.ok) return gate.response;
  if (!z.uuid().safeParse(inventarioId).success) return fail("not_found", "Inventário não encontrado.", 404, { requestId });
  const corpo = await lerCorpo(cancelarInventarioSchema, req, requestId);
  if (!corpo.ok) return corpo.response;

  const r = await cancelarInventario(await createClient(), gate.org.orgId, inventarioId, corpo.data.motivo);
  if (!r.ok) return falhaDoBanco(r.error, requestId, MENSAGENS_ESTOQUE);
  await audit({
    action: "estoque.inventory_cancelled",
    organizationId: gate.org.orgId,
    actorUserId: gate.user.id,
    resourceType: "estoque_inventario",
    resourceId: inventarioId,
    requestId,
    metadata: { motivo: corpo.data.motivo },
  });
  return ok(r.data, { requestId });
}
