"use client";
import { useQuery } from "@tanstack/react-query";

import { apiClient } from "@/lib/api/client";
import type { SituacaoDoHorario } from "@/lib/agenda/horario-personalizado";
import type { HorarioLivre } from "@/lib/agenda/tipos";

export interface FiltroDosHorarios {
  /** Sala fixa; ausente = qualquer sala permitida para o serviço. */
  roomId?: string | null;
  /** "YYYY-MM-DD" — o dia escolhido no calendário. */
  data?: string | null;
  /** Compromisso em edição — não conta como ocupado contra ele mesmo. */
  ignorarId?: string | null;
}

/** Um serviço da consulta: o id e a duração (com o ajuste da recepção, se houver). */
export interface ServicoDaConsulta {
  eventTypeId: string;
  duracao: number;
}

function paramsDosServicos(servicos: ServicoDaConsulta[]): URLSearchParams {
  const params = new URLSearchParams();
  params.set("event_type_ids", servicos.map((s) => s.eventTypeId).join(","));
  params.set("duracoes", servicos.map((s) => s.duracao).join(","));
  return params;
}

const chaveDosServicos = (servicos: ServicoDaConsulta[] | null) =>
  servicos ? servicos.map((s) => `${s.eventTypeId}:${s.duracao}`).join("|") : null;

/** Horários livres para UMA SEQUÊNCIA de serviços (duração somada; só salas que atendem a todos). */
export function useHorariosLivres(servicos: ServicoDaConsulta[] | null, filtro: FiltroDosHorarios = {}) {
  return useQuery({
    queryKey: ["agenda", "horarios-livres", chaveDosServicos(servicos), filtro.roomId ?? null, filtro.data ?? null, filtro.ignorarId ?? null] as const,
    queryFn: () => {
      const params = paramsDosServicos(servicos!);
      if (filtro.roomId) params.set("room_id", filtro.roomId);
      if (filtro.data) params.set("data", filtro.data);
      if (filtro.ignorarId) params.set("ignorar_id", filtro.ignorarId);
      return apiClient
        .get<{ data: HorarioLivre[] }>(`/api/v1/agenda/horarios-livres?${params.toString()}`)
        .then((r) => r.data);
    },
    enabled: Boolean(servicos && servicos.length > 0),
  });
}

export interface HorarioPersonalizadoAvaliado {
  situacao: SituacaoDoHorario;
  horario: HorarioLivre | null;
  duracao_minutos: number;
}

/** O horário DIGITADO pela recepção cabe? (`startsAt` = instante ISO já no fuso da clínica.) */
export function useHorarioPersonalizado(
  servicos: ServicoDaConsulta[] | null,
  startsAt: string | null,
  filtro: Pick<FiltroDosHorarios, "roomId" | "ignorarId"> = {},
) {
  return useQuery({
    queryKey: ["agenda", "horario-personalizado", chaveDosServicos(servicos), startsAt, filtro.roomId ?? null, filtro.ignorarId ?? null] as const,
    queryFn: () => {
      const params = paramsDosServicos(servicos!);
      params.set("starts_at", startsAt!);
      if (filtro.roomId) params.set("room_id", filtro.roomId);
      if (filtro.ignorarId) params.set("ignorar_id", filtro.ignorarId);
      return apiClient
        .get<{ data: HorarioPersonalizadoAvaliado }>(`/api/v1/agenda/horario-personalizado?${params.toString()}`)
        .then((r) => r.data);
    },
    enabled: Boolean(servicos && servicos.length > 0 && startsAt),
    // O resultado depende do relógio e da agenda de agora: não reaproveita resposta velha.
    staleTime: 0,
  });
}
