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

export interface ContaBancaria {
  id: string;
  organization_id: string;
  nome: string;
  tipo: string;
  banco: string | null;
  agencia: string | null;
  conta: string | null;
  saldo_inicial_cents: number;
  ativa: boolean;
  created_at: string;
}

export const criarLancamentoSchema = z.object({
  idempotency_key: z.string().uuid(),
  tipo: z.enum(TIPOS_LANCAMENTO),
  descricao: z.string().trim().min(2).max(200),
  valor_cents: z.number().int().positive(),
  data_competencia: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  data_vencimento: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().nullable(),
  categoria_id: z.string().uuid().optional().nullable(),
  conta_id: z.string().uuid().optional().nullable(),
  forma_pagamento: z.string().optional().nullable(),
  beneficiario: z.string().max(200).optional().nullable(),
  status: z.enum(["pendente", "pago"]).optional(),
});

export type CriarLancamentoInput = z.infer<typeof criarLancamentoSchema>;
