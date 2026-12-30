/**
 * POST   /api/v1/admin/redes/[id]/membros — põe a empresa na rede como franqueado
 *        ({ organization_id, mover? }: `mover` tira de outra rede na mesma transação).
 * DELETE /api/v1/admin/redes/[id]/membros?org=<id> — tira o franqueado da rede
 *        (histórico: a participação fica com data de saída). Pedido de
 *        transferência em andamento trava a saída.
 * Só admin da plataforma (MFA). Auditado.
 */
import { type NextRequest } from "next/server";
import { randomUUID } from "node:crypto";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { incluirNaRedeSchema } from "@/lib/rede";
import { incluirNaRede, tirarDaRede } from "@/lib/rede/server";
import { createAdminClient } from "@/lib/supabase/admin";

import { exigirAdminDaPlataforma, falhaDaRede } from "../../../_rede-comum";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const requestId = randomUUID();
  const { id } = await params;
  const auth = await exigirAdminDaPlataforma(requestId);
  if (!auth.ok) return auth.response;
  if (!z.uuid().safeParse(id).success) return fail("not_found", "Rede não encontrada.", 404, { requestId });
  const corpo = incluirNaRedeSchema.safeParse(await req.json().catch(() => null));
  if (!corpo.success) return fail("validation_failed", "Escolha a empresa.", 400, { requestId });

  const r = await incluirNaRede(createAdminClient(), id, corpo.data.organization_id, auth.ctx.user.id, corpo.data.mover);
  if (!r.ok) return falhaDaRede(r.error, requestId);
  if (!r.data.ja_estava) {
    void audit({
      action: "network.member_added",
      actorUserId: auth.ctx.user.id,
      actingAsPlatformAdmin: true,
      bypassedRls: true,
      organizationId: corpo.data.organization_id,
      resourceType: "org_network",
      resourceId: id,
      requestId,
      metadata: { papel: "franchisee", saiu_de: r.data.saiu_de ?? null },
    });
  }
  return ok(r.data, { requestId, status: r.data.ja_estava ? 200 : 201 });
}

export async function DELETE(req: NextRequest, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const requestId = randomUUID();
  const { id } = await params;
  const auth = await exigirAdminDaPlataforma(requestId);
  if (!auth.ok) return auth.response;
  const org = req.nextUrl.searchParams.get("org") ?? "";
  if (!z.uuid().safeParse(id).success || !z.uuid().safeParse(org).success) {
    return fail("not_found", "Rede ou empresa não encontrada.", 404, { requestId });
  }

  const r = await tirarDaRede(createAdminClient(), id, org, auth.ctx.user.id);
  if (!r.ok) return falhaDaRede(r.error, requestId);
  void audit({
    action: "network.member_removed",
    actorUserId: auth.ctx.user.id,
    actingAsPlatformAdmin: true,
    bypassedRls: true,
    organizationId: org,
    resourceType: "org_network",
    resourceId: id,
    requestId,
  });
  return ok({ id, organization_id: org, removido: true }, { requestId });
}
