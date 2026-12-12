"use client";
import { useCallback, useRef } from "react";

/**
 * Garante UM envio por vez para botões que criam algo do lado de fora (modelo da
 * Meta, por exemplo).
 *
 * ─── O defeito que isto fecha (B'Laser Parnamirim, 2026-12-08) ──────────────
 * `disabled={isPending}` só vale depois da próxima renderização: dois cliques no
 * mesmo instante passam os dois. A Meta criou o modelo no primeiro, recusou o
 * segundo ("já existe"), e o TanStack Query só dispara os callbacks do
 * `mutate(vars, { onSuccess })` da ÚLTIMA chamada — a que falhou. Resultado: o
 * modelo foi criado e aprovado, mas a tela ficou preenchida, mostrou só o erro
 * vermelho e o operador achou que nada tinha sido enviado.
 *
 * A trava é um `ref`: muda na hora do clique, antes de qualquer renderização. O
 * segundo clique é ignorado (devolve `undefined`) e o primeiro termina com o
 * próprio resultado, qualquer que seja.
 */
export function useEnvioUnico() {
  const emVoo = useRef(false);
  return useCallback(async function enviarUmaVez<T>(envio: () => Promise<T>): Promise<T | undefined> {
    if (emVoo.current) return undefined;
    emVoo.current = true;
    try {
      return await envio();
    } finally {
      emVoo.current = false;
    }
  }, []);
}
