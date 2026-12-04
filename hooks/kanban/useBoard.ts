"use client";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";
import { ehEcoLocal } from "@/lib/kanban/local-echo";
import { useActiveOrg } from "@/hooks/auth/AuthProvider";
import { criarAgrupador, type Agrupador } from "@/hooks/realtime/agrupador";
import { useRealtimeChannel } from "@/hooks/realtime/useRealtimeChannel";
import { useRefetchDeSeguranca } from "@/hooks/realtime/useRefetchDeSeguranca";
import { apiClient } from "@/lib/api/client";
import { MAX_LEADS_NO_DELTA, aplicarDelta, leadsDoContato } from "@/lib/kanban/aplicar-delta";
import type { BoardData, BoardDelta } from "@/lib/kanban/types";

/**
 * Fetch board via API route (NOT direct supabase-js).
 *
 * Why: the auth cookie `sb-deskcomm-auth` is httpOnly so the browser Supabase
 * client cannot read it — auth.uid() ends up null, RLS hides the pipeline,
 * and PostgREST returns PGRST116. Routing through /api/v1/pipelines/[id]/board
 * uses the server-side cookie reader, identical to every other authed query.
 */
async function fetchBoard(pipelineId: string): Promise<BoardData> {
  const res = await apiClient.get<{ data: BoardData }>(
    `/api/v1/pipelines/${pipelineId}/board`,
  );
  // apiClient unwraps { data, meta } envelope already in some helpers;
  // ours returns the parsed JSON literally. Handle both shapes safely.
  if (res && typeof res === "object" && "data" in res) {
    return (res as { data: BoardData }).data;
  }
  return res as unknown as BoardData;
}

/** Só os leads pedidos, enriquecidos como no board inteiro (camada 2). */
async function fetchDelta(pipelineId: string, ids: string[]): Promise<BoardDelta> {
  const res = await apiClient.get<{ data: BoardDelta }>(
    `/api/v1/pipelines/${pipelineId}/board?leads=${ids.map(encodeURIComponent).join(",")}`,
  );
  if (res && typeof res === "object" && "data" in res) return (res as { data: BoardDelta }).data;
  return res as unknown as BoardDelta;
}

/** O `contact_id` de um evento de `calendar_appointments` (new, ou old no delete). */
function contatoDoEvento(payload: unknown): string | null {
  if (!payload || typeof payload !== "object") return null;
  const p = payload as { new?: { contact_id?: unknown }; old?: { contact_id?: unknown } };
  const id = p.new?.contact_id ?? p.old?.contact_id;
  return typeof id === "string" ? id : null;
}

/**
 * Quanto tempo o card fica marcado como "acabou de chegar".
 *
 * NÃO é para bater com `--duration-slow` (320ms) do CSS, e a diferença é
 * DELIBERADA: com movimento normal a animação dura os 320ms e o resto da
 * janela é invisível; com `prefers-reduced-motion` o fundo estático fica os
 * 1200ms inteiros, que é o que torna a alternativa perceptível — 320ms de
 * fundo estático ninguém vê. Alinhar os dois números "para consertar a
 * divergência" apaga a pista de acessibilidade.
 */
const PULSE_MS = 1_200;

/**
 * No máximo UMA recarga do board por este intervalo, por aba. A primeira
 * mudança aparece na hora; uma rajada (vários leads mudando, o canal
 * reassinando) vira uma recarga só no fim da janela. Ver `agrupador.ts` — e
 * 2026-12-03, quando recargas em laço do board de 1000+ leads derrubaram o banco.
 */
export const INTERVALO_RECARGA_BOARD_MS = 3_000;

/** O id do lead dentro do payload do postgres_changes (new, ou old no delete). */
function idDoEvento(payload: unknown): string | null {
  if (!payload || typeof payload !== "object") return null;
  const p = payload as { new?: { id?: unknown }; old?: { id?: unknown } };
  const id = p.new?.id ?? p.old?.id;
  return typeof id === "string" ? id : null;
}

export function useBoard(pipelineId: string | null) {
  const qc = useQueryClient();
  const queryKey = ["board", pipelineId] as const;

  /**
   * Cards que acabaram de mudar POR EVENTO REMOTO — o pulso da Wave 3.
   *
   * Só entra aqui o que veio de fora: a própria ação já tem feedback (o card se
   * move sob o cursor) e pulsar nela seria ruído com cara de novidade. Cada id
   * sai sozinho depois de PULSE_MS: o pulso acontece UMA vez e cessa, em vez de
   * virar destaque persistente.
   */
  const [pulses, setPulses] = useState<Map<string, number>>(new Map());
  const timers = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());

  // ── Camada 2: o evento traz o id; a aba pede SÓ aquele lead ──────────────
  // Os ids que mudaram desde a última sincronização, e se algo exige a recarga
  // completa (reassinatura do canal — eventos podem ter se perdido —, evento
  // sem id, ou mudanças demais de uma vez).
  const pendentes = useRef<Set<string>>(new Set());
  const precisaCompleto = useRef(false);

  const sincronizar = useCallback(async () => {
    if (!pipelineId) return;
    const chave = ["board", pipelineId] as const;
    const ids = [...pendentes.current];
    const completo = precisaCompleto.current;
    pendentes.current.clear();
    precisaCompleto.current = false;

    const atual = qc.getQueryData<BoardData>(chave);
    if (completo || !atual || ids.length > MAX_LEADS_NO_DELTA) {
      void qc.invalidateQueries({ queryKey: chave });
      return;
    }
    if (ids.length === 0) return;
    try {
      const delta = await fetchDelta(pipelineId, ids);
      qc.setQueryData<BoardData>(chave, (b) => (b ? aplicarDelta(b, delta) : b));
    } catch {
      // Delta falhou: a recarga completa é a rede — nunca deixar a tela velha.
      void qc.invalidateQueries({ queryKey: chave });
    }
  }, [qc, pipelineId]);

  // Uma sincronização agrupada por board. O agrupador nasce e morre com o pipeline.
  const agrupador = useRef<Agrupador | null>(null);
  useEffect(() => {
    const a = criarAgrupador(() => void sincronizar(), INTERVALO_RECARGA_BOARD_MS);
    pendentes.current.clear();
    precisaCompleto.current = false;
    agrupador.current = a;
    return () => {
      a.cancelar();
      agrupador.current = null;
    };
  }, [sincronizar]);
  const recarregar = useCallback(() => agrupador.current?.chamar(), []);
  /** Recarga completa (agrupada): para o que não dá para resolver por id. */
  const recarregarTudo = useCallback(() => {
    precisaCompleto.current = true;
    agrupador.current?.chamar();
  }, []);

  const query = useQuery({
    queryKey,
    queryFn: () => fetchBoard(pipelineId as string),
    enabled: !!pipelineId,
  });

  const onChange = useCallback(
    (payload: unknown) => {
      // Sincroniza o board, AGRUPADO: a primeira mudança na hora, uma rajada
      // vira uma sincronização por INTERVALO_RECARGA_BOARD_MS. Com id, busca só
      // aquele lead; sem id (inclusive a reassinatura do canal, quando eventos
      // podem ter se perdido), recarrega tudo. O movimento do próprio usuário já
      // aparece antes, pelo onMutate otimista do useMoveCard.
      const leadId = idDoEvento(payload);
      if (leadId) pendentes.current.add(leadId);
      else precisaCompleto.current = true;
      recarregar();

      // Janela, não marca gasta por evento: uma ação minha chega aqui em DUAS
      // parcelas (o movimento e o carimbo de `last_activity_at` da atividade).
      if (!leadId || ehEcoLocal(leadId)) return;

      // CONTADOR, não booleano. Com um Set, o segundo evento remoto no mesmo
      // card dentro da janela não mudava nada: o id já estava lá, a classe
      // nunca saía do elemento e a animação CSS não reinicia sem a classe
      // sair — pior, o timeout do primeiro evento apagava tudo no meio do
      // segundo. Chegava coisa de fora e a tela não dizia nada, que é o pecado
      // que esta peça existe para matar.
      setPulses((atual) => {
        const proximo = new Map(atual);
        proximo.set(leadId, (proximo.get(leadId) ?? 0) + 1);
        return proximo;
      });

      // Cada evento reinicia a contagem: a janela é do ÚLTIMO evento.
      const anterior = timers.current.get(leadId);
      if (anterior) clearTimeout(anterior);
      timers.current.set(
        leadId,
        setTimeout(() => {
          timers.current.delete(leadId);
          setPulses((atual) => {
            if (!atual.has(leadId)) return atual;
            const proximo = new Map(atual);
            proximo.delete(leadId);
            return proximo;
          });
        }, PULSE_MS),
      );
    },
    [recarregar],
  );

  // Evento da Agenda chega pelo CONTATO: atualiza só os cards desse contato.
  // Delete sem `contact_id` (só a chave vem no `old`) → recarga completa.
  const onAgendaChange = useCallback(
    (payload: unknown) => {
      const contato = contatoDoEvento(payload);
      if (!contato) return recarregarTudo();
      const ids = leadsDoContato(qc.getQueryData<BoardData>(["board", pipelineId]), contato);
      if (ids.length === 0) return; // contato sem card neste board: nada a mudar
      for (const id of ids) pendentes.current.add(id);
      recarregar();
    },
    [qc, pipelineId, recarregar, recarregarTudo],
  );

  // O STATUS DO CANAL NÃO PODE SER DESCARTADO. `useRealtimeChannel` calcula
  // SUBSCRIBED / CHANNEL_ERROR / TIMED_OUT / CLOSED e, sem atribuir o retorno,
  // esse valor morria na linha seguinte — enquanto ele é o único que separa
  // DUAS FAMÍLIAS INTEIRAS de causa: "a assinatura morreu" e "nada aconteceu"
  // têm exatamente a mesma aparência na tela, que é silêncio.
  //
  // Assinatura que morre calada é peça sem sinal de vida: o "log morto" do
  // checklist do sistema vivo, na versão cara, porque a tela continua parecendo
  // certa enquanto o board já não escuta mais nada.
  const { status: realtimeStatus, ultimaEntrega } = useRealtimeChannel({
    name: pipelineId ? `kanban-${pipelineId}` : "kanban-disabled",
    postgresChanges: pipelineId
      ? {
          event: "*",
          schema: "public",
          table: "crm_leads",
          filter: `pipeline_id=eq.${pipelineId}`,
        }
      : undefined,
    onChange,
    enabled: !!pipelineId,
  });

  // O card mostra o compromisso da AGENDA (`next_meeting_at`/`next_meeting_status`,
  // ver `withNextMeetings`). Mudança só em `calendar_appointments` — cancelar na
  // Agenda, o cliente confirmar pelo WhatsApp — não toca `crm_leads`, então o
  // canal acima não a vê. Este atualiza os cards do contato quando a Agenda da organização muda.
  const orgId = useActiveOrg()?.orgId ?? null;
  useRealtimeChannel({
    name: pipelineId && orgId ? `kanban-agenda-${pipelineId}` : "kanban-agenda-disabled",
    postgresChanges:
      pipelineId && orgId
        ? { event: "*", schema: "public", table: "calendar_appointments", filter: `organization_id=eq.${orgId}` }
        : undefined,
    onChange: onAgendaChange,
    enabled: Boolean(pipelineId && orgId),
  });

  // Timers pendentes morrem com o componente — senão um setState chega depois
  // do unmount e o React reclama (e o Map de timers vaza).
  useEffect(() => {
    const pendentes = timers.current;
    return () => {
      for (const t of pendentes.values()) clearTimeout(t);
      pendentes.clear();
    };
  }, []);

  // A REDE DE SEGURANÇA. Sem ela, um canal que para de entregar deixa o board
  // congelado num passado que parece presente — e nem voltar para a aba
  // conserta. A assinatura é a contagem de leads mais o maior `updated_at`: é
  // sensível a exatamente o que o canal deveria ter trazido (lead novo, lead
  // movido, lead editado) e barata de calcular a cada verificação.
  const seguranca = useRefetchDeSeguranca<BoardData>({
    queryKey,
    assinatura: (d) => {
      const leads = d?.leads ?? [];
      let maior = "";
      for (const l of leads) {
        const u = (l as { updated_at?: string }).updated_at ?? "";
        if (u > maior) maior = u;
      }
      return `${leads.length}:${maior}`;
    },
    ultimaEntrega,
    enabled: !!pipelineId,
  });

  return { ...query, pulses, realtimeStatus, seguranca };
}
