/**
 * Caixa diário da clínica — vocabulário, validação, tipos e a MENSAGEM de
 * fechamento que a colaboradora manda ao gestor. Puro (sem banco): pode ir
 * para o navegador.
 *
 * ⚠️ O BANCO É A FONTE DAS CONTAS. Recebido por forma, gaveta esperada e
 * acumulado do mês saem de `fn_clinica_caixa_resumo` (migration 0260); no
 * fechamento o resumo é congelado em `clinica_caixas.resumo`. Aqui só se
 * formata e se prevê a diferença enquanto a pessoa digita a contagem.
 *
 * Regras de negócio (decisão de 2026-12-24):
 *   - sangria é feita pelo GESTOR e o dinheiro SAI da loja (fica com ele ou vai
 *     para a conta da empresa);
 *   - acima de R$ 200 na gaveta é hora de sangria (aviso, não trava);
 *   - o que fica na gaveta no fechamento abre o caixa do dia seguinte.
 */
import { z } from "zod";

import { formatCentsBRL } from "@/lib/money";

// ---------------------------------------------------------------------------
// Vocabulário (pareado com os CHECKs da 0260 — invariante de vocabulário)
// ---------------------------------------------------------------------------

export const STATUS_CAIXA = ["aberto", "fechado"] as const;
export type StatusCaixa = (typeof STATUS_CAIXA)[number];

export const TIPOS_MOVIMENTO_CAIXA = ["entrada", "saida", "sangria"] as const;
export type TipoMovimentoCaixa = (typeof TIPOS_MOVIMENTO_CAIXA)[number];

export const DESTINOS_SANGRIA = ["gestor", "deposito"] as const;
export type DestinoSangria = (typeof DESTINOS_SANGRIA)[number];

export const ROTULO_TIPO_MOVIMENTO: Record<TipoMovimentoCaixa, string> = {
  entrada: "Entrada avulsa",
  saida: "Saída (despesa)",
  sangria: "Sangria",
};

export const ROTULO_DESTINO_SANGRIA: Record<DestinoSangria, string> = {
  gestor: "ficou com o gestor",
  deposito: "depositado na conta da empresa",
};

/** Acima disto na gaveta, a tela pede sangria. */
export const LIMITE_GAVETA_CENTS = 20_000;

/** Teto de um lançamento (R$ 1 milhão) — igual ao CHECK do banco. */
const MAX_CENTS = 100_000_000;

/**
 * As linhas de "recebido", na ordem do relatório que as unidades já usam.
 * Chaves = as de `fn_clinica_caixa_resumo().recebido`.
 */
export const LINHAS_RECEBIDO = [
  ["dinheiro", "Dinheiro"],
  ["credito_parcelado", "Crédito parcelado"],
  ["credito_avista", "Crédito à vista"],
  ["debito", "Débito"],
  ["transferencia", "Transferência"],
  ["pix", "Pix"],
  ["link_pagamento", "Link de pagamento"],
  ["boleto", "Boleto"],
  ["outro", "Outro"],
] as const;
export type ChaveRecebido = (typeof LINHAS_RECEBIDO)[number][0];

// ---------------------------------------------------------------------------
// Entrada da API
// ---------------------------------------------------------------------------

const cents = z.number().int().min(0).max(MAX_CENTS);
const centsPositivo = z.number().int().positive("Informe um valor maior que zero.").max(MAX_CENTS);

export const dataCaixaSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Data no formato AAAA-MM-DD.");

export const abrirCaixaSchema = z.object({ abertura_cents: cents.nullish() }).strict();
export type AbrirCaixaInput = z.infer<typeof abrirCaixaSchema>;

export const movimentoCaixaSchema = z.discriminatedUnion("tipo", [
  z
    .object({
      tipo: z.literal("entrada"),
      valor_cents: centsPositivo,
      descricao: z.string().trim().max(200).nullish(),
    })
    .strict(),
  z
    .object({
      tipo: z.literal("saida"),
      valor_cents: centsPositivo,
      descricao: z.string().trim().min(2, "Diga para que foi a saída.").max(200),
    })
    .strict(),
  z
    .object({
      tipo: z.literal("sangria"),
      valor_cents: centsPositivo,
      responsavel: z.string().trim().min(2, "Quem fez a sangria?").max(120),
      destino: z.enum(DESTINOS_SANGRIA),
      descricao: z.string().trim().max(200).nullish(),
    })
    .strict(),
]);
export type MovimentoCaixaInput = z.infer<typeof movimentoCaixaSchema>;

export const fecharCaixaSchema = z
  .object({
    contado_cents: cents,
    justificativa: z.string().trim().max(500).nullish(),
  })
  .strict();
export type FecharCaixaInput = z.infer<typeof fecharCaixaSchema>;

export const reabrirCaixaSchema = z
  .object({ motivo: z.string().trim().min(5, "Escreva o motivo (mínimo 5 caracteres).").max(500) })
  .strict();

// ---------------------------------------------------------------------------
// Leitura (formato de `fn_clinica_caixa_dia`)
// ---------------------------------------------------------------------------

export interface ResumoCaixa {
  data: string;
  recebido: Record<ChaveRecebido | "total", number>;
  vendas: { qtd: number; total_cents: number; servicos_cents: number; produtos_cents: number };
  mes: { qtd: number; total_cents: number; servicos_cents: number; produtos_cents: number; meta_cents: number | null };
  movimentos: { entradas_cents: number; saidas_cents: number; sangrias_cents: number };
  abertura_cents: number;
  esperado_gaveta_cents: number;
}

export interface Caixa {
  id: string;
  data: string;
  status: StatusCaixa;
  abertura_cents: number;
  abertura_origem: "fechamento_anterior" | "informada";
  aberto_em: string;
  fechado_por: string | null;
  fechado_em: string | null;
  contado_cents: number | null;
  esperado_cents: number | null;
  diferenca_cents: number | null;
  justificativa: string | null;
  /** Foto do dia, congelada no fechamento. */
  resumo: ResumoCaixa | null;
  reaberturas: number;
  reabertura_motivo: string | null;
}

export interface MovimentoCaixa {
  id: string;
  tipo: TipoMovimentoCaixa;
  valor_cents: number;
  descricao: string | null;
  responsavel: string | null;
  destino: DestinoSangria | null;
  criado_em: string;
}

export interface DiaDoCaixa {
  hoje: string;
  data: string;
  caixa: Caixa | null;
  movimentos: MovimentoCaixa[];
  /** Conta AO VIVO (com o caixa fechado, compare com `caixa.resumo`). */
  resumo: ResumoCaixa;
  ultimo_fechado: { data: string; contado_cents: number } | null;
  /** Data do caixa de um dia anterior que ficou aberto (bloqueia abrir hoje). */
  caixa_aberto_anterior: string | null;
  historico: { data: string; status: StatusCaixa; diferenca_cents: number | null; recebido_cents: number | null }[];
}

// ---------------------------------------------------------------------------
// Contas de tela
// ---------------------------------------------------------------------------

export type SituacaoContagem = "confere" | "falta" | "sobra";

export function compararContagem(
  esperadoCents: number,
  contadoCents: number,
): { situacao: SituacaoContagem; diferencaCents: number } {
  const diferencaCents = contadoCents - esperadoCents;
  return { situacao: diferencaCents === 0 ? "confere" : diferencaCents < 0 ? "falta" : "sobra", diferencaCents };
}

export function precisaSangria(gavetaCents: number): boolean {
  return gavetaCents > LIMITE_GAVETA_CENTS;
}

/** Venda registrada depois do fechamento muda a conta ao vivo, não a foto. */
export function vendasDepoisDoFechamento(dia: DiaDoCaixa): number {
  if (!dia.caixa?.resumo) return 0;
  return dia.resumo.recebido.total - dia.caixa.resumo.recebido.total;
}

// ---------------------------------------------------------------------------
// Mensagem de fechamento (WhatsApp)
// ---------------------------------------------------------------------------

const DIAS = ["Domingo", "Segunda", "Terça", "Quarta", "Quinta", "Sexta", "Sábado"];
const MESES = [
  "janeiro", "fevereiro", "março", "abril", "maio", "junho",
  "julho", "agosto", "setembro", "outubro", "novembro", "dezembro",
];

/** "2026-12-23" → "Terça, 23/12/2026" (data civil; sem fuso). */
export function dataPorExtenso(dataIso: string): string {
  const [a, m, d] = dataIso.split("-").map(Number) as [number, number, number];
  const dow = new Date(Date.UTC(a, m - 1, d)).getUTCDay();
  return `${DIAS[dow]}, ${String(d).padStart(2, "0")}/${String(m).padStart(2, "0")}/${a}`;
}

export function nomeDoMes(dataIso: string): string {
  return MESES[Number(dataIso.slice(5, 7)) - 1] ?? "";
}

/** "2026-12-23T22:05:00Z" → "19:05" no fuso da unidade. */
export function horaLocal(iso: string, timeZone = "America/Sao_Paulo"): string {
  return new Intl.DateTimeFormat("pt-BR", { hour: "2-digit", minute: "2-digit", timeZone }).format(new Date(iso));
}

const brl = (c: number) => formatCentsBRL(c).replace(/ /g, " ");

function linhaMovimento(m: MovimentoCaixa): string {
  if (m.tipo === "entrada") return `• Entrada: + ${brl(m.valor_cents)}${m.descricao ? ` (${m.descricao})` : ""}`;
  if (m.tipo === "saida") return `• Saída: − ${brl(m.valor_cents)} (${m.descricao ?? "sem descrição"})`;
  const destino = m.destino ? ROTULO_DESTINO_SANGRIA[m.destino] : "";
  return `• Sangria: − ${brl(m.valor_cents)} (${m.responsavel ?? "gestor"}${destino ? ` · ${destino}` : ""})`;
}

/**
 * A mensagem do fechamento, pronta para colar no WhatsApp. Blocos:
 * recebido por forma → outros movimentos → dinheiro na loja → acumulado do mês.
 * Formas zeradas não aparecem; a diferença de contagem aparece com o motivo.
 */
export function montarMensagemFechamento(opts: {
  unidade: string;
  caixa: Pick<Caixa, "data" | "fechado_em" | "contado_cents" | "justificativa">;
  resumo: ResumoCaixa;
  movimentos: MovimentoCaixa[];
  fechadoPor?: string | null;
  timeZone?: string;
}): string {
  const { unidade, caixa, resumo: r, movimentos } = opts;
  const l: string[] = [];

  l.push(`📊 *Fechamento de caixa — ${unidade}*`);
  const quando = caixa.fechado_em ? ` · fechado${opts.fechadoPor ? ` por ${opts.fechadoPor}` : ""} às ${horaLocal(caixa.fechado_em, opts.timeZone)}` : "";
  l.push(`📅 ${dataPorExtenso(caixa.data)}${quando}`);
  l.push("");

  l.push(`💰 *Recebido hoje: ${brl(r.recebido.total)}*`);
  const formas = LINHAS_RECEBIDO.filter(([k]) => r.recebido[k] > 0);
  if (formas.length === 0) l.push("• Nenhum recebimento");
  for (const [k, rotulo] of formas) l.push(`• ${rotulo}: ${brl(r.recebido[k])}`);
  if (r.vendas.qtd > 0) {
    l.push(`↳ Serviços ${brl(r.vendas.servicos_cents)} · Produtos ${brl(r.vendas.produtos_cents)}`);
  }

  if (movimentos.length > 0) {
    l.push("");
    l.push("🔁 *Outros movimentos*");
    for (const m of movimentos) l.push(linhaMovimento(m));
  }

  l.push("");
  l.push("💵 *Dinheiro na loja*");
  const mv = r.movimentos;
  const conta = [`Abertura ${brl(r.abertura_cents)}`];
  if (r.recebido.dinheiro > 0) conta.push(`+ dinheiro ${brl(r.recebido.dinheiro)}`);
  if (mv.entradas_cents > 0) conta.push(`+ entradas ${brl(mv.entradas_cents)}`);
  if (mv.saidas_cents + mv.sangrias_cents > 0) conta.push(`− saídas/sangrias ${brl(mv.saidas_cents + mv.sangrias_cents)}`);
  l.push(conta.join(" "));

  if (caixa.contado_cents !== null) {
    const { situacao, diferencaCents } = compararContagem(r.esperado_gaveta_cents, caixa.contado_cents);
    const marca =
      situacao === "confere"
        ? "✅"
        : `⚠️ ${situacao === "falta" ? "faltam" : "sobram"} ${brl(Math.abs(diferencaCents))}`;
    l.push(`Esperado ${brl(r.esperado_gaveta_cents)} · Contado ${brl(caixa.contado_cents)} ${marca}`);
    if (situacao !== "confere" && caixa.justificativa) l.push(`Motivo: ${caixa.justificativa}`);
    l.push(`*Fica na loja para amanhã: ${brl(caixa.contado_cents)}*`);
    if (precisaSangria(caixa.contado_cents)) l.push(`⚠️ Acima de ${brl(LIMITE_GAVETA_CENTS)} — fazer sangria`);
  } else {
    l.push(`Esperado na gaveta: ${brl(r.esperado_gaveta_cents)}`);
  }

  l.push("");
  l.push(`📈 *Acumulado de ${nomeDoMes(caixa.data)}*`);
  l.push(`• Serviços: ${brl(r.mes.servicos_cents)}`);
  l.push(`• Produtos: ${brl(r.mes.produtos_cents)}`);
  const meta = r.mes.meta_cents ? ` (${Math.round((r.mes.total_cents * 100) / r.mes.meta_cents)}% da meta)` : "";
  l.push(`• *Total: ${brl(r.mes.total_cents)}*${meta}`);

  return l.join("\n");
}

/** Link do WhatsApp com a mensagem pronta (a pessoa escolhe o contato do gestor). */
export function linkWhatsApp(mensagem: string): string {
  return `https://wa.me/?text=${encodeURIComponent(mensagem)}`;
}
