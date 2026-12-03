"use client";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { apiClient } from "@/lib/api/client";
import type { PacoteDetalhe, PacoteDoCliente, SituacaoPacote } from "@/lib/clinica/pacotes";

const RAIZ = ["clinica", "pacotes-cliente"] as const;

export function usePacotes(filtro: { contactId?: string; situacao?: SituacaoPacote } = {}) {
  const qs = new URLSearchParams();
  if (filtro.contactId) qs.set("contact_id", filtro.contactId);
  if (filtro.situacao) qs.set("situacao", filtro.situacao);
  const sufixo = qs.toString() ? `?${qs}` : "";
  return useQuery({
    queryKey: [...RAIZ, "lista", filtro.contactId ?? null, filtro.situacao ?? null] as const,
    queryFn: () => apiClient.get<{ data: PacoteDoCliente[] }>(`/api/v1/clinica/pacotes${sufixo}`).then((r) => r.data),
  });
}

export function usePacote(id: string) {
  return useQuery({
    queryKey: [...RAIZ, "detalhe", id] as const,
    queryFn: () => apiClient.get<{ data: PacoteDetalhe }>(`/api/v1/clinica/pacotes/${encodeURIComponent(id)}`).then((r) => r.data),
  });
}

type Acao =
  | { tipo: "congelar" | "descongelar"; id: string; motivo: string }
  | { tipo: "prorrogar"; id: string; dias: number; motivo: string }
  | { tipo: "ajustar"; saldoId: string; quantidade: number; motivo: string };

export function useAcaoPacote() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (a: Acao) => {
      if (a.tipo === "ajustar") {
        return apiClient.post(`/api/v1/clinica/pacotes/saldos/${encodeURIComponent(a.saldoId)}/ajustar`, {
          quantidade: a.quantidade,
          motivo: a.motivo,
        });
      }
      const corpo = a.tipo === "prorrogar" ? { dias: a.dias, motivo: a.motivo } : { motivo: a.motivo };
      return apiClient.post(`/api/v1/clinica/pacotes/${encodeURIComponent(a.id)}/${a.tipo}`, corpo);
    },
    onSuccess: () => void qc.invalidateQueries({ queryKey: RAIZ }),
  });
}
