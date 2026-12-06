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
