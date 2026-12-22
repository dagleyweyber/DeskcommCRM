/**
 * POST /api/v1/admin/redes/[id]/central — troca a central (franqueadora) da rede.
 *        { organization_id, antiga_vira_franqueada? } — por uma empresa existente
 *          (livre ou franqueada desta rede);
 *        { nova_central: { nome, responsavel_email? }, antiga_vira_franqueada? } —
 *          cria a empresa da central e troca, numa transação (0254).
 *      A central antiga vira franqueada (padrão) ou sai da rede. Pedido de
 *      transferência em andamento trava a troca.
 * Só admin da plataforma (MFA). Auditado.
 */
import { type NextRequest } from "next/server";
import { randomUUID } from "node:crypto";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { trocarCentralSchema } from "@/lib/rede";
import { criarCentral, trocarCentral } from "@/lib/rede/server";
import { createAdminClient } from "@/lib/supabase/admin";

import { exigirAdminDaPlataforma, falhaDaRede, registrarCentralCriada, resumoDoConvite } from "../../../_rede-comum";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const requestId = randomUUID();
  const { id } = await params;
  const auth = await exigirAdminDaPlataforma(requestId);
  if (!auth.ok) return auth.response;
  if (!z.uuid().safeParse(id).success) return fail("not_found", "Rede não encontrada.", 404, { requestId });
  const corpo = trocarCentralSchema.safeParse(await req.json().catch(() => null));
  if (!corpo.success) {
    return fail("validation_failed", corpo.error.issues[0]?.message ?? "Escolha a nova central.", 400, { requestId });
  }
  const admin = createAdminClient();
  const ator = auth.ctx.user.id;
  const ficar = corpo.data.antiga_vira_franqueada;

  let novaCentral: string;
  let anterior: string | null = null;
  let convite = null;
  if ("nova_central" in corpo.data) {
    const r = await criarCentral(admin, corpo.data.nova_central.nome, ator, { network_id: id, antiga_vira_franqueada: ficar });
    if (!r.ok) return falhaDaRede(r.error, requestId);
    novaCentral = r.data.organization_id;
    convite = await registrarCentralCriada({
      ctx: auth.ctx,
      central: r.data,
      nome: corpo.data.nova_central.nome,
      responsavelEmail: corpo.data.nova_central.responsavel_email,
      requestId,
    });
  } else {
    const r = await trocarCentral(admin, id, corpo.data.organization_id, ator, ficar);
    if (!r.ok) return falhaDaRede(r.error, requestId);
    novaCentral = corpo.data.organization_id;
    if (r.data.ja_era) return ok({ ja_era: true, central_id: novaCentral, convite: null }, { requestId });
    anterior = r.data.central_anterior;
  }

  void audit({
    action: "network.central_changed",
    actorUserId: ator,
    actingAsPlatformAdmin: true,
    bypassedRls: true,
    organizationId: novaCentral,
    resourceType: "org_network",
    resourceId: id,
    requestId,
    metadata: { central_anterior: anterior, antiga_vira_franqueada: ficar, central_nova: "nova_central" in corpo.data },
  });
  return ok({ ja_era: false, central_id: novaCentral, convite: resumoDoConvite(convite) }, { requestId });
}
