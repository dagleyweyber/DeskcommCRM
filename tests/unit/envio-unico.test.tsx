import { act, renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { useEnvioUnico } from "@/hooks/useEnvioUnico";

/**
 * B'Laser Parnamirim, 2026-12-08: dois cliques no "Enviar para revisão" no mesmo
 * instante criaram UM modelo na Meta e a tela mostrou só o erro do segundo.
 */
describe("useEnvioUnico", () => {
  it("⭐ dois envios no mesmo instante: o segundo é ignorado", async () => {
    const { result } = renderHook(() => useEnvioUnico());
    let chamadas = 0;
    let liberar: () => void = () => undefined;
    const lento = () =>
      new Promise<string>((resolve) => {
        chamadas++;
        liberar = () => resolve("criado");
      });

    let a: Promise<string | undefined> = Promise.resolve(undefined);
    let b: Promise<string | undefined> = Promise.resolve(undefined);
    act(() => {
      a = result.current(lento);
      b = result.current(lento); // sem esperar nenhuma renderização
    });
    expect(chamadas).toBe(1);
    await act(async () => {
      liberar();
      await a;
    });
    expect(await a).toBe("criado");
    expect(await b).toBeUndefined();
  });

  it("terminado o primeiro (mesmo com erro), um novo envio volta a ser aceito", async () => {
    const { result } = renderHook(() => useEnvioUnico());
    await expect(result.current(async () => Promise.reject(new Error("meta recusou")))).rejects.toThrow("meta recusou");
    expect(await result.current(async () => "de novo")).toBe("de novo");
  });
});
