import { describe, it, expect, vi, beforeEach } from "vitest";

import { pauseAgent, resumeAgent } from "./pause";

vi.mock("./publish", () => ({ publishAgentVersion: vi.fn() }));
import { publishAgentVersion } from "./publish";

const ORG = "org-1";
const AGENT = "agent-1";

type Update = { table: string; values: Record<string, unknown>; filters: Record<string, unknown> };

/** Admin falso: `select` devolve `row`; cada `update` fica registrado em `updates`. */
function fakeAdmin(row: Record<string, unknown> | null) {
  const updates: Update[] = [];
  const admin = {
    from(table: string) {
      return {
        select: () => ({
          eq: () => ({
            eq: () => ({ maybeSingle: async () => ({ data: row }) }),
          }),
        }),
        update: (values: Record<string, unknown>) => {
          const u: Update = { table, values, filters: {} };
          updates.push(u);
          const chain: Record<string, unknown> = {};
          chain.eq = (k: string, v: unknown) => {
            u.filters[k] = v;
            return chain;
          };
          chain.then = (res: (v: unknown) => unknown) => res({ error: null });
          return chain;
        },
      };
    },
  };
  return { admin: admin as never, updates };
}

const mcp = {
  id: AGENT,
  kind: "mcp_agent",
  is_active: true,
  archived_at: null,
  published_version_id: "v10",
  paused_version_id: null,
};

beforeEach(() => vi.mocked(publishAgentVersion).mockReset());

describe("pauseAgent", () => {
  it("mcp_agent: guarda a versão que estava no ar e zera a publicada", async () => {
    const { admin, updates } = fakeAdmin(mcp);
    const r = await pauseAgent(admin, { orgId: ORG, agentId: AGENT });

    expect(r).toEqual({ ok: true, previousVersionId: "v10" });
    const agentUpdate = updates.find((u) => u.table === "ai_agents")!;
    expect(agentUpdate.values.published_version_id).toBeNull();
    expect(agentUpdate.values.paused_version_id).toBe("v10");
    // mcp_agent não usa is_active: não mexe nele.
    expect(agentUpdate.values).not.toHaveProperty("is_active");
    // a versão vira superseded (continuidade do versionamento)
    const versionUpdate = updates.find((u) => u.table === "ai_agent_versions")!;
    expect(versionUpdate.values.status).toBe("superseded");
    expect(versionUpdate.filters.id).toBe("v10");
  });

  it("o ponteiro é gravado ANTES de a versão virar superseded", async () => {
    const { admin, updates } = fakeAdmin(mcp);
    await pauseAgent(admin, { orgId: ORG, agentId: AGENT });
    expect(updates.map((u) => u.table)).toEqual(["ai_agents", "ai_agent_versions"]);
  });

  it("pausar de novo um agente já pausado NÃO apaga a versão guardada", async () => {
    const { admin, updates } = fakeAdmin({ ...mcp, published_version_id: null, paused_version_id: "v10" });
    const r = await pauseAgent(admin, { orgId: ORG, agentId: AGENT });

    expect(r).toEqual({ ok: true, previousVersionId: null });
    expect(updates.find((u) => u.table === "ai_agents")!.values.paused_version_id).toBe("v10");
    expect(updates.some((u) => u.table === "ai_agent_versions")).toBe(false);
  });

  it("rag_bot legado: desliga is_active", async () => {
    const { admin, updates } = fakeAdmin({ ...mcp, kind: "rag_bot", published_version_id: null });
    await pauseAgent(admin, { orgId: ORG, agentId: AGENT });
    expect(updates.find((u) => u.table === "ai_agents")!.values.is_active).toBe(false);
  });

  it("não encontrado / arquivado", async () => {
    expect(await pauseAgent(fakeAdmin(null).admin, { orgId: ORG, agentId: AGENT })).toEqual({
      ok: false,
      error: "not_found",
    });
    const arq = fakeAdmin({ ...mcp, archived_at: "2026-01-01" });
    expect(await pauseAgent(arq.admin, { orgId: ORG, agentId: AGENT })).toEqual({
      ok: false,
      error: "agent_archived",
    });
    expect(arq.updates).toHaveLength(0);
  });
});

describe("resumeAgent", () => {
  const pausado = { ...mcp, published_version_id: null, paused_version_id: "v10" };

  it("mcp_agent pausado: republica a versão guardada", async () => {
    vi.mocked(publishAgentVersion).mockResolvedValueOnce({
      ok: true,
      agent_id: AGENT,
      version_id: "v10",
      previous_version_id: null,
      published_at: "2026-12-14T00:00:00Z",
    });
    const { admin } = fakeAdmin(pausado);
    const r = await resumeAgent(admin, { orgId: ORG, agentId: AGENT });

    expect(r).toEqual({ ok: true, versionId: "v10" });
    expect(publishAgentVersion).toHaveBeenCalledWith(admin, {
      orgId: ORG,
      agentId: AGENT,
      versionId: "v10",
    });
  });

  it("repassa o motivo quando a publicação é recusada (ex.: número desconectado)", async () => {
    vi.mocked(publishAgentVersion).mockResolvedValueOnce({
      ok: false,
      code: "channel_session_offline",
      message: "channel_session_offline",
    });
    const r = await resumeAgent(fakeAdmin(pausado).admin, { orgId: ORG, agentId: AGENT });
    expect(r).toMatchObject({ ok: false, error: "publish_failed", code: "channel_session_offline" });
  });

  it("sem versão guardada: não há o que reativar", async () => {
    const r = await resumeAgent(fakeAdmin({ ...pausado, paused_version_id: null }).admin, {
      orgId: ORG,
      agentId: AGENT,
    });
    expect(r).toEqual({ ok: false, error: "nothing_to_resume" });
    expect(publishAgentVersion).not.toHaveBeenCalled();
  });

  it("já está no ar: é no-op (duplo clique / aba desatualizada)", async () => {
    const r = await resumeAgent(fakeAdmin(mcp).admin, { orgId: ORG, agentId: AGENT });
    expect(r).toEqual({ ok: true, versionId: "v10" });
    expect(publishAgentVersion).not.toHaveBeenCalled();
  });

  it("rag_bot legado: religa is_active", async () => {
    const { admin, updates } = fakeAdmin({ ...mcp, kind: "rag_bot", is_active: false, published_version_id: null });
    const r = await resumeAgent(admin, { orgId: ORG, agentId: AGENT });
    expect(r).toEqual({ ok: true, versionId: null });
    expect(updates[0]?.values.is_active).toBe(true);
  });
});
