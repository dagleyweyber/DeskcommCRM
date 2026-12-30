/**
 * Gate + operações de servidor do módulo Financeiro.
 *
 * As funções do banco (fn_fin_*) são SECURITY DEFINER e fazem o check de acesso
 * internamente via fn_fin_exigir_acesso. A camada TS só chama o RPC com a sessão
 * do usuário autenticado — a autorização real é no Postgres.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import type { CriarLancamentoInput, Lancamento, Categoria, ContaBancaria } from "./index";

type Result<T> = { ok: true; data: T } | { ok: false; error: { code?: string; message?: string } };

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

export async function listarCategorias(
  supabase: SupabaseClient,
  orgId: string,
): Promise<Result<Categoria[]>> {
  const { data, error } = await supabase
    .from("fin_plano_contas")
    .select("*")
    .eq("organization_id", orgId)
    .eq("ativa", true)
    .order("posicao")
    .order("codigo");
  if (error) return { ok: false, error };
  return { ok: true, data: (data ?? []) as Categoria[] };
}

export async function listarContas(
  supabase: SupabaseClient,
  orgId: string,
): Promise<Result<ContaBancaria[]>> {
  const { data, error } = await supabase
    .from("fin_contas_bancarias")
    .select("*")
    .eq("organization_id", orgId)
    .eq("ativa", true)
    .order("created_at");
  if (error) return { ok: false, error };
  return { ok: true, data: (data ?? []) as ContaBancaria[] };
}
