"use client";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { apiClient } from "@/lib/api/client";
import type { CanalParaEnvio } from "@/lib/clinica/assinatura";
import type { PacoteDetalhe, PacoteDoCliente, RegistrarSessaoInput, Sessao, SituacaoPacote } from "@/lib/clinica/pacotes";

const RAIZ = ["clinica", "pacotes-cliente"] as const;

export function usePacotes(
  filtro: { contactId?: string; situacao?: SituacaoPacote } = {},
  opcoes: { enabled?: boolean; semRetentativa?: boolean } = {},
) {
  const qs = new URLSearchParams();
  if (filtro.contactId) qs.set("contact_id", filtro.contactId);
  if (filtro.situacao) qs.set("situacao", filtro.situacao);
  const sufixo = qs.toString() ? `?${qs}` : "";
  return useQuery({
    queryKey: [...RAIZ, "lista", filtro.contactId ?? null, filtro.situacao ?? null] as const,
    queryFn: () => apiClient.get<{ data: PacoteDoCliente[] }>(`/api/v1/clinica/pacotes${sufixo}`).then((r) => r.data),
    enabled: opcoes.enabled ?? true,
    // Quem consulta "de passagem" (ex.: a Agenda, que só oferece o pacote SE o módulo existir) não
    // quer ficar tentando de novo um 404 de módulo não contratado.
    ...(opcoes.semRetentativa ? { retry: false } : {}),
  });
}

export function usePacote(id: string) {
  return useQuery({
    queryKey: [...RAIZ, "detalhe", id] as const,
    queryFn: () => apiClient.get<{ data: PacoteDetalhe }>(`/api/v1/clinica/pacotes/${encodeURIComponent(id)}`).then((r) => r.data),
  });
}

type Acao =
  | { tipo: "congelar" | "descongelar"; id: string; motivo: string }
  | { tipo: "prorrogar"; id: string; dias: number; motivo: string }
  | { tipo: "ajustar"; saldoId: string; quantidade: number; motivo: string };

export function useAcaoPacote() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (a: Acao) => {
      if (a.tipo === "ajustar") {
        return apiClient.post(`/api/v1/clinica/pacotes/saldos/${encodeURIComponent(a.saldoId)}/ajustar`, {
          quantidade: a.quantidade,
          motivo: a.motivo,
        });
      }
      const corpo = a.tipo === "prorrogar" ? { dias: a.dias, motivo: a.motivo } : { motivo: a.motivo };
      return apiClient.post(`/api/v1/clinica/pacotes/${encodeURIComponent(a.id)}/${a.tipo}`, corpo);
    },
    onSuccess: () => void qc.invalidateQueries({ queryKey: RAIZ }),
  });
}

// ---- Sessões (Fase 3b) ----

export function useSessoes(filtro: { pacoteId?: string; contactId?: string; fila?: boolean }) {
  const qs = new URLSearchParams();
  if (filtro.pacoteId) qs.set("pacote_id", filtro.pacoteId);
  if (filtro.contactId) qs.set("contact_id", filtro.contactId);
  if (filtro.fila) qs.set("fila", "1");
  return useQuery({
    queryKey: [...RAIZ, "sessoes", filtro.pacoteId ?? null, filtro.contactId ?? null, !!filtro.fila] as const,
    // A confirmação chega pelo WhatsApp do cliente: a tela acompanha sozinha.
    refetchInterval: 30_000,
    queryFn: () => apiClient.get<{ data: Sessao[] }>(`/api/v1/clinica/sessoes${qs.toString() ? `?${qs}` : ""}`).then((r) => r.data),
  });
}

export function useCanaisSessao(habilitado: boolean) {
  return useQuery({
    queryKey: [...RAIZ, "canais-sessao"] as const,
    enabled: habilitado,
    queryFn: () => apiClient.get<{ data: CanalParaEnvio[] }>("/api/v1/clinica/sessoes/canais").then((r) => r.data),
  });
}

export function useRegistrarSessao() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: RegistrarSessaoInput) =>
      apiClient
        .post<{
          data: { id: string; status: string; saldo: number | null; ja_existia: boolean; pedido: { enviado: boolean; erro: string | null } | null };
        }>("/api/v1/clinica/sessoes", input)
        .then((r) => r.data),
    onSuccess: () => void qc.invalidateQueries({ queryKey: RAIZ }),
  });
}

export function useConfirmarPresencial() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, png }: { id: string; png: string }) =>
      apiClient.post(`/api/v1/clinica/sessoes/${encodeURIComponent(id)}/presencial`, { assinatura_png: png }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: RAIZ }),
  });
}

export function useDecidirSessao() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, acao, motivo }: { id: string; acao: "confirmar" | "estornar"; motivo: string }) =>
      apiClient.post(`/api/v1/clinica/sessoes/${encodeURIComponent(id)}/${acao}`, { motivo }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: RAIZ }),
  });
}
