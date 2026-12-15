/**
 * GET  /api/v1/admin/redes — redes de franquia ativas (central + franqueados) e
 *      as clínicas para escolher, com a rede em que cada uma já está.
 * POST /api/v1/admin/redes — cria a rede com a franqueadora (a CENTRAL).
 *
 * Só admin da plataforma (MFA). Escrita pela função da 0252 (service role).
 * Auditado com `actingAsPlatformAdmin`.
 */
import { type NextRequest } from "next/server";
import { randomUUID } from "node:crypto";

import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { criarRedeSchema } from "@/lib/rede";
import { criarRede, listarRedesAdmin } from "@/lib/rede/server";
import { createAdminClient } from "@/lib/supabase/admin";

import { exigirAdminDaPlataforma, falhaDaRede } from "../_rede-comum";

export const dynamic = "force-dynamic";

export async function GET(): Promise<Response> {
  const requestId = randomUUID();
  const auth = await exigirAdminDaPlataforma(requestId);
  if (!auth.ok) return auth.response;
  const r = await listarRedesAdmin(createAdminClient());
  if (!r.ok) return fail("internal_error", "Falha ao carregar as redes.", 500, { requestId });
  return ok(r.data, { requestId });
}

export async function POST(req: NextRequest): Promise<Response> {
  const requestId = randomUUID();
  const auth = await exigirAdminDaPlataforma(requestId);
  if (!auth.ok) return auth.response;
  const corpo = criarRedeSchema.safeParse(await req.json().catch(() => null));
  if (!corpo.success) {
    return fail("validation_failed", corpo.error.issues[0]?.message ?? "Informe o nome e a franqueadora.", 400, { requestId });
  }

  const r = await criarRede(createAdminClient(), corpo.data, auth.ctx.user.id);
  if (!r.ok) return falhaDaRede(r.error, requestId);
  void audit({
    action: "network.created",
    actorUserId: auth.ctx.user.id,
    actingAsPlatformAdmin: true,
    bypassedRls: true,
    organizationId: corpo.data.franqueadora_id,
    resourceType: "org_network",
    resourceId: r.data.id,
    requestId,
    metadata: { nome: corpo.data.nome, franqueadora_id: corpo.data.franqueadora_id },
  });
  return ok(r.data, { requestId, status: 201 });
}
