"use client";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { apiClient } from "@/lib/api/client";
import type { CriarRedeInput, OrgParaRede, RedeAdmin, TrocarCentralInput } from "@/lib/rede";

const CHAVE = ["admin", "redes"] as const;

export function useAdminRedes() {
  return useQuery({
    queryKey: CHAVE,
    queryFn: () => apiClient.get<{ data: { redes: RedeAdmin[]; orgs: OrgParaRede[] } }>("/api/v1/admin/redes").then((r) => r.data),
  });
}

/** Convite do responsável da central nova: o link volta mesmo se o e-mail falhar. */
export interface ConviteDaCentral {
  email: string;
  email_dispatched: boolean;
  accept_url: string;
  expires_at: string;
}

export interface ResultadoDaCentral {
  central_id: string | null;
  convite: ConviteDaCentral | null;
}

type AcaoRede =
  | { tipo: "criar"; dados: CriarRedeInput }
  | { tipo: "trocar_central"; redeId: string; dados: TrocarCentralInput }
  | { tipo: "renomear"; redeId: string; nome: string }
  | { tipo: "incluir"; redeId: string; orgId: string; mover: boolean }
  | { tipo: "tirar"; redeId: string; orgId: string };

export function useAcaoRede() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (a: AcaoRede): Promise<ResultadoDaCentral | null> => {
      const base = "/api/v1/admin/redes";
      if (a.tipo === "criar") return (await apiClient.post<{ data: ResultadoDaCentral }>(base, a.dados)).data;
      if (a.tipo === "trocar_central")
        return (await apiClient.post<{ data: ResultadoDaCentral }>(`${base}/${encodeURIComponent(a.redeId)}/central`, a.dados)).data;
      if (a.tipo === "renomear") await apiClient.patch(`${base}/${encodeURIComponent(a.redeId)}`, { nome: a.nome });
      else if (a.tipo === "incluir")
        await apiClient.post(`${base}/${encodeURIComponent(a.redeId)}/membros`, { organization_id: a.orgId, mover: a.mover });
      else await apiClient.delete(`${base}/${encodeURIComponent(a.redeId)}/membros?org=${encodeURIComponent(a.orgId)}`);
      return null;
    },
    onSuccess: () => void qc.invalidateQueries({ queryKey: CHAVE }),
  });
}
