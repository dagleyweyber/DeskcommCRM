"use client";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { apiClient } from "@/lib/api/client";
import type {
  AjusteEstoqueInput,
  EntradaEstoqueInput,
  FichaDoServico,
  FichaTecnicaInput,
  MovimentoEstoque,
  PosicaoProduto,
  ResultadoMovimento,
} from "@/lib/clinica/estoque";

const RAIZ = ["clinica", "estoque"] as const;

/** `habilitado=false` quando a org não tem o módulo (ex.: aviso de saldo na nova venda). */
export function usePosicaoEstoque(habilitado = true) {
  return useQuery({
    queryKey: [...RAIZ, "posicao"] as const,
    enabled: habilitado,
    queryFn: () => apiClient.get<{ data: PosicaoProduto[] }>("/api/v1/clinica/estoque/posicao").then((r) => r.data),
  });
}

export function useMovimentosEstoque(produtoId?: string) {
  return useInfiniteQuery({
    queryKey: [...RAIZ, "movimentos", produtoId ?? null] as const,
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) => {
      const qs = new URLSearchParams();
      if (produtoId) qs.set("produto_id", produtoId);
      if (pageParam) qs.set("antes", pageParam);
      return apiClient.get<{ data: MovimentoEstoque[]; meta?: { cursor?: string | null } }>(
        `/api/v1/clinica/estoque/movimentos${qs.toString() ? `?${qs}` : ""}`,
      );
    },
    getNextPageParam: (ultima) => ultima.meta?.cursor ?? null,
  });
}

type Acao =
  | { tipo: "entrada"; dados: EntradaEstoqueInput }
  | { tipo: "ajuste"; dados: AjusteEstoqueInput }
  | { tipo: "estorno"; movimentoId: string; motivo: string };

export function useAcaoEstoque() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (a: Acao) => {
      if (a.tipo === "entrada") return apiClient.post<{ data: ResultadoMovimento }>("/api/v1/clinica/estoque/entradas", a.dados);
      if (a.tipo === "ajuste") return apiClient.post<{ data: ResultadoMovimento }>("/api/v1/clinica/estoque/ajustes", a.dados);
      return apiClient.post<{ data: ResultadoMovimento }>(
        `/api/v1/clinica/estoque/movimentos/${encodeURIComponent(a.movimentoId)}/estornar`,
        { motivo: a.motivo },
      );
    },
    onSuccess: () => void qc.invalidateQueries({ queryKey: RAIZ }),
  });
}

export function useFichasTecnicas() {
  return useQuery({
    queryKey: [...RAIZ, "fichas"] as const,
    queryFn: () => apiClient.get<{ data: FichaDoServico[] }>("/api/v1/clinica/estoque/fichas").then((r) => r.data),
  });
}

export function useSalvarFicha() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (a: { servicoId: string; dados: FichaTecnicaInput }) =>
      apiClient.put(`/api/v1/clinica/estoque/fichas/${encodeURIComponent(a.servicoId)}`, a.dados),
    onSuccess: () => void qc.invalidateQueries({ queryKey: [...RAIZ, "fichas"] }),
  });
}
