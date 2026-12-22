/**
 * Pausar e reativar agente — a regra num lugar só.
 *
 * Antes, a server action da lista e a rota REST tinham cada uma a sua cópia de
 * "pausar", e as duas zeravam `published_version_id` sem deixar rastro de QUAL versão
 * estava no ar. Para mcp_agent isso fazia a tela de edição abrir vazia e impedia a
 * reativação (o botão ficava desligado). Agora a pausa lembra a versão em
 * `ai_agents.paused_version_id` (migration 0248) e a reativação a republica.
 *
 * O runtime não muda: dispatcher e agent-engine só leem `published_version_id`.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { publishAgentVersion } from "./publish";

export type PauseResult =
  | { ok: true; previousVersionId: string | null }
  | { ok: false; error: "not_found" | "agent_archived" | "internal_error"; message?: string };

export type ResumeResult =
  | { ok: true; versionId: string | null }
  | {
      ok: false;
      error: "not_found" | "agent_archived" | "nothing_to_resume" | "publish_failed" | "internal_error";
      /** Código do publish (credential_not_validated, channel_session_offline...). */
      code?: string;
      message?: string;
    };

interface AgentState {
  id: string;
  kind: string | null;
  is_active: boolean;
  archived_at: string | null;
  published_version_id: string | null;
  paused_version_id: string | null;
}

async function loadAgent(
  admin: SupabaseClient,
  orgId: string,
  agentId: string,
): Promise<AgentState | null> {
  const { data } = await admin
    .from("ai_agents")
    .select("id, kind, is_active, archived_at, published_version_id, paused_version_id")
    .eq("id", agentId)
    .eq("organization_id", orgId)
    .maybeSingle();
  return (data as AgentState | null) ?? null;
}

export async function pauseAgent(
  admin: SupabaseClient,
  params: { orgId: string; agentId: string },
): Promise<PauseResult> {
  const { orgId, agentId } = params;
  const agent = await loadAgent(admin, orgId, agentId);
  if (!agent) return { ok: false, error: "not_found" };
  if (agent.archived_at) return { ok: false, error: "agent_archived" };

  const now = new Date().toISOString();
  const previousVersionId = agent.published_version_id;

  const updates: Record<string, unknown> = { updated_at: now, published_version_id: null };
  // Já pausado (sem versão no ar): preserva o que já estava guardado em vez de apagar.
  updates.paused_version_id = previousVersionId ?? agent.paused_version_id;
  // rag_bot legado: o "no ar" também depende de is_active.
  if (agent.kind !== "mcp_agent") updates.is_active = false;

  // O ponteiro vai ANTES do status da versão: se o segundo passo falhar, o agente já
  // está pausado e lembrando a versão (estado consistente); o contrário deixaria uma
  // versão "superseded" sem ninguém apontar para ela.
  const { error } = await admin
    .from("ai_agents")
    .update(updates)
    .eq("id", agentId)
    .eq("organization_id", orgId);
  if (error) return { ok: false, error: "internal_error", message: error.message };

  if (previousVersionId) {
    await admin
      .from("ai_agent_versions")
      .update({ status: "superseded", superseded_at: now })
      .eq("id", previousVersionId)
      .eq("organization_id", orgId)
      .eq("status", "published");
  }

  return { ok: true, previousVersionId };
}

export async function resumeAgent(
  admin: SupabaseClient,
  params: { orgId: string; agentId: string },
): Promise<ResumeResult> {
  const { orgId, agentId } = params;
  const agent = await loadAgent(admin, orgId, agentId);
  if (!agent) return { ok: false, error: "not_found" };
  if (agent.archived_at) return { ok: false, error: "agent_archived" };

  if (agent.kind !== "mcp_agent") {
    const { error } = await admin
      .from("ai_agents")
      .update({ is_active: true, updated_at: new Date().toISOString() })
      .eq("id", agentId)
      .eq("organization_id", orgId);
    if (error) return { ok: false, error: "internal_error", message: error.message };
    return { ok: true, versionId: null };
  }

  // Já está no ar: reativar é um no-op, não um erro (duplo clique, aba desatualizada).
  if (agent.published_version_id) {
    return { ok: true, versionId: agent.published_version_id };
  }
  if (!agent.paused_version_id) return { ok: false, error: "nothing_to_resume" };

  // Republica pelo mesmo caminho de toda publicação: valida credencial, número de
  // WhatsApp conectado e modelo. A trigger da 0248 limpa paused_version_id.
  const published = await publishAgentVersion(admin, {
    orgId,
    agentId,
    versionId: agent.paused_version_id,
  });
  if (!published.ok) {
    return { ok: false, error: "publish_failed", code: published.code, message: published.message };
  }
  return { ok: true, versionId: published.version_id };
}
