"use client";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { apiClient } from "@/lib/api/client";
import type { MetaInput, PainelVendas } from "@/lib/clinica/vendas";

const CHAVE = ["clinica", "vendas", "painel"] as const;

/**
 * O painel do mês. Atualiza sozinho a cada 2 min com a aba aberta (a recepção
 * deixa a tela ligada o dia todo) e quando uma venda nova é criada — as
 * mutações de venda invalidam `["clinica","vendas"]`, que é prefixo desta chave.
 */
export function usePainelVendas() {
  return useQuery({
    queryKey: CHAVE,
    queryFn: () => apiClient.get<{ data: PainelVendas }>("/api/v1/clinica/vendas/painel").then((r) => r.data),
    staleTime: 60_000,
    refetchInterval: 120_000,
    refetchIntervalInBackground: false,
  });
}

export function useDefinirMeta() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: MetaInput) => apiClient.put<{ data: unknown }>("/api/v1/clinica/vendas/meta", input),
    onSuccess: () => void qc.invalidateQueries({ queryKey: CHAVE }),
  });
}
