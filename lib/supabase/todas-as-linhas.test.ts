import { describe, expect, it, vi } from "vitest";

import { todasAsLinhas } from "./todas-as-linhas";

/** Uma "tabela" de `total` linhas servida em fatias, como o `.range()` do PostgREST. */
function tabela(total: number) {
  const linhas = Array.from({ length: total }, (_, i) => ({ id: i }));
  return vi.fn(async (de: number, ate: number) => ({ data: linhas.slice(de, ate + 1), error: null }));
}

describe("todasAsLinhas", () => {
  it("junta todas as páginas até a última vir incompleta", async () => {
    const consulta = tabela(2500);
    const { data, error } = await todasAsLinhas(consulta);
    expect(error).toBeNull();
    expect(data).toHaveLength(2500);
    expect(consulta).toHaveBeenCalledTimes(3);
    expect(consulta.mock.calls.map((c) => c.slice(0, 2))).toEqual([
      [0, 999],
      [1000, 1999],
      [2000, 2999],
    ]);
  });

  it("múltiplo exato da página: pede uma página a mais e para na vazia", async () => {
    const consulta = tabela(2000);
    const { data } = await todasAsLinhas(consulta);
    expect(data).toHaveLength(2000);
    expect(consulta).toHaveBeenCalledTimes(3);
  });

  it("erro em qualquer página derruba tudo — metade do conjunto parece certo e não é", async () => {
    let chamada = 0;
    const { data, error } = await todasAsLinhas(async () => {
      chamada += 1;
      return chamada === 2
        ? { data: null, error: { message: "caiu" } }
        : { data: Array.from({ length: 1000 }, (_, i) => ({ id: i })), error: null };
    });
    expect(error?.message).toBe("caiu");
    expect(data).toEqual([]);
  });
});
