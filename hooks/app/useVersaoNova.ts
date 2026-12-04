"use client";

/**
 * A aba percebe que o CRM foi atualizado e se recarrega num momento seguro.
 *
 * Pergunta a versão ao servidor (`/api/v1/versao`) a cada VERIFICAR_A_CADA_MS,
 * quando a aba volta a ficar visível e quando a rede volta. Se a versão do
 * servidor for outra, a decisão de recarregar (ou só avisar) é de
 * `decidirRecarga` — ver as regras lá. Enquanto houver versão nova pendente,
 * reavalia a cada REAVALIAR_MS e no instante em que a aba é escondida.
 *
 * Devolve `pendente` (para a faixa) e `atualizar()` (o botão).
 */
import { useCallback, useEffect, useRef, useState } from "react";

import { VERSAO_DO_BUILD } from "@/lib/versao/build";
import { decidirRecarga } from "@/lib/versao/decidir-recarga";

export const VERIFICAR_A_CADA_MS = 5 * 60_000;
const REAVALIAR_MS = 30_000;
const CHAVE_ULTIMA_RECARGA = "deskcomm:recarga-por-versao";

function lerUltimaRecarga(): number | null {
  try {
    const v = sessionStorage.getItem(CHAVE_ULTIMA_RECARGA);
    return v ? Number(v) : null;
  } catch {
    return null;
  }
}

function recarregar(): void {
  try {
    sessionStorage.setItem(CHAVE_ULTIMA_RECARGA, String(Date.now()));
  } catch {
    // Sem storage (aba anônima/bloqueada): perde só a trava anti-laço desta aba.
  }
  window.location.reload();
}

/**
 * Alguém no meio de algo — nunca recarregar por cima disso: um campo de texto
 * com foco e conteúdo, ou um diálogo aberto (formulário de lead, agendamento),
 * cujos campos preenchidos se perderiam mesmo sem foco.
 */
function digitandoAgora(): boolean {
  if (document.querySelector('[role="dialog"], [role="alertdialog"], [aria-modal="true"]')) {
    return true;
  }
  const el = document.activeElement;
  if (!el) return false;
  if (el instanceof HTMLTextAreaElement) return el.value.trim().length > 0;
  if (el instanceof HTMLInputElement) {
    const tipo = el.type.toLowerCase();
    if (["button", "checkbox", "radio", "submit", "reset", "range", "color", "file"].includes(tipo)) {
      return false;
    }
    return el.value.trim().length > 0;
  }
  return el instanceof HTMLElement && el.isContentEditable && (el.textContent ?? "").trim().length > 0;
}

async function versaoDoServidor(): Promise<string | null> {
  try {
    const res = await fetch("/api/v1/versao", { cache: "no-store" });
    if (!res.ok) return null;
    const body = (await res.json()) as { data?: { versao?: unknown } };
    return typeof body.data?.versao === "string" ? body.data.versao : null;
  } catch {
    return null;
  }
}

export function useVersaoNova(): { pendente: boolean; atualizar: () => void } {
  const [versaoNova, setVersaoNova] = useState<string | null>(null);
  // Marcado na montagem (efeito abaixo): a aba recém-aberta conta como em uso.
  const ultimaAtividade = useRef(0);

  // Desligado fora da imagem do CI: nada a comparar.
  const ativo = VERSAO_DO_BUILD !== "dev";

  const avaliar = useCallback((servidor: string | null) => {
    const decisao = decidirRecarga({
      versaoDaAba: VERSAO_DO_BUILD,
      versaoDoServidor: servidor,
      oculta: document.hidden,
      ociosoHaMs: Date.now() - ultimaAtividade.current,
      digitando: digitandoAgora(),
      ultimaRecargaEm: lerUltimaRecarga(),
      agora: Date.now(),
    });
    if (decisao === "recarregar") recarregar();
    return decisao;
  }, []);

  // Pergunta a versão: periodicamente, ao voltar a ficar visível e ao voltar a rede.
  useEffect(() => {
    if (!ativo) return;
    let cancelado = false;

    const verificar = async () => {
      const servidor = await versaoDoServidor();
      if (cancelado || !servidor) return;
      if (avaliar(servidor) !== "nada") setVersaoNova(servidor);
    };

    const aoMudarVisibilidade = () => {
      if (!document.hidden) void verificar();
    };

    const timer = window.setInterval(() => void verificar(), VERIFICAR_A_CADA_MS);
    document.addEventListener("visibilitychange", aoMudarVisibilidade);
    window.addEventListener("online", verificar);
    void verificar();

    return () => {
      cancelado = true;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", aoMudarVisibilidade);
      window.removeEventListener("online", verificar);
    };
  }, [ativo, avaliar]);

  // Atividade do usuário: o que define "ocioso".
  useEffect(() => {
    if (!ativo) return;
    const marcar = () => {
      ultimaAtividade.current = Date.now();
    };
    marcar();
    const eventos = ["pointerdown", "keydown", "wheel", "touchstart"] as const;
    for (const e of eventos) window.addEventListener(e, marcar, { passive: true });
    return () => {
      for (const e of eventos) window.removeEventListener(e, marcar);
    };
  }, [ativo]);

  // Com versão nova pendente: reavalia de tempos em tempos e no instante em que
  // a aba é escondida (o momento mais seguro para recarregar).
  useEffect(() => {
    if (!versaoNova) return;
    const reavaliar = () => void avaliar(versaoNova);
    const aoMudarVisibilidade = () => {
      if (document.hidden) reavaliar();
    };
    const timer = window.setInterval(reavaliar, REAVALIAR_MS);
    document.addEventListener("visibilitychange", aoMudarVisibilidade);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", aoMudarVisibilidade);
    };
  }, [versaoNova, avaliar]);

  return { pendente: versaoNova !== null, atualizar: recarregar };
}
