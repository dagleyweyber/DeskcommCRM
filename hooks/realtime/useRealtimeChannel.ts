"use client";
import { useEffect, useId, useRef, useState, type RefObject } from "react";
import { createClient } from "@/lib/supabase/browser";
import { obterTokenRealtime } from "@/lib/supabase/realtime-token";
import type { RealtimeChannel } from "@supabase/supabase-js";

export type RealtimeStatus =
  | "connecting"
  | "subscribed"
  | "channel_error"
  | "timed_out"
  | "closed";

export interface UseRealtimeChannelOpts {
  name: string;
  postgresChanges?: {
    event: "INSERT" | "UPDATE" | "DELETE" | "*";
    schema?: string;
    table: string;
    filter?: string;
  };
  broadcast?: { event: string };
  onChange: (payload: unknown) => void;
  enabled?: boolean;
}

/**
 * Autenticação do socket do Realtime — NUNCA anônima.
 *
 * O token vem de `obterTokenRealtime` (lib/supabase/realtime-token.ts), que é
 * também a fonte configurada no client do browser (`realtime.accessToken`):
 * o realtime-js a consulta a cada heartbeat e a cada (re)conexão, e ela renova
 * o token antes de expirar. Aqui só garantimos que o socket JÁ TEM o token do
 * usuário antes de assinar.
 *
 * ⚠️ HISTÓRICO, para não voltar: a versão anterior chamava `setAuth(token)` uma
 * vez e, se a rota demorasse mais de 1,5 s, ASSINAVA ANÔNIMO ("prazo estourado
 * = canal anônimo"). E mesmo autenticado, o heartbeat trocava o token pela anon
 * key (a fonte padrão do supabase-js não enxerga o cookie httpOnly). Medido em
 * produção: 17 de 27 assinaturas anônimas, `apply_rls` falhando em
 * `fn_is_platform_admin` para o lote inteiro, reassinatura em laço e o board
 * recarregando até derrubar o banco (2026-12-03). Canal anônimo não entrega
 * nada e ainda atrapalha os outros: é melhor NÃO assinar e tentar de novo.
 */
export async function autenticarRealtime(supabase: ReturnType<typeof createClient>): Promise<boolean> {
  try {
    await obterTokenRealtime();
    // Sem argumento: o realtime-js consulta a fonte configurada (a nossa) e
    // empurra o token para o socket e para os canais já assinados.
    await supabase.realtime.setAuth();
    return true;
  } catch {
    return false;
  }
}

/** Recuo da próxima tentativa: exponencial, com teto e jitter (as abas não voltam juntas). */
export function esperaDaTentativa(tentativas: number, aleatorio: () => number = Math.random): number {
  const teto = Math.min(30_000, 1_000 * 2 ** tentativas);
  return Math.round(teto / 2 + aleatorio() * (teto / 2));
}

/**
 * Quanto tempo o canal precisa ficar de pé para o recuo voltar ao início.
 * Zerar no primeiro SUBSCRIBED era o laço: assina → cai → espera 1 s → assina
 * → cai… e cada volta forçava o consumidor a recarregar tudo.
 */
export const ESTAVEL_MS = 60_000;

export function useRealtimeChannel(opts: UseRealtimeChannelOpts): {
  status: RealtimeStatus;
  /**
   * Instante da última entrega deste canal (`.current` é null se nunca entregou).
   *
   * ⚠️ DEVOLVE A REF, NÃO O VALOR, e isso é correção e não estilo: ler
   * `.current` aqui no render entregaria um número CONGELADO naquele render —
   * a ref muda depois e nada redesenha, então quem recebeu ficaria com carimbo
   * velho até algo mais causar um render. Funcionava por acidente (a query
   * redesenha ao invalidar), e falharia justamente na janela entre a entrega e
   * esse redesenho, que é onde o detector de perda dispara.
   *
   * Virar `useState` resolveria a propagação e criaria pior: o valor entra nas
   * dependências do efeito e o canal RE-ASSINA a cada evento, perdendo eventos
   * na reassinatura. Quem lê isto é um timer — roda fora do render e enxerga
   * `.current` sempre fresco.
   */
  ultimaEntrega: RefObject<number | null>;
} {
  const { name, postgresChanges, broadcast, onChange, enabled = true } = opts;

  // ref makes onChange identity-stable so changing handler doesn't re-subscribe
  const onChangeRef = useRef(onChange);
  useEffect(() => {
    onChangeRef.current = onChange;
  }, [onChange]);

  /**
   * QUANDO este canal entregou algo pela última vez.
   *
   * Existe para o refetch de segurança poder responder "houve entrega
   * recente?" — sem esse sinal, uma diferença entre o que o servidor tem e o
   * que a tela mostra é indistinguível de "nada aconteceu no intervalo", e a
   * checagem só consegue REPROVAR, nunca aprovar.
   *
   * `useRef` e não `useState` porque virar dependência de efeito faria o canal
   * re-assinar a cada evento, perdendo eventos na janela da reassinatura. A
   * ref ATRAVESSA a fronteira do hook em vez de ser lida aqui — ver o tipo de
   * retorno, onde está por que ler `.current` no render seria defeito.
   */
  const ultimaEntrega = useRef<number | null>(null);

  const [status, setStatus] = useState<RealtimeStatus>(enabled ? "connecting" : "closed");

  // React 19 strict mode mounts effects twice in dev. If two consumers ever
  // share the same logical channel name (or the same component re-mounts),
  // Supabase reuses the existing channel object — calling `.on()` after the
  // prior `.subscribe()` errors out. Append a stable per-instance suffix so
  // every hook call owns its own channel topology.
  const instanceId = useId();

  useEffect(() => {
    if (!enabled) {
      setStatus("closed");
      return;
    }
    const supabase = createClient();
    const channelName = `${name}::${instanceId}`;

    const handler = (payload: unknown) => {
      // Carimba ANTES de entregar: se o consumidor lançar, a entrega ainda
      // aconteceu — e o refetch de segurança precisa saber disso para não
      // acusar o canal de ter perdido o que ele trouxe.
      ultimaEntrega.current = Date.now();
      onChangeRef.current(payload);
    };

    // `active` guarda o canal VIGENTE. Cada tentativa cria um objeto novo, e a
    // comparação `active !== novo` nos callbacks descarta o que sobrou de uma
    // tentativa anterior — sem ela, um canal velho que responde tarde
    // sobrescreveria o estado do canal que já está de pé.
    let active: RealtimeChannel | null = null;
    let cancelado = false;
    let tentativas = 0;
    // Caiu desde a última entrega garantida? Decide se a volta força a busca do
    // que passou — separado de `tentativas`, que agora só zera com estabilidade.
    let houveQueda = false;
    let retomada: ReturnType<typeof setTimeout> | null = null;
    let estabilidade: ReturnType<typeof setTimeout> | null = null;
    setStatus("connecting");

    const agendarRetomada = () => {
      if (cancelado) return;
      houveQueda = true;
      if (estabilidade) clearTimeout(estabilidade);
      estabilidade = null;
      const espera = esperaDaTentativa(tentativas);
      tentativas++;
      if (retomada) clearTimeout(retomada);
      retomada = setTimeout(() => {
        if (cancelado) return;
        if (active) supabase.removeChannel(active);
        montar();
      }, espera);
    };

    /**
     * Monta o canal do zero e assina.
     *
     * DO ZERO, e não `subscribe()` de novo no mesmo objeto: um canal que entrou
     * em erro não volta — o socket já derrubou a topologia dele, e reassinar o
     * mesmo objeto devolve SUBSCRIBED sem nunca mais entregar.
     */
    const montar = () => {
      if (cancelado) return;

      let novo: RealtimeChannel = supabase.channel(`${channelName}#${tentativas}`);
      if (postgresChanges) {
        novo = novo.on(
          "postgres_changes",
          {
            event: postgresChanges.event,
            schema: postgresChanges.schema ?? "public",
            table: postgresChanges.table,
            ...(postgresChanges.filter ? { filter: postgresChanges.filter } : {}),
          },
          handler,
        );
      }
      if (broadcast) novo = novo.on("broadcast", { event: broadcast.event }, handler);
      active = novo;

      void autenticarRealtime(supabase).then((autenticou) => {
        if (cancelado || active !== novo) return;
        // Sem token do usuário NÃO assina (anônimo não entrega e derruba o lote
        // dos outros). A tela segue pelo refetch de segurança até voltar.
        if (!autenticou) {
          setStatus("connecting");
          agendarRetomada();
          return;
        }
        novo.subscribe((s) => {
          if (cancelado || active !== novo) return;
          const map: Record<string, RealtimeStatus> = {
            SUBSCRIBED: "subscribed",
            CHANNEL_ERROR: "channel_error",
            TIMED_OUT: "timed_out",
            CLOSED: "closed",
          };
          setStatus(map[s] ?? "connecting");

          if (s === "SUBSCRIBED") {
            // Voltou de uma queda: o Realtime não guarda o que passou, então
            // força UMA busca. Quem consome agrupa essas buscas (useBoard).
            if (houveQueda) {
              houveQueda = false;
              handler({ tipo: "reassinado" });
            }
            // O recuo só volta ao início se o canal FICAR de pé.
            if (estabilidade) clearTimeout(estabilidade);
            estabilidade = setTimeout(() => {
              tentativas = 0;
              estabilidade = null;
            }, ESTAVEL_MS);
            return;
          }

          if (s === "CHANNEL_ERROR" || s === "TIMED_OUT" || s === "CLOSED") {
            agendarRetomada();
          }
        });
      });
    };

    montar();

    return () => {
      cancelado = true;
      if (retomada) clearTimeout(retomada);
      if (estabilidade) clearTimeout(estabilidade);
      if (active) {
        supabase.removeChannel(active);
        active = null;
      }
    };
    // intentionally omit onChange (ref); only re-subscribe when channel topology changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [name, enabled, instanceId, postgresChanges?.event, postgresChanges?.table, postgresChanges?.filter, postgresChanges?.schema, broadcast?.event]);

  return { status, ultimaEntrega };
}
