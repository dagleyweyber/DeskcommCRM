/**
 * Conferência financeira das vendas — vocabulário, validação, tipos e as contas
 * da tela (totais, filtros, exportação). Puro (sem banco): pode ir ao navegador.
 *
 * Uma LINHA do extrato é um PAGAMENTO de venda (Pix + cartão = 2 linhas): é o
 * que bate com o extrato do banco e da maquininha. A situação de cada linha e a
 * trilha de auditoria vivem no banco (migration 0261); aqui só se formata.
 */
import { z } from "zod";

import { ROTULO_FORMA_PAGAMENTO, type FormaPagamento, type StatusVenda } from "@/lib/clinica/vendas";

// ---------------------------------------------------------------------------
// Vocabulário (pareado com os CHECKs da 0261 — invariante de vocabulário)
// ---------------------------------------------------------------------------

export const STATUS_CONFERENCIA = ["pendente", "conferido", "divergente", "respondido"] as const;
export type StatusConferencia = (typeof STATUS_CONFERENCIA)[number];

export const ACOES_CONFERENCIA = ["conferir", "divergir", "responder", "desfazer"] as const;
export type AcaoConferencia = (typeof ACOES_CONFERENCIA)[number];

export const ROTULO_STATUS_CONFERENCIA: Record<StatusConferencia, string> = {
  pendente: "A conferir",
  conferido: "Conferido",
  divergente: "Divergente",
  respondido: "Respondido",
};

export const ROTULO_ACAO_CONFERENCIA: Record<AcaoConferencia, string> = {
  conferir: "conferiu",
  divergir: "apontou divergência",
  responder: "respondeu",
  desfazer: "desfez a conferência",
};

/** Venda que conta como dinheiro (mesma regra do painel e do caixa). */
export const STATUS_VENDA_VALIDA: readonly StatusVenda[] = ["confirmada", "aguardando_contrato"];

export const MAX_DIAS_PERIODO = 92;

// ---------------------------------------------------------------------------
// Entrada da API
// ---------------------------------------------------------------------------

const dataIso = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Data no formato AAAA-MM-DD.");
const texto = (min: number, msg: string) => z.string().trim().min(min, msg).max(1000);

export const periodoSchema = z
  .object({ de: dataIso, ate: dataIso })
  .refine((p) => p.ate >= p.de, { message: "A data final vem depois da inicial.", path: ["ate"] })
  .refine((p) => diasEntre(p.de, p.ate) <= MAX_DIAS_PERIODO, {
    message: `Escolha um período de até ${MAX_DIAS_PERIODO} dias.`,
    path: ["ate"],
  });

export const acaoConferenciaSchema = z.discriminatedUnion("acao", [
  z
    .object({
      acao: z.literal("conferir"),
      pagamentos: z.array(z.uuid()).min(1, "Selecione ao menos uma linha.").max(500),
      referencia: z.string().trim().max(120).nullish(),
    })
    .strict(),
  z.object({ acao: z.literal("divergir"), pagamento: z.uuid(), texto: texto(5, "Explique a divergência (mínimo 5 caracteres).") }).strict(),
  z.object({ acao: z.literal("responder"), pagamento: z.uuid(), texto: texto(5, "Escreva a resposta (mínimo 5 caracteres).") }).strict(),
  z.object({ acao: z.literal("desfazer"), pagamento: z.uuid(), texto: texto(5, "Diga por que desfazer (mínimo 5 caracteres).") }).strict(),
]);
export type AcaoConferenciaInput = z.infer<typeof acaoConferenciaSchema>;

export const membroEquipeSchema = z.object({ user_id: z.uuid(), financeiro: z.boolean() }).strict();

// ---------------------------------------------------------------------------
// Leitura (formato de `fn_clinica_extrato_vendas`)
// ---------------------------------------------------------------------------

export interface PermissoesConferencia {
  ver: boolean;
  conferir: boolean;
  responder: boolean;
  gerenciar_equipe: boolean;
  financeiro: boolean;
}

export interface LinhaExtrato {
  pagamento_id: string;
  venda_id: string;
  criado_em: string;
  data: string;
  venda_status: StatusVenda;
  cancelamento_motivo: string | null;
  cliente: string;
  cliente_telefone: string | null;
  vendedor: string | null;
  itens: string;
  servicos_cents: number;
  produtos_cents: number;
  venda_subtotal_cents: number;
  venda_desconto_cents: number;
  venda_total_cents: number;
  forma: FormaPagamento;
  parcelas: number;
  valor_cents: number;
  primeiro_vencimento: string | null;
  observacao: string | null;
  conferencia_status: StatusConferencia;
  referencia: string | null;
  motivo: string | null;
  resposta: string | null;
  atualizado_por: string | null;
  atualizado_em: string | null;
}

export interface Extrato {
  de: string;
  ate: string;
  permissoes: PermissoesConferencia;
  linhas: LinhaExtrato[];
}

export interface EventoConferencia {
  id: string;
  acao: AcaoConferencia;
  status_de: StatusConferencia;
  status_para: StatusConferencia;
  texto: string | null;
  ator_nome: string | null;
  criado_em: string;
}

export interface MembroEquipe {
  user_id: string;
  nome: string;
  papel: string;
  financeiro: boolean;
}

// ---------------------------------------------------------------------------
// Datas e períodos
// ---------------------------------------------------------------------------

function diasEntre(de: string, ate: string): number {
  return Math.round((Date.parse(`${ate}T00:00:00Z`) - Date.parse(`${de}T00:00:00Z`)) / 86_400_000);
}

function somarDias(iso: string, n: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

export const PRESETS_PERIODO = ["hoje", "ontem", "7dias", "mes", "mes_passado"] as const;
export type PresetPeriodo = (typeof PRESETS_PERIODO)[number];

export const ROTULO_PRESET: Record<PresetPeriodo, string> = {
  hoje: "Hoje",
  ontem: "Ontem",
  "7dias": "Últimos 7 dias",
  mes: "Este mês",
  mes_passado: "Mês passado",
};

/** Período de um atalho, a partir de "hoje" (AAAA-MM-DD, data civil da unidade). */
export function periodoDoPreset(preset: PresetPeriodo, hoje: string): { de: string; ate: string } {
  const inicioMes = `${hoje.slice(0, 7)}-01`;
  switch (preset) {
    case "hoje":
      return { de: hoje, ate: hoje };
    case "ontem": {
      const o = somarDias(hoje, -1);
      return { de: o, ate: o };
    }
    case "7dias":
      return { de: somarDias(hoje, -6), ate: hoje };
    case "mes":
      return { de: inicioMes, ate: hoje };
    case "mes_passado": {
      const fimAnterior = somarDias(inicioMes, -1);
      return { de: `${fimAnterior.slice(0, 7)}-01`, ate: fimAnterior };
    }
  }
}

// ---------------------------------------------------------------------------
// Contas da tela
// ---------------------------------------------------------------------------

export function linhaValida(l: Pick<LinhaExtrato, "venda_status">): boolean {
  return STATUS_VENDA_VALIDA.includes(l.venda_status);
}

/** "Cartão de crédito 3x" / "Pix". */
export function rotuloForma(forma: FormaPagamento, parcelas: number): string {
  const base = ROTULO_FORMA_PAGAMENTO[forma] ?? forma;
  return parcelas > 1 ? `${base} ${parcelas}x` : base;
}

export interface ResumoExtrato {
  /** Só vendas válidas (confirmada / aguardando contrato). */
  total_cents: number;
  linhas_validas: number;
  vendas_validas: number;
  por_status: Record<StatusConferencia, { qtd: number; cents: number }>;
  por_forma: { forma: FormaPagamento; qtd: number; cents: number }[];
  /** Vendas fora da conta (aguardando aprovação, cancelada) — aparecem, não somam. */
  fora_da_conta: number;
  /** % do valor válido já conferido (0–1). */
  progresso: number;
}

export function resumirExtrato(linhas: LinhaExtrato[]): ResumoExtrato {
  const por_status = Object.fromEntries(STATUS_CONFERENCIA.map((s) => [s, { qtd: 0, cents: 0 }])) as Record<
    StatusConferencia,
    { qtd: number; cents: number }
  >;
  const formas = new Map<FormaPagamento, { qtd: number; cents: number }>();
  const vendas = new Set<string>();
  let total = 0;
  let validas = 0;
  let fora = 0;

  for (const l of linhas) {
    if (!linhaValida(l)) {
      fora++;
      continue;
    }
    validas++;
    vendas.add(l.venda_id);
    total += l.valor_cents;
    por_status[l.conferencia_status].qtd++;
    por_status[l.conferencia_status].cents += l.valor_cents;
    const f = formas.get(l.forma) ?? { qtd: 0, cents: 0 };
    f.qtd++;
    f.cents += l.valor_cents;
    formas.set(l.forma, f);
  }

  return {
    total_cents: total,
    linhas_validas: validas,
    vendas_validas: vendas.size,
    por_status,
    por_forma: [...formas.entries()].map(([forma, v]) => ({ forma, ...v })).sort((a, b) => b.cents - a.cents),
    fora_da_conta: fora,
    progresso: total > 0 ? por_status.conferido.cents / total : 0,
  };
}

export interface FiltrosExtrato {
  status?: StatusConferencia | "todos";
  forma?: FormaPagamento | "todas";
  busca?: string;
}

const semAcento = (s: string) =>
  s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase();

export function filtrarExtrato(linhas: LinhaExtrato[], f: FiltrosExtrato): LinhaExtrato[] {
  const termo = f.busca ? semAcento(f.busca.trim()) : "";
  return linhas.filter(
    (l) =>
      (!f.status || f.status === "todos" || l.conferencia_status === f.status) &&
      (!f.forma || f.forma === "todas" || l.forma === f.forma) &&
      (!termo ||
        semAcento(`${l.cliente} ${l.itens} ${l.vendedor ?? ""} ${l.referencia ?? ""}`).includes(termo) ||
        (l.cliente_telefone ?? "").includes(termo.replace(/\D/g, "") || "\u0000")),
  );
}

// ---------------------------------------------------------------------------
// Exportação (planilha) — ";" e vírgula decimal: abre certo no Excel pt-BR
// ---------------------------------------------------------------------------

const ROTULO_STATUS_VENDA_CSV: Record<StatusVenda, string> = {
  aguardando_aprovacao: "Aguardando aprovação",
  aguardando_contrato: "Aguardando contrato",
  confirmada: "Confirmada",
  cancelada: "Cancelada",
};

function celula(v: string | number | null | undefined): string {
  const s = v === null || v === undefined ? "" : String(v);
  return /[";\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

const reais = (c: number) => (c / 100).toFixed(2).replace(".", ",");

function dataBR(iso: string): string {
  return `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;
}

function horaBR(iso: string, timeZone: string): string {
  return new Intl.DateTimeFormat("pt-BR", { hour: "2-digit", minute: "2-digit", timeZone }).format(new Date(iso));
}

export function csvDoExtrato(linhas: LinhaExtrato[], timeZone = "America/Sao_Paulo"): string {
  const cab = [
    "Data", "Hora", "Cliente", "Telefone", "Vendedor", "O que comprou", "Situação da venda",
    "Forma", "Parcelas", "Valor (R$)", "Total da venda (R$)", "Desconto (R$)",
    "Conferência", "Referência", "Divergência", "Resposta", "Atualizado por", "Atualizado em",
  ];
  const corpo = linhas.map((l) =>
    [
      dataBR(l.data),
      horaBR(l.criado_em, timeZone),
      l.cliente,
      l.cliente_telefone,
      l.vendedor,
      l.itens,
      ROTULO_STATUS_VENDA_CSV[l.venda_status] ?? l.venda_status,
      ROTULO_FORMA_PAGAMENTO[l.forma] ?? l.forma,
      l.parcelas,
      reais(l.valor_cents),
      reais(l.venda_total_cents),
      reais(l.venda_desconto_cents),
      ROTULO_STATUS_CONFERENCIA[l.conferencia_status],
      l.referencia,
      l.motivo,
      l.resposta,
      l.atualizado_por,
      l.atualizado_em
        ? new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeStyle: "short", timeZone }).format(new Date(l.atualizado_em))
        : "",
    ]
      .map(celula)
      .join(";"),
  );
  return `﻿${[cab.join(";"), ...corpo].join("\r\n")}`;
}
