/**
 * PUBLIC_PATHS decide quem atravessa o proxy sem sessão em toda a aplicação
 * (`proxy.ts`). Sem teste, uma âncora `$` trocada por prefixo, ou uma entrada
 * larga demais, some em silêncio do CI — foi exatamente o bug achado provando
 * a Task 6 (heartbeat do agente bloqueado por faltar aqui).
 */
import { describe, it, expect } from "vitest";

import { isPublicPath } from "@/lib/auth/public-paths";

describe("isPublicPath", () => {
  it("libera o heartbeat do agente do host (bearer, sem cookie)", () => {
    expect(isPublicPath("/api/v1/system/agent")).toBe(true);
  });

  it("a âncora `$` impede que um sub-path passe de carona", () => {
    expect(isPublicPath("/api/v1/system/agent/qualquer")).toBe(false);
  });

  it("não libera a rota de pedido de atualização (exige sessão do dono)", () => {
    expect(isPublicPath("/api/v1/system/update")).toBe(false);
  });

  it("não libera a rota de estado da versão (exige sessão)", () => {
    expect(isPublicPath("/api/v1/system/version")).toBe(false);
  });
});

describe("assinatura e verificação de contrato (Módulos Clínica)", () => {
  const token = "A".repeat(40) + "b_-";
  it("libera a página e as rotas do link com token no formato exato", () => {
    expect(isPublicPath(`/assinar/${token}`)).toBe(true);
    expect(isPublicPath(`/api/v1/assinatura/${token}`)).toBe(true);
    expect(isPublicPath(`/api/v1/assinatura/${token}/assinar`)).toBe(true);
    expect(isPublicPath("/verificar/0123456789AB")).toBe(true);
    expect(isPublicPath("/api/v1/verificar")).toBe(true);
  });
  it("token fora do formato e sub-path desconhecido não passam", () => {
    expect(isPublicPath("/assinar/curto")).toBe(false);
    expect(isPublicPath(`/api/v1/assinatura/${token}/qualquer`)).toBe(false);
    expect(isPublicPath(`/assinar/${token}/x`)).toBe(false);
    expect(isPublicPath("/verificar/abc")).toBe(false);
  });
});
