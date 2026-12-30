/**
 * Venda da clínica — vocabulário, validação e contas que a TELA e o SERVIDOR
 * compartilham. Puro (sem banco): pode ir para o navegador.
 *
 * ⚠️ O BANCO É A FONTE DOS VALORES. Preço, desconto rateado e estado saem de
 * `fn_clinica_criar_venda` (migration 0229). As contas daqui só PREVEEM o total
 * para a tela montar o pagamento — com a MESMA regra de arredondamento (R-FIN-06),
 * em inteiros, para a prévia nunca divergir do banco por um centavo.
 */
import { z } from "zod";

import { isValidCpf } from "@/lib/schemas/contacts";

// ---------------------------------------------------------------------------
// Vocabulário (pareado com os CHECKs da 0229 — invariante de vocabulário)
// ---------------------------------------------------------------------------

export const STATUS_VENDA = ["aguardando_aprovacao", "aguardando_contrato", "confirmada", "cancelada"] as const;
export type StatusVenda = (typeof STATUS_VENDA)[number];

export const ROTULO_STATUS_VENDA: Record<StatusVenda, string> = {
  aguardando_aprovacao: "Aguardando aprovação",
  aguardando_contrato: "Aguardando contrato",
  confirmada: "Confirmada",
  cancelada: "Cancelada",
};

export const TIPOS_ITEM_VENDA = ["pacote", "produto"] as const;
export type TipoItemVenda = (typeof TIPOS_ITEM_VENDA)[number];

export const FORMAS_PAGAMENTO = [
  "pix",
  "cartao_credito",
  "cartao_debito",
  "dinheiro",
  "transferencia",
  "link_pagamento",
  "boleto",
  "outro",
] as const;
export type FormaPagamento = (typeof FORMAS_PAGAMENTO)[number];

export const ROTULO_FORMA_PAGAMENTO: Record<FormaPagamento, string> = {
  pix: "Pix",
  cartao_credito: "Cartão de crédito",
  cartao_debito: "Cartão de débito",
  dinheiro: "Dinheiro",
  transferencia: "Transferência",
  link_pagamento: "Link de pagamento",
  boleto: "Boleto",
  outro: "Outro",
};

/** Formas que aceitam mais de uma parcela (CHECK `clinica_venda_pagamentos_parcelado`). */
export const FORMAS_PARCELAVEIS: readonly FormaPagamento[] = ["cartao_credito", "link_pagamento", "boleto", "outro"];

export const MAX_PARCELAS = 24;

// ---------------------------------------------------------------------------
// Entrada da API
// ---------------------------------------------------------------------------

const dataIso = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Data no formato AAAA-MM-DD.");

export const documentoVendaSchema = z
  .object({
    cpf: z.string().refine(isValidCpf, "CPF inválido.").optional(),
    nascimento: dataIso.optional(),
  })
  .strict();

/** "Maria  da silva " → "Maria da silva"; completo = nome + sobrenome. */
export function nomeLimpo(nome: string): string {
  return nome.trim().replace(/\s+/g, " ");
}
export function nomeCompleto(nome: string): boolean {
  const n = nomeLimpo(nome);
  return n.length >= 5 && n.length <= 200 && /^\S+( \S+)+$/.test(n);
}

/** CEP só dígitos (8), não "00000000". */
export function cepLimpo(cep: string): string {
  return cep.replace(/\D/g, "");
}
export function cepValido(cep: string): boolean {
  const d = cepLimpo(cep);
  return /^\d{8}$/.test(d) && d !== "00000000";
}
export function formatarCep(cep: string): string {
  const d = cepLimpo(cep).slice(0, 8);
  return d.length > 5 ? `${d.slice(0, 5)}-${d.slice(5)}` : d;
}

/**
 * Cadastro do cliente exigido na venda — para o contrato sair completo (0255).
 * `telefone` só vai quando o contato ainda não tem (o banco ignora nos demais:
 * o telefone é a identidade do WhatsApp e se troca em Contatos).
 */
export const cadastroClienteSchema = z
  .object({
    nome: z
      .string()
      .transform(nomeLimpo)
      .refine(nomeCompleto, "Informe o nome completo (nome e sobrenome)."),
    cep: z.string().refine(cepValido, "CEP inválido.").transform(cepLimpo),
    telefone: z
      .string()
      .trim()
      .regex(/^\+\d{10,15}$/, "Telefone inválido.")
      .optional(),
  })
  .strict();
export type CadastroCliente = z.infer<typeof cadastroClienteSchema>;

export const itemVendaInputSchema = z
  .object({
    tipo: z.enum(TIPOS_ITEM_VENDA),
    ref_id: z.uuid(),
    quantidade: z.number().int().min(1).max(100),
  })
  .strict();

export const descontoVendaSchema = z.discriminatedUnion("tipo", [
  z.object({ tipo: z.literal("pct"), valor: z.number().min(0).max(100) }).strict(),
  z.object({ tipo: z.literal("valor"), valor: z.number().int().min(0) }).strict(),
]);
export type DescontoVenda = z.infer<typeof descontoVendaSchema>;

export const pagamentoVendaInputSchema = z
  .object({
    forma: z.enum(FORMAS_PAGAMENTO),
    valor_cents: z.number().int().positive(),
    parcelas: z.number().int().min(1).max(MAX_PARCELAS),
    primeiro_vencimento: dataIso.nullish(),
    observacao: z.string().trim().max(200).nullish(),
  })
  .strict()
  .refine((p) => p.parcelas === 1 || FORMAS_PARCELAVEIS.includes(p.forma), {
    message: "Esta forma de pagamento não aceita parcelas.",
    path: ["parcelas"],
  });
export type PagamentoVendaInput = z.infer<typeof pagamentoVendaInputSchema>;

export const vendaInputSchema = z
  .object({
    idempotency_key: z.uuid(),
    contact_id: z.uuid(),
    lead_id: z.uuid().nullish(),
    observacoes: z.string().trim().max(1000).nullish(),
    documento: documentoVendaSchema.optional(),
    cadastro: cadastroClienteSchema,
    itens: z.array(itemVendaInputSchema).min(1, "Adicione ao menos um item.").max(50),
    desconto: descontoVendaSchema.optional(),
    pagamentos: z.array(pagamentoVendaInputSchema).max(10),
  })
  .strict();
export type VendaInput = z.infer<typeof vendaInputSchema>;

export const motivoSchema = z
  .object({ motivo: z.string().trim().min(5, "Escreva o motivo (mínimo 5 caracteres).").max(500) })
  .strict();

// ---------------------------------------------------------------------------
// Contas (mesma regra do banco — ver cabeçalho da migration 0229)
// ---------------------------------------------------------------------------

/** round(a / b) com meio para cima, em inteiros (a ≥ 0, b > 0). */
function dividirArredondando(a: number, b: number): number {
  return Math.floor((2 * a + b) / (2 * b));
}

/**
 * Desconto em centavos. `pct` aceita até 2 casas: vira centésimos de ponto
 * percentual para a conta ficar inteira — `round(subtotal × pct / 100)` no banco.
 */
export function descontoEmCentavos(subtotalCents: number, desconto: DescontoVenda | undefined): number {
  if (!desconto || subtotalCents <= 0) return 0;
  if (desconto.tipo === "valor") return Math.min(desconto.valor, subtotalCents);
  const centesimos = Math.round(desconto.valor * 100);
  return Math.min(dividirArredondando(subtotalCents * centesimos, 10000), subtotalCents);
}

/** % efetivo do desconto (para mostrar e comparar com o limite). */
export function percentualDoDesconto(subtotalCents: number, descontoCents: number): number {
  if (subtotalCents <= 0) return 0;
  return (descontoCents * 100) / subtotalCents;
}

/** O desconto passa do limite? (mesma comparação do banco: em centavos.) */
export function excedeLimite(subtotalCents: number, descontoCents: number, limitePct: number | null): boolean {
  if (limitePct === null) return false;
  const centesimos = Math.round(limitePct * 100);
  return descontoCents > dividirArredondando(subtotalCents * centesimos, 10000);
}

export interface Parcela {
  numero: number;
  valor_cents: number;
  vencimento: string | null;
}

/**
 * Parcelas de um pagamento, calculadas (não há tabela de parcelas na 2b).
 * O resto da divisão vai na 1ª parcela; vencimentos mensais a partir do 1º.
 */
export function parcelasDoPagamento(
  valorCents: number,
  parcelas: number,
  primeiroVencimento: string | null | undefined,
): Parcela[] {
  const n = Math.max(1, Math.trunc(parcelas));
  const base = Math.floor(valorCents / n);
  const resto = valorCents - base * n;
  return Array.from({ length: n }, (_, i) => ({
    numero: i + 1,
    valor_cents: base + (i === 0 ? resto : 0),
    vencimento: primeiroVencimento ? somarMeses(primeiroVencimento, i) : null,
  }));
}

/** AAAA-MM-DD + n meses, prendendo no último dia do mês (31/01 + 1 → 28/02). */
export function somarMeses(dataIsoStr: string, meses: number): string {
  const [a, m, d] = dataIsoStr.split("-").map(Number) as [number, number, number];
  const alvo = new Date(Date.UTC(a, m - 1 + meses, 1));
  const ultimoDia = new Date(Date.UTC(alvo.getUTCFullYear(), alvo.getUTCMonth() + 1, 0)).getUTCDate();
  alvo.setUTCDate(Math.min(d, ultimoDia));
  return alvo.toISOString().slice(0, 10);
}

// ---------------------------------------------------------------------------
// Leitura
// ---------------------------------------------------------------------------

export interface VendaItem {
  id: string;
  tipo: TipoItemVenda;
  pacote_modelo_id: string | null;
  produto_id: string | null;
  descricao: string;
  quantidade: number;
  preco_unitario_cents: number;
  subtotal_cents: number;
  desconto_cents: number;
  total_cents: number;
  snapshot: Record<string, unknown>;
  posicao: number;
}

export interface VendaPagamento {
  id: string;
  forma: FormaPagamento;
  valor_cents: number;
  parcelas: number;
  primeiro_vencimento: string | null;
  observacao: string | null;
  posicao: number;
}

export interface VendaResumo {
  id: string;
  contact_id: string;
  /** Rótulo pronto (rotuloDoContato): nome, telefone ou "Sem nome". */
  contato_nome: string;
  lead_id: string | null;
  vendedor_user_id: string | null;
  status: StatusVenda;
  subtotal_cents: number;
  desconto_cents: number;
  total_cents: number;
  currency: string;
  created_at: string;
  confirmada_em: string | null;
  cancelada_em: string | null;
}

export interface Venda extends VendaResumo {
  origem: Record<string, unknown>;
  observacoes: string | null;
  desconto_aprovado_por: string | null;
  desconto_aprovado_em: string | null;
  desconto_motivo: string | null;
  cancelada_por: string | null;
  cancelamento_motivo: string | null;
  itens: VendaItem[];
  pagamentos: VendaPagamento[];
}

export interface VendaCriada {
  id: string;
  status: StatusVenda;
  ja_existia: boolean;
}

// Painel de vendas + meta do mês (migration 0259).
export {
  derivarPainel,
  metaInputSchema,
  normalizarPainel,
  type MetaInput,
  type PainelVendas,
  type PainelVendasBruto,
} from "./painel";
