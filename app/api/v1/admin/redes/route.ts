/**
 * GET  /api/v1/admin/redes — redes de franquia ativas (central + franqueados) e
 *      as empresas para escolher, com a rede em que cada uma já está.
 * POST /api/v1/admin/redes — cria a rede. Duas formas:
 *        { nome, nova_central: { nome, responsavel_email? } } — RECOMENDADO: cria
 *          a empresa da franqueadora (estoque ligado) e a rede, numa transação
 *          (0254); o responsável recebe convite de administrador;
 *        { nome, franqueadora_id } — usa uma empresa que já existe (0252).
 *
 * Só admin da plataforma (MFA). Auditado com `actingAsPlatformAdmin`.
 */
import { type NextRequest } from "next/server";
import { randomUUID } from "node:crypto";

import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { criarRedeSchema } from "@/lib/rede";
import { criarRede, listarRedesAdmin } from "@/lib/rede/server";
import { createAdminClient } from "@/lib/supabase/admin";

import { exigirAdminDaPlataforma, falhaDaRede, registrarCentralCriada, resumoDoConvite } from "../_rede-comum";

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
    return fail("validation_failed", corpo.error.issues[0]?.message ?? "Informe o nome da rede e a central.", 400, { requestId });
  }

  const r = await criarRede(createAdminClient(), corpo.data, auth.ctx.user.id);
  if (!r.ok) return falhaDaRede(r.error, requestId);

  const central = r.data.central_criada;
  const convite =
    central && "nova_central" in corpo.data
      ? await registrarCentralCriada({
          ctx: auth.ctx,
          central,
          nome: corpo.data.nova_central.nome,
          responsavelEmail: corpo.data.nova_central.responsavel_email,
          requestId,
        })
      : null;
  const franqueadora = central ? central.organization_id : "franqueadora_id" in corpo.data ? corpo.data.franqueadora_id : null;

  void audit({
    action: "network.created",
    actorUserId: auth.ctx.user.id,
    actingAsPlatformAdmin: true,
    bypassedRls: true,
    organizationId: franqueadora,
    resourceType: "org_network",
    resourceId: r.data.id,
    requestId,
    metadata: { nome: corpo.data.nome, franqueadora_id: franqueadora, central_nova: Boolean(central) },
  });
  return ok(
    { id: r.data.id, central_id: franqueadora, central_nova: Boolean(central), convite: resumoDoConvite(convite) },
    { requestId, status: 201 },
  );
}
