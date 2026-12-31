"use client";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";

import { apiClient } from "@/lib/api/client";
import type {
  Categoria,
  ConsolidadoRedeBruto,
  ContaBancaria,
  CriarLancamentoInput,
  CriarRecorrenciaInput,
  FluxoCaixa,
  Lancamento,
  LinhaImportacao,
  Recorrencia,
  RedeVisivel,
  Regime,
  ResumoAnual,
  SalvarCategoriaInput,
  SalvarContaInput,
  SalvarOrcamentoInput,
  TransferirInput,
  UnidadeDaRede,
} from "@/lib/financeiro";
import type { Cartao, LancarCompraInput, PagarFaturaInput, SalvarCartaoInput } from "@/lib/financeiro/cartoes";
import type { CriarEmprestimoInput, Emprestimo, ParcelaEmprestimo } from "@/lib/financeiro/emprestimos";
import type { PainelDoAgente } from "@/lib/financeiro/agente/tipos";

const BASE = "/api/v1/financeiro";

/** Toda escrita mexe em totais de outras telas: invalida o módulo inteiro. */
function useInvalidarFinanceiro() {
  const qc = useQueryClient();
  return () => qc.invalidateQueries({ queryKey: ["financeiro"] });
}

export function useLancamentos(filtros?: { status?: string; mes?: string }) {
  const params = new URLSearchParams();
  if (filtros?.status) params.set("status", filtros.status);
  if (filtros?.mes) params.set("mes", filtros.mes);
  const qs = params.toString();

  return useQuery({
    queryKey: ["financeiro", "lancamentos", qs] as const,
    queryFn: () => apiClient.get<{ data: Lancamento[] }>(`${BASE}/lancamentos${qs ? `?${qs}` : ""}`),
    staleTime: 15_000,
  });
}

export function useCategorias(todas = false) {
  return useQuery({
    queryKey: ["financeiro", "categorias", todas] as const,
    queryFn: () => apiClient.get<{ data: Categoria[] }>(`${BASE}/categorias${todas ? "?todas=1" : ""}`),
    staleTime: 60_000,
  });
}

export function useContas(todas = false) {
  return useQuery({
    queryKey: ["financeiro", "contas", todas] as const,
    queryFn: () => apiClient.get<{ data: ContaBancaria[] }>(`${BASE}/contas${todas ? "?todas=1" : ""}`),
    staleTime: 60_000,
  });
}

export function useRecorrencias() {
  return useQuery({
    queryKey: ["financeiro", "recorrencias"] as const,
    queryFn: () => apiClient.get<{ data: Recorrencia[] }>(`${BASE}/recorrencias`),
    staleTime: 60_000,
  });
}

export function useResumoAnual(ano: number, regime: Regime) {
  return useQuery({
    queryKey: ["financeiro", "resumo", ano, regime] as const,
    queryFn: () => apiClient.get<{ data: ResumoAnual }>(`${BASE}/relatorios/resumo?ano=${ano}&regime=${regime}`),
    staleTime: 30_000,
  });
}

export function useFluxoCaixa(inicio: string, fim: string) {
  return useQuery({
    queryKey: ["financeiro", "fluxo", inicio, fim] as const,
    queryFn: () => apiClient.get<{ data: FluxoCaixa }>(`${BASE}/relatorios/fluxo?inicio=${inicio}&fim=${fim}`),
    staleTime: 30_000,
    enabled: Boolean(inicio && fim && fim >= inicio),
  });
}

function useEscrita<TInput, TOutput>(
  enviar: (input: TInput) => Promise<TOutput>,
  sucesso: string | null,
  falha: string,
) {
  const invalidar = useInvalidarFinanceiro();
  return useMutation({
    mutationFn: enviar,
    onSuccess: () => {
      void invalidar();
      if (sucesso) toast.success(sucesso);
    },
    onError: (err: Error) => toast.error(falha, { description: err.message }),
  });
}

export function useCriarLancamento() {
  return useEscrita(
    (input: CriarLancamentoInput) => apiClient.post<{ data: { id: string } }>(`${BASE}/lancamentos`, input),
    "Lançamento criado",
    "Erro ao criar lançamento",
  );
}

export function usePagarLancamento() {
  return useEscrita(
    ({ id, data_pagamento }: { id: string; data_pagamento?: string }) =>
      apiClient.post(`${BASE}/lancamentos/${id}/pagar`, { data_pagamento }),
    "Lançamento marcado como pago",
    "Erro ao pagar",
  );
}

export function useEstornarLancamento() {
  return useEscrita(
    ({ id, motivo }: { id: string; motivo: string }) =>
      apiClient.post(`${BASE}/lancamentos/${id}/estornar`, { motivo }),
    "Estorno registrado",
    "Erro ao estornar",
  );
}

/** Outras empresas da rede da org ativa (vazio = a org não está em rede). */
export function useUnidadesDaRede() {
  return useQuery({
    queryKey: ["financeiro", "unidades-da-rede"] as const,
    queryFn: () => apiClient.get<{ data: UnidadeDaRede[] }>(`${BASE}/unidades-da-rede`),
    staleTime: 5 * 60_000,
  });
}

export function useRedesVisiveis() {
  return useQuery({
    queryKey: ["financeiro", "redes-visiveis"] as const,
    queryFn: () => apiClient.get<{ data: RedeVisivel[] }>(`${BASE}/rede`),
    staleTime: 5 * 60_000,
  });
}

export function useConsolidadoRede(redeId: string | null, ano: number, regime: Regime) {
  return useQuery({
    queryKey: ["financeiro", "consolidado", redeId, ano, regime] as const,
    queryFn: () =>
      apiClient.get<{ data: ConsolidadoRedeBruto }>(`${BASE}/rede/${redeId}?ano=${ano}&regime=${regime}`),
    enabled: Boolean(redeId),
    staleTime: 60_000,
  });
}

export function useMarcarIntercompany() {
  return useEscrita(
    ({ id, contraparte_org_id }: { id: string; contraparte_org_id: string | null }) =>
      apiClient.post(`${BASE}/lancamentos/${id}/intercompany`, { contraparte_org_id }),
    "Lançamento atualizado",
    "Erro ao marcar como da rede",
  );
}

export function useTransferir() {
  return useEscrita(
    (input: TransferirInput) =>
      apiClient.post<{ data: { saida_id: string; entrada_id: string; duplicado: boolean } }>(
        `${BASE}/transferencias`,
        input,
      ),
    "Transferência registrada",
    "Erro ao transferir",
  );
}

export function useDesfazerTransferencia() {
  return useEscrita(
    ({ id, motivo }: { id: string; motivo: string }) =>
      apiClient.post<{ data: { desfeitas: number } }>(`${BASE}/lancamentos/${id}/desfazer-transferencia`, { motivo }),
    "Transferência desfeita",
    "Erro ao desfazer",
  );
}

export function useSalvarConta() {
  return useEscrita(
    (input: SalvarContaInput) => apiClient.post(`${BASE}/contas`, input),
    "Conta salva",
    "Erro ao salvar conta",
  );
}

export function useSalvarCategoria() {
  return useEscrita(
    (input: SalvarCategoriaInput) => apiClient.post(`${BASE}/categorias`, input),
    "Categoria salva",
    "Erro ao salvar categoria",
  );
}

export function useCriarRecorrencia() {
  return useEscrita(
    (input: CriarRecorrenciaInput) => apiClient.post(`${BASE}/recorrencias`, input),
    "Recorrência criada — os lançamentos deste mês e do próximo já foram gerados",
    "Erro ao criar recorrência",
  );
}

export function useDesativarRecorrencia() {
  return useEscrita(
    (id: string) => apiClient.post(`${BASE}/recorrencias/${id}/desativar`, {}),
    "Recorrência desativada",
    "Erro ao desativar recorrência",
  );
}

export function useSalvarOrcamento() {
  return useEscrita(
    (input: SalvarOrcamentoInput) => apiClient.post(`${BASE}/orcamento`, input),
    null,
    "Erro ao salvar orçamento",
  );
}

export function useImportar() {
  return useEscrita(
    (linhas: LinhaImportacao[]) =>
      apiClient.post<{
        data: { importados: number; duplicados: number; erros: Array<{ linha: number; motivo: string }> };
      }>(`${BASE}/importar`, { linhas }, { timeoutMs: 120_000 }),
    null,
    "Erro ao importar",
  );
}

// ---------------------------------------------------------------------------
// F2b — cartões e empréstimos
// ---------------------------------------------------------------------------

export function useCartoes() {
  return useQuery({
    queryKey: ["financeiro", "cartoes"] as const,
    queryFn: () => apiClient.get<{ data: Cartao[] }>(`${BASE}/cartoes`),
    staleTime: 30_000,
  });
}

export function useItensDaFatura(faturaId: string | null) {
  return useQuery({
    queryKey: ["financeiro", "fatura", faturaId] as const,
    queryFn: () => apiClient.get<{ data: Lancamento[] }>(`${BASE}/cartoes/faturas/${faturaId}`),
    enabled: Boolean(faturaId),
    staleTime: 15_000,
  });
}

export function useSalvarCartao() {
  return useEscrita(
    (input: SalvarCartaoInput) => apiClient.post<{ data: { id: string } }>(`${BASE}/cartoes`, input),
    "Cartão salvo",
    "Erro ao salvar cartão",
  );
}

export function useLancarCompra() {
  return useEscrita(
    (input: LancarCompraInput) => apiClient.post(`${BASE}/cartoes/compras`, input),
    "Compra lançada no cartão",
    "Erro ao lançar compra",
  );
}

export function useCancelarCompra() {
  return useEscrita(
    ({ id, motivo }: { id: string; motivo: string }) =>
      apiClient.post<{ data: { canceladas: number; ja_pagas: number } }>(`${BASE}/cartoes/compras/${id}/cancelar`, {
        motivo,
      }),
    "Compra cancelada",
    "Erro ao cancelar compra",
  );
}

export function useInformarTotalFatura() {
  return useEscrita(
    ({ id, valor_informado_cents }: { id: string; valor_informado_cents: number | null }) =>
      apiClient.post(`${BASE}/cartoes/faturas/${id}/total`, { valor_informado_cents }),
    "Total da fatura salvo",
    "Erro ao salvar o total",
  );
}

export function usePagarFatura() {
  return useEscrita(
    ({ id, ...input }: PagarFaturaInput & { id: string }) =>
      apiClient.post(`${BASE}/cartoes/faturas/${id}/pagar`, input),
    "Fatura paga",
    "Erro ao pagar fatura",
  );
}

export function useReabrirFatura() {
  return useEscrita(
    ({ id, motivo }: { id: string; motivo: string }) => apiClient.post(`${BASE}/cartoes/faturas/${id}/reabrir`, { motivo }),
    "Fatura reaberta",
    "Erro ao reabrir fatura",
  );
}

export function useEmprestimos() {
  return useQuery({
    queryKey: ["financeiro", "emprestimos"] as const,
    queryFn: () => apiClient.get<{ data: Emprestimo[] }>(`${BASE}/emprestimos`),
    staleTime: 30_000,
  });
}

export function useParcelasDoEmprestimo(id: string | null) {
  return useQuery({
    queryKey: ["financeiro", "emprestimo", id] as const,
    queryFn: () => apiClient.get<{ data: ParcelaEmprestimo[] }>(`${BASE}/emprestimos/${id}`),
    enabled: Boolean(id),
    staleTime: 15_000,
  });
}

export function useCriarEmprestimo() {
  return useEscrita(
    (input: CriarEmprestimoInput) =>
      apiClient.post<{ data: { id: string; duplicado: boolean } }>(`${BASE}/emprestimos`, input, { timeoutMs: 60_000 }),
    "Contrato cadastrado — as parcelas já estão em Lançamentos e no fluxo de caixa",
    "Erro ao cadastrar contrato",
  );
}

export function usePagarParcela() {
  return useEscrita(
    ({ id, ...input }: { id: string; data_pagamento: string; conta_id?: string }) =>
      apiClient.post(`${BASE}/emprestimos/parcelas/${id}/pagar`, input),
    "Parcela paga",
    "Erro ao pagar parcela",
  );
}

export function useEncerrarEmprestimo() {
  return useEscrita(
    ({ id, ...input }: { id: string; situacao: "quitado" | "cancelado"; motivo: string }) =>
      apiClient.post(`${BASE}/emprestimos/${id}/encerrar`, input),
    "Contrato encerrado",
    "Erro ao encerrar contrato",
  );
}

// ---------------------------------------------------------------------------
// F6 — Agente Financeiro no WhatsApp
// ---------------------------------------------------------------------------

export function usePainelDoAgente() {
  return useQuery({
    queryKey: ["financeiro", "agente"] as const,
    queryFn: () => apiClient.get<{ data: PainelDoAgente }>(`${BASE}/agente`),
    staleTime: 10_000,
  });
}

export function useDefinirCanalDoAgente() {
  return useEscrita(
    (canal_id: string | null) => apiClient.put(`${BASE}/agente/canal`, { canal_id }),
    "Número do financeiro atualizado",
    "Não foi possível trocar o número",
  );
}

export function useGerarCodigoDoAgente() {
  return useEscrita(
    () => apiClient.post<{ data: { codigo: string; expira_em: string } }>(`${BASE}/agente/codigo`, {}),
    null,
    "Não foi possível gerar o código",
  );
}

export function useDesvincularDoAgente() {
  return useEscrita(
    (id: string) => apiClient.delete(`${BASE}/agente/vinculos/${id}`),
    "WhatsApp desvinculado",
    "Não foi possível desvincular",
  );
}
