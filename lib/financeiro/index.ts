/**
 * Módulo Financeiro — tipos e constantes compartilhadas (cliente + servidor).
 *
 * Espelha as tabelas fin_* (migrations 0267-0273). O gate de servidor mora em
 * `@/lib/financeiro/server`. Permissões seguem fn_fin_exigir_acesso:
 *   agent (2+)  → ver, criar lançamento, pagar
 *   manager (3+)→ estornar, transferir, recorrência
 *   admin (4)   → importação CSV, configurações
 */
import { z } from "zod";

export const TIPOS_LANCAMENTO = ["receita", "despesa", "estorno", "transferencia"] as const;
export type TipoLancamento = (typeof TIPOS_LANCAMENTO)[number];

export const STATUS_LANCAMENTO = ["pendente", "pago", "cancelado"] as const;
export type StatusLancamento = (typeof STATUS_LANCAMENTO)[number];

export const FORMAS_PAGAMENTO = [
  "dinheiro", "pix", "cartao_credito", "cartao_debito",
  "boleto", "transferencia", "link", "outro",
] as const;
export type FormaPagamento = (typeof FORMAS_PAGAMENTO)[number];

export const ROTULO_TIPO: Record<TipoLancamento, string> = {
  receita: "Receita",
  despesa: "Despesa",
  estorno: "Estorno",
  transferencia: "Transferência",
};

export const ROTULO_STATUS: Record<StatusLancamento, string> = {
  pendente: "Pendente",
  pago: "Pago",
  cancelado: "Cancelado",
};

export const ROTULO_FORMA: Record<FormaPagamento, string> = {
  dinheiro: "Dinheiro",
  pix: "Pix",
  cartao_credito: "Cartão Crédito",
  cartao_debito: "Cartão Débito",
  boleto: "Boleto",
  transferencia: "Transferência",
  link: "Link de pagamento",
  outro: "Outro",
};

export interface Lancamento {
  id: string;
  organization_id: string;
  conta_id: string | null;
  categoria_id: string | null;
  tipo: TipoLancamento;
  descricao: string;
  valor_cents: number;
  currency: string;
  data_competencia: string;
  data_vencimento: string | null;
  data_pagamento: string | null;
  status: StatusLancamento;
  forma_pagamento: string | null;
  beneficiario: string | null;
  origem_tipo: string | null;
  origem_id: string | null;
  recorrencia_id: string | null;
  /** Outra empresa da rede (intercompany) — eliminado no consolidado. */
  contraparte_org_id?: string | null;
  /** Item de fatura de cartão (0283): paga-se pela fatura, não sozinho. */
  fatura_id?: string | null;
  idempotency_key: string;
  created_by: string | null;
  created_at: string;
  updated_at: string;
  categoria_nome?: string;
  categoria_codigo?: string;
  conta_nome?: string;
}

export interface Categoria {
  id: string;
  organization_id: string;
  parent_id: string | null;
  codigo: string;
  nome: string;
  tipo: "receita" | "despesa";
  natureza: string | null;
  posicao: number;
  ativa: boolean;
}

export const TIPOS_CONTA = ["caixa", "corrente", "poupanca", "carteira_digital", "cartao_credito"] as const;
export type TipoConta = (typeof TIPOS_CONTA)[number];

/**
 * Tipos oferecidos ao criar conta. Cartão de crédito tem tela própria (0283):
 * não é conta, a compra fica a pagar na conta que paga a fatura.
 */
export const TIPOS_CONTA_NOVA = TIPOS_CONTA.filter((t) => t !== "cartao_credito");

export const ROTULO_TIPO_CONTA: Record<TipoConta, string> = {
  caixa: "Caixa",
  corrente: "Conta corrente",
  poupanca: "Poupança",
  carteira_digital: "Carteira digital",
  cartao_credito: "Cartão de crédito",
};

export interface ContaBancaria {
  id: string;
  organization_id: string;
  nome: string;
  tipo: TipoConta;
  banco: string | null;
  agencia: string | null;
  numero_conta: string | null;
  saldo_inicial_cents: number;
  ativa: boolean;
  created_at: string;
  /** Só na listagem da tela de cadastros (fn_fin_saldos_contas). */
  saldo_cents?: number;
}

export interface Recorrencia {
  id: string;
  conta_id: string;
  categoria_id: string | null;
  tipo: "receita" | "despesa";
  descricao: string;
  valor_cents: number;
  dia_vencimento: number;
  inicio: string;
  fim: string | null;
  ativa: boolean;
  beneficiario: string | null;
}

export interface ResumoAnual {
  ano: number;
  regime: Regime;
  categorias: Array<Pick<Categoria, "id" | "parent_id" | "codigo" | "nome" | "tipo" | "natureza" | "ativa">>;
  realizado: Array<{ categoria_id: string | null; tipo: "receita" | "despesa"; mes: number; valor_cents: number }>;
  previsto: Array<{ categoria_id: string; mes: number; valor_cents: number }>;
}

export interface FluxoCaixa {
  inicio: string;
  fim: string;
  hoje: string;
  saldo_inicial_cents: number;
  vencidos: { receber_cents: number; pagar_cents: number; quantidade: number };
  dias: Array<{
    dia: string;
    entradas_cents: number;
    saidas_cents: number;
    entradas_previstas_cents: number;
    saidas_previstas_cents: number;
  }>;
}

export const REGIMES = ["caixa", "competencia"] as const;
export type Regime = (typeof REGIMES)[number];

const dataIso = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const textoOpcional = (max: number) => z.string().trim().max(max).optional().nullable();

export const salvarContaSchema = z.object({
  id: z.string().uuid().optional(),
  nome: z.string().trim().min(2).max(120),
  tipo: z.enum(TIPOS_CONTA),
  banco: textoOpcional(80),
  agencia: textoOpcional(20),
  numero_conta: textoOpcional(30),
  saldo_inicial_cents: z.number().int().optional(),
  ativa: z.boolean().optional(),
});
export type SalvarContaInput = z.infer<typeof salvarContaSchema>;

export const salvarCategoriaSchema = z.union([
  z.object({
    id: z.string().uuid(),
    nome: z.string().trim().min(2).max(120).optional(),
    natureza: z.enum(["fixa", "variavel"]).optional(),
    ativa: z.boolean().optional(),
  }),
  z.object({
    parent_id: z.string().uuid(),
    nome: z.string().trim().min(2).max(120),
    natureza: z.enum(["fixa", "variavel"]).optional(),
  }),
  z.object({
    nome: z.string().trim().min(2).max(120),
    tipo: z.enum(["receita", "despesa"]),
    natureza: z.enum(["fixa", "variavel"]),
  }),
]);
export type SalvarCategoriaInput = z.infer<typeof salvarCategoriaSchema>;

export const criarRecorrenciaSchema = z
  .object({
    tipo: z.enum(["receita", "despesa"]),
    descricao: z.string().trim().min(3).max(200),
    valor_cents: z.number().int().positive(),
    dia_vencimento: z.number().int().min(1).max(31),
    conta_id: z.string().uuid(),
    categoria_id: z.string().uuid().nullable().optional(),
    inicio: dataIso.optional(),
    fim: dataIso.nullable().optional(),
    beneficiario: textoOpcional(200),
  })
  .refine((r) => !r.fim || !r.inicio || r.fim >= r.inicio, { message: "Fim antes do início." });
export type CriarRecorrenciaInput = z.infer<typeof criarRecorrenciaSchema>;

export const salvarOrcamentoSchema = z.object({
  categoria_id: z.string().uuid(),
  ano: z.number().int().min(2020).max(2099),
  mes: z.number().int().min(1).max(12),
  previsto_cents: z.number().int().min(0),
});
export type SalvarOrcamentoInput = z.infer<typeof salvarOrcamentoSchema>;

/** Uma linha da planilha, já convertida no navegador. A chave de idempotência é do servidor. */
export const linhaImportacaoSchema = z.object({
  data_competencia: dataIso,
  tipo: z.enum(["receita", "despesa"]),
  descricao: z.string().trim().min(3).max(500),
  valor_cents: z.number().int().positive(),
  categoria_codigo: textoOpcional(20),
  conta_nome: textoOpcional(120),
  forma_pagamento: z.enum(FORMAS_PAGAMENTO).nullable().optional(),
  beneficiario: textoOpcional(200),
  status: z.enum(["pendente", "pago"]).optional(),
  data_vencimento: dataIso.nullable().optional(),
  data_pagamento: dataIso.nullable().optional(),
});
export type LinhaImportacao = z.infer<typeof linhaImportacaoSchema>;

/** O arquivo inteiro numa chamada: a contagem de linhas repetidas vale para ele todo. */
export const importarSchema = z.object({
  linhas: z.array(linhaImportacaoSchema).min(1).max(3000),
});

export const criarLancamentoSchema = z.object({
  idempotency_key: z.string().uuid(),
  tipo: z.enum(["receita", "despesa"]),
  descricao: z.string().trim().min(3).max(500),
  valor_cents: z.number().int().positive(),
  data_competencia: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  data_vencimento: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().nullable(),
  categoria_id: z.string().uuid(),
  conta_id: z.string().uuid(),
  forma_pagamento: z.enum(FORMAS_PAGAMENTO).optional().nullable(),
  beneficiario: z.string().max(200).optional().nullable(),
  status: z.enum(["pendente", "pago"]).optional(),
  data_pagamento: dataIso.optional().nullable(),
  contraparte_org_id: z.string().uuid().optional().nullable(),
});

export type CriarLancamentoInput = z.infer<typeof criarLancamentoSchema>;

export const marcarIntercompanySchema = z.object({
  contraparte_org_id: z.string().uuid().nullable(),
});

/** Outra empresa da rede da org ativa (contraparte possível). */
export interface UnidadeDaRede {
  organization_id: string;
  nome: string;
  papel: "franchisor" | "franchisee";
  rede_nome: string;
}

export interface RedeVisivel {
  id: string;
  nome: string;
}

/** Saída crua de fn_fin_consolidado_rede (migration 0281). */
export interface ConsolidadoRedeBruto {
  rede: { id: string; nome: string };
  ano: number;
  regime: Regime;
  lojas: Array<{ organization_id: string; nome: string; papel: "franchisor" | "franchisee"; saiu_em: string | null }>;
  categorias: Array<{
    codigo: string;
    parent_codigo: string | null;
    nome: string;
    tipo: "receita" | "despesa";
    natureza: string | null;
  }>;
  realizado: Array<{
    organization_id: string;
    codigo: string | null;
    tipo: "receita" | "despesa";
    mes: number;
    valor_cents: number;
    intercompany_cents: number;
  }>;
  previsto: Array<{ organization_id: string; codigo: string; mes: number; valor_cents: number }>;
  intercompany: Array<{
    organization_id: string;
    contraparte_org_id: string;
    tipo: "receita" | "despesa";
    valor_cents: number;
  }>;
}

export const transferirSchema = z
  .object({
    idempotency_key: z.string().uuid(),
    conta_origem: z.string().uuid(),
    conta_destino: z.string().uuid(),
    valor_cents: z.number().int().positive(),
    data_competencia: dataIso,
    descricao: textoOpcional(200),
    observacoes: textoOpcional(500),
  })
  .refine((t) => t.conta_origem !== t.conta_destino, {
    message: "Escolha contas diferentes.",
    path: ["conta_destino"],
  });
export type TransferirInput = z.infer<typeof transferirSchema>;

/** Só a transferência feita pela tela pode ser desfeita aqui; a de sangria volta pelo caixa. */
export function transferenciaDesfazivel(l: Pick<Lancamento, "tipo" | "status" | "origem_tipo" | "origem_id">) {
  return l.tipo === "transferencia" && l.status === "pago" && l.origem_tipo === "manual" && Boolean(l.origem_id);
}

/** Sentido da perna, gravado pelo banco no fim da descrição. */
export function pernaDaTransferencia(descricao: string): "entrada" | "saida" | null {
  if (descricao.endsWith("(entrada)")) return "entrada";
  if (descricao.endsWith("(saída)")) return "saida";
  return null;
}
