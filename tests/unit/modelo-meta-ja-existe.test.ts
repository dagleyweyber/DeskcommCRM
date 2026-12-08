import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * B'Laser Parnamirim, 2026-12-08: o modelo já existia na Meta (criado pelo primeiro
 * de dois cliques) e a tela mostrava só "Content in This Language Already Exists".
 * A rota agora responde 409 em português e atualiza o espelho, para a lista mostrar
 * o modelo e a situação dele.
 */

const criar = vi.fn();
const sync = vi.fn(async () => ({ upserted: 1 }));

vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));
vi.mock("@/lib/logger", () => ({ logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }));
vi.mock("@/lib/auth/server", () => ({
  requireAuth: vi.fn(async () => ({ id: "u1" })),
  resolveActiveOrg: vi.fn(async () => ({ orgId: "org-1", role: "admin" })),
}));
vi.mock("@/lib/channels", () => ({ getAdapter: () => ({ templates: { create: criar } }) }));
vi.mock("@/lib/channels/meta/session", () => ({
  metaSessionEscolhida: vi.fn(async () => ({ id: "sessao-1", wabaId: "waba-1", phoneNumberId: "pn-1" })),
}));
vi.mock("@/lib/channels/meta/credentials", () => ({
  resolveMetaCreds: vi.fn(async () => ({ token: "t", graphVersion: "v21.0" })),
}));
vi.mock("@/lib/channels/meta/template-sync", () => ({ syncTemplates: (...a: unknown[]) => sync(...(a as [])) }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({}) }));

import { POST } from "@/app/api/v1/channels/templates/route";

const pedido = () =>
  new NextRequest("http://t/api/v1/channels/templates", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      acao: "criar",
      name: "convite_melhores_do_ano_blaser_marketing",
      language: "pt_BR",
      category: "MARKETING",
      components: [{ type: "BODY", text: "Oi" }],
    }),
  });

beforeEach(() => vi.clearAllMocks());

describe("POST /channels/templates — modelo que já existe", () => {
  it("⭐ 409 em português, sem a frase crua da Meta, e atualiza o espelho", async () => {
    criar.mockRejectedValueOnce(
      new Error(
        "meta_template_failed: 400 Invalid parameter — Content in This Language Already Exists — There is already Portuguese (BR) content for this template.",
      ),
    );
    const res = await POST(pedido());
    expect(res.status).toBe(409);
    const corpo = (await res.json()) as { error: { code: string; message: string } };
    expect(corpo.error.code).toBe("state_conflict");
    expect(corpo.error.message).toContain("convite_melhores_do_ano_blaser_marketing");
    expect(corpo.error.message).toMatch(/não precisa enviar de novo/);
    expect(corpo.error.message).not.toContain("Already Exists");
    expect(sync).toHaveBeenCalledTimes(1);
  });

  it("outra recusa da Meta continua 422 com a frase dela, sem sincronizar", async () => {
    criar.mockRejectedValueOnce(new Error("meta_template_failed: 400 Invalid parameter — nome inválido"));
    const res = await POST(pedido());
    expect(res.status).toBe(422);
    expect(((await res.json()) as { error: { message: string } }).error.message).toContain("nome inválido");
    expect(sync).not.toHaveBeenCalled();
  });

  it("falha da própria sincronização do 'já existe' não esconde o aviso", async () => {
    criar.mockRejectedValueOnce(new Error("meta_template_failed: 400 Content in This Language Already Exists"));
    sync.mockRejectedValueOnce(new Error("graph fora do ar"));
    expect((await POST(pedido())).status).toBe(409);
  });
});
