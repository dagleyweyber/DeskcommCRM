import { describe, expect, it } from "vitest";

import { renderizarTextoComVariaveis } from "./texto-com-variaveis";

describe("renderizarTextoComVariaveis", () => {
  it("troca o primeiro nome", () => {
    expect(renderizarTextoComVariaveis("Oi {{primeiro_nome}}, tudo bem?", "Kessia Hadassa")).toBe("Oi Kessia, tudo bem?");
  });
  it("troca o nome completo", () => {
    expect(renderizarTextoComVariaveis("Olá {{nome}}!", "Kessia Hadassa")).toBe("Olá Kessia Hadassa!");
  });
  it("sem nome, o marcador some junto com o espaço", () => {
    expect(renderizarTextoComVariaveis("Oi {{primeiro_nome}}, tudo bem?", "")).toBe("Oi, tudo bem?");
    expect(renderizarTextoComVariaveis("Oi {{primeiro_nome}}, tudo bem?", null)).toBe("Oi, tudo bem?");
  });
  it("troca todas as ocorrências e não mexe em texto sem variável", () => {
    expect(renderizarTextoComVariaveis("{{primeiro_nome}}, {{primeiro_nome}}!", "Ana")).toBe("Ana, Ana!");
    expect(renderizarTextoComVariaveis("sem variável", "Ana")).toBe("sem variável");
  });
});
