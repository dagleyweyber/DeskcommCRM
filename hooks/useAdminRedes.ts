"use client";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { apiClient } from "@/lib/api/client";
import type { CriarRedeInput, OrgParaRede, RedeAdmin } from "@/lib/rede";

const CHAVE = ["admin", "redes"] as const;

export function useAdminRedes() {
  return useQuery({
    queryKey: CHAVE,
    queryFn: () => apiClient.get<{ data: { redes: RedeAdmin[]; orgs: OrgParaRede[] } }>("/api/v1/admin/redes").then((r) => r.data),
  });
}

type AcaoRede =
  | { tipo: "criar"; dados: CriarRedeInput }
  | { tipo: "renomear"; redeId: string; nome: string }
  | { tipo: "incluir"; redeId: string; orgId: string; mover: boolean }
  | { tipo: "tirar"; redeId: string; orgId: string };

export function useAcaoRede() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (a: AcaoRede) => {
      const base = "/api/v1/admin/redes";
      if (a.tipo === "criar") return apiClient.post(base, a.dados);
      if (a.tipo === "renomear") return apiClient.patch(`${base}/${encodeURIComponent(a.redeId)}`, { nome: a.nome });
      if (a.tipo === "incluir")
        return apiClient.post(`${base}/${encodeURIComponent(a.redeId)}/membros`, { organization_id: a.orgId, mover: a.mover });
      return apiClient.delete(`${base}/${encodeURIComponent(a.redeId)}/membros?org=${encodeURIComponent(a.orgId)}`);
    },
    onSuccess: () => void qc.invalidateQueries({ queryKey: CHAVE }),
  });
}
