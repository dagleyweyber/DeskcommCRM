"use client";

/**
 * "Tem versão nova do CRM" — a faixa que aparece quando a aba não pode se
 * recarregar sozinha (alguém está digitando, ou acabou de recarregar e a versão
 * ainda não bateu). Quando é seguro, `useVersaoNova` recarrega sem perguntar e
 * esta faixa nem chega a ser vista.
 *
 * Por que importa: uma aba com o código antigo não recebe os consertos — e pode
 * continuar causando o defeito que eles corrigem (2026-12-04: abas sem F5
 * mantiveram o Realtime anônimo vivo horas depois do deploy).
 */
import { useVersaoNova } from "@/hooks/app/useVersaoNova";

export function VersaoNovaBanner() {
  const { pendente, atualizar } = useVersaoNova();
  if (!pendente) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      className="sticky top-0 z-50 flex flex-wrap items-center justify-between gap-3 border-b border-sky-300 bg-sky-50/95 px-4 py-2 text-sm text-sky-950 backdrop-blur dark:border-sky-800/60 dark:bg-sky-950/70 dark:text-sky-50"
    >
      <span>
        Saiu uma versão nova do CRM. Atualize a página para recebê-la — o que você estiver
        escrevendo, salve ou envie antes.
      </span>
      <button
        type="button"
        onClick={atualizar}
        className="rounded-md border border-sky-400 bg-white px-3 py-1 font-medium text-sky-900 hover:bg-sky-100 dark:border-sky-700 dark:bg-sky-900 dark:text-sky-50 dark:hover:bg-sky-800"
      >
        Atualizar agora
      </button>
    </div>
  );
}
