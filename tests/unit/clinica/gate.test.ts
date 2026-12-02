import { NextResponse } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { requireRole } from "@/lib/auth/require-role";
import { requireModule } from "@/lib/clinica/modulos/server";
import { audit } from "@/lib/audit";
import { exigirClinica } from "@/app/api/v1/clinica/_gate";

/**
 * O gate único das rotas /api/v1/clinica/*: papel → módulo → can(). Cada passo
 * tem de barrar sozinho; e a ordem importa (sem módulo é 404 antes de olhar
 * permissão — não revela que o recurso existe).
 */

vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));
vi.mock("@/lib/clinica/modulos/server", () => ({ requireModule: vi.fn() }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));

const ORG = "22222222-2222-4222-8222-222222222222";

function comPapel(role: string, isPlatformAdmin = false) {
  vi.mocked(requireRole).mockResolvedValue({
    ok: true,
    user: { id: "u1", is_platform_admin: isPlatformAdmin } as never,
    org: { orgId: ORG, name: "Org", role } as never,
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(requireModule).mockResolvedValue({ ok: true });
});

describe("exigirClinica", () => {
  it("sem sessão: devolve a resposta do requireRole e não pergunta pelo módulo", async () => {
    vi.mocked(requireRole).mockResolvedValue({
      ok: false,
      response: NextResponse.json({ error: { code: "unauthenticated", message: "x" } }, { status: 401 }),
    });
    const g = await exigirClinica({ acao: "pacote.ver", modulo: "clinica_pacotes", requestId: "r", recurso: "x" });
    expect(g.ok).toBe(false);
    if (!g.ok) expect(g.response.status).toBe(401);
    expect(requireModule).not.toHaveBeenCalled();
  });

  it("sem módulo: 404, antes de avaliar a permissão", async () => {
    comPapel("admin");
    vi.mocked(requireModule).mockResolvedValue({
      ok: false,
      response: NextResponse.json({ error: { code: "not_found", message: "x" } }, { status: 404 }),
    });
    const g = await exigirClinica({ acao: "catalogo.editar", modulo: "clinica_pacotes", requestId: "r", recurso: "x" });
    expect(g.ok).toBe(false);
    if (!g.ok) expect(g.response.status).toBe(404);
  });

  it("papel abaixo da ação: 403 forbidden_role e audit authz.denied", async () => {
    comPapel("agent");
    const g = await exigirClinica({ acao: "catalogo.editar", modulo: "clinica_pacotes", requestId: "r", recurso: "x" });
    expect(g.ok).toBe(false);
    if (!g.ok) {
      expect(g.response.status).toBe(403);
      expect((await g.response.json()).error.code).toBe("forbidden_role");
    }
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({ action: "authz.denied", metadata: expect.objectContaining({ acao: "catalogo.editar" }) }),
    );
  });

  it("agente de IA não edita catálogo", async () => {
    comPapel("ai_operator");
    const g = await exigirClinica({ acao: "catalogo.editar", modulo: "clinica_pacotes", requestId: "r", recurso: "x" });
    expect(g.ok).toBe(false);
  });

  it("gerente edita catálogo; atendente lê", async () => {
    comPapel("manager");
    expect((await exigirClinica({ acao: "catalogo.editar", modulo: "clinica_pacotes", requestId: "r", recurso: "x" })).ok).toBe(true);
    comPapel("agent");
    expect((await exigirClinica({ acao: "pacote.ver", modulo: "clinica_pacotes", requestId: "r", recurso: "x" })).ok).toBe(true);
  });

  it("admin da plataforma (impersonate) passa pela permissão, mas NÃO pelo módulo", async () => {
    comPapel("viewer", true);
    expect((await exigirClinica({ acao: "clinica.configurar", modulo: "clinica_pacotes", requestId: "r", recurso: "x" })).ok).toBe(true);
    vi.mocked(requireModule).mockResolvedValue({
      ok: false,
      response: NextResponse.json({ error: { code: "not_found", message: "x" } }, { status: 404 }),
    });
    expect((await exigirClinica({ acao: "pacote.ver", modulo: "clinica_pacotes", requestId: "r", recurso: "x" })).ok).toBe(false);
  });

  it("repassa a lista de módulos (basta um) para requireModule", async () => {
    comPapel("manager");
    await exigirClinica({
      acao: "catalogo.editar",
      modulo: ["clinica_pacotes", "clinica_estoque"],
      requestId: "r",
      recurso: "x",
    });
    expect(requireModule).toHaveBeenCalledWith(ORG, ["clinica_pacotes", "clinica_estoque"], { requestId: "r" });
  });
});
