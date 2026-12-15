"use client";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { apiClient } from "@/lib/api/client";
import type {
  AjusteEstoqueInput,
  EntradaEstoqueInput,
  FichaDoServico,
  FichaTecnicaInput,
  Fornecedor,
  FornecedorPayload,
  PedidoCompra,
  PedidoCompraPayload,
  RecebimentoPayload,
  MovimentoEstoque,
  NivelEstoqueInput,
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

// ---- Compras (Fase 4c) ----

export function useFornecedores() {
  return useQuery({
    queryKey: [...RAIZ, "fornecedores"] as const,
    queryFn: () => apiClient.get<{ data: Fornecedor[] }>("/api/v1/clinica/estoque/fornecedores").then((r) => r.data),
  });
}

export function useSalvarFornecedor() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (a: { id: string | null; dados: FornecedorPayload }) =>
      a.id
        ? apiClient.patch(`/api/v1/clinica/estoque/fornecedores/${encodeURIComponent(a.id)}`, a.dados)
        : apiClient.post("/api/v1/clinica/estoque/fornecedores", a.dados),
    onSuccess: () => void qc.invalidateQueries({ queryKey: [...RAIZ, "fornecedores"] }),
  });
}

export function usePedidosCompra() {
  return useQuery({
    queryKey: [...RAIZ, "compras"] as const,
    queryFn: () => apiClient.get<{ data: PedidoCompra[] }>("/api/v1/clinica/estoque/compras").then((r) => r.data),
  });
}

type AcaoPedido =
  | { tipo: "salvar"; id: string | null; dados: PedidoCompraPayload }
  | { tipo: "enviar"; id: string }
  | { tipo: "cancelar"; id: string; motivo: string }
  | { tipo: "receber"; id: string; dados: RecebimentoPayload };

export function useAcaoPedido() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (a: AcaoPedido) => {
      const base = "/api/v1/clinica/estoque/compras";
      if (a.tipo === "salvar") return a.id ? apiClient.patch(`${base}/${encodeURIComponent(a.id)}`, a.dados) : apiClient.post(base, a.dados);
      if (a.tipo === "enviar") return apiClient.post(`${base}/${encodeURIComponent(a.id)}/enviar`, {});
      if (a.tipo === "cancelar") return apiClient.post(`${base}/${encodeURIComponent(a.id)}/cancelar`, { motivo: a.motivo });
      return apiClient.post(`${base}/${encodeURIComponent(a.id)}/receber`, a.dados);
    },
    // Recebimento mexe na posição e nos movimentos: invalida o estoque inteiro.
    onSuccess: () => void qc.invalidateQueries({ queryKey: RAIZ }),
  });
}

// ---- Alertas (Fase 4d) ----

/** Mínimo/máximo do produto. O banco reconcilia os alertas na mesma chamada. */
export function useSalvarNivel() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (a: { produtoId: string; dados: NivelEstoqueInput }) =>
      apiClient.put(`/api/v1/clinica/estoque/niveis/${encodeURIComponent(a.produtoId)}`, a.dados),
    onSuccess: () => void qc.invalidateQueries({ queryKey: [...RAIZ, "posicao"] }),
  });
}
