/**
 * Cartões de crédito (F2b, migration 0283) — tipos, validação e as contas de
 * data da fatura.
 *
 * Quem decide em qual fatura a compra cai é o banco (fn_fin_fatura_da_compra);
 * as funções daqui são o ESPELHO para a tela mostrar antes de salvar. Mudou uma,
 * muda a outra (o teste tests/unit/financeiro-cartoes.test.ts fixa os casos).
 */
import { z } from "zod";

export const BANDEIRAS = ["visa", "mastercard", "elo", "amex", "hipercard", "outra"] as const;
export type Bandeira = (typeof BANDEIRAS)[number];

export const ROTULO_BANDEIRA: Record<Bandeira, string> = {
  visa: "Visa",
  mastercard: "Mastercard",
  elo: "Elo",
  amex: "Amex",
  hipercard: "Hipercard",
  outra: "Outra",
};

export interface FaturaResumo {
  id: string;
  competencia: string;
  fechamento: string;
  vencimento: string;
  status: "aberta" | "paga";
  paga_em: string | null;
  valor_informado_cents: number | null;
  valor_pago_cents: number | null;
  itens_cents: number;
  qtd_itens: number;
}

export interface Cartao {
  id: string;
  nome: string;
  bandeira: Bandeira | null;
  final: string | null;
  titular: "empresa" | "terceiro";
  titular_nome: string | null;
  conta_pagamento_id: string;
  categoria_padrao_id: string | null;
  dia_fechamento: number;
  dia_vencimento: number;
  limite_cents: number | null;
  ativo: boolean;
  /** Soma das compras ainda não pagas (todas as faturas abertas). */
  em_aberto_cents: number;
  faturas: FaturaResumo[];
}

const uuid = z.string().uuid();
const dataIso = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const dia = z.number().int().min(1).max(31);

export const salvarCartaoSchema = z
  .object({
    id: uuid.optional(),
    nome: z.string().trim().min(2).max(80),
    bandeira: z.enum(BANDEIRAS).nullable().optional(),
    final: z.string().regex(/^\d{4}$/, "Os 4 últimos números").nullable().optional(),
    titular: z.enum(["empresa", "terceiro"]),
    titular_nome: z.string().trim().min(2).max(120).nullable().optional(),
    conta_pagamento_id: uuid,
    categoria_padrao_id: uuid.nullable().optional(),
    dia_fechamento: dia,
    dia_vencimento: dia,
    limite_cents: z.number().int().positive().nullable().optional(),
    ativo: z.boolean().optional(),
  })
  .refine((c) => c.titular === "empresa" || Boolean(c.titular_nome), {
    message: "Informe de quem é o cartão.",
    path: ["titular_nome"],
  });
export type SalvarCartaoInput = z.infer<typeof salvarCartaoSchema>;

export const lancarCompraSchema = z.object({
  idempotency_key: uuid,
  cartao_id: uuid,
  descricao: z.string().trim().min(3).max(480),
  valor_cents: z.number().int().positive(),
  parcelas: z.number().int().min(1).max(24),
  data_compra: dataIso,
  categoria_id: uuid,
  beneficiario: z.string().trim().max(200).nullable().optional(),
  /** Força a 1ª parcela numa fatura (AAAA-MM-01) — compra lançada atrasada. */
  fatura_competencia: dataIso.nullable().optional(),
}).refine((c) => c.valor_cents >= c.parcelas, { message: "Valor menor que o número de parcelas.", path: ["parcelas"] });
export type LancarCompraInput = z.infer<typeof lancarCompraSchema>;

export const pagarFaturaSchema = z.object({
  data_pagamento: dataIso,
  conta_id: uuid.optional(),
  valor_pago_cents: z.number().int().positive().optional(),
});
export type PagarFaturaInput = z.infer<typeof pagarFaturaSchema>;

export const informarTotalSchema = z.object({
  valor_informado_cents: z.number().int().min(0).nullable(),
});

export const motivoSchema = z.object({ motivo: z.string().trim().min(5).max(500) });

// ---------------------------------------------------------------------------
// Datas — espelho de fn_fin_fatura_datas / fn_fin_fatura_da_compra
// ---------------------------------------------------------------------------

type AnoMes = { ano: number; mes: number }; // mes 1..12

const ultimoDia = ({ ano, mes }: AnoMes) => new Date(Date.UTC(ano, mes, 0)).getUTCDate();
const somarMeses = ({ ano, mes }: AnoMes, n: number): AnoMes => {
  const t = ano * 12 + (mes - 1) + n;
  return { ano: Math.floor(t / 12), mes: (t % 12) + 1 };
};
const iso = ({ ano, mes }: AnoMes, d: number) =>
  `${ano}-${String(mes).padStart(2, "0")}-${String(Math.min(d, ultimoDia({ ano, mes }))).padStart(2, "0")}`;
const anoMes = (dataIso: string): AnoMes => ({ ano: Number(dataIso.slice(0, 4)), mes: Number(dataIso.slice(5, 7)) });

/** Fechamento e vencimento da fatura de uma competência (mês do vencimento). */
export function datasDaFatura(diaFechamento: number, diaVencimento: number, competencia: string) {
  const mesVenc = anoMes(competencia);
  const mesFech = diaFechamento < diaVencimento ? mesVenc : somarMeses(mesVenc, -1);
  return { fechamento: iso(mesFech, diaFechamento), vencimento: iso(mesVenc, diaVencimento) };
}

/** Competência (AAAA-MM-01) da fatura em que cai uma compra. No dia do fechamento já é a seguinte. */
export function faturaDaCompra(diaFechamento: number, diaVencimento: number, dataCompra: string): string {
  let comp = anoMes(dataCompra);
  for (let i = 0; i < 3; i++) {
    const c = iso(comp, 1);
    if (dataCompra < datasDaFatura(diaFechamento, diaVencimento, c).fechamento) return c;
    comp = somarMeses(comp, 1);
  }
  return iso(comp, 1);
}

/** Competência + n meses (AAAA-MM-01). */
export function competenciaMais(competencia: string, n: number): string {
  return iso(somarMeses(anoMes(competencia), n), 1);
}

/** Valor de cada parcela: centavos que sobram vão na primeira (igual ao banco). */
export function dividirEmParcelas(valorCents: number, parcelas: number): number[] {
  const base = Math.floor(valorCents / parcelas);
  return Array.from({ length: parcelas }, (_, i) => (i === 0 ? valorCents - base * (parcelas - 1) : base));
}

/** "02/2027" */
export const rotuloCompetencia = (competencia: string) => `${competencia.slice(5, 7)}/${competencia.slice(0, 4)}`;

/** Quanto falta pagar numa fatura aberta, como o banco vai calcular. */
export function totalAPagar(f: Pick<FaturaResumo, "valor_informado_cents" | "itens_cents">) {
  const informado = f.valor_informado_cents;
  return {
    total: informado ?? f.itens_cents,
    naoDetalhado: informado !== null && informado > f.itens_cents ? informado - f.itens_cents : 0,
    faltaItens: informado !== null && informado < f.itens_cents ? f.itens_cents - informado : 0,
  };
}
