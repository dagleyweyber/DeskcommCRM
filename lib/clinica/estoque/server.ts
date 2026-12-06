/**
 * Estoque da clínica — acesso ao banco (servidor).
 *
 * Leitura com o client da SESSÃO (RLS: só a org do usuário, só com o módulo
 * `clinica_estoque`). Escrita só pelas funções da 0240, que conferem de novo
 * papel, módulo, org, motivo e idempotência — a rota não é a única trava.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { todasAsLinhas } from "@/lib/supabase/todas-as-linhas";

import {
  valorDaPosicaoCents,
  type AjusteEstoqueInput,
  type EntradaEstoqueInput,
  type LoteComSaldo,
  type MovimentoEstoque,
  type PosicaoProduto,
  type ResultadoMovimento,
  type TipoMovimentoEstoque,
} from "./index";

type Erro = { code?: string; message?: string };
type Resultado<T> = { ok: true; data: T } | { ok: false; error: Erro };

export const MENSAGENS_ESTOQUE: Record<string, string> = {
  estoque_produto_nao_encontrado: "Produto não encontrado (ou arquivado).",
  estoque_quantidade_invalida: "Quantidade inválida.",
  estoque_custo_invalido: "Custo inválido.",
  estoque_lote_obrigatorio: "Este produto controla lote: informe o código do lote.",
  estoque_produto_sem_lote: "Este produto não controla lote.",
  estoque_lote_invalido: "Lote não encontrado para este produto.",
  estoque_lote_validade_diferente: "Este lote já foi cadastrado com outra validade.",
  estoque_saldo_insuficiente: "A operação deixaria o estoque negativo.",
  estoque_tipo_invalido: "Tipo de movimento inválido.",
  estoque_movimento_nao_encontrado: "Movimento não encontrado.",
  estoque_estorno_nao_permitido: "Este movimento não pode ser estornado por aqui.",
  estoque_ja_estornado: "Este movimento já foi estornado.",
  estoque_idempotency_key_obrigatoria: "Requisição sem chave de idempotência.",
  clinica_motivo_obrigatorio: "Escreva o motivo (mínimo 5 caracteres).",
  clinica_sem_permissao: "Seu papel não permite esta ação.",
  clinica_modulo_inativo: "Módulo não contratado.",
};

async function rpc<T>(sb: SupabaseClient, fn: string, args: Record<string, unknown>): Promise<Resultado<T>> {
  const { data, error } = await sb.rpc(fn, args);
  if (error) return { ok: false, error };
  return { ok: true, data: data as T };
}

// ---------------------------------------------------------------------------
// Posição (todos os produtos ativos do catálogo, com ou sem movimento)
// ---------------------------------------------------------------------------

type LinhaProduto = {
  id: string;
  nome: string;
  sku: string | null;
  unidade: string;
  controla_lote: boolean;
  revenda: boolean;
  insumo: boolean;
};

export async function listarPosicao(sb: SupabaseClient, orgId: string): Promise<Resultado<PosicaoProduto[]>> {
  const produtos = await todasAsLinhas<LinhaProduto>((de, ate) =>
    sb
      .from("clinica_produtos")
      .select("id, nome, sku, unidade, controla_lote, revenda, insumo")
      .eq("organization_id", orgId)
      .is("arquivado_em", null)
      .order("id")
      .range(de, ate),
  );
  if (produtos.error) return { ok: false, error: produtos.error };

  const deposito = await sb.from("estoque_depositos").select("id").eq("organization_id", orgId).eq("padrao", true).maybeSingle();
  if (deposito.error) return { ok: false, error: deposito.error };

  const posicoes = new Map<string, { quantidade: number; custo_medio_cents: number; ultimo_movimento_em: string | null }>();
  const lotes = new Map<string, LoteComSaldo[]>();
  if (deposito.data) {
    const depositoId = (deposito.data as { id: string }).id;
    const pos = await todasAsLinhas<{ produto_id: string; quantidade: number; custo_medio_cents: number; ultimo_movimento_em: string | null }>(
      (de, ate) =>
        sb
          .from("estoque_posicoes")
          .select("produto_id, quantidade, custo_medio_cents, ultimo_movimento_em")
          .eq("organization_id", orgId)
          .eq("deposito_id", depositoId)
          .order("produto_id")
          .range(de, ate),
    );
    if (pos.error) return { ok: false, error: pos.error };
    for (const p of pos.data) {
      posicoes.set(p.produto_id, {
        quantidade: Number(p.quantidade),
        custo_medio_cents: Number(p.custo_medio_cents),
        ultimo_movimento_em: p.ultimo_movimento_em,
      });
    }

    const ls = await todasAsLinhas<{ produto_id: string; lote_id: string; codigo: string; validade: string | null; quantidade: number }>(
      (de, ate) =>
        sb
          .from("estoque_lote_saldos")
          .select("produto_id, lote_id, codigo, validade, quantidade")
          .eq("organization_id", orgId)
          .eq("deposito_id", depositoId)
          .neq("quantidade", 0)
          .order("lote_id")
          .range(de, ate),
    );
    if (ls.error) return { ok: false, error: ls.error };
    for (const l of ls.data) {
      const lista = lotes.get(l.produto_id) ?? [];
      lista.push({ lote_id: l.lote_id, codigo: l.codigo, validade: l.validade, quantidade: Number(l.quantidade) });
      lotes.set(l.produto_id, lista);
    }
  }

  const data = produtos.data
    .map((p): PosicaoProduto => {
      const pos = posicoes.get(p.id);
      const quantidade = pos?.quantidade ?? 0;
      const custo = pos?.custo_medio_cents ?? 0;
      return {
        produto_id: p.id,
        nome: p.nome,
        sku: p.sku,
        unidade: p.unidade,
        controla_lote: p.controla_lote,
        revenda: p.revenda,
        insumo: p.insumo,
        quantidade,
        custo_medio_cents: custo,
        valor_cents: valorDaPosicaoCents(quantidade, custo),
        ultimo_movimento_em: pos?.ultimo_movimento_em ?? null,
        // FEFO na tela também: o que vence primeiro aparece primeiro.
        lotes: (lotes.get(p.id) ?? []).sort((a, b) => (a.validade ?? "9999").localeCompare(b.validade ?? "9999")),
      };
    })
    .sort((a, b) => a.nome.localeCompare(b.nome, "pt-BR"));
  return { ok: true, data };
}

// ---------------------------------------------------------------------------
// Movimentos (mais recentes primeiro; cursor = created_at do último da página)
// ---------------------------------------------------------------------------

export const MOVIMENTOS_POR_PAGINA = 50;

type LinhaMovimento = {
  id: string;
  produto_id: string;
  tipo: TipoMovimentoEstoque;
  quantidade: number;
  custo_unitario_cents: number | null;
  referencia_tipo: string | null;
  referencia_id: string | null;
  motivo: string | null;
  estorna_movimento_id: string | null;
  criado_por: string | null;
  created_at: string;
  clinica_produtos: { nome: string } | null;
  estoque_lotes: { codigo: string } | null;
};

export async function listarMovimentos(
  sb: SupabaseClient,
  orgId: string,
  filtro: { produtoId?: string; antes?: string },
): Promise<Resultado<{ movimentos: MovimentoEstoque[]; proximo: string | null }>> {
  let q = sb
    .from("estoque_movimentos")
    .select(
      "id, produto_id, tipo, quantidade, custo_unitario_cents, referencia_tipo, referencia_id, motivo, estorna_movimento_id, criado_por, created_at, clinica_produtos(nome), estoque_lotes(codigo)",
    )
    .eq("organization_id", orgId)
    .order("created_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(MOVIMENTOS_POR_PAGINA + 1);
  if (filtro.produtoId) q = q.eq("produto_id", filtro.produtoId);
  if (filtro.antes) q = q.lt("created_at", filtro.antes);
  const { data, error } = await q;
  if (error) return { ok: false, error };

  const linhas = (data ?? []) as unknown as LinhaMovimento[];
  const pagina = linhas.slice(0, MOVIMENTOS_POR_PAGINA);
  const proximo = linhas.length > MOVIMENTOS_POR_PAGINA ? (pagina[pagina.length - 1]?.created_at ?? null) : null;

  const estornados = new Set<string>();
  const ids = pagina.map((m) => m.id);
  if (ids.length > 0) {
    // Página de no máximo MOVIMENTOS_POR_PAGINA (50) ids: cabe num `.in()` só.
    const r = await sb.from("estoque_movimentos").select("estorna_movimento_id").eq("organization_id", orgId).in("estorna_movimento_id", ids);
    if (r.error) return { ok: false, error: r.error };
    for (const x of (r.data ?? []) as Array<{ estorna_movimento_id: string | null }>) {
      if (x.estorna_movimento_id) estornados.add(x.estorna_movimento_id);
    }
  }

  return {
    ok: true,
    data: {
      proximo,
      movimentos: pagina.map((m) => ({
        id: m.id,
        produto_id: m.produto_id,
        produto_nome: m.clinica_produtos?.nome ?? "—",
        lote_codigo: m.estoque_lotes?.codigo ?? null,
        tipo: m.tipo,
        quantidade: Number(m.quantidade),
        custo_unitario_cents: m.custo_unitario_cents === null ? null : Number(m.custo_unitario_cents),
        referencia_tipo: m.referencia_tipo,
        referencia_id: m.referencia_id,
        motivo: m.motivo,
        estorna_movimento_id: m.estorna_movimento_id,
        estornado: estornados.has(m.id),
        criado_por: m.criado_por,
        created_at: m.created_at,
      })),
    },
  };
}

// ---------------------------------------------------------------------------
// Escrita (funções da 0240)
// ---------------------------------------------------------------------------

export const registrarEntrada = (sb: SupabaseClient, orgId: string, input: EntradaEstoqueInput) =>
  rpc<ResultadoMovimento>(sb, "fn_estoque_entrada", { p_org: orgId, p_dados: input });

export const ajustarEstoque = (sb: SupabaseClient, orgId: string, input: AjusteEstoqueInput) =>
  rpc<ResultadoMovimento>(sb, "fn_estoque_ajustar", { p_org: orgId, p_dados: input });

export const estornarMovimento = (sb: SupabaseClient, orgId: string, movimentoId: string, motivo: string) =>
  rpc<ResultadoMovimento>(sb, "fn_estoque_estornar", { p_org: orgId, p_movimento: movimentoId, p_motivo: motivo });
