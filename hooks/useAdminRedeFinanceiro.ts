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
