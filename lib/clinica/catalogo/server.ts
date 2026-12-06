/**
 * Catálogo — acesso ao banco (servidor).
 *
 * Toda função recebe o client da SESSÃO de quem chama (a RLS vale) e o
 * `orgId` resolvido pelo gate (`exigirClinica`), nunca do body. Mesmo com a
 * RLS, toda consulta filtra `organization_id` explicitamente (doutrina).
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import {
  normalizarConfig,
  totalDeSessoes,
  totalDoPacoteCents,
  type ConfigClinica,
  type PacoteModelo,
  type PacoteModeloInput,
  type Produto,
  type ProdutoInput,
} from "./index";

type Resultado<T> = { ok: true; data: T } | { ok: false; error: { code?: string; message?: string } };

// ---------------------------------------------------------------------------
// Regras
// ---------------------------------------------------------------------------

const COLUNAS_CONFIG =
  "desconto_max_pct_atendente, desconto_max_pct_gerente, validade_pacote_dias_padrao, inativo_apos_dias, noshow_consome_sessao, contrato_link_validade_horas, avisos_cliente_ativos, saldo_parado_dias, avisos_canal_id, aviso_vencimento_dias";

export async function lerConfig(sb: SupabaseClient, orgId: string): Promise<Resultado<ConfigClinica>> {
  const { data, error } = await sb
    .from("clinica_configuracoes")
    .select(COLUNAS_CONFIG)
    .eq("organization_id", orgId)
    .maybeSingle();
  if (error) return { ok: false, error };
  return { ok: true, data: normalizarConfig(data) };
}

export async function salvarConfig(
  sb: SupabaseClient,
  orgId: string,
  cfg: ConfigClinica,
  userId: string,
): Promise<Resultado<ConfigClinica>> {
  const { data, error } = await sb
    .from("clinica_configuracoes")
    .upsert(
      { organization_id: orgId, ...cfg, updated_at: new Date().toISOString(), updated_by: userId },
      { onConflict: "organization_id" },
    )
    .select(COLUNAS_CONFIG)
    .single();
  if (error) return { ok: false, error };
  return { ok: true, data: normalizarConfig(data) };
}

// ---------------------------------------------------------------------------
// Produtos
// ---------------------------------------------------------------------------

const COLUNAS_PRODUTO =
  "id, nome, sku, ean, unidade, revenda, insumo, controla_lote, preco_venda_cents, arquivado_em, created_at, updated_at";

function normalizarProduto(r: Record<string, unknown>): Produto {
  return {
    ...(r as unknown as Produto),
    preco_venda_cents: r.preco_venda_cents === null ? null : Number(r.preco_venda_cents),
  };
}

export async function listarProdutos(
  sb: SupabaseClient,
  orgId: string,
  opts: { incluirArquivados?: boolean } = {},
): Promise<Resultado<Produto[]>> {
  let q = sb.from("clinica_produtos").select(COLUNAS_PRODUTO).eq("organization_id", orgId).order("nome");
  if (!opts.incluirArquivados) q = q.is("arquivado_em", null);
  const { data, error } = await q;
  if (error) return { ok: false, error };
  return { ok: true, data: (data ?? []).map((r) => normalizarProduto(r as Record<string, unknown>)) };
}

export async function criarProduto(
  sb: SupabaseClient,
  orgId: string,
  input: ProdutoInput,
  userId: string,
): Promise<Resultado<Produto>> {
  const { data, error } = await sb
    .from("clinica_produtos")
    .insert({ organization_id: orgId, ...input, created_by: userId })
    .select(COLUNAS_PRODUTO)
    .single();
  if (error) return { ok: false, error };
  return { ok: true, data: normalizarProduto(data as Record<string, unknown>) };
}

export async function atualizarProduto(
  sb: SupabaseClient,
  orgId: string,
  id: string,
  mudanca: { dados?: ProdutoInput; arquivado?: boolean },
): Promise<Resultado<Produto | null>> {
  const patch: Record<string, unknown> = { updated_at: new Date().toISOString() };
  if (mudanca.dados) Object.assign(patch, mudanca.dados);
  if (mudanca.arquivado !== undefined) patch.arquivado_em = mudanca.arquivado ? new Date().toISOString() : null;
  const { data, error } = await sb
    .from("clinica_produtos")
    .update(patch)
    .eq("organization_id", orgId)
    .eq("id", id)
    .select(COLUNAS_PRODUTO)
    .maybeSingle();
  if (error) return { ok: false, error };
  return { ok: true, data: data ? normalizarProduto(data as Record<string, unknown>) : null };
}

// ---------------------------------------------------------------------------
// Modelos de pacote
// ---------------------------------------------------------------------------

const COLUNAS_MODELO = `id, nome, descricao, validade_dias, congelavel, max_congelamento_dias, arquivado_em, created_at, updated_at,
  clinica_pacote_modelo_itens ( id, event_type_id, quantidade, preco_unitario_cents, posicao,
    calendar_event_types ( name ) )`;

interface LinhaModelo {
  id: string;
  nome: string;
  descricao: string | null;
  validade_dias: number;
  congelavel: boolean;
  max_congelamento_dias: number | null;
  arquivado_em: string | null;
  created_at: string;
  updated_at: string;
  clinica_pacote_modelo_itens: Array<{
    id: string;
    event_type_id: string;
    quantidade: number;
    preco_unitario_cents: number | string;
    posicao: number;
    calendar_event_types: { name: string } | { name: string }[] | null;
  }> | null;
}

function montarModelo(r: LinhaModelo): PacoteModelo {
  const itens = (r.clinica_pacote_modelo_itens ?? [])
    .map((i) => {
      const servico = Array.isArray(i.calendar_event_types) ? i.calendar_event_types[0] : i.calendar_event_types;
      return {
        id: i.id,
        event_type_id: i.event_type_id,
        servico_nome: servico?.name ?? "Serviço removido",
        quantidade: i.quantidade,
        preco_unitario_cents: Number(i.preco_unitario_cents),
        posicao: i.posicao,
      };
    })
    .sort((a, b) => a.posicao - b.posicao);
  const { clinica_pacote_modelo_itens: _itens, ...resto } = r;
  return { ...resto, itens, total_cents: totalDoPacoteCents(itens), total_sessoes: totalDeSessoes(itens) };
}

export async function listarModelos(
  sb: SupabaseClient,
  orgId: string,
  opts: { incluirArquivados?: boolean } = {},
): Promise<Resultado<PacoteModelo[]>> {
  let q = sb.from("clinica_pacote_modelos").select(COLUNAS_MODELO).eq("organization_id", orgId).order("nome");
  if (!opts.incluirArquivados) q = q.is("arquivado_em", null);
  const { data, error } = await q;
  if (error) return { ok: false, error };
  return { ok: true, data: ((data ?? []) as unknown as LinhaModelo[]).map(montarModelo) };
}

export async function lerModelo(sb: SupabaseClient, orgId: string, id: string): Promise<Resultado<PacoteModelo | null>> {
  const { data, error } = await sb
    .from("clinica_pacote_modelos")
    .select(COLUNAS_MODELO)
    .eq("organization_id", orgId)
    .eq("id", id)
    .maybeSingle();
  if (error) return { ok: false, error };
  return { ok: true, data: data ? montarModelo(data as unknown as LinhaModelo) : null };
}

/** Cria (id null) ou substitui modelo + itens numa transação (fn_clinica_salvar_pacote_modelo). */
export async function salvarModelo(
  sb: SupabaseClient,
  orgId: string,
  id: string | null,
  input: PacoteModeloInput,
): Promise<Resultado<string>> {
  const { data, error } = await sb.rpc("fn_clinica_salvar_pacote_modelo", {
    p_org: orgId,
    p_id: id,
    p_dados: input,
  });
  if (error) return { ok: false, error };
  return { ok: true, data: data as string };
}

export async function arquivarModelo(
  sb: SupabaseClient,
  orgId: string,
  id: string,
  arquivado: boolean,
): Promise<Resultado<boolean>> {
  const { data, error } = await sb
    .from("clinica_pacote_modelos")
    .update({ arquivado_em: arquivado ? new Date().toISOString() : null, updated_at: new Date().toISOString() })
    .eq("organization_id", orgId)
    .eq("id", id)
    .select("id")
    .maybeSingle();
  if (error) return { ok: false, error };
  return { ok: true, data: Boolean(data) };
}
