/**
 * Empréstimos e financiamentos (F2b, migration 0283) — tipos, validação e o
 * cálculo do cronograma.
 *
 * O cronograma é calculado AQUI (Price, SAC ou parcela informada) e mostrado
 * antes de salvar; o banco (fn_fin_criar_emprestimo) confere as invariantes:
 * parcelas 1..N, vencimento crescente, soma do principal = valor contratado.
 * Tudo em centavos inteiros: o arredondamento de cada parcela é absorvido na
 * última, para o principal fechar exato.
 */
import { z } from "zod";

export const SISTEMAS = ["price", "sac", "parcela_fixa"] as const;
export type Sistema = (typeof SISTEMAS)[number];

export const ROTULO_SISTEMA: Record<Sistema | "manual", string> = {
  price: "Parcelas iguais (Price), pela taxa",
  sac: "Amortização constante (SAC), pela taxa",
  parcela_fixa: "Parcela informada (taxa calculada)",
  manual: "Manual",
};

export interface ParcelaCronograma {
  numero: number;
  vencimento: string;
  principal_cents: number;
  juros_cents: number;
}

export type SituacaoParcela = "quitada_fora" | "paga" | "pendente" | "cancelada";

export interface ParcelaEmprestimo extends ParcelaCronograma {
  id: string;
  situacao: SituacaoParcela;
  pago_em: string | null;
}

export interface Emprestimo {
  id: string;
  credor: string;
  descricao: string | null;
  modalidade: "emprestimo" | "financiamento";
  valor_contratado_cents: number;
  taxa_mensal_pct: number | null;
  sistema: Sistema | "manual";
  numero_parcelas: number;
  data_contratacao: string | null;
  conta_pagamento_id: string;
  categoria_principal_id: string;
  categoria_juros_id: string | null;
  status: "ativo" | "quitado" | "cancelado";
  encerrado_em: string | null;
  motivo_encerramento: string | null;
  parcelas_pagas: number;
  parcelas_atrasadas: number;
  saldo_devedor_cents: number;
  juros_a_pagar_cents: number;
  juros_total_cents: number;
  proxima: { numero: number; vencimento: string; valor_cents: number } | null;
}

const uuid = z.string().uuid();
const dataIso = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

export const criarEmprestimoSchema = z
  .object({
    idempotency_key: uuid,
    credor: z.string().trim().min(2).max(120),
    descricao: z.string().trim().max(300).nullable().optional(),
    modalidade: z.enum(["emprestimo", "financiamento"]),
    valor_contratado_cents: z.number().int().positive(),
    taxa_mensal_pct: z.number().min(0).max(100).nullable().optional(),
    sistema: z.enum(SISTEMAS),
    data_contratacao: dataIso.nullable().optional(),
    conta_pagamento_id: uuid,
    categoria_principal_id: uuid,
    categoria_juros_id: uuid.nullable().optional(),
    primeira_em_aberto: z.number().int().min(1),
    parcelas: z
      .array(
        z.object({
          numero: z.number().int().min(1),
          vencimento: dataIso,
          principal_cents: z.number().int().min(0),
          juros_cents: z.number().int().min(0),
        }),
      )
      .min(1)
      .max(480),
  })
  .refine((e) => e.primeira_em_aberto <= e.parcelas.length, {
    message: "A primeira parcela em aberto passa do total de parcelas.",
    path: ["primeira_em_aberto"],
  })
  .refine((e) => e.parcelas.reduce((s, p) => s + p.principal_cents, 0) === e.valor_contratado_cents, {
    message: "A soma do principal não fecha com o valor contratado.",
    path: ["parcelas"],
  });
export type CriarEmprestimoInput = z.infer<typeof criarEmprestimoSchema>;

export const pagarParcelaSchema = z.object({
  data_pagamento: dataIso,
  conta_id: uuid.optional(),
});

export const encerrarEmprestimoSchema = z.object({
  situacao: z.enum(["quitado", "cancelado"]),
  motivo: z.string().trim().min(5).max(500),
});

// ---------------------------------------------------------------------------
// Cronograma
// ---------------------------------------------------------------------------

/** Vencimento da parcela k (1..n): mesmo dia do 1º vencimento, último dia em mês curto. */
export function vencimentoDaParcela(primeiro: string, k: number): string {
  const ano = Number(primeiro.slice(0, 4));
  const mes = Number(primeiro.slice(5, 7));
  const dia = Number(primeiro.slice(8, 10));
  const t = ano * 12 + (mes - 1) + (k - 1);
  const a = Math.floor(t / 12);
  const m = (t % 12) + 1;
  const ultimo = new Date(Date.UTC(a, m, 0)).getUTCDate();
  return `${a}-${String(m).padStart(2, "0")}-${String(Math.min(dia, ultimo)).padStart(2, "0")}`;
}

/** Prestação Price (em reais, sem arredondar) para taxa mensal i (fração). */
function prestacaoPrice(principal: number, i: number, n: number): number {
  if (i === 0) return principal / n;
  return (principal * i) / (1 - Math.pow(1 + i, -n));
}

/** Taxa mensal (fração) que faz n parcelas de `parcela` quitarem `principal` (Price). */
export function taxaDaParcela(principalCents: number, parcelaCents: number, n: number): number | null {
  if (parcelaCents * n < principalCents) return null;
  if (parcelaCents * n === principalCents) return 0;
  let lo = 0;
  let hi = 1;
  // Prestação cresce com a taxa: busca binária.
  while (prestacaoPrice(principalCents, hi, n) < parcelaCents && hi < 1e6) hi *= 2;
  for (let it = 0; it < 200; it++) {
    const mid = (lo + hi) / 2;
    if (prestacaoPrice(principalCents, mid, n) < parcelaCents) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

export type EntradaCronograma =
  | { sistema: "price" | "sac"; principalCents: number; n: number; taxaMensalPct: number; primeiroVencimento: string }
  | { sistema: "parcela_fixa"; principalCents: number; n: number; parcelaCents: number; primeiroVencimento: string };

export type ResultadoCronograma =
  | { ok: true; parcelas: ParcelaCronograma[]; taxaMensalPct: number }
  | { ok: false; erro: string };

export function calcularCronograma(e: EntradaCronograma): ResultadoCronograma {
  const { principalCents: P, n } = e;
  if (!Number.isInteger(P) || P <= 0) return { ok: false, erro: "Informe o valor contratado." };
  if (!Number.isInteger(n) || n < 1 || n > 480) return { ok: false, erro: "Número de parcelas entre 1 e 480." };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(e.primeiroVencimento)) return { ok: false, erro: "Informe o 1º vencimento." };

  let i: number;
  if (e.sistema === "parcela_fixa") {
    const t = taxaDaParcela(P, e.parcelaCents, n);
    if (t === null) return { ok: false, erro: "As parcelas somadas não cobrem o valor contratado." };
    i = t;
  } else {
    if (!(e.taxaMensalPct >= 0) || e.taxaMensalPct > 100) return { ok: false, erro: "Taxa mensal inválida." };
    i = e.taxaMensalPct / 100;
  }

  const parcelas: ParcelaCronograma[] = [];
  let saldo = P;
  const amortSac = Math.floor(P / n);
  const pmt =
    e.sistema === "parcela_fixa" ? e.parcelaCents : e.sistema === "price" ? Math.round(prestacaoPrice(P, i, n)) : 0;

  for (let k = 1; k <= n; k++) {
    const ultima = k === n;
    let juros = Math.round(saldo * i);
    let principal: number;
    if (e.sistema === "sac") {
      principal = ultima ? saldo : Math.min(amortSac, saldo);
    } else if (ultima) {
      principal = saldo;
      // Parcela informada: a última mantém o valor do contrato; os centavos de
      // arredondamento ficam nos juros (nunca negativos).
      if (e.sistema === "parcela_fixa") juros = Math.max(0, pmt - saldo);
    } else {
      principal = Math.min(Math.max(pmt - juros, 0), saldo);
    }
    if (principal + juros === 0) principal = Math.min(1, saldo);
    saldo -= principal;
    parcelas.push({
      numero: k,
      vencimento: vencimentoDaParcela(e.primeiroVencimento, k),
      principal_cents: principal,
      juros_cents: juros,
    });
  }

  if (saldo !== 0 || parcelas.some((p) => p.principal_cents + p.juros_cents <= 0)) {
    return { ok: false, erro: "Não foi possível montar o cronograma com esses valores." };
  }
  return { ok: true, parcelas, taxaMensalPct: Math.round(i * 100 * 1e6) / 1e6 };
}

export const ROTULO_SITUACAO: Record<SituacaoParcela, string> = {
  quitada_fora: "Paga antes do sistema",
  paga: "Paga",
  pendente: "A pagar",
  cancelada: "Cancelada",
};
