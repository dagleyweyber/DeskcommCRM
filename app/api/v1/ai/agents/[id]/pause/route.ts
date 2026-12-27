/**
 * POST /api/v1/ai/agents/:id/pause (admin)
 *
 * Spec 10 §4.3. Limpa published_version_id (agente não responde gatilhos),
 * mas mantém archived_at=null. A versão que estava no ar vira 'superseded' e fica
 * guardada em paused_version_id, para a reativação (lib/ai/agents/pause.ts).
 */
import { randomUUID } from "node:crypto";
import { type NextRequest } from "next/server";

import { ok, fail } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { requireRole } from "@/lib/auth/require-role";
import { pauseAgent } from "@/lib/ai/agents/pause";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

const UUID_RX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Ctx = { params: Promise<{ id: string }> };

export async function POST(_req: NextRequest, ctx: Ctx): Promise<Response> {
  const requestId = randomUUID();
  const { id } = await ctx.params;
  if (!UUID_RX.test(id)) return fail("invalid_request", "id inválido.", 400, { requestId });

  const authz = await requireRole("admin", { requestId, resource: "ai_agents" });
  if (!authz.ok) return authz.response;
  const { user: authUser, org: activeOrg } = authz;

  const admin = createAdminClient();
  const result = await pauseAgent(admin, { orgId: activeOrg.orgId, agentId: id });
  if (!result.ok) {
    if (result.error === "not_found") return fail("not_found", "Agent não encontrado.", 404, { requestId });
    if (result.error === "agent_archived") return fail("state_conflict", "Agent arquivado.", 409, { requestId });
    return fail("internal_error", "Erro ao pausar agent.", 500, { requestId });
  }
  const previousVersionId = result.previousVersionId;

  void audit({
    action: "ai_agent.paused",
    actorUserId: authUser.id,
    organizationId: activeOrg.orgId,
    resourceType: "ai_agent",
    resourceId: id,
    requestId,
    metadata: { previous_version_id: previousVersionId },
  });

  return ok({ id, published_version_id: null }, { requestId });
}
