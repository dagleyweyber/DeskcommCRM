/**
 * PATCH /api/v1/admin/redes/[id] — renomeia a rede. Só admin da plataforma.
 */
import { type NextRequest } from "next/server";
import { randomUUID } from "node:crypto";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { renomearRedeSchema } from "@/lib/rede";
import { renomearRede } from "@/lib/rede/server";
import { createAdminClient } from "@/lib/supabase/admin";

import { exigirAdminDaPlataforma, falhaDaRede } from "../../_rede-comum";

export const dynamic = "force-dynamic";

export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const requestId = randomUUID();
  const { id } = await params;
  const auth = await exigirAdminDaPlataforma(requestId);
  if (!auth.ok) return auth.response;
  if (!z.uuid().safeParse(id).success) return fail("not_found", "Rede não encontrada.", 404, { requestId });
  const corpo = renomearRedeSchema.safeParse(await req.json().catch(() => null));
  if (!corpo.success) return fail("validation_failed", corpo.error.issues[0]?.message ?? "Nome inválido.", 400, { requestId });

  const r = await renomearRede(createAdminClient(), id, corpo.data.nome);
  if (!r.ok) return falhaDaRede(r.error, requestId);
  void audit({
    action: "network.renamed",
    actorUserId: auth.ctx.user.id,
    actingAsPlatformAdmin: true,
    bypassedRls: true,
    resourceType: "org_network",
    resourceId: id,
    requestId,
    metadata: { nome: corpo.data.nome },
  });
  return ok({ id, nome: corpo.data.nome }, { requestId });
}
