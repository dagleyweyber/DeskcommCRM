/**
 * GET  /api/v1/clinica/estoque/inventarios — os 20 inventários mais recentes,
 *      com total de linhas e quantas já foram contadas. `estoque.ver`.
 * POST /api/v1/clinica/estoque/inventarios — abre um inventário (geral, ou dos
 *      produtos escolhidos). Gerente+: `estoque.inventario`. Um em contagem por
 *      vez. Idempotente pelo `idempotency_key`. Auditado.
 */
import { randomUUID } from "node:crypto";

import { ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { abrirInventarioSchema } from "@/lib/clinica/estoque";
import { MENSAGENS_ESTOQUE, abrirInventario, listarInventarios } from "@/lib/clinica/estoque/server";
import { createClient } from "@/lib/supabase/server";

import { exigirClinica, falhaDoBanco, lerCorpo } from "../../_gate";

export const dynamic = "force-dynamic";

export async function GET(): Promise<Response> {
  const requestId = randomUUID();
  const gate = await exigirClinica({ acao: "estoque.ver", modulo: "clinica_estoque", requestId, recurso: "estoque_inventarios" });
  if (!gate.ok) return gate.response;
  const r = await listarInventarios(await createClient(), gate.org.orgId);
  if (!r.ok) return falhaDoBanco(r.error, requestId);
  return ok(r.data, { requestId });
}

export async function POST(req: Request): Promise<Response> {
  const requestId = randomUUID();
  const gate = await exigirClinica({ acao: "estoque.inventario", modulo: "clinica_estoque", requestId, recurso: "estoque_inventarios" });
  if (!gate.ok) return gate.response;
  const corpo = await lerCorpo(abrirInventarioSchema, req, requestId);
  if (!corpo.ok) return corpo.response;

  const r = await abrirInventario(await createClient(), gate.org.orgId, corpo.data);
  if (!r.ok) return falhaDoBanco(r.error, requestId, MENSAGENS_ESTOQUE);
  if (!r.data.ja_existia) {
    const inventarioId = r.data.id;
    await audit({
      action: "estoque.inventory_opened",
      organizationId: gate.org.orgId,
      actorUserId: gate.user.id,
      resourceType: "estoque_inventario",
      resourceId: inventarioId,
      requestId,
      metadata: { numero: r.data.numero, itens: r.data.itens, produtos_escolhidos: corpo.data.produto_ids?.length ?? null },
    });
  }
  return ok(r.data, { requestId, status: r.data.ja_existia ? 200 : 201 });
}
