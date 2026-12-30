import { describe, expect, it } from "vitest";

import { ajustarDuracoesAoTotal } from "./servicos-combinados";

describe("ajustarDuracoesAoTotal", () => {
  it("o último absorve a diferença (aumentar)", () => {
    expect(ajustarDuracoesAoTotal([60, 30], 120)).toEqual([60, 60]);
  });
  it("o último encolhe quando dá", () => {
    expect(ajustarDuracoesAoTotal([60, 30], 80)).toEqual([60, 20]);
  });
  it("o término antes do fim dos outros: encolhe os de trás até o mínimo", () => {
    // 60 + 30 = 90 → 45: último vai ao mínimo (5) e o primeiro cede o resto (40)
    expect(ajustarDuracoesAoTotal([60, 30], 45)).toEqual([40, 5]);
  });
  it("total menor que o mínimo de todos juntos não cabe", () => {
    expect(ajustarDuracoesAoTotal([60, 30], 9)).toBeNull();
  });
  it("estourar o máximo do último passa o excesso para os anteriores", () => {
    expect(ajustarDuracoesAoTotal([60, 400], 600)).toEqual([120, 480]);
  });
  it("total maior que o máximo de todos juntos não cabe", () => {
    expect(ajustarDuracoesAoTotal([60, 30], 1000)).toBeNull();
  });
  it("sem mudança devolve igual", () => {
    expect(ajustarDuracoesAoTotal([20, 30, 40], 90)).toEqual([20, 30, 40]);
  });
});
