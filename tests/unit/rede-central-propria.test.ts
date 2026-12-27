import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

import { audit } from "@/lib/audit";
import { requirePlatformAdmin } from "@/lib/auth/requirePlatformAdmin";
import { sendEmail } from "@/lib/email/resend";
import { MENSAGENS_REDE, criarRedeSchema, trocarCentralSchema } from "@/lib/rede";
import { createAdminClient } from "@/lib/supabase/admin";

/**
 * Central própria da franqueadora (migration 0254): a rota cria a rede com uma
 * central NOVA (empresa à parte) ou com empresa existente, e troca a central.
 * O banco guarda as regras; aqui: contrato das rotas, convite do responsável e
 * auditoria.
 */

vi.mock("@/lib/auth/requirePlatformAdmin", () => ({ requirePlatformAdmin: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));
vi.mock("@/lib/email/resend", () => ({ sendEmail: vi.fn() }));

const U = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const ADMIN_ID = U(99);

type Rpc = (fn: string, args: Record<string, unknown>) => { data: unknown; error: unknown };
/** `status` = situação da empresa escolhida (a rota confere antes de pôr na rede). */
function adminCom(rpc: Rpc, status: string | null = "active") {
  const spy = vi.fn(async (fn: string, args: Record<string, unknown>) => rpc(fn, args));
  const linha = { data: status === null ? null : { status }, error: null };
  const consulta = { select: () => consulta, eq: () => consulta, maybeSingle: async () => linha };
  vi.mocked(createAdminClient).mockReturnValue({ rpc: spy, from: () => consulta } as never);
  return spy;
}

const post = (url: string, corpo: unknown) =>
  new NextRequest(`http://localhost${url}`, { method: "POST", body: JSON.stringify(corpo) });
const acoesAuditadas = () => vi.mocked(audit).mock.calls.map(([a]) => (a as { action: string }).action);

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(requirePlatformAdmin).mockResolvedValue({
    user: { id: ADMIN_ID, email: "admin@plataforma.test" },
    platformAdmin: { user_id: ADMIN_ID, scope: "full", mfa_required: true },
  } as never);
  vi.mocked(sendEmail).mockResolvedValue({ ok: true, id: "email-1" });
});

describe("schemas", () => {
  it("criar rede: central nova OU empresa existente — nunca as duas, nunca nenhuma", () => {
    expect(criarRedeSchema.safeParse({ nome: "RevitaFio", nova_central: { nome: "Central RevitaFio" } }).success).toBe(true);
    expect(criarRedeSchema.safeParse({ nome: "RevitaFio", franqueadora_id: U(1) }).success).toBe(true);
    expect(criarRedeSchema.safeParse({ nome: "RevitaFio" }).success).toBe(false);
    expect(
      criarRedeSchema.safeParse({ nome: "RevitaFio", franqueadora_id: U(1), nova_central: { nome: "Central" } }).success,
    ).toBe(false);
    expect(
      criarRedeSchema.safeParse({ nome: "RevitaFio", nova_central: { nome: "Central", responsavel_email: "nao-e-email" } }).success,
    ).toBe(false);
  });

  it("trocar central: a antiga continua como franqueada por padrão", () => {
    expect(trocarCentralSchema.parse({ organization_id: U(1) })).toEqual({ organization_id: U(1), antiga_vira_franqueada: true });
    expect(trocarCentralSchema.parse({ nova_central: { nome: "Central X" }, antiga_vira_franqueada: false })).toEqual({
      nova_central: { nome: "Central X" },
      antiga_vira_franqueada: false,
    });
  });

  it("toda regra nova do banco tem mensagem em português", () => {
    for (const k of ["rede_org_inativa", "rede_central_nome_invalido", "rede_central_destino_invalido", "rede_central_slug_esgotado"]) {
      expect(MENSAGENS_REDE[k]).toBeTruthy();
    }
    expect(MENSAGENS_REDE.rede_central_nao_sai).toContain("Trocar central");
  });
});

describe("POST /api/v1/admin/redes", () => {
  it("central nova: uma chamada atômica ao banco, convite do responsável e auditoria da empresa + módulo + rede", async () => {
    const central = { organization_id: U(10), slug: "central-revitafio", network_id: U(20) };
    const rpc = adminCom(() => ({ data: central, error: null }));
    const { POST } = await import("@/app/api/v1/admin/redes/route");
    const res = await POST(
      post("/api/v1/admin/redes", {
        nome: "RevitaFio",
        nova_central: { nome: "Central RevitaFio", responsavel_email: "Gestor@RevitaFio.test" },
      }),
    );

    expect(res.status).toBe(201);
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(rpc).toHaveBeenCalledWith("fn_rede_admin_criar_central", {
      p_nome_central: "Central RevitaFio",
      p_ator: ADMIN_ID,
      p_rede_nome: "RevitaFio",
      p_network: null,
      p_antiga_vira_franqueada: true,
    });
    const corpo = (await res.json()) as { data: { id: string; central_id: string; central_nova: boolean; convite: { email: string; accept_url: string } } };
    expect(corpo.data).toMatchObject({ id: U(20), central_id: U(10), central_nova: true });
    expect(corpo.data.convite.email).toBe("gestor@revitafio.test");
    expect(corpo.data.convite.accept_url).toContain("/team/accept-invite/");
    expect(vi.mocked(sendEmail).mock.calls[0]?.[0]).toMatchObject({
      to: "gestor@revitafio.test",
      tags: [
        { name: "kind", value: "network_central_owner_invite" },
        { name: "org", value: U(10) },
      ],
    });
    expect(acoesAuditadas().sort()).toEqual(["module.activated", "network.created", "tenant.created_by_platform_admin"]);
  });

  it("sem e-mail do responsável: cria e não manda convite", async () => {
    adminCom(() => ({ data: { organization_id: U(10), slug: "c", network_id: U(20) }, error: null }));
    const { POST } = await import("@/app/api/v1/admin/redes/route");
    const res = await POST(post("/api/v1/admin/redes", { nome: "Rede", nova_central: { nome: "Central" } }));
    expect(res.status).toBe(201);
    expect(((await res.json()) as { data: { convite: unknown } }).data.convite).toBeNull();
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it("empresa existente: usa a função da 0252 e não cria empresa", async () => {
    const rpc = adminCom(() => ({ data: { id: U(20) }, error: null }));
    const { POST } = await import("@/app/api/v1/admin/redes/route");
    const res = await POST(post("/api/v1/admin/redes", { nome: "Rede", franqueadora_id: U(1) }));
    expect(res.status).toBe(201);
    expect(rpc).toHaveBeenCalledWith("fn_rede_admin_criar", { p_nome: "Rede", p_franqueadora: U(1), p_ator: ADMIN_ID });
    expect(acoesAuditadas()).toEqual(["network.created"]);
  });

  it("empresa existente suspensa não vira central de rede nova: 422 sem chamar o banco", async () => {
    const rpc = adminCom(() => ({ data: null, error: null }), "suspended");
    const { POST } = await import("@/app/api/v1/admin/redes/route");
    const res = await POST(post("/api/v1/admin/redes", { nome: "Rede", franqueadora_id: U(1) }));
    expect(res.status).toBe(422);
    expect(rpc).not.toHaveBeenCalled();
  });

  it("nome de rede em uso → 409 com a mensagem da regra; nada auditado", async () => {
    adminCom(() => ({ data: null, error: { code: "23505", message: "rede_nome_em_uso" } }));
    const { POST } = await import("@/app/api/v1/admin/redes/route");
    const res = await POST(post("/api/v1/admin/redes", { nome: "Rede", nova_central: { nome: "Central" } }));
    expect(res.status).toBe(409);
    expect(JSON.stringify(await res.json())).toContain(MENSAGENS_REDE.rede_nome_em_uso);
    expect(audit).not.toHaveBeenCalled();
  });

  it("quem não é admin da plataforma → 403 sem tocar no banco", async () => {
    vi.mocked(requirePlatformAdmin).mockRejectedValue(new Error("nope"));
    const rpc = adminCom(() => ({ data: null, error: null }));
    const { POST } = await import("@/app/api/v1/admin/redes/route");
    const res = await POST(post("/api/v1/admin/redes", { nome: "Rede", nova_central: { nome: "Central" } }));
    expect(res.status).toBe(403);
    expect(rpc).not.toHaveBeenCalled();
  });
});

describe("POST /api/v1/admin/redes/[id]/membros", () => {
  const params = Promise.resolve({ id: U(20) });

  it("empresa ativa entra na rede", async () => {
    const rpc = adminCom(() => ({ data: { ja_estava: false }, error: null }));
    const { POST } = await import("@/app/api/v1/admin/redes/[id]/membros/route");
    const res = await POST(post(`/api/v1/admin/redes/${U(20)}/membros`, { organization_id: U(3) }), { params });
    expect(res.status).toBeLessThan(300);
    expect(rpc).toHaveBeenCalledWith("fn_rede_admin_incluir", expect.objectContaining({ p_org: U(3) }));
  });

  it("empresa suspensa (ex.: cadastro duplicado) não entra: 422 sem chamar o banco", async () => {
    const rpc = adminCom(() => ({ data: null, error: null }), "suspended");
    const { POST } = await import("@/app/api/v1/admin/redes/[id]/membros/route");
    const res = await POST(post(`/api/v1/admin/redes/${U(20)}/membros`, { organization_id: U(3) }), { params });
    expect(res.status).toBe(422);
    expect(JSON.stringify(await res.json())).toContain(MENSAGENS_REDE.rede_org_inativa);
    expect(rpc).not.toHaveBeenCalled();
  });

  it("empresa que não existe → 404", async () => {
    adminCom(() => ({ data: null, error: null }), null);
    const { POST } = await import("@/app/api/v1/admin/redes/[id]/membros/route");
    const res = await POST(post(`/api/v1/admin/redes/${U(20)}/membros`, { organization_id: U(3) }), { params });
    expect(res.status).toBe(404);
  });
});

describe("POST /api/v1/admin/redes/[id]/central", () => {
  const params = Promise.resolve({ id: U(20) });

  it("troca por empresa existente: chama a troca e audita network.central_changed", async () => {
    const rpc = adminCom(() => ({ data: { ja_era: false, central_anterior: U(1), antiga_ficou: true }, error: null }));
    const { POST } = await import("@/app/api/v1/admin/redes/[id]/central/route");
    const res = await POST(post(`/api/v1/admin/redes/${U(20)}/central`, { organization_id: U(2) }), { params });
    expect(res.status).toBe(200);
    expect(rpc).toHaveBeenCalledWith("fn_rede_admin_trocar_central", {
      p_network: U(20),
      p_nova: U(2),
      p_ator: ADMIN_ID,
      p_antiga_vira_franqueada: true,
    });
    expect(acoesAuditadas()).toEqual(["network.central_changed"]);
  });

  it("troca por central nova: cria e troca numa chamada (rede existente), sem rede nova", async () => {
    const rpc = adminCom(() => ({ data: { organization_id: U(10), slug: "central", network_id: U(20) }, error: null }));
    const { POST } = await import("@/app/api/v1/admin/redes/[id]/central/route");
    const res = await POST(
      post(`/api/v1/admin/redes/${U(20)}/central`, { nova_central: { nome: "Central RevitaFio" }, antiga_vira_franqueada: false }),
      { params },
    );
    expect(res.status).toBe(200);
    expect(rpc).toHaveBeenCalledWith("fn_rede_admin_criar_central", {
      p_nome_central: "Central RevitaFio",
      p_ator: ADMIN_ID,
      p_rede_nome: null,
      p_network: U(20),
      p_antiga_vira_franqueada: false,
    });
    expect(acoesAuditadas().sort()).toEqual(["module.activated", "network.central_changed", "tenant.created_by_platform_admin"]);
  });

  it("pedido em andamento → 409 com o detalhe da pendência", async () => {
    adminCom(() => ({
      data: null,
      error: { code: "55000", message: "rede_org_com_pendencia", details: "2 pedido(s) de transferência em andamento" },
    }));
    const { POST } = await import("@/app/api/v1/admin/redes/[id]/central/route");
    const res = await POST(post(`/api/v1/admin/redes/${U(20)}/central`, { organization_id: U(2) }), { params });
    expect(res.status).toBe(409);
    expect(JSON.stringify(await res.json())).toContain("2 pedido(s) de transferência em andamento");
    expect(audit).not.toHaveBeenCalled();
  });

  it("já era a central: 200 sem auditoria", async () => {
    adminCom(() => ({ data: { ja_era: true, central_anterior: U(2) }, error: null }));
    const { POST } = await import("@/app/api/v1/admin/redes/[id]/central/route");
    const res = await POST(post(`/api/v1/admin/redes/${U(20)}/central`, { organization_id: U(2) }), { params });
    expect(res.status).toBe(200);
    expect(audit).not.toHaveBeenCalled();
  });

  it("empresa suspensa não vira central: 422 sem chamar o banco", async () => {
    const rpc = adminCom(() => ({ data: null, error: null }), "suspended");
    const { POST } = await import("@/app/api/v1/admin/redes/[id]/central/route");
    const res = await POST(post(`/api/v1/admin/redes/${U(20)}/central`, { organization_id: U(2) }), { params });
    expect(res.status).toBe(422);
    expect(JSON.stringify(await res.json())).toContain(MENSAGENS_REDE.rede_org_inativa);
    expect(rpc).not.toHaveBeenCalled();
    expect(audit).not.toHaveBeenCalled();
  });

  it("id de rede inválido → 404", async () => {
    const rpc = adminCom(() => ({ data: null, error: null }));
    const { POST } = await import("@/app/api/v1/admin/redes/[id]/central/route");
    const res = await POST(post("/api/v1/admin/redes/x/central", { organization_id: U(2) }), {
      params: Promise.resolve({ id: "x" }),
    });
    expect(res.status).toBe(404);
    expect(rpc).not.toHaveBeenCalled();
  });
});
