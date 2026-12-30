"use client";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";

import { apiClient } from "@/lib/api/client";
import type { CriarLancamentoInput, Categoria, ContaBancaria, Lancamento } from "@/lib/financeiro";

export function useLancamentos(filtros?: { status?: string; mes?: string }) {
  const params = new URLSearchParams();
  if (filtros?.status) params.set("status", filtros.status);
  if (filtros?.mes) params.set("mes", filtros.mes);
  const qs = params.toString();

  return useQuery({
    queryKey: ["financeiro", "lancamentos", qs] as const,
    queryFn: () =>
      apiClient.get<{ data: Lancamento[] }>(
        `/api/v1/financeiro/lancamentos${qs ? `?${qs}` : ""}`,
      ),
    staleTime: 15_000,
  });
}

export function useCategorias() {
  return useQuery({
    queryKey: ["financeiro", "categorias"] as const,
    queryFn: () => apiClient.get<{ data: Categoria[] }>("/api/v1/financeiro/categorias"),
    staleTime: 60_000,
  });
}

export function useContas() {
  return useQuery({
    queryKey: ["financeiro", "contas"] as const,
    queryFn: () => apiClient.get<{ data: ContaBancaria[] }>("/api/v1/financeiro/contas"),
    staleTime: 60_000,
  });
}

export function useCriarLancamento() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: CriarLancamentoInput) =>
      apiClient.post<{ data: { id: string } }>("/api/v1/financeiro/lancamentos", input),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["financeiro", "lancamentos"] });
      toast.success("Lançamento criado");
    },
    onError: (err: Error) => toast.error("Erro ao criar lançamento", { description: err.message }),
  });
}

export function usePagarLancamento() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, data_pagamento }: { id: string; data_pagamento?: string }) =>
      apiClient.post(`/api/v1/financeiro/lancamentos/${id}/pagar`, { data_pagamento }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["financeiro", "lancamentos"] });
      toast.success("Lançamento marcado como pago");
    },
    onError: (err: Error) => toast.error("Erro ao pagar", { description: err.message }),
  });
}

export function useEstornarLancamento() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, motivo }: { id: string; motivo: string }) =>
      apiClient.post(`/api/v1/financeiro/lancamentos/${id}/estornar`, { motivo }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["financeiro", "lancamentos"] });
      toast.success("Estorno registrado");
    },
    onError: (err: Error) => toast.error("Erro ao estornar", { description: err.message }),
  });
}
