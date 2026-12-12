"use client";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { showApiError } from "@/components/feedback/ApiErrorToast";
import { apiClient } from "@/lib/api/client";
import type { AudienceFilter } from "@/lib/campaigns/audience";
import type { MotivoDePausa } from "@/lib/campaigns/motivos-de-pausa";
import type { JanelaEmDias } from "@/lib/campaigns/regras-de-envio";
import type { VelocidadeDaCampanha } from "@/lib/campaigns/velocidade";
import type { VariableMapping } from "@/lib/messaging/variable-mapping";

export interface CampaignSummary {
  id: string;
  name: string;
  status: "draft" | "queued" | "running" | "paused" | "completed" | "cancelled";
  template_name: string;
  template_language: string;
  total_recipients: number;
  sent_count: number;
  failed_count: number;
  created_at: string;
  started_at: string | null;
  completed_at: string | null;
  /** Cliques no botão de link da campanha; `null` quando o modelo não tem esse botão. */
  cliques?: number | null;
  channel_session_id?: string;
  velocidade?: VelocidadeDaCampanha | null;
  /** Por que parou (migration 0218). `null` quando não está pausada ou é anterior ao campo. */
  pausa_motivo?: MotivoDePausa | null;
  pausa_detalhe?: string | null;
  pausada_em?: string | null;
  bloco_tamanho?: number | null;
  bloco_espera_minutos?: number | null;
  bloco_enviados?: number | null;
  proximo_bloco_em?: string | null;
}

/** O painel de UMA campanha (`GET /api/v1/campaigns/[id]/resultado`). */
export interface ResultadoDaCampanha {
  total: number;
  pendentes: number;
  aceitas: number;
  entregues: number;
  lidas: number;
  respostas: number;
  saidas: number;
  falhas: number;
  falhas_por_codigo: Array<{ codigo: string; quantidade: number; explicacao: string }>;
  /** Cliques no link do CRM + pessoas que tocaram num botão de resposta. `null` = sem como medir. */
  cliques: number | null;
  /** Pessoas por botão de resposta rápida, do mais tocado ao menos (migration 0244). */
  cliques_por_botao: Array<{ botao: string; pessoas: number }>;
  /** Lado do CRM, sem limite de tempo; `null` quando o cálculo falhou. */
  agendamentos_realizados: number | null;
  vendas: number | null;
  valor_vendido_cents: number | null;
}

export interface NumeroDaApi {
  id: string;
  nome: string;
  telefone: string | null;
  conectado: boolean;
  qualidade: string | null;
  limite: string | null;
  ultimo_evento: string | null;
  atualizado_em: string | null;
  campanhas_andando: number;
}

/** Atualiza junto com a lista enquanto a campanha anda; parada, não muda mais sozinha. */
export function useResultadoDaCampanha(id: string, aberto: boolean, andando: boolean) {
  return useQuery({
    queryKey: [...QUERY_KEY, id, "resultado"],
    queryFn: async () => apiClient.get<{ data: ResultadoDaCampanha }>(`/api/v1/campaigns/${id}/resultado`),
    enabled: aberto,
    refetchInterval: aberto && andando ? 30_000 : false,
  });
}

export function useNumerosDaApi() {
  return useQuery({
    queryKey: [...QUERY_KEY, "numeros"],
    queryFn: async () => apiClient.get<{ data: { numeros: NumeroDaApi[] } }>("/api/v1/campaigns/numeros"),
    refetchInterval: 60_000,
  });
}

const QUERY_KEY = ["campaigns"];

export function useCampaigns() {
  return useQuery({
    queryKey: QUERY_KEY,
    queryFn: async () => apiClient.get<{ data: { campaigns: CampaignSummary[] } }>("/api/v1/campaigns"),
    // Campanha em andamento muda a cada minuto (o despachante roda a cada
    // tick de cron) — sem refetch periódico a barra de progresso ficaria
    // parada até o operador recarregar a página à mão.
    refetchInterval: (query) =>
      (query.state.data?.data.campaigns ?? []).some((c) => c.status === "running" || c.status === "queued")
        ? 15_000
        : false,
  });
}

export interface CreateCampaignInput {
  name: string;
  channel_session_id: string;
  template_name: string;
  template_language: string;
  variable_mapping: VariableMapping;
  audience: AudienceFilter;
  regras?: RegrasDeEnvioInput;
  velocidade?: VelocidadeDaCampanha;
  /** Espera programada entre blocos; `null` = manda direto até o fim. */
  blocos?: { tamanho: number; espera_minutos: number } | null;
}

/** As regras como a API as recebe (snake_case). `null` = regra desligada. */
export interface RegrasDeEnvioInput {
  excluir_quem_recebeu_dias: JanelaEmDias | null;
  limite: number | null;
}

export interface ContagemDoPublico {
  total: number;
  do_filtro: number;
  excluidos_por_recente: number;
  cortados_pelo_limite: number;
}

export function useCreateCampaign() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (input: CreateCampaignInput) =>
      apiClient.post<{ data: { id: string; total_recipients: number } }>("/api/v1/campaigns", input),
    onError: showApiError,
    onSuccess: () => qc.invalidateQueries({ queryKey: QUERY_KEY }),
  });
}

export function usePreviewAudience() {
  return useMutation({
    mutationFn: async (args: { audience: AudienceFilter; regras: RegrasDeEnvioInput }) =>
      apiClient.post<{ data: ContagemDoPublico }>("/api/v1/campaigns/preview", {
        ...args.audience,
        ...args.regras,
      }),
    onError: showApiError,
  });
}

function useCampaignAction(acao: "start" | "pause" | "cancel") {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (id: string) =>
      apiClient.post<{ data: { status: string } }>(`/api/v1/campaigns/${id}/${acao}`, {}),
    onError: showApiError,
    onSuccess: () => qc.invalidateQueries({ queryKey: QUERY_KEY }),
  });
}

export const useStartCampaign = () => useCampaignAction("start");
export const usePauseCampaign = () => useCampaignAction("pause");
export const useCancelCampaign = () => useCampaignAction("cancel");
