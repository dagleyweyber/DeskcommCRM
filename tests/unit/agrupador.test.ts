import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { criarAgrupador } from "@/hooks/realtime/agrupador";

/**
 * Recarga do board agrupada: a primeira na hora, a rajada vira UMA no fim da
 * janela, nada se perde. Guarda o incidente de 2026-12-03 (recargas em laço do
 * board de 1000+ leads derrubaram o Postgres).
 */
beforeEach(() => vi.useFakeTimers({ now: 0 }));
afterEach(() => vi.useRealTimers());

describe("agrupador de recargas", () => {
  it("a primeira chamada roda NA HORA (mudança isolada aparece sem atraso)", () => {
    const fn = vi.fn();
    criarAgrupador(fn, 3_000).chamar();
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it("rajada de 200 chamadas em 2 s = 2 execuções (a imediata + uma no fim da janela)", () => {
    const fn = vi.fn();
    const a = criarAgrupador(fn, 3_000);
    for (let i = 0; i < 200; i++) {
      a.chamar();
      vi.advanceTimersByTime(10);
    }
    expect(fn).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(3_000);
    expect(fn).toHaveBeenCalledTimes(2);
  });

  it("nada se perde: a última chamada da rajada sempre tem uma execução depois dela", () => {
    const fn = vi.fn();
    const a = criarAgrupador(fn, 3_000);
    a.chamar(); // t=0, roda
    vi.advanceTimersByTime(2_900);
    a.chamar(); // dentro da janela: marcada para t=3000
    vi.advanceTimersByTime(100);
    expect(fn).toHaveBeenCalledTimes(2);
  });

  it("fluxo contínuo: no máximo uma execução por intervalo", () => {
    const fn = vi.fn();
    const a = criarAgrupador(fn, 3_000);
    for (let t = 0; t < 30_000; t += 100) {
      a.chamar();
      vi.advanceTimersByTime(100);
    }
    expect(fn.mock.calls.length).toBeLessThanOrEqual(11);
  });

  it("cancelar (tela fechada) descarta a execução marcada", () => {
    const fn = vi.fn();
    const a = criarAgrupador(fn, 3_000);
    a.chamar();
    a.chamar();
    a.cancelar();
    vi.advanceTimersByTime(10_000);
    expect(fn).toHaveBeenCalledTimes(1);
  });
});
