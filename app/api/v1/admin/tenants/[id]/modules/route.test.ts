import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

import { requirePlatformAdmin } from "@/lib/auth/requirePlatformAdmin";
import { createAdminClient } from "@/lib/supabase/admin";
import { audit } from "@/lib/audit";

import { GET, POST } from "./route";

/**
 * Único caminho de escrita em organization_modules (ADR-0003). Prova: só admin
 * da plataforma; motivo obrigatório; transições válidas; audit com o estado
 * anterior; nada gravado quando não há mudança.
 */

vi.mock("@/lib/auth/requirePlatformAdmin", () => ({ requirePlatformAdmin: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));

const ADMIN_ID = "11111111-1111-4111-8111-111111111111";
const ORG_ID = "22222222-2222-4222-8222-222222222222";

interface Estado {
  org: { id: string; slug: string; status: string } | null;
  modulos: Array<{ module: string; status: string }>;
  upserts: Array<Record<string, unknown>>;
}

function banco(estado: Estado) {
  const from = vi.fn((tabela: string) => {
    const filtros: Record<string, unknown> = {};
    const b = {
      select: () => b,
      eq: (col: string, val: unknown) => {
        filtros[col] = val;
        return b;
      },
      maybeSingle: async () => {
        if (tabela === "organizations") return { data: estado.org, error: null };
        const row = estado.modulos.find((m) => m.module === filtros.module) ?? null;
        return { data: row, error: null };
      },
      upsert: async (linha: Record<string, unknown>) => {
        estado.upserts.push(linha);
        return { error: null };
      },
      then(resolve: (v: { data: unknown; error: null }) => unknown) {
        return Promise.resolve(
          resolve({
            data: estado.modulos.map((m) => ({
              ...m,
              activated_at: "2026-12-02T00:00:00Z",
              activated_by: ADMIN_ID,
              suspended_at: m.status === "suspended" ? "2026-12-03T00:00:00Z" : null,
              suspended_by: null,
              notes: "x",
              updated_at: "2026-12-02T00:00:00Z",
            })),
            error: null,
          }),
        );
      },
    };
    return b;
  });
  vi.mocked(createAdminClient).mockReturnValue({ from } as never);
}

function post(body: unknown, id = ORG_ID) {
  return POST(
    new NextRequest(`http://x/api/v1/admin/tenants/${id}/modules`, {
      method: "POST",
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ id }) },
  );
}

function get(id = ORG_ID) {
  return GET(new NextRequest(`http://x/api/v1/admin/tenants/${id}/modules`), {
    params: Promise.resolve({ id }),
  });
}

let estado: Estado;

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(requirePlatformAdmin).mockResolvedValue({
    user: { id: ADMIN_ID },
    platformAdmin: { user_id: ADMIN_ID, scope: "full", mfa_required: true },
  } as never);
  estado = { org: { id: ORG_ID, slug: "ads", status: "active" }, modulos: [], upserts: [] };
  banco(estado);
});

describe("autorização", () => {
  it("quem não é admin da plataforma recebe 403 e nada é lido nem gravado", async () => {
    vi.mocked(requirePlatformAdmin).mockRejectedValue(new Error("NEXT_REDIRECT"));
    const r = await post({ module: "clinica_pacotes", status: "active", reason: "contratou hoje" });
    expect(r.status).toBe(403);
    expect(createAdminClient).not.toHaveBeenCalled();
    expect((await get()).status).toBe(403);
  });
});

describe("POST — ligar e suspender", () => {
  it("sem motivo (ou motivo curto) é 400", async () => {
    expect((await post({ module: "clinica_pacotes", status: "active" })).status).toBe(400);
    expect(
      (await post({ module: "clinica_pacotes", status: "active", reason: " ok " })).status,
    ).toBe(400);
    expect(estado.upserts).toHaveLength(0);
  });

  it("módulo fora do catálogo é 400", async () => {
    const r = await post({ module: "inexistente", status: "active", reason: "contratou hoje" });
    expect(r.status).toBe(400);
  });

  it("id que não é uuid é 404", async () => {
    const r = await post({ module: "clinica_pacotes", status: "active", reason: "contratou" }, "abc");
    expect(r.status).toBe(404);
  });

  it("org inexistente é 404", async () => {
    estado.org = null;
    const r = await post({ module: "clinica_pacotes", status: "active", reason: "contratou hoje" });
    expect(r.status).toBe(404);
  });

  it("ligar módulo não contratado grava e audita com o estado anterior", async () => {
    const r = await post({
      module: "clinica_pacotes",
      status: "active",
      reason: "piloto interno",
    });
    expect(r.status).toBe(200);
    expect((await r.json()).data).toMatchObject({ changed: true, status: "active" });
    expect(estado.upserts).toHaveLength(1);
    expect(estado.upserts[0]).toMatchObject({
      organization_id: ORG_ID,
      module: "clinica_pacotes",
      status: "active",
      activated_by: ADMIN_ID,
      suspended_at: null,
      notes: "piloto interno",
    });
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "module.activated",
        actorUserId: ADMIN_ID,
        organizationId: ORG_ID,
        actingAsPlatformAdmin: true,
        metadata: expect.objectContaining({
          module: "clinica_pacotes",
          previous_status: "not_contracted",
          new_status: "active",
          reason: "piloto interno",
        }),
      }),
    );
  });

  it("suspender módulo ativo grava suspended_at/by e audita", async () => {
    estado.modulos = [{ module: "clinica_estoque", status: "active" }];
    const r = await post({
      module: "clinica_estoque",
      status: "suspended",
      reason: "inadimplente desde 01/12",
    });
    expect(r.status).toBe(200);
    expect(estado.upserts[0]).toMatchObject({
      status: "suspended",
      suspended_by: ADMIN_ID,
    });
    expect(estado.upserts[0]?.suspended_at).toEqual(expect.any(String));
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "module.suspended",
        metadata: expect.objectContaining({ previous_status: "active" }),
      }),
    );
  });

  it("pedir o estado que já está não grava nem audita", async () => {
    estado.modulos = [{ module: "clinica_pacotes", status: "active" }];
    const r = await post({ module: "clinica_pacotes", status: "active", reason: "de novo aqui" });
    expect(r.status).toBe(200);
    expect((await r.json()).data.changed).toBe(false);
    expect(estado.upserts).toHaveLength(0);
    expect(audit).not.toHaveBeenCalled();
  });

  it("suspender o que nunca foi contratado é 409", async () => {
    const r = await post({ module: "clinica_pacotes", status: "suspended", reason: "engano aqui" });
    expect(r.status).toBe(409);
    expect(estado.upserts).toHaveLength(0);
  });

  it("tenant redigido não recebe módulo", async () => {
    estado.org = { id: ORG_ID, slug: "x", status: "redacted" };
    const r = await post({ module: "clinica_pacotes", status: "active", reason: "contratou hoje" });
    expect(r.status).toBe(409);
  });
});

describe("GET", () => {
  it("lista todos os módulos do catálogo, com not_contracted para os não ligados", async () => {
    estado.modulos = [{ module: "clinica_estoque", status: "suspended" }];
    const r = await get();
    expect(r.status).toBe(200);
    const { data } = await r.json();
    expect(data.modules.map((m: { module: string; status: string }) => [m.module, m.status])).toEqual([
      ["clinica_pacotes", "not_contracted"],
      ["clinica_estoque", "suspended"],
      ["financeiro", "not_contracted"],
    ]);
  });
});
