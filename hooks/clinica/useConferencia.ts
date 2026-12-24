"use client";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { apiClient } from "@/lib/api/client";
import type { AcaoConferenciaInput, EventoConferencia, Extrato, MembroEquipe } from "@/lib/clinica/conferencia";

const RAIZ = ["clinica", "conferencia"] as const;

/** O extrato do período. Atualiza ao voltar para a aba (outra pessoa pode ter conferido). */
export function useExtrato(de: string, ate: string) {
  return useQuery({
    queryKey: [...RAIZ, "extrato", de, ate],
    queryFn: () =>
      apiClient
        .get<{ data: Extrato }>(`/api/v1/clinica/conferencia?de=${de}&ate=${ate}`)
        .then((r) => r.data),
    staleTime: 30_000,
    placeholderData: (anterior) => anterior,
  });
}

export function useHistoricoConferencia(pagamentoId: string | null) {
  return useQuery({
    queryKey: [...RAIZ, "historico", pagamentoId],
    queryFn: () =>
      apiClient
        .get<{ data: EventoConferencia[] }>(`/api/v1/clinica/conferencia/${pagamentoId}/historico`)
        .then((r) => r.data),
    enabled: !!pagamentoId,
  });
}

export function useAcaoConferencia() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: AcaoConferenciaInput) =>
      apiClient.post<{ data: { linhas: number } }>("/api/v1/clinica/conferencia", input).then((r) => r.data),
    onSuccess: () => void qc.invalidateQueries({ queryKey: RAIZ }),
  });
}

export function useEquipeFinanceira(ativo: boolean) {
  return useQuery({
    queryKey: [...RAIZ, "equipe"],
    queryFn: () => apiClient.get<{ data: MembroEquipe[] }>("/api/v1/clinica/conferencia/equipe").then((r) => r.data),
    enabled: ativo,
  });
}

export function useDefinirMembroFinanceiro() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { user_id: string; financeiro: boolean }) =>
      apiClient.put("/api/v1/clinica/conferencia/equipe", input),
    onSuccess: () => void qc.invalidateQueries({ queryKey: [...RAIZ, "equipe"] }),
  });
}
