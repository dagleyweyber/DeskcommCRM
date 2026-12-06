/**
 * Catálogo da clínica — interface pública (pura: cliente e servidor).
 *
 * Migration 0228. Serviço = `calendar_event_types` da Agenda (ADR-0002 A11):
 * aqui só há produtos, modelos de pacote e as regras da clínica.
 * Acesso ao banco: `@/lib/clinica/catalogo/server`.
 */
import { z } from "zod";

// ---------------------------------------------------------------------------
// Regras da clínica (clinica_configuracoes)
// ---------------------------------------------------------------------------

/**
 * Valores padrão — os MESMOS `default` das colunas de `clinica_configuracoes`.
 * Org sem linha na tabela usa estes. O invariante `clinica-catalogo` compara os
 * dois lados: mudar um sem o outro reprova o CI.
 *
 * Decisões do dono do produto (2026-12-02): atendente até 10%, gerente até 20%,
 * dono sem limite; pacote só ativa com contrato assinado; CPF e nascimento
 * obrigatórios na venda. Premissas P2–P4 da spec.
 */
export const CONFIG_PADRAO = {
  desconto_max_pct_atendente: 10,
  desconto_max_pct_gerente: 20,
  validade_pacote_dias_padrao: 365,
  inativo_apos_dias: 90,
  noshow_consome_sessao: false,
  contrato_link_validade_horas: 72,
  // Fase 3c (0239): avisos automáticos ao cliente DESLIGADOS até alguém ligar.
  avisos_cliente_ativos: false,
  saldo_parado_dias: 30,
} as const;

/** Padrão de `aviso_vencimento_dias` (coluna `integer[]`, fora de CONFIG_PADRAO por ser lista). */
export const AVISO_VENCIMENTO_DIAS_PADRAO: readonly number[] = [30, 7];

export type ConfigClinica = {
  desconto_max_pct_atendente: number;
  desconto_max_pct_gerente: number;
  validade_pacote_dias_padrao: number;
  inativo_apos_dias: number;
  noshow_consome_sessao: boolean;
  contrato_link_validade_horas: number;
  avisos_cliente_ativos: boolean;
  saldo_parado_dias: number;
  /** Número da clínica por onde os avisos saem (null = nenhum aviso sai). */
  avisos_canal_id: string | null;
  /** Dias antes do vencimento em que o cliente é avisado (até 3, ex.: [30, 7]). */
  aviso_vencimento_dias: number[];
};

// Duas casas, como a coluna numeric(5,2). Sem multipleOf: 10.1 % 0.01 falha em ponto flutuante.
const pct = z
  .number()
  .min(0)
  .max(100)
  .transform((v) => Math.round(v * 100) / 100);

export const configClinicaSchema = z
  .object({
    desconto_max_pct_atendente: pct,
    desconto_max_pct_gerente: pct,
    validade_pacote_dias_padrao: z.number().int().min(1).max(3650),
    inativo_apos_dias: z.number().int().min(1).max(3650),
    noshow_consome_sessao: z.boolean(),
    contrato_link_validade_horas: z.number().int().min(1).max(720),
    avisos_cliente_ativos: z.boolean(),
    saldo_parado_dias: z.number().int().min(7).max(365),
    avisos_canal_id: z.uuid().nullable(),
    // Sem repetição e do maior para o menor (a ordem é só de exibição).
    aviso_vencimento_dias: z
      .array(z.number().int().min(1).max(180))
      .max(3)
      .transform((d) => [...new Set(d)].sort((a, b) => b - a)),
  })
  .strict()
  .refine((c) => !c.avisos_cliente_ativos || c.avisos_canal_id !== null, {
    message: "Escolha o número da clínica por onde os avisos saem.",
    path: ["avisos_canal_id"],
  })
  .refine((c) => c.desconto_max_pct_gerente >= c.desconto_max_pct_atendente, {
    message: "O limite do gerente não pode ser menor que o do atendente.",
    path: ["desconto_max_pct_gerente"],
  });

/** Linha do banco (numeric chega como string pelo PostgREST) → config normalizada. */
export function normalizarConfig(row: Partial<Record<keyof ConfigClinica, unknown>> | null): ConfigClinica {
  if (!row) return { ...CONFIG_PADRAO, avisos_canal_id: null, aviso_vencimento_dias: [...AVISO_VENCIMENTO_DIAS_PADRAO] };
  const num = (v: unknown, padrao: number) => {
    const n = typeof v === "string" ? Number(v) : typeof v === "number" ? v : NaN;
    return Number.isFinite(n) ? n : padrao;
  };
  return {
    desconto_max_pct_atendente: num(row.desconto_max_pct_atendente, CONFIG_PADRAO.desconto_max_pct_atendente),
    desconto_max_pct_gerente: num(row.desconto_max_pct_gerente, CONFIG_PADRAO.desconto_max_pct_gerente),
    validade_pacote_dias_padrao: num(row.validade_pacote_dias_padrao, CONFIG_PADRAO.validade_pacote_dias_padrao),
    inativo_apos_dias: num(row.inativo_apos_dias, CONFIG_PADRAO.inativo_apos_dias),
    noshow_consome_sessao:
      typeof row.noshow_consome_sessao === "boolean" ? row.noshow_consome_sessao : CONFIG_PADRAO.noshow_consome_sessao,
    contrato_link_validade_horas: num(row.contrato_link_validade_horas, CONFIG_PADRAO.contrato_link_validade_horas),
    avisos_cliente_ativos:
      typeof row.avisos_cliente_ativos === "boolean" ? row.avisos_cliente_ativos : CONFIG_PADRAO.avisos_cliente_ativos,
    saldo_parado_dias: num(row.saldo_parado_dias, CONFIG_PADRAO.saldo_parado_dias),
    avisos_canal_id: typeof row.avisos_canal_id === "string" ? row.avisos_canal_id : null,
    aviso_vencimento_dias: Array.isArray(row.aviso_vencimento_dias)
      ? (row.aviso_vencimento_dias as unknown[]).map(Number).filter(Number.isFinite)
      : [...AVISO_VENCIMENTO_DIAS_PADRAO],
  };
}

// ---------------------------------------------------------------------------
// Produtos
// ---------------------------------------------------------------------------

/** Espelha o CHECK de `clinica_produtos.unidade`. */
export const UNIDADES = ["un", "ml", "l", "g", "kg", "cx", "fr", "amp", "par", "kit"] as const;
export type Unidade = (typeof UNIDADES)[number];

export const ROTULO_UNIDADE: Record<Unidade, string> = {
  un: "Unidade",
  ml: "Mililitro",
  l: "Litro",
  g: "Grama",
  kg: "Quilo",
  cx: "Caixa",
  fr: "Frasco",
  amp: "Ampola",
  par: "Par",
  kit: "Kit",
};

const centavos = z.number().int().min(0).max(100_000_000_00);

const textoOpcional = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .transform((s) => (s.length === 0 ? null : s))
    .nullable()
    .optional();

export const produtoInputSchema = z
  .object({
    nome: z.string().trim().min(1).max(120),
    sku: textoOpcional(60),
    ean: z
      .string()
      .trim()
      .regex(/^[0-9]{8,14}$/, "EAN deve ter de 8 a 14 dígitos.")
      .nullable()
      .optional()
      .or(z.literal("").transform(() => null)),
    unidade: z.enum(UNIDADES),
    revenda: z.boolean(),
    insumo: z.boolean(),
    controla_lote: z.boolean(),
    preco_venda_cents: centavos.nullable(),
  })
  .strict()
  .refine((p) => p.revenda || p.insumo, {
    message: "Marque se o produto é de revenda, insumo ou os dois.",
    path: ["revenda"],
  })
  .refine((p) => !p.revenda || p.preco_venda_cents !== null, {
    message: "Produto de revenda precisa de preço de venda.",
    path: ["preco_venda_cents"],
  });

export type ProdutoInput = z.infer<typeof produtoInputSchema>;

export const produtoPatchSchema = z
  .object({
    dados: produtoInputSchema.optional(),
    arquivado: z.boolean().optional(),
  })
  .strict()
  .refine((p) => p.dados !== undefined || p.arquivado !== undefined, {
    message: "Nada para alterar.",
  });

export interface Produto {
  id: string;
  nome: string;
  sku: string | null;
  ean: string | null;
  unidade: Unidade;
  revenda: boolean;
  insumo: boolean;
  controla_lote: boolean;
  preco_venda_cents: number | null;
  arquivado_em: string | null;
  created_at: string;
  updated_at: string;
}

// ---------------------------------------------------------------------------
// Modelos de pacote
// ---------------------------------------------------------------------------

export const pacoteItemInputSchema = z
  .object({
    event_type_id: z.string().uuid(),
    quantidade: z.number().int().min(1).max(1000),
    preco_unitario_cents: centavos,
  })
  .strict();

export const pacoteModeloInputSchema = z
  .object({
    nome: z.string().trim().min(1).max(120),
    descricao: textoOpcional(1000),
    validade_dias: z.number().int().min(1).max(3650),
    congelavel: z.boolean(),
    max_congelamento_dias: z.number().int().min(1).max(365).nullable(),
    itens: z.array(pacoteItemInputSchema).min(1, "O pacote precisa de pelo menos um serviço.").max(30),
  })
  .strict()
  .refine((p) => p.congelavel || p.max_congelamento_dias === null, {
    message: "Só pacote congelável tem limite de dias congelado.",
    path: ["max_congelamento_dias"],
  })
  .refine((p) => new Set(p.itens.map((i) => i.event_type_id)).size === p.itens.length, {
    message: "Cada serviço aparece uma vez no pacote — ajuste a quantidade.",
    path: ["itens"],
  });

export type PacoteModeloInput = z.infer<typeof pacoteModeloInputSchema>;

export const pacoteModeloPatchSchema = z
  .object({
    dados: pacoteModeloInputSchema.optional(),
    arquivado: z.boolean().optional(),
  })
  .strict()
  .refine((p) => p.dados !== undefined || p.arquivado !== undefined, {
    message: "Nada para alterar.",
  });

export interface PacoteModeloItem {
  id: string;
  event_type_id: string;
  servico_nome: string;
  quantidade: number;
  preco_unitario_cents: number;
  posicao: number;
}

export interface PacoteModelo {
  id: string;
  nome: string;
  descricao: string | null;
  validade_dias: number;
  congelavel: boolean;
  max_congelamento_dias: number | null;
  arquivado_em: string | null;
  created_at: string;
  updated_at: string;
  itens: PacoteModeloItem[];
  total_cents: number;
  total_sessoes: number;
}

/**
 * Total do pacote = Σ quantidade × preço unitário. Calculado, nunca guardado
 * (doutrina DIRC: "Calcular") — não há como o total e os itens divergirem.
 */
export function totalDoPacoteCents(
  itens: ReadonlyArray<{ quantidade: number; preco_unitario_cents: number }>,
): number {
  return itens.reduce((soma, i) => soma + i.quantidade * i.preco_unitario_cents, 0);
}

export function totalDeSessoes(itens: ReadonlyArray<{ quantidade: number }>): number {
  return itens.reduce((soma, i) => soma + i.quantidade, 0);
}
