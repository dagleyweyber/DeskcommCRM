/**
 * Gate + operações de servidor do módulo Financeiro.
 *
 * As funções do banco (fn_fin_*) são SECURITY DEFINER e fazem o check de acesso
 * internamente via fn_fin_exigir_acesso. A camada TS só chama o RPC com a sessão
 * do usuário autenticado — a autorização real é no Postgres.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { createHash } from "node:crypto";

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
} from "./index";
import type { Cartao, LancarCompraInput, PagarFaturaInput, SalvarCartaoInput } from "./cartoes";
import type { CriarEmprestimoInput, Emprestimo, ParcelaEmprestimo } from "./emprestimos";
import type { PainelDoAgente } from "./agente/tipos";

type Result<T> = { ok: true; data: T } | { ok: false; error: { code?: string; message?: string } };

async function rpc<T>(
  supabase: SupabaseClient,
  fn: string,
  args: Record<string, unknown>,
): Promise<Result<T>> {
  const { data, error } = await supabase.rpc(fn, args);
  if (error) return { ok: false, error };
  return { ok: true, data: data as T };
}

export async function listarLancamentos(
  supabase: SupabaseClient,
  orgId: string,
  filtros?: { status?: string; mes?: string },
): Promise<Result<Lancamento[]>> {
  let q = supabase
    .from("fin_lancamentos")
    .select(`
      *,
      categoria:fin_plano_contas!categoria_id(nome, codigo),
      conta:fin_contas_bancarias!conta_id(nome)
    `)
    .eq("organization_id", orgId)
    .order("data_competencia", { ascending: false })
    .order("created_at", { ascending: false })
    .limit(500);

  if (filtros?.status) q = q.eq("status", filtros.status);
  if (filtros?.mes) {
    const [ano, mes] = filtros.mes.split("-").map(Number) as [number, number];
    const inicio = `${ano}-${String(mes).padStart(2, "0")}-01`;
    const fim = new Date(ano, mes, 0).toISOString().slice(0, 10);
    q = q.gte("data_competencia", inicio).lte("data_competencia", fim);
  }

  const { data, error } = await q;
  if (error) return { ok: false, error };
  const rows = (data ?? []).map((r: Record<string, unknown>) => ({
    ...r,
    categoria_nome: (r.categoria as { nome?: string } | null)?.nome ?? null,
    categoria_codigo: (r.categoria as { codigo?: string } | null)?.codigo ?? null,
    conta_nome: (r.conta as { nome?: string } | null)?.nome ?? null,
  })) as Lancamento[];
  return { ok: true, data: rows };
}

export async function criarLancamento(
  supabase: SupabaseClient,
  orgId: string,
  input: CriarLancamentoInput,
): Promise<Result<{ id: string }>> {
  const { data, error } = await supabase.rpc("fn_fin_criar_lancamento", {
    p_org: orgId,
    p_dados: input,
  });
  if (error) return { ok: false, error };
  return { ok: true, data: data as { id: string } };
}

export async function pagarLancamento(
  supabase: SupabaseClient,
  orgId: string,
  lancamentoId: string,
  dataPagamento?: string,
): Promise<Result<{ id: string }>> {
  const { data, error } = await supabase.rpc("fn_fin_pagar", {
    p_org: orgId,
    p_dados: {
      lancamento_id: lancamentoId,
      data_pagamento: dataPagamento ?? new Date().toISOString().slice(0, 10),
    },
  });
  if (error) return { ok: false, error };
  return { ok: true, data: data as { id: string } };
}

export async function estornarLancamento(
  supabase: SupabaseClient,
  orgId: string,
  lancamentoId: string,
  motivo: string,
): Promise<Result<{ id: string }>> {
  const { data, error } = await supabase.rpc("fn_fin_estornar", {
    p_org: orgId,
    p_dados: { lancamento_id: lancamentoId, motivo },
  });
  if (error) return { ok: false, error };
  return { ok: true, data: data as { id: string } };
}

export function transferir(supabase: SupabaseClient, orgId: string, input: TransferirInput) {
  return rpc<{ saida_id: string; entrada_id: string; duplicado: boolean }>(supabase, "fn_fin_transferir", {
    p_org: orgId,
    p_dados: input,
  });
}

export function desfazerTransferencia(supabase: SupabaseClient, orgId: string, lancamentoId: string, motivo: string) {
  return rpc<{ desfeitas: number }>(supabase, "fn_fin_desfazer_transferencia", {
    p_org: orgId,
    p_dados: { lancamento_id: lancamentoId, motivo },
  });
}

export function marcarIntercompany(
  supabase: SupabaseClient,
  orgId: string,
  lancamentoId: string,
  contraparteOrgId: string | null,
) {
  return rpc<{ id: string; contraparte_org_id: string | null }>(supabase, "fn_fin_marcar_intercompany", {
    p_org: orgId,
    p_dados: { lancamento_id: lancamentoId, contraparte_org_id: contraparteOrgId },
  });
}

export function unidadesDaRede(supabase: SupabaseClient, orgId: string) {
  return rpc<UnidadeDaRede[]>(supabase, "fn_fin_unidades_da_rede", { p_org: orgId });
}

/** Redes cujo consolidado o usuário pode ver (a regra mora no banco). */
export function redesVisiveis(supabase: SupabaseClient) {
  return rpc<RedeVisivel[]>(supabase, "fn_fin_redes_visiveis", {});
}

export function consolidadoRede(supabase: SupabaseClient, redeId: string, ano: number, regime: Regime) {
  return rpc<ConsolidadoRedeBruto>(supabase, "fn_fin_consolidado_rede", {
    p_network: redeId,
    p_ano: ano,
    p_regime: regime,
  });
}

export async function listarCategorias(
  supabase: SupabaseClient,
  orgId: string,
  incluirInativas = false,
): Promise<Result<Categoria[]>> {
  let q = supabase.from("fin_plano_contas").select("*").eq("organization_id", orgId);
  if (!incluirInativas) q = q.eq("ativa", true);
  const { data, error } = await q.order("posicao").order("codigo");
  if (error) return { ok: false, error };
  return { ok: true, data: (data ?? []) as Categoria[] };
}

export async function listarContas(
  supabase: SupabaseClient,
  orgId: string,
  opcoes: { incluirInativas?: boolean; comSaldo?: boolean } = {},
): Promise<Result<ContaBancaria[]>> {
  let q = supabase.from("fin_contas_bancarias").select("*").eq("organization_id", orgId);
  if (!opcoes.incluirInativas) q = q.eq("ativa", true);
  const { data, error } = await q.order("created_at");
  if (error) return { ok: false, error };
  const contas = (data ?? []) as ContaBancaria[];
  if (!opcoes.comSaldo) return { ok: true, data: contas };

  const saldos = await rpc<Array<{ conta_id: string; saldo_cents: number }>>(
    supabase, "fn_fin_saldos_contas", { p_org: orgId },
  );
  if (!saldos.ok) return saldos;
  const porConta = new Map(saldos.data.map((s) => [s.conta_id, s.saldo_cents]));
  return { ok: true, data: contas.map((c) => ({ ...c, saldo_cents: porConta.get(c.id) ?? c.saldo_inicial_cents })) };
}

export function salvarConta(supabase: SupabaseClient, orgId: string, input: SalvarContaInput) {
  return rpc<{ id: string }>(supabase, "fn_fin_salvar_conta", { p_org: orgId, p_dados: input });
}

export function salvarCategoria(supabase: SupabaseClient, orgId: string, input: SalvarCategoriaInput) {
  return rpc<{ id: string; codigo: string }>(supabase, "fn_fin_salvar_categoria", {
    p_org: orgId,
    p_dados: input,
  });
}

export async function listarRecorrencias(
  supabase: SupabaseClient,
  orgId: string,
): Promise<Result<Recorrencia[]>> {
  const { data, error } = await supabase
    .from("fin_recorrencias")
    .select("id, conta_id, categoria_id, tipo, descricao, valor_cents, dia_vencimento, inicio, fim, ativa, beneficiario")
    .eq("organization_id", orgId)
    .eq("ativa", true)
    .order("dia_vencimento");
  if (error) return { ok: false, error };
  return { ok: true, data: (data ?? []) as Recorrencia[] };
}

export function criarRecorrencia(supabase: SupabaseClient, orgId: string, input: CriarRecorrenciaInput) {
  return rpc<{ id: string }>(supabase, "fn_fin_criar_recorrencia", { p_org: orgId, p_dados: input });
}

export function desativarRecorrencia(supabase: SupabaseClient, orgId: string, id: string) {
  return rpc<{ id: string }>(supabase, "fn_fin_desativar_recorrencia", {
    p_org: orgId,
    p_recorrencia_id: id,
  });
}

export function salvarOrcamento(supabase: SupabaseClient, orgId: string, input: SalvarOrcamentoInput) {
  return rpc<{ id: string }>(supabase, "fn_fin_salvar_orcamento", { p_org: orgId, p_dados: input });
}

export function resumoAnual(supabase: SupabaseClient, orgId: string, ano: number, regime: Regime) {
  return rpc<ResumoAnual>(supabase, "fn_fin_resumo_anual", { p_org: orgId, p_ano: ano, p_regime: regime });
}

export function fluxoCaixa(supabase: SupabaseClient, orgId: string, inicio: string, fim: string) {
  return rpc<FluxoCaixa>(supabase, "fn_fin_fluxo_caixa", { p_org: orgId, p_inicio: inicio, p_fim: fim });
}

/**
 * Chave de idempotência de uma linha importada: a mesma planilha importada de
 * novo não duplica nada. Duas linhas idênticas no mesmo arquivo (dois cafés de
 * mesmo valor no mesmo dia) são distinguidas pela ordem em que aparecem.
 */
export function chavesDeImportacao(orgId: string, linhas: LinhaImportacao[], anteriores: Map<string, number>) {
  return linhas.map((l) => {
    const conteudo = [
      l.data_competencia, l.tipo, l.descricao.trim().toLowerCase(), l.valor_cents,
      l.categoria_codigo ?? "", l.conta_nome ?? "",
    ].join("|");
    const n = (anteriores.get(conteudo) ?? 0) + 1;
    anteriores.set(conteudo, n);
    const hex = createHash("sha256").update(`${orgId}|${conteudo}|${n}`).digest("hex");
    // Formata como UUID v4-like (versão/variante ajustadas) para caber na coluna uuid.
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-${((parseInt(hex.slice(16, 17), 16) & 3) | 8).toString(16)}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
  });
}

export function importarLote(
  supabase: SupabaseClient,
  orgId: string,
  registros: Array<LinhaImportacao & { idempotency_key: string }>,
) {
  return rpc<{ importados: number; duplicados: number; erros: Array<{ indice: number; motivo: string }> }>(
    supabase, "fn_fin_importar_lote", { p_org: orgId, p_registros: registros },
  );
}

// ---------------------------------------------------------------------------
// F2b — cartões e empréstimos (migration 0283)
// ---------------------------------------------------------------------------

export function painelCartoes(supabase: SupabaseClient, orgId: string) {
  return rpc<Cartao[]>(supabase, "fn_fin_painel_cartoes", { p_org: orgId });
}

export function salvarCartao(supabase: SupabaseClient, orgId: string, input: SalvarCartaoInput) {
  return rpc<{ id: string }>(supabase, "fn_fin_salvar_cartao", { p_org: orgId, p_dados: input });
}

export function lancarCompraCartao(supabase: SupabaseClient, orgId: string, input: LancarCompraInput) {
  return rpc<{ compra_id: string; duplicado: boolean; faturas?: Array<{ competencia: string; vencimento: string }> }>(
    supabase, "fn_fin_lancar_compra_cartao", { p_org: orgId, p_dados: input },
  );
}

export function cancelarCompraCartao(supabase: SupabaseClient, orgId: string, lancamentoId: string, motivo: string) {
  return rpc<{ canceladas: number; ja_pagas: number }>(supabase, "fn_fin_cancelar_compra_cartao", {
    p_org: orgId,
    p_dados: { lancamento_id: lancamentoId, motivo },
  });
}

/** Itens de uma fatura (RLS: só a org ativa com o módulo). */
export async function itensDaFatura(
  supabase: SupabaseClient,
  orgId: string,
  faturaId: string,
): Promise<Result<Lancamento[]>> {
  const { data, error } = await supabase
    .from("fin_lancamentos")
    .select(`*, categoria:fin_plano_contas!categoria_id(nome, codigo)`)
    .eq("organization_id", orgId)
    .eq("fatura_id", faturaId)
    .order("data_competencia")
    .order("created_at")
    .limit(1000);
  if (error) return { ok: false, error };
  const rows = (data ?? []).map((r: Record<string, unknown>) => ({
    ...r,
    categoria_nome: (r.categoria as { nome?: string } | null)?.nome ?? null,
    categoria_codigo: (r.categoria as { codigo?: string } | null)?.codigo ?? null,
  })) as Lancamento[];
  return { ok: true, data: rows };
}

export function informarTotalFatura(supabase: SupabaseClient, orgId: string, faturaId: string, valor: number | null) {
  return rpc<{ id: string }>(supabase, "fn_fin_informar_total_fatura", {
    p_org: orgId,
    p_dados: { fatura_id: faturaId, valor_informado_cents: valor },
  });
}

export function pagarFatura(supabase: SupabaseClient, orgId: string, faturaId: string, input: PagarFaturaInput) {
  return rpc<{ id: string; itens_pagos: number; valor_pago_cents: number; restante_cents: number }>(
    supabase, "fn_fin_pagar_fatura", { p_org: orgId, p_dados: { ...input, fatura_id: faturaId } },
  );
}

export function reabrirFatura(supabase: SupabaseClient, orgId: string, faturaId: string, motivo: string) {
  return rpc<{ id: string; itens_reabertos: number }>(supabase, "fn_fin_reabrir_fatura", {
    p_org: orgId,
    p_dados: { fatura_id: faturaId, motivo },
  });
}

export function listarEmprestimos(supabase: SupabaseClient, orgId: string) {
  return rpc<Emprestimo[]>(supabase, "fn_fin_emprestimos", { p_org: orgId });
}

export function parcelasDoEmprestimo(supabase: SupabaseClient, orgId: string, emprestimoId: string) {
  return rpc<ParcelaEmprestimo[]>(supabase, "fn_fin_emprestimo_parcelas", {
    p_org: orgId,
    p_emprestimo: emprestimoId,
  });
}

export function criarEmprestimo(supabase: SupabaseClient, orgId: string, input: CriarEmprestimoInput) {
  return rpc<{ id: string; duplicado: boolean; lancamentos?: number }>(supabase, "fn_fin_criar_emprestimo", {
    p_org: orgId,
    p_dados: input,
  });
}

export function pagarParcelaEmprestimo(
  supabase: SupabaseClient,
  orgId: string,
  parcelaId: string,
  input: { data_pagamento: string; conta_id?: string },
) {
  return rpc<{ parcela_id: string; lancamentos_pagos: number }>(supabase, "fn_fin_pagar_parcela_emprestimo", {
    p_org: orgId,
    p_dados: { ...input, parcela_id: parcelaId },
  });
}

export function encerrarEmprestimo(
  supabase: SupabaseClient,
  orgId: string,
  emprestimoId: string,
  input: { situacao: "quitado" | "cancelado"; motivo: string },
) {
  return rpc<{ id: string; lancamentos_cancelados: number }>(supabase, "fn_fin_encerrar_emprestimo", {
    p_org: orgId,
    p_dados: { ...input, emprestimo_id: emprestimoId },
  });
}

// ---------------------------------------------------------------------------
// F6 — Agente Financeiro no WhatsApp (configuração; o turno roda no worker)
// ---------------------------------------------------------------------------

export function painelDoAgente(supabase: SupabaseClient, orgId: string) {
  return rpc<PainelDoAgente>(supabase, "fn_fin_agente_painel", { p_org: orgId });
}

export function definirCanalDoAgente(supabase: SupabaseClient, orgId: string, canalId: string | null) {
  return rpc<null>(supabase, "fn_fin_agente_definir_canal", { p_org: orgId, p_canal: canalId });
}

export function gerarCodigoDoAgente(supabase: SupabaseClient, orgId: string) {
  return rpc<{ codigo: string; expira_em: string }>(supabase, "fn_fin_agente_gerar_codigo", { p_org: orgId });
}

export function desvincularDoAgente(supabase: SupabaseClient, orgId: string, vinculoId: string) {
  return rpc<null>(supabase, "fn_fin_agente_desvincular", { p_org: orgId, p_vinculo: vinculoId });
}
