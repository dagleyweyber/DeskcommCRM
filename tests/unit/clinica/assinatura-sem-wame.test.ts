import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

/**
 * Régua (caso Mossoró 2026-12-16): a confirmação da assinatura NÃO usa link
 * wa.me. O link abre o WhatsApp padrão do celular — que pode ser outra conta
 * (ex.: o WhatsApp Business da loja, outro número) — e o cliente achava que o
 * código ia para o número errado. O cliente responde na conversa em que
 * recebeu o contrato; a tela só copia a mensagem.
 */
describe("assinatura sem link wa.me", () => {
  it("página pública e servidor da assinatura não montam link wa.me / api.whatsapp.com", () => {
    for (const f of ["app/assinar/[token]/_client.tsx", "lib/clinica/assinatura/index.ts", "lib/clinica/assinatura/server.ts"]) {
      const s = readFileSync(f, "utf8");
      expect(s, f).not.toMatch(/https:\/\/wa\.me\/|api\.whatsapp\.com\/send/);
    }
  });

  it("a página copia a mensagem com o helper do repo", () => {
    const s = readFileSync("app/assinar/[token]/_client.tsx", "utf8");
    expect(s).toContain("copyToClipboard(pedido.texto)");
  });
});
