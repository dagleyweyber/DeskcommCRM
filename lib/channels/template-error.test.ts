import { describe, expect, it } from "vitest";

import { ehModeloJaExistente, ehRecusaDaPlataforma } from "./template-error";

describe("ehRecusaDaPlataforma — 422 (corrigível) vs 503 (gateway)", () => {
  it("reconhece a recusa do canal oficial", () => {
    expect(ehRecusaDaPlataforma("meta_template_failed: 400 nome inválido")).toBe(true);
  });

  it("reconhece a recusa do canal intermediado", () => {
    expect(ehRecusaDaPlataforma("zernio_template_failed: 400 nome inválido")).toBe(true);
  });

  it("uma falha de rede/timeout NÃO é recusa da plataforma — fica como upstream", () => {
    expect(ehRecusaDaPlataforma("fetch failed")).toBe(false);
    expect(ehRecusaDaPlataforma("meta_not_configured: sem credencial")).toBe(false);
    expect(ehRecusaDaPlataforma("")).toBe(false);
  });
});

describe("ehModeloJaExistente — o 'já existe' vira orientação, não erro de conteúdo", () => {
  it("reconhece a frase da Meta (B'Laser Parnamirim, 2026-12-08)", () => {
    expect(
      ehModeloJaExistente(
        "meta_template_failed: 400 Invalid parameter — Content in This Language Already Exists — There is already Portuguese (BR) content for this template.",
      ),
    ).toBe(true);
  });
  it("outras recusas e falhas de rede não entram", () => {
    expect(ehModeloJaExistente("meta_template_failed: 400 Invalid parameter — nome inválido")).toBe(false);
    expect(ehModeloJaExistente("fetch failed")).toBe(false);
    // Sem o sufixo de recusa da plataforma não é do contrato dos canais.
    expect(ehModeloJaExistente("algo already exists")).toBe(false);
  });
});
