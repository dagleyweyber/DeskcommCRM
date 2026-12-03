"use client";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { apiClient } from "@/lib/api/client";
import type { CanalParaEnvio, PedidoDeAssinatura } from "@/lib/clinica/assinatura";
import type { Contrato, ModeloContrato, RascunhoContrato } from "@/lib/clinica/contratos";

const RAIZ = ["clinica", "contratos"] as const;

export function useModelosContrato(opts: { incluirArquivados?: boolean } = {}) {
  const arq = opts.incluirArquivados ?? false;
  return useQuery({
    queryKey: [...RAIZ, "modelos", arq] as const,
    queryFn: () =>
      apiClient
        .get<{ data: ModeloContrato[] }>(`/api/v1/clinica/contratos/modelos${arq ? "?incluir_arquivados=true" : ""}`)
        .then((r) => r.data),
  });
}

export function useModeloContrato(id: string) {
  return useQuery({
    queryKey: [...RAIZ, "modelo", id] as const,
    queryFn: () =>
      apiClient.get<{ data: ModeloContrato }>(`/api/v1/clinica/contratos/modelos/${encodeURIComponent(id)}`).then((r) => r.data),
  });
}

type Salvo = { modelo_id: string; versao_id: string; versao: number };

export function useSalvarRascunhoContrato() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, ...dados }: RascunhoContrato & { id: string | null }) =>
      (id
        ? apiClient.put<{ data: Salvo }>(`/api/v1/clinica/contratos/modelos/${encodeURIComponent(id)}`, dados)
        : apiClient.post<{ data: Salvo }>("/api/v1/clinica/contratos/modelos", dados)
      ).then((r) => r.data),
    onSuccess: () => void qc.invalidateQueries({ queryKey: RAIZ }),
  });
}

export function usePublicarModeloContrato() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) =>
      apiClient
        .post<{ data: { versao: number } }>(`/api/v1/clinica/contratos/modelos/${encodeURIComponent(id)}/publicar`, {})
        .then((r) => r.data),
    onSuccess: () => void qc.invalidateQueries({ queryKey: RAIZ }),
  });
}

export function useArquivarModeloContrato() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, arquivado }: { id: string; arquivado: boolean }) =>
      apiClient.patch(`/api/v1/clinica/contratos/modelos/${encodeURIComponent(id)}`, { arquivado }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: RAIZ }),
  });
}

export function useContratosDaVenda(vendaId: string) {
  return useQuery({
    queryKey: [...RAIZ, "da-venda", vendaId] as const,
    queryFn: () =>
      apiClient
        .get<{ data: Contrato[] }>(`/api/v1/clinica/vendas/${encodeURIComponent(vendaId)}/contrato`)
        .then((r) => r.data),
  });
}

export function useGerarContrato(vendaId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (versaoId: string) =>
      apiClient
        .post<{ data: { id: string; pdf_sha256: string } }>(`/api/v1/clinica/vendas/${encodeURIComponent(vendaId)}/contrato`, {
          versao_id: versaoId,
        })
        .then((r) => r.data),
    onSuccess: () => void qc.invalidateQueries({ queryKey: [...RAIZ, "da-venda", vendaId] }),
  });
}

/**
 * Prévia em PDF (POST que devolve o arquivo, não JSON). Abre numa aba nova.
 * A aba é aberta ANTES do fetch (senão o navegador bloqueia como pop-up).
 */
export async function abrirPreviaContrato(dados: RascunhoContrato): Promise<void> {
  const aba = window.open("", "_blank");
  try {
    const res = await fetch("/api/v1/clinica/contratos/previa", {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(dados),
    });
    if (!res.ok) {
      const corpo = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
      throw new Error(corpo?.error?.message ?? "Não foi possível gerar a prévia.");
    }
    const url = URL.createObjectURL(await res.blob());
    if (aba) aba.location.href = url;
    else window.location.assign(url);
  } catch (e) {
    aba?.close();
    throw e;
  }
}

// ---- Assinatura (Fase 2d) ----

export function useAssinaturaDoContrato(contratoId: string | null) {
  return useQuery({
    queryKey: [...RAIZ, "assinatura", contratoId] as const,
    enabled: !!contratoId,
    // O cliente assina do celular dele: a tela da clínica acompanha sozinha.
    refetchInterval: 15_000,
    queryFn: () =>
      apiClient
        .get<{ data: { canais: CanalParaEnvio[]; pedidos: PedidoDeAssinatura[] } }>(
          `/api/v1/clinica/contratos/${encodeURIComponent(contratoId ?? "")}/assinatura`,
        )
        .then((r) => r.data),
  });
}

export function useEnviarContrato(contratoId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (canalId: string) =>
      apiClient
        .post<{ data: { assinatura_id: string; expira_em: string; enviado: boolean; erro: string | null } }>(
          `/api/v1/clinica/contratos/${encodeURIComponent(contratoId)}/enviar`,
          { canal_id: canalId },
        )
        .then((r) => r.data),
    onSuccess: () => void qc.invalidateQueries({ queryKey: RAIZ }),
  });
}
