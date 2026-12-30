"use client";
/** Admin da plataforma: quem vê o financeiro consolidado de cada rede (migration 0281). */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { apiClient } from "@/lib/api/client";

export interface PessoaDaRede {
  user_id: string;
  email: string;
  empresas: Array<{ empresa: string; papel: string }>;
}

export interface AcessosFinanceiroRede {
  com_acesso: Array<PessoaDaRede & { ativo: boolean; desde: string }>;
  candidatos: PessoaDaRede[];
}

const chave = (redeId: string) => ["admin", "redes", redeId, "financeiro-acesso"] as const;
const url = (redeId: string) => `/api/v1/admin/redes/${redeId}/financeiro-acesso`;

export function useAcessosFinanceiroRede(redeId: string, habilitado: boolean) {
  return useQuery({
    queryKey: chave(redeId),
    queryFn: () => apiClient.get<{ data: AcessosFinanceiroRede }>(url(redeId)).then((r) => r.data),
    enabled: habilitado,
  });
}

export function useAlterarAcessoFinanceiroRede(redeId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (a: { tipo: "dar" | "tirar"; userId: string }) =>
      a.tipo === "dar"
        ? apiClient.post(url(redeId), { user_id: a.userId })
        : apiClient.delete(`${url(redeId)}?user=${encodeURIComponent(a.userId)}`),
    onSuccess: () => qc.invalidateQueries({ queryKey: chave(redeId) }),
  });
}

// ─── Perfil Financeiro da rede (migration 0282) ─────────────────────────────

export interface PessoaComPerfilFinanceiro {
  user_id: string;
  email: string;
  nome: string;
  atribuido_em: string;
  unidades: number;
}

export interface PerfilFinanceiroDado {
  user_id: string;
  conta_criada: boolean;
  ja_tinha: boolean;
  unidades: number;
}

const chavePerfil = (redeId: string) => ["admin", "redes", redeId, "perfil-financeiro"] as const;
const urlPerfil = (redeId: string) => `/api/v1/admin/redes/${redeId}/perfil-financeiro`;

export function usePerfilFinanceiroRede(redeId: string, habilitado: boolean) {
  return useQuery({
    queryKey: chavePerfil(redeId),
    queryFn: () => apiClient.get<{ data: PessoaComPerfilFinanceiro[] }>(urlPerfil(redeId)).then((r) => r.data),
    enabled: habilitado,
  });
}

export function useDarPerfilFinanceiro(redeId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { email: string; nome?: string }) =>
      apiClient.post<{ data: PerfilFinanceiroDado }>(urlPerfil(redeId), input).then((r) => r.data),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: chavePerfil(redeId) });
      // O perfil traz o acesso ao consolidado junto.
      void qc.invalidateQueries({ queryKey: chave(redeId) });
    },
  });
}

export function useTirarPerfilFinanceiro(redeId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (userId: string) => apiClient.delete(`${urlPerfil(redeId)}?user=${encodeURIComponent(userId)}`),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: chavePerfil(redeId) });
      void qc.invalidateQueries({ queryKey: chave(redeId) });
    },
  });
}
