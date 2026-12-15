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
  totalDoPedidoCents,
  valorDaPosicaoCents,
  type AjusteEstoqueInput,
  type EntradaEstoqueInput,
  type FichaDoServico,
  type Fornecedor,
  type FornecedorInput,
  type ItemDoPedido,
  type PedidoCompra,
  type PedidoCompraInput,
  type RecebimentoInput,
  type StatusPedidoCompra,
  type FichaTecnicaInput,
  type ItemDaFicha,
  type LoteComSaldo,
  type MovimentoEstoque,
  type NivelEstoqueInput,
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
  estoque_ficha_invalida: "Ficha técnica inválida.",
  estoque_ficha_produto_invalido: "Use só produtos ativos marcados como insumo.",
  estoque_servico_nao_encontrado: "Serviço não encontrado.",
  estoque_fornecedor_nao_encontrado: "Fornecedor não encontrado (ou desativado).",
  estoque_pedido_nao_encontrado: "Pedido não encontrado.",
  estoque_pedido_sem_itens: "Adicione ao menos um produto ao pedido.",
  estoque_pedido_nao_editavel: "Só o rascunho pode ser editado.",
  estoque_pedido_estado_invalido: "O pedido não está numa situação que permita esta ação. Atualize a página.",
  estoque_recebimento_vazio: "Informe ao menos um item recebido.",
  estoque_recebimento_excede: "A quantidade passa do que falta receber neste item.",
  estoque_item_nao_encontrado: "Item do pedido não encontrado.",
  estoque_nivel_invalido: "Mínimo e máximo inválidos: o máximo precisa ser maior que o mínimo.",
  duplicado: "Já existe um fornecedor ativo com este nome ou CNPJ.",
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
  const niveis = new Map<string, { minimo: number; maximo: number | null }>();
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

    // Fase 4d (0245): mínimo e máximo do produto neste depósito.
    const nv = await todasAsLinhas<{ produto_id: string; minimo: number; maximo: number | null }>((de, ate) =>
      sb
        .from("estoque_niveis")
        .select("produto_id, minimo, maximo")
        .eq("organization_id", orgId)
        .eq("deposito_id", depositoId)
        .order("produto_id")
        .range(de, ate),
    );
    if (nv.error) return { ok: false, error: nv.error };
    for (const n of nv.data) {
      niveis.set(n.produto_id, { minimo: Number(n.minimo), maximo: n.maximo === null ? null : Number(n.maximo) });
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
        minimo: niveis.get(p.id)?.minimo ?? 0,
        maximo: niveis.get(p.id)?.maximo ?? null,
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

// ---------------------------------------------------------------------------
// Nível (mínimo/máximo) do produto — Fase 4d (migration 0245). O banco
// reconcilia os alertas da org na mesma chamada.
// ---------------------------------------------------------------------------

export const salvarNivel = (sb: SupabaseClient, orgId: string, produtoId: string, input: NivelEstoqueInput) =>
  rpc<{ produto_id: string; minimo: number; maximo: number | null }>(sb, "fn_estoque_nivel_salvar", {
    p_org: orgId,
    p_produto: produtoId,
    p_minimo: input.minimo,
    p_maximo: input.maximo,
  });

// ---------------------------------------------------------------------------
// Ficha técnica (Fase 4b)
// ---------------------------------------------------------------------------

export async function listarFichas(sb: SupabaseClient, orgId: string): Promise<Resultado<FichaDoServico[]>> {
  const servicos = await todasAsLinhas<{ id: string; name: string; is_active: boolean }>((de, ate) =>
    sb.from("calendar_event_types").select("id, name, is_active").eq("organization_id", orgId).order("id").range(de, ate),
  );
  if (servicos.error) return { ok: false, error: servicos.error };

  // O embed de FK para um registro vem tipado como lista pelo supabase-js sem
  // tipos gerados; na prática é objeto (FK de muitos-para-um).
  type LinhaFicha = {
    event_type_id: string;
    produto_id: string;
    quantidade: number;
    posicao: number;
    clinica_produtos: { nome: string; unidade: string } | null;
  };
  const itens = await todasAsLinhas<LinhaFicha>(
    (de, ate) =>
      sb
        .from("estoque_fichas_tecnicas")
        .select("event_type_id, produto_id, quantidade, posicao, clinica_produtos(nome, unidade)")
        .eq("organization_id", orgId)
        .order("id")
        .range(de, ate) as unknown as PromiseLike<{ data: LinhaFicha[] | null; error: { message: string } | null }>,
  );
  if (itens.error) return { ok: false, error: itens.error };

  const porServico = new Map<string, Array<ItemDaFicha & { posicao: number }>>();
  for (const i of itens.data) {
    const lista = porServico.get(i.event_type_id) ?? [];
    lista.push({
      produto_id: i.produto_id,
      nome: i.clinica_produtos?.nome ?? "—",
      unidade: i.clinica_produtos?.unidade ?? "un",
      quantidade: Number(i.quantidade),
      posicao: i.posicao,
    });
    porServico.set(i.event_type_id, lista);
  }

  const data = servicos.data
    .map((s): FichaDoServico => ({
      event_type_id: s.id,
      servico_nome: s.name,
      ativo: s.is_active,
      itens: (porServico.get(s.id) ?? []).sort((a, b) => a.posicao - b.posicao).map(({ posicao: _p, ...item }) => item),
    }))
    .sort((a, b) => Number(b.ativo) - Number(a.ativo) || a.servico_nome.localeCompare(b.servico_nome, "pt-BR"));
  return { ok: true, data };
}

export const salvarFicha = (sb: SupabaseClient, orgId: string, servicoId: string, input: FichaTecnicaInput) =>
  rpc<number>(sb, "fn_estoque_salvar_ficha", { p_org: orgId, p_event_type: servicoId, p_itens: input.itens });

// ---------------------------------------------------------------------------
// Compras (Fase 4c)
// ---------------------------------------------------------------------------

export async function listarFornecedores(sb: SupabaseClient, orgId: string): Promise<Resultado<Fornecedor[]>> {
  const r = await todasAsLinhas<Fornecedor>((de, ate) =>
    sb
      .from("estoque_fornecedores")
      .select("id, nome, cnpj, telefone, email, observacao, ativo")
      .eq("organization_id", orgId)
      .order("id")
      .range(de, ate),
  );
  if (r.error) return { ok: false, error: r.error };
  return { ok: true, data: r.data.sort((a, b) => Number(b.ativo) - Number(a.ativo) || a.nome.localeCompare(b.nome, "pt-BR")) };
}

export const salvarFornecedor = (sb: SupabaseClient, orgId: string, id: string | null, input: FornecedorInput) =>
  rpc<string>(sb, "fn_estoque_fornecedor_salvar", { p_org: orgId, p_id: id, p_dados: input });

export const PEDIDOS_POR_PAGINA = 100;

type LinhaPedido = Omit<PedidoCompra, "fornecedor_nome" | "total_cents" | "itens"> & {
  estoque_fornecedores: { nome: string } | null;
};
type LinhaItem = {
  item_id: string;
  pedido_id: string;
  produto_id: string;
  quantidade: number;
  custo_unitario_cents: number;
  recebido: number;
  posicao: number;
};

/** Pedidos mais recentes (até 100) com itens e o recebido de cada um (soma do livro-razão). */
export async function listarPedidos(
  sb: SupabaseClient,
  orgId: string,
  filtro: { id?: string } = {},
): Promise<Resultado<PedidoCompra[]>> {
  let q = sb
    .from("estoque_pedidos_compra")
    .select(
      "id, numero, status, fornecedor_id, solicitado_em, enviado_em, previsto_para, recebido_em, cancelado_em, cancelado_motivo, observacao, estoque_fornecedores(nome)",
    )
    .eq("organization_id", orgId)
    .order("numero", { ascending: false })
    .limit(PEDIDOS_POR_PAGINA);
  if (filtro.id) q = q.eq("id", filtro.id);
  const { data, error } = await q;
  if (error) return { ok: false, error };
  const pedidos = (data ?? []) as unknown as LinhaPedido[];
  if (pedidos.length === 0) return { ok: true, data: [] };

  const ids = pedidos.map((p) => p.id);
  const itens = await sb
    .from("estoque_pedido_itens_recebidos")
    .select("item_id, pedido_id, produto_id, quantidade, custo_unitario_cents, recebido, posicao")
    .eq("organization_id", orgId)
    .in("pedido_id", ids)
    .order("posicao");
  if (itens.error) return { ok: false, error: itens.error };
  const linhasItem = (itens.data ?? []) as LinhaItem[];

  const produtosIds = [...new Set(linhasItem.map((i) => i.produto_id))];
  const produtos = new Map<string, { nome: string; unidade: string; controla_lote: boolean }>();
  if (produtosIds.length > 0) {
    const pr = await sb.from("clinica_produtos").select("id, nome, unidade, controla_lote").eq("organization_id", orgId).in("id", produtosIds);
    if (pr.error) return { ok: false, error: pr.error };
    for (const p of (pr.data ?? []) as Array<{ id: string; nome: string; unidade: string; controla_lote: boolean }>) produtos.set(p.id, p);
  }

  const porPedido = new Map<string, ItemDoPedido[]>();
  for (const i of linhasItem) {
    const prod = produtos.get(i.produto_id);
    const lista = porPedido.get(i.pedido_id) ?? [];
    lista.push({
      item_id: i.item_id,
      produto_id: i.produto_id,
      nome: prod?.nome ?? "—",
      unidade: prod?.unidade ?? "un",
      controla_lote: prod?.controla_lote ?? false,
      quantidade: Number(i.quantidade),
      custo_unitario_cents: Number(i.custo_unitario_cents),
      recebido: Number(i.recebido),
    });
    porPedido.set(i.pedido_id, lista);
  }

  return {
    ok: true,
    data: pedidos.map((p) => {
      const { estoque_fornecedores, ...resto } = p;
      const lista = porPedido.get(p.id) ?? [];
      return {
        ...resto,
        status: resto.status as StatusPedidoCompra,
        fornecedor_nome: estoque_fornecedores?.nome ?? "—",
        total_cents: totalDoPedidoCents(lista),
        itens: lista,
      };
    }),
  };
}

export const salvarPedido = (sb: SupabaseClient, orgId: string, id: string | null, input: PedidoCompraInput) =>
  rpc<{ id: string; ja_existia: boolean }>(sb, "fn_estoque_pedido_salvar", { p_org: orgId, p_id: id, p_dados: input });

export const enviarPedido = (sb: SupabaseClient, orgId: string, id: string) =>
  rpc<{ id: string; status: string }>(sb, "fn_estoque_pedido_enviar", { p_org: orgId, p_pedido: id });

export const cancelarPedido = (sb: SupabaseClient, orgId: string, id: string, motivo: string) =>
  rpc<{ id: string; status: string }>(sb, "fn_estoque_pedido_cancelar", { p_org: orgId, p_pedido: id, p_motivo: motivo });

export const receberPedido = (sb: SupabaseClient, orgId: string, id: string, input: RecebimentoInput) =>
  rpc<{ id: string; ja_existia: boolean; status: string; movimentos?: number }>(sb, "fn_estoque_pedido_receber", {
    p_org: orgId,
    p_pedido: id,
    p_dados: input,
  });

export {
  ESTOQUE_SESSAO_INSUMOS_KEY,
  ESTOQUE_VENDA_BAIXA_KEY,
  estoqueSessaoInsumosHandler,
  estoqueVendaBaixaHandler,
} from "./baixas.handler";

export { passadaDeAlertas, type ResultadoDosAlertas } from "./alertas";
