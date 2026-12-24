"use client";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { apiClient } from "@/lib/api/client";
import type { ConfigClinica } from "@/lib/clinica/catalogo";
import type { StatusVenda, Venda, VendaCriada, VendaInput, VendaResumo } from "@/lib/clinica/vendas";

const RAIZ = ["clinica", "vendas"] as const;

export interface ContextoNovaVenda {
  contato: {
    id: string;
    nome: string;
    /** Nome gravado no cadastro — a venda pede o completo (0255). */
    nome_cadastro: string;
    tem_cpf: boolean;
    nascimento: string | null;
    telefone: string | null;
    /** CEP só dígitos (0255). */
    cep: string | null;
  };
  lead: { id: string; titulo: string; origem: string } | null;
  config: ConfigClinica;
}

export function useVendas(filtro: { status?: StatusVenda; contactId?: string } = {}) {
  const qs = new URLSearchParams();
  if (filtro.status) qs.set("status", filtro.status);
  if (filtro.contactId) qs.set("contact_id", filtro.contactId);
  const sufixo = qs.toString() ? `?${qs}` : "";
  return useQuery({
    queryKey: [...RAIZ, "lista", filtro.status ?? null, filtro.contactId ?? null] as const,
    queryFn: () => apiClient.get<{ data: VendaResumo[] }>(`/api/v1/clinica/vendas${sufixo}`).then((r) => r.data),
  });
}

export function useVenda(id: string) {
  return useQuery({
    queryKey: [...RAIZ, "detalhe", id] as const,
    queryFn: () => apiClient.get<{ data: Venda }>(`/api/v1/clinica/vendas/${encodeURIComponent(id)}`).then((r) => r.data),
  });
}

export function useContextoNovaVenda(contactId: string | null) {
  return useQuery({
    queryKey: [...RAIZ, "contexto", contactId] as const,
    enabled: !!contactId,
    queryFn: () =>
      apiClient
        .get<{ data: ContextoNovaVenda }>(`/api/v1/clinica/vendas/contexto?contact_id=${encodeURIComponent(contactId ?? "")}`)
        .then((r) => r.data),
  });
}

export function useCriarVenda() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: VendaInput) =>
      apiClient.post<{ data: VendaCriada }>("/api/v1/clinica/vendas", input).then((r) => r.data),
    onSuccess: () => void qc.invalidateQueries({ queryKey: RAIZ }),
  });
}

function useAcaoComMotivo(acao: "aprovar" | "cancelar") {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, motivo }: { id: string; motivo: string }) =>
      apiClient
        .post<{ data: { id: string; status: StatusVenda } }>(`/api/v1/clinica/vendas/${encodeURIComponent(id)}/${acao}`, {
          motivo,
        })
        .then((r) => r.data),
    onSuccess: () => void qc.invalidateQueries({ queryKey: RAIZ }),
  });
}

export const useAprovarDesconto = () => useAcaoComMotivo("aprovar");
export const useCancelarVenda = () => useAcaoComMotivo("cancelar");
