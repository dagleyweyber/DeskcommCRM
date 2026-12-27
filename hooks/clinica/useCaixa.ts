"use client";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { apiClient } from "@/lib/api/client";
import type { AbrirCaixaInput, DiaDoCaixa, FecharCaixaInput, MovimentoCaixaInput } from "@/lib/clinica/caixa";

const RAIZ = ["clinica", "caixa"] as const;

/**
 * O caixa de um dia (`data` ausente = hoje). A conta ao vivo muda quando entra
 * venda: atualiza a cada minuto com a aba aberta e ao voltar para a aba.
 */
export function useDiaDoCaixa(data?: string) {
  return useQuery({
    queryKey: [...RAIZ, data ?? "hoje"],
    queryFn: () =>
      apiClient
        .get<{ data: DiaDoCaixa }>(`/api/v1/clinica/caixa${data ? `?data=${data}` : ""}`)
        .then((r) => r.data),
    staleTime: 30_000,
    refetchInterval: 60_000,
    refetchIntervalInBackground: false,
  });
}

function useMutacaoDoCaixa<I>(fn: (input: I) => Promise<unknown>) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: () => void qc.invalidateQueries({ queryKey: RAIZ }),
  });
}

export function useAbrirCaixa() {
  return useMutacaoDoCaixa((input: AbrirCaixaInput) => apiClient.post("/api/v1/clinica/caixa/abrir", input));
}

export function useLancarMovimento(caixaId: string) {
  return useMutacaoDoCaixa((input: MovimentoCaixaInput) =>
    apiClient.post(`/api/v1/clinica/caixa/${caixaId}/movimentos`, input),
  );
}

export function useExcluirMovimento() {
  return useMutacaoDoCaixa((movimentoId: string) => apiClient.delete(`/api/v1/clinica/caixa/movimentos/${movimentoId}`));
}

export function useFecharCaixa(caixaId: string) {
  return useMutacaoDoCaixa((input: FecharCaixaInput) => apiClient.post(`/api/v1/clinica/caixa/${caixaId}/fechar`, input));
}

export function useReabrirCaixa(caixaId: string) {
  return useMutacaoDoCaixa((motivo: string) => apiClient.post(`/api/v1/clinica/caixa/${caixaId}/reabrir`, { motivo }));
}
