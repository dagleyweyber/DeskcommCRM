"use client";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { apiClient } from "@/lib/api/client";
import type {
  ConfigClinica,
  PacoteModelo,
  PacoteModeloInput,
  Produto,
  ProdutoInput,
} from "@/lib/clinica/catalogo";

const RAIZ = ["clinica", "catalogo"] as const;
const CHAVE_CONFIG = [...RAIZ, "config"] as const;
const CHAVE_PRODUTOS = [...RAIZ, "produtos"] as const;
const CHAVE_MODELOS = [...RAIZ, "modelos"] as const;

// ---- Regras ----

export function useConfigClinica() {
  return useQuery({
    queryKey: CHAVE_CONFIG,
    queryFn: () => apiClient.get<{ data: ConfigClinica }>("/api/v1/clinica/configuracoes").then((r) => r.data),
  });
}

/** Número da clínica para os avisos automáticos do pacote, com o que impede cada um. */
export interface CanalDeAviso {
  id: string;
  nome: string;
  conectado: boolean;
  exige_modelo: boolean;
  bloqueio_vencendo: string | null;
  bloqueio_saldo_parado: string | null;
}

export function useCanaisDeAviso(habilitado: boolean) {
  return useQuery({
    queryKey: ["clinica", "configuracoes", "canais"],
    queryFn: () =>
      apiClient.get<{ data: CanalDeAviso[] }>("/api/v1/clinica/configuracoes/canais").then((r) => r.data),
    enabled: habilitado,
  });
}

export function useSalvarConfigClinica() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (cfg: ConfigClinica) =>
      apiClient.put<{ data: ConfigClinica }>("/api/v1/clinica/configuracoes", cfg).then((r) => r.data),
    onSuccess: (data) => qc.setQueryData(CHAVE_CONFIG, data),
  });
}

// ---- Produtos ----

export function useProdutos(opts: { incluirArquivados?: boolean } = {}) {
  const arq = opts.incluirArquivados ?? false;
  return useQuery({
    queryKey: [...CHAVE_PRODUTOS, arq] as const,
    queryFn: () =>
      apiClient
        .get<{ data: Produto[] }>(`/api/v1/clinica/produtos${arq ? "?incluir_arquivados=true" : ""}`)
        .then((r) => r.data),
  });
}

export function useCriarProduto() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: ProdutoInput) => apiClient.post<{ data: Produto }>("/api/v1/clinica/produtos", input),
    onSuccess: () => void qc.invalidateQueries({ queryKey: CHAVE_PRODUTOS }),
  });
}

export function useAtualizarProduto() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, ...corpo }: { id: string; dados?: ProdutoInput; arquivado?: boolean }) =>
      apiClient.patch<{ data: Produto }>(`/api/v1/clinica/produtos/${encodeURIComponent(id)}`, corpo),
    onSuccess: () => void qc.invalidateQueries({ queryKey: CHAVE_PRODUTOS }),
  });
}

// ---- Modelos de pacote ----

export function usePacoteModelos(opts: { incluirArquivados?: boolean } = {}) {
  const arq = opts.incluirArquivados ?? false;
  return useQuery({
    queryKey: [...CHAVE_MODELOS, arq] as const,
    queryFn: () =>
      apiClient
        .get<{ data: PacoteModelo[] }>(`/api/v1/clinica/pacotes/modelos${arq ? "?incluir_arquivados=true" : ""}`)
        .then((r) => r.data),
  });
}

export function useSalvarPacoteModelo() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, dados }: { id: string | null; dados: PacoteModeloInput }) =>
      id
        ? apiClient.patch<{ data: PacoteModelo }>(`/api/v1/clinica/pacotes/modelos/${encodeURIComponent(id)}`, {
            dados,
          })
        : apiClient.post<{ data: PacoteModelo }>("/api/v1/clinica/pacotes/modelos", dados),
    onSuccess: () => void qc.invalidateQueries({ queryKey: CHAVE_MODELOS }),
  });
}

export function useArquivarPacoteModelo() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, arquivado }: { id: string; arquivado: boolean }) =>
      apiClient.patch<{ data: PacoteModelo }>(`/api/v1/clinica/pacotes/modelos/${encodeURIComponent(id)}`, {
        arquivado,
      }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: CHAVE_MODELOS }),
  });
}
