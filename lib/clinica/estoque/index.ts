/**
 * Estoque da clínica — vocabulário, validação e tipos. Puro (sem banco): tela e
 * servidor usam o mesmo código.
 *
 * Saldo = soma do livro-razão (`estoque_movimentos`); a posição por depósito e
 * produto (quantidade + custo médio ponderado) é projeção mantida pelo banco na
 * mesma transação do movimento (migration 0240). Correção é movimento novo com
 * motivo — nunca edição (R-EST-07).
 *
 * Fronteira (ADR-0005): este módulo NÃO importa vendas, contratos, assinatura
 * nem pacotes. Conversa com eles por evento no `event_log`.
 */
import { z } from "zod";

// ---------------------------------------------------------------------------
// Vocabulário (pareado com os CHECKs da 0240 — invariante vocabulario-banco-x-typescript)
// ---------------------------------------------------------------------------

export const TIPOS_DEPOSITO = ["unidade", "central"] as const;
export type TipoDeposito = (typeof TIPOS_DEPOSITO)[number];

export const TIPOS_MOVIMENTO_ESTOQUE = [
  "inicial",
  "entrada",
  "compra",
  "venda",
  "consumo",
  "transferencia_saida",
  "transferencia_entrada",
  "inventario",
  "perda",
  "ajuste",
  "estorno",
] as const;
export type TipoMovimentoEstoque = (typeof TIPOS_MOVIMENTO_ESTOQUE)[number];

export const ROTULO_MOVIMENTO_ESTOQUE: Record<TipoMovimentoEstoque, string> = {
  inicial: "Estoque inicial",
  entrada: "Entrada",
  compra: "Compra",
  venda: "Venda",
  consumo: "Consumo em sessão",
  transferencia_saida: "Transferência (saída)",
  transferencia_entrada: "Transferência (entrada)",
  inventario: "Inventário",
  perda: "Perda",
  ajuste: "Ajuste",
  estorno: "Estorno",
};

/** Tipos que o gerente pode estornar pela tela (venda/consumo voltam pelo próprio módulo). */
export const TIPOS_ESTORNAVEIS: ReadonlySet<TipoMovimentoEstoque> = new Set(["inicial", "entrada", "ajuste", "perda"]);

// ---------------------------------------------------------------------------
// Entrada (atendente+) e ajuste/perda (gerente+, com motivo). `idempotency_key`
// no corpo, conferido no BANCO (unique por org) — reenvio não grava duas vezes.
// ---------------------------------------------------------------------------

/** Quantidade com até 3 casas (ml, g). */
const quantidade = z
  .number()
  .finite()
  .refine((n) => Math.abs(n) <= 1_000_000, "Quantidade muito grande.")
  .refine((n) => Math.round(n * 1000) === n * 1000, "Use no máximo 3 casas decimais.");

const motivo = z.string().trim().min(5, "Escreva o motivo (mínimo 5 caracteres).").max(500);

export const entradaEstoqueSchema = z
  .object({
    idempotency_key: z.uuid(),
    produto_id: z.uuid(),
    quantidade: quantidade.refine((n) => n > 0, "Informe uma quantidade maior que zero."),
    custo_unitario_cents: z.number().int().min(0).max(100_000_000),
    lote_codigo: z.string().trim().min(1).max(60).optional(),
    validade: z.iso.date().optional(),
    observacao: z.string().trim().max(500).optional(),
  })
  .strict()
  .refine((d) => !d.validade || !!d.lote_codigo, { message: "Validade só com o código do lote.", path: ["validade"] });
export type EntradaEstoqueInput = z.infer<typeof entradaEstoqueSchema>;

export const ajusteEstoqueSchema = z
  .object({
    idempotency_key: z.uuid(),
    produto_id: z.uuid(),
    lote_id: z.uuid().optional(),
    tipo: z.enum(["ajuste", "perda"]),
    quantidade: quantidade.refine((n) => n !== 0, "Informe uma quantidade."),
    motivo,
  })
  .strict()
  .refine((d) => d.tipo !== "perda" || d.quantidade < 0, { message: "Perda é saída: use quantidade negativa.", path: ["quantidade"] });
export type AjusteEstoqueInput = z.infer<typeof ajusteEstoqueSchema>;

export const estornoEstoqueSchema = z.object({ motivo }).strict();

// ---------------------------------------------------------------------------
// Leitura
// ---------------------------------------------------------------------------

export interface LoteComSaldo {
  lote_id: string;
  codigo: string;
  validade: string | null;
  quantidade: number;
}

export interface PosicaoProduto {
  produto_id: string;
  nome: string;
  sku: string | null;
  unidade: string;
  controla_lote: boolean;
  revenda: boolean;
  insumo: boolean;
  /** Soma do livro-razão no depósito (pode ser negativa: venda sem saldo segue com alerta). */
  quantidade: number;
  custo_medio_cents: number;
  /** quantidade × custo médio (só a parte positiva conta como valor em estoque). */
  valor_cents: number;
  ultimo_movimento_em: string | null;
  lotes: LoteComSaldo[];
  /** Estoque mínimo no depósito (0 = sem alerta) e máximo opcional (Fase 4d). */
  minimo: number;
  maximo: number | null;
}

export interface MovimentoEstoque {
  id: string;
  produto_id: string;
  produto_nome: string;
  lote_codigo: string | null;
  tipo: TipoMovimentoEstoque;
  quantidade: number;
  custo_unitario_cents: number | null;
  referencia_tipo: string | null;
  referencia_id: string | null;
  motivo: string | null;
  estorna_movimento_id: string | null;
  estornado: boolean;
  criado_por: string | null;
  created_at: string;
}

export interface ResultadoMovimento {
  movimento_id: string;
  ja_existia: boolean;
  produto_id: string;
  quantidade: number;
  custo_medio_cents: number;
}

/** Valor do estoque de uma posição, em centavos inteiros. */
export function valorDaPosicaoCents(quantidadeAtual: number, custoMedioCents: number): number {
  return Math.round(Math.max(quantidadeAtual, 0) * custoMedioCents);
}

/** "12", "12,5", "0,125" — quantidade para a tela, sem zeros sobrando. */
export function formatarQuantidade(n: number): string {
  return n.toLocaleString("pt-BR", { maximumFractionDigits: 3 });
}

/** Lote vence em até `dias` (padrão 30, R-EST-05) ou já venceu. */
export function loteVencendo(validade: string | null, hoje: Date = new Date(), dias = 30): boolean {
  if (!validade) return false;
  const limite = new Date(hoje.getTime() + dias * 86_400_000);
  return new Date(`${validade}T00:00:00`) <= limite;
}

// ---------------------------------------------------------------------------
// Ficha técnica (Fase 4b): insumos consumidos por sessão de cada serviço
// ---------------------------------------------------------------------------

export const fichaTecnicaSchema = z
  .object({
    itens: z
      .array(
        z
          .object({
            produto_id: z.uuid(),
            quantidade: quantidade.refine((n) => n > 0 && n <= 100_000, "Informe uma quantidade maior que zero."),
          })
          .strict(),
      )
      .max(50)
      .refine((itens) => new Set(itens.map((i) => i.produto_id)).size === itens.length, "Cada insumo aparece uma vez só."),
  })
  .strict();
export type FichaTecnicaInput = z.infer<typeof fichaTecnicaSchema>;

export interface ItemDaFicha {
  produto_id: string;
  nome: string;
  unidade: string;
  quantidade: number;
}

export interface FichaDoServico {
  event_type_id: string;
  servico_nome: string;
  ativo: boolean;
  itens: ItemDaFicha[];
}

/** Documento de origem de uma saída automática, para a tela. */
export const ROTULO_REFERENCIA: Record<string, string> = {
  clinica_venda_item: "Venda",
  clinica_sessao: "Sessão",
  estoque_pedido_item: "Pedido de compra",
};

/**
 * Venda sem saldo segue com alerta (R-EST-02, decisão do dono do produto): o
 * alerta é dado ANTES de confirmar, na tela da venda. Devolve o texto do aviso
 * ou null quando há saldo suficiente.
 */
export function avisoDeSaldo(saldoAtual: number | undefined, quantidadeVendida: number): string | null {
  if (saldoAtual === undefined) return null;
  if (saldoAtual >= quantidadeVendida) return null;
  if (saldoAtual <= 0) return `Sem estoque (saldo ${formatarQuantidade(saldoAtual)}). A venda passa e o estoque fica negativo.`;
  return `Só ${formatarQuantidade(saldoAtual)} em estoque. A venda passa e o estoque fica negativo.`;
}

// ---------------------------------------------------------------------------
// Compras (Fase 4c): fornecedores e pedidos de compra
// ---------------------------------------------------------------------------

export const STATUS_PEDIDO_COMPRA = ["rascunho", "enviado", "recebido_parcial", "recebido", "cancelado"] as const;
export type StatusPedidoCompra = (typeof STATUS_PEDIDO_COMPRA)[number];

export const ROTULO_STATUS_PEDIDO: Record<StatusPedidoCompra, string> = {
  rascunho: "Rascunho",
  enviado: "Enviado",
  recebido_parcial: "Recebido em parte",
  recebido: "Recebido",
  cancelado: "Cancelado",
};

const textoOpcional = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .optional()
    .transform((v) => (v ? v : undefined));

export const fornecedorSchema = z
  .object({
    nome: z.string().trim().min(1, "Informe o nome.").max(120),
    cnpj: z
      .string()
      .optional()
      .transform((v) => (v ? v.replace(/\D/g, "") : undefined))
      .refine((v) => v === undefined || /^[0-9]{14}$/.test(v), "CNPJ deve ter 14 dígitos."),
    telefone: textoOpcional(30),
    email: z
      .string()
      .trim()
      .max(200)
      .optional()
      .transform((v) => (v ? v : undefined))
      .refine((v) => v === undefined || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v), "E-mail inválido."),
    observacao: textoOpcional(500),
    ativo: z.boolean().optional(),
  })
  .strict();
export type FornecedorInput = z.infer<typeof fornecedorSchema>;
/** O que a tela envia (antes das normalizações do schema). */
export type FornecedorPayload = z.input<typeof fornecedorSchema>;

export const pedidoCompraSchema = z
  .object({
    idempotency_key: z.uuid(),
    fornecedor_id: z.uuid(),
    previsto_para: z.iso.date().optional(),
    observacao: textoOpcional(1000),
    itens: z
      .array(
        z
          .object({
            produto_id: z.uuid(),
            quantidade: quantidade.refine((n) => n > 0, "Informe uma quantidade maior que zero."),
            custo_unitario_cents: z.number().int().min(0).max(100_000_000),
          })
          .strict(),
      )
      .min(1, "Adicione ao menos um produto.")
      .max(100)
      .refine((itens) => new Set(itens.map((i) => i.produto_id)).size === itens.length, "Cada produto aparece uma vez só."),
  })
  .strict();
export type PedidoCompraInput = z.infer<typeof pedidoCompraSchema>;
export type PedidoCompraPayload = z.input<typeof pedidoCompraSchema>;

export const recebimentoSchema = z
  .object({
    idempotency_key: z.uuid(),
    observacao: textoOpcional(500),
    itens: z
      .array(
        z
          .object({
            item_id: z.uuid(),
            quantidade: quantidade.refine((n) => n > 0, "Informe uma quantidade maior que zero."),
            custo_unitario_cents: z.number().int().min(0).max(100_000_000).optional(),
            lote_codigo: z.string().trim().min(1).max(60).optional(),
            validade: z.iso.date().optional(),
          })
          .strict(),
      )
      .min(1, "Informe ao menos um item recebido.")
      .max(100),
  })
  .strict();
export type RecebimentoInput = z.infer<typeof recebimentoSchema>;
export type RecebimentoPayload = z.input<typeof recebimentoSchema>;

export const cancelarPedidoSchema = z.object({ motivo }).strict();

export interface Fornecedor {
  id: string;
  nome: string;
  cnpj: string | null;
  telefone: string | null;
  email: string | null;
  observacao: string | null;
  ativo: boolean;
}

export interface ItemDoPedido {
  item_id: string;
  produto_id: string;
  nome: string;
  unidade: string;
  controla_lote: boolean;
  quantidade: number;
  custo_unitario_cents: number;
  recebido: number;
}

export interface PedidoCompra {
  id: string;
  numero: number;
  status: StatusPedidoCompra;
  fornecedor_id: string;
  fornecedor_nome: string;
  solicitado_em: string;
  enviado_em: string | null;
  previsto_para: string | null;
  recebido_em: string | null;
  cancelado_em: string | null;
  cancelado_motivo: string | null;
  observacao: string | null;
  total_cents: number;
  itens: ItemDoPedido[];
}

/** Total combinado do pedido (quantidade × custo), em centavos inteiros. */
export function totalDoPedidoCents(itens: ReadonlyArray<{ quantidade: number; custo_unitario_cents: number }>): number {
  return Math.round(itens.reduce((s, i) => s + i.quantidade * i.custo_unitario_cents, 0));
}

/** Quanto falta receber de um item (nunca negativo). */
export function faltaReceber(item: { quantidade: number; recebido: number }): number {
  return Math.max(Math.round((item.quantidade - item.recebido) * 1000) / 1000, 0);
}

export const STATUS_QUE_RECEBEM: ReadonlySet<StatusPedidoCompra> = new Set(["enviado", "recebido_parcial"]);
export const STATUS_QUE_CANCELAM: ReadonlySet<StatusPedidoCompra> = new Set(["rascunho", "enviado", "recebido_parcial"]);

// ---------------------------------------------------------------------------
// Alertas (Fase 4d, migration 0245): mínimo por produto e validade do lote
// ---------------------------------------------------------------------------

/** Pareado com o CHECK de `estoque_alertas.tipo`. */
export const TIPOS_ALERTA_ESTOQUE = ["abaixo_minimo", "lote_vencendo", "lote_vencido"] as const;
export type TipoAlertaEstoque = (typeof TIPOS_ALERTA_ESTOQUE)[number];

export const ROTULO_ALERTA_ESTOQUE: Record<TipoAlertaEstoque, string> = {
  abaixo_minimo: "Abaixo do mínimo",
  lote_vencendo: "Lote vencendo",
  lote_vencido: "Lote vencido",
};

const nivel = z
  .number()
  .finite()
  .min(0, "Não pode ser negativo.")
  .max(1_000_000, "Quantidade muito grande.")
  .refine((n) => Math.round(n * 1000) === n * 1000, "Use no máximo 3 casas decimais.");

/** Mínimo 0 desliga o alerta do produto. Máximo (opcional) é até quanto repor. */
export const nivelEstoqueSchema = z
  .object({
    minimo: nivel,
    maximo: nivel.refine((n) => n > 0, "O máximo precisa ser maior que zero.").nullable(),
  })
  .strict()
  .refine((d) => d.maximo === null || d.maximo > d.minimo, { message: "O máximo precisa ser maior que o mínimo.", path: ["maximo"] });
export type NivelEstoqueInput = z.infer<typeof nivelEstoqueSchema>;

/** Abaixo do mínimo = saldo MENOR que o mínimo configurado (mínimo 0 nunca alerta). Igual ao banco. */
export function abaixoDoMinimo(saldo: number, minimo: number): boolean {
  return minimo > 0 && saldo < minimo;
}

/**
 * Quanto comprar (§6.3): até o máximo; sem máximo, até 2× o mínimo; arredondado
 * para cima; nunca negativo. Espelho de `fn_estoque_sugestao_compra` (0245) — o
 * texto do aviso na Central e a aba Repor dizem o mesmo número.
 */
export function sugestaoDeCompra(saldo: number, minimo: number, maximo: number | null): number {
  const alvo = maximo ?? 2 * minimo;
  return Math.max(0, Math.ceil(alvo - saldo));
}

export interface ItemParaRepor {
  produto_id: string;
  nome: string;
  unidade: string;
  quantidade: number;
  minimo: number;
  maximo: number | null;
  sugestao: number;
  custo_medio_cents: number;
}

/** O que está abaixo do mínimo, com a sugestão de compra — o que acabou primeiro. */
export function itensParaRepor(posicao: ReadonlyArray<PosicaoProduto>): ItemParaRepor[] {
  return posicao
    .filter((p) => abaixoDoMinimo(p.quantidade, p.minimo))
    .map((p) => ({
      produto_id: p.produto_id,
      nome: p.nome,
      unidade: p.unidade,
      quantidade: p.quantidade,
      minimo: p.minimo,
      maximo: p.maximo,
      sugestao: sugestaoDeCompra(p.quantidade, p.minimo, p.maximo),
      custo_medio_cents: p.custo_medio_cents,
    }))
    .filter((i) => i.sugestao > 0)
    .sort((a, b) => a.quantidade / a.minimo - b.quantidade / b.minimo || a.nome.localeCompare(b.nome, "pt-BR"));
}

// ---------------------------------------------------------------------------
// Inventário (Fase 4e, migration 0249): contagem física → ajuste com motivo.
// Nunca sobrescreve saldo (R-EST-07): cada diferença vira um movimento
// `inventario` na conclusão.
// ---------------------------------------------------------------------------

/** Pareado com o CHECK de `estoque_inventarios.status`. */
export const STATUS_INVENTARIO = ["aberto", "concluido", "cancelado"] as const;
export type StatusInventario = (typeof STATUS_INVENTARIO)[number];

export const ROTULO_STATUS_INVENTARIO: Record<StatusInventario, string> = {
  aberto: "Em contagem",
  concluido: "Concluído",
  cancelado: "Cancelado",
};

export const abrirInventarioSchema = z
  .object({
    idempotency_key: z.uuid(),
    observacao: z.string().trim().max(500).optional(),
    /** Sem lista = todos os produtos ativos (inventário geral). */
    produto_ids: z.array(z.uuid()).min(1, "Escolha ao menos um produto.").max(2000).optional(),
  })
  .strict();
export type AbrirInventarioInput = z.infer<typeof abrirInventarioSchema>;

const contado = quantidade.refine((n) => n >= 0, "A contagem não pode ser negativa.");

export const contagemInventarioSchema = z
  .object({
    itens: z.array(z.object({ item_id: z.uuid(), contado }).strict()).max(2000).default([]),
    /** Lote achado na prateleira que o sistema não tinha. */
    novos_lotes: z
      .array(
        z
          .object({
            produto_id: z.uuid(),
            lote_codigo: z.string().trim().min(1).max(60),
            validade: z.iso.date().optional(),
            contado,
          })
          .strict(),
      )
      .max(200)
      .default([]),
  })
  .strict()
  .refine((d) => d.itens.length + d.novos_lotes.length > 0, { message: "Informe ao menos uma contagem.", path: ["itens"] });
export type ContagemInventarioInput = z.infer<typeof contagemInventarioSchema>;
export type ContagemInventarioPayload = z.input<typeof contagemInventarioSchema>;

export const cancelarInventarioSchema = z.object({ motivo }).strict();

export interface ItemDoInventario {
  item_id: string;
  produto_id: string;
  nome: string;
  unidade: string;
  controla_lote: boolean;
  lote_id: string | null;
  lote_codigo: string | null;
  validade: string | null;
  /** null = ainda não contado. */
  contado: number | null;
  /** Saldo do sistema no instante da contagem (null = não contado). */
  saldo_sistema: number | null;
  custo_medio_cents: number;
  contado_em: string | null;
  movimento_id: string | null;
}

export interface Inventario {
  id: string;
  numero: number;
  status: StatusInventario;
  observacao: string | null;
  aberto_em: string;
  concluido_em: string | null;
  cancelado_em: string | null;
  cancelado_motivo: string | null;
  total_itens: number;
  contados: number;
}

export interface InventarioDetalhado extends Inventario {
  itens: ItemDoInventario[];
}

/** Diferença da linha (contado − sistema na contagem); null se não contada. */
export function diferencaDaLinha(item: Pick<ItemDoInventario, "contado" | "saldo_sistema">): number | null {
  if (item.contado === null || item.saldo_sistema === null) return null;
  return Math.round((item.contado - item.saldo_sistema) * 1000) / 1000;
}

/** Linha "sem lote" de produto com lote: só aceita 0 (a parte sem lote não existe na prateleira). */
export function linhaSemLoteDeProdutoComLote(item: Pick<ItemDoInventario, "controla_lote" | "lote_id">): boolean {
  return item.controla_lote && item.lote_id === null;
}

export interface ResumoInventario {
  contados: number;
  faltam: number;
  comDiferenca: number;
  sobra: number;
  falta: number;
  /** Valor da diferença ao custo médio (positivo = sobrou, negativo = faltou). */
  diferencaCents: number;
}

export function resumoDoInventario(itens: ReadonlyArray<ItemDoInventario>): ResumoInventario {
  const r: ResumoInventario = { contados: 0, faltam: 0, comDiferenca: 0, sobra: 0, falta: 0, diferencaCents: 0 };
  for (const i of itens) {
    const d = diferencaDaLinha(i);
    if (d === null) {
      r.faltam += 1;
      continue;
    }
    r.contados += 1;
    if (d === 0) continue;
    r.comDiferenca += 1;
    if (d > 0) r.sobra += 1;
    else r.falta += 1;
    r.diferencaCents += d * i.custo_medio_cents;
  }
  r.diferencaCents = Math.round(r.diferencaCents);
  return r;
}

// ---------------------------------------------------------------------------
// Pedidos de transferência da rede (Fase 4f — migration 0253)
// ---------------------------------------------------------------------------
// A loja (franqueado) pede no catálogo da CENTRAL (franqueadora); a central aceita
// ("Receber pedido"), separa e despacha; a loja confere e dá o recebimento.

export const STATUS_TRANSFERENCIA = [
  "solicitado",
  "aceito",
  "em_separacao",
  "despachado",
  "recebido",
  "recusado",
  "cancelado",
] as const;
export type StatusTransferencia = (typeof STATUS_TRANSFERENCIA)[number];

export const ROTULO_STATUS_TRANSFERENCIA: Record<StatusTransferencia, string> = {
  solicitado: "Pedido enviado",
  aceito: "Recebido pela central",
  em_separacao: "Em separação",
  despachado: "A caminho",
  recebido: "Entregue",
  recusado: "Recusado",
  cancelado: "Cancelado",
};

/** A linha do tempo "feliz", na ordem — o que a tela desenha como etapas. */
export const ETAPAS_TRANSFERENCIA = ["solicitado", "aceito", "em_separacao", "despachado", "recebido"] as const satisfies ReadonlyArray<StatusTransferencia>;

export const STATUS_TRANSFERENCIA_ABERTOS: ReadonlyArray<StatusTransferencia> = ["solicitado", "aceito", "em_separacao", "despachado"];

export function transferenciaEmAndamento(status: StatusTransferencia): boolean {
  return STATUS_TRANSFERENCIA_ABERTOS.includes(status);
}

/** De que lado do pedido a org está. */
export type LadoTransferencia = "loja" | "central";

/** O que cada lado pode fazer em cada status (a tela mostra só o botão que vale; o banco confere de novo). */
export type AcaoTransferencia = "aceitar" | "separar" | "despachar" | "receber" | "cancelar" | "recusar";

export function acoesDaTransferencia(status: StatusTransferencia, lado: LadoTransferencia): AcaoTransferencia[] {
  if (lado === "loja") {
    if (status === "solicitado") return ["cancelar"];
    if (status === "despachado") return ["receber"];
    return [];
  }
  switch (status) {
    case "solicitado":
      return ["aceitar", "recusar"];
    case "aceito":
      return ["separar", "despachar", "recusar"];
    case "em_separacao":
      return ["despachar", "recusar"];
    default:
      return [];
  }
}

export const solicitarTransferenciaSchema = z
  .object({
    idempotency_key: z.uuid(),
    observacao: z.string().trim().max(500).optional(),
    itens: z
      .array(
        z
          .object({
            produto_id: z.uuid(),
            quantidade: quantidade.refine((n) => n > 0, "Informe uma quantidade maior que zero."),
          })
          .strict(),
      )
      .min(1, "Adicione ao menos um produto ao pedido.")
      .max(300)
      .refine((itens) => new Set(itens.map((i) => i.produto_id)).size === itens.length, "Produto repetido no pedido."),
  })
  .strict();
export type SolicitarTransferenciaInput = z.infer<typeof solicitarTransferenciaSchema>;

export const despacharTransferenciaSchema = z
  .object({
    /** Item ausente = manda o que foi pedido. 0 = não manda este item. */
    itens: z
      .array(z.object({ item_id: z.uuid(), quantidade: quantidade.refine((n) => n >= 0, "Quantidade inválida.") }).strict())
      .max(300)
      .default([]),
    frete_cents: z.number().int().min(0).max(100_000_000).default(0),
    previsao_entrega: z.iso.date().optional(),
    observacao: z.string().trim().max(500).optional(),
  })
  .strict();
export type DespacharTransferenciaInput = z.infer<typeof despacharTransferenciaSchema>;
export type DespacharTransferenciaPayload = z.input<typeof despacharTransferenciaSchema>;

export const receberTransferenciaSchema = z
  .object({
    /** Conferência de TODAS as linhas despachadas. */
    linhas: z
      .array(
        z
          .object({
            envio_id: z.uuid(),
            quantidade_recebida: quantidade.refine((n) => n >= 0, "A quantidade recebida não pode ser negativa."),
            observacao: z.string().trim().max(300).optional(),
          })
          .strict(),
      )
      .min(1)
      .max(1000),
    observacao: z.string().trim().max(500).optional(),
  })
  .strict();
export type ReceberTransferenciaInput = z.infer<typeof receberTransferenciaSchema>;

export const motivoTransferenciaSchema = z.object({ motivo }).strict();

export interface ProdutoDaCentral {
  id: string;
  nome: string;
  sku: string | null;
  unidade: string;
  controla_lote: boolean;
  /** Há saldo na central (a quantidade exata é dado da central). */
  disponivel: boolean;
}

export interface MinhaRede {
  rede: { id: string; nome: string } | null;
  papel?: "franchisor" | "franchisee";
  central?: { id: string; nome: string } | null;
  /** Só para a central: os franqueados ativos. */
  unidades?: Array<{ id: string; nome: string; desde: string }>;
}

export interface Transferencia {
  id: string;
  numero: number;
  status: StatusTransferencia;
  origem_org_id: string;
  destino_org_id: string;
  origem_nome: string;
  destino_nome: string;
  observacao: string | null;
  frete_cents: number;
  previsao_entrega: string | null;
  divergente: boolean;
  solicitado_por_nome: string | null;
  solicitado_em: string;
  aceito_em: string | null;
  separacao_em: string | null;
  despachado_em: string | null;
  recebido_em: string | null;
  encerrado_motivo: string | null;
  encerrado_em: string | null;
  atualizado_em: string;
  /** Calculado no servidor a partir da org ativa. */
  lado: LadoTransferencia;
  total_itens: number;
}

export interface EnvioDaTransferencia {
  id: string;
  item_id: string;
  lote_codigo: string | null;
  validade: string | null;
  quantidade_enviada: number;
  custo_unitario_cents: number;
  frete_unitario_cents: number;
  quantidade_recebida: number | null;
  observacao: string | null;
}

export interface ItemDaTransferencia {
  id: string;
  produto_central_id: string;
  nome: string;
  unidade: string;
  quantidade_solicitada: number;
  quantidade_enviada: number | null;
  envios: EnvioDaTransferencia[];
}

export interface EventoDaTransferencia {
  id: string;
  status: StatusTransferencia;
  /** Lado de quem agiu. */
  lado: LadoTransferencia;
  ator_nome: string | null;
  nota: string | null;
  em: string;
}

export interface TransferenciaDetalhada extends Transferencia {
  itens: ItemDaTransferencia[];
  eventos: EventoDaTransferencia[];
}

/** Total recebido x enviado de uma transferência — o que a central vê de divergência. */
export function divergenciaDaTransferencia(itens: ReadonlyArray<ItemDaTransferencia>): {
  enviado: number;
  recebido: number;
  faltou: number;
  linhasComDiferenca: number;
} {
  let enviado = 0;
  let recebido = 0;
  let linhasComDiferenca = 0;
  for (const i of itens) {
    for (const e of i.envios) {
      enviado += e.quantidade_enviada;
      if (e.quantidade_recebida !== null) {
        recebido += e.quantidade_recebida;
        if (e.quantidade_recebida !== e.quantidade_enviada) linhasComDiferenca += 1;
      }
    }
  }
  const arred = (n: number) => Math.round(n * 1000) / 1000;
  return { enviado: arred(enviado), recebido: arred(recebido), faltou: arred(enviado - recebido), linhasComDiferenca };
}

/**
 * Custo de entrada na loja por unidade de uma linha: custo da central + frete
 * rateado (a transferência não é cobrada; só o frete compõe o custo).
 */
export function custoDeEntradaCents(envio: Pick<EnvioDaTransferencia, "custo_unitario_cents" | "frete_unitario_cents">): number {
  return Math.round((envio.custo_unitario_cents + envio.frete_unitario_cents) * 10000) / 10000;
}

/** Valor da guia a custo (sem frete): soma de custo × quantidade enviada. */
export function valorDaGuiaCents(itens: ReadonlyArray<ItemDaTransferencia>): number {
  let total = 0;
  for (const i of itens) for (const e of i.envios) total += e.custo_unitario_cents * e.quantidade_enviada;
  return Math.round(total);
}

/** "Pedido nº 0042" — numeração única por rede. */
export function numeroDoPedido(numero: number): string {
  return `nº ${String(numero).padStart(4, "0")}`;
}
