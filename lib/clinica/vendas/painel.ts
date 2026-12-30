/**
 * Painel de vendas da clínica — tipos e as contas que a tela mostra.
 *
 * O banco (`fn_clinica_painel_vendas`, migration 0259) devolve os NÚMEROS BRUTOS
 * numa consulta só; as contas de "quanto falta", "quanto por dia" e "variação"
 * moram aqui, puras, para terem teste e para a tela nunca refazer conta.
 */
import { z } from "zod";

export interface PainelVendasBruto {
  hoje: string;
  mes: string;
  dia_do_mes?: number;
  dias_funcionamento_mes: number;
  dias_funcionamento_restantes: number;
  meta_vendas_cents: number | null;
  meta_ticket_cents: number | null;
  vendas: {
    mes_cents: number;
    mes_qtd: number;
    hoje_cents: number;
    hoje_qtd: number;
    ontem_cents: number;
    ant_ate_dia_cents: number;
    ant_ate_dia_qtd: number;
    media_3m_cents: number;
    aguardando_contrato_qtd: number;
    aguardando_contrato_cents: number;
    aguardando_aprovacao_qtd: number;
    confirmadas_qtd: number;
  };
  itens: { pacotes_cents: number; produtos_cents: number };
  avaliacoes: {
    marcadas: number;
    realizadas: number;
    convertidas: number;
    marcadas_anterior: number;
    realizadas_anterior: number;
    convertidas_anterior: number;
  };
}

export interface PainelVendas extends PainelVendasBruto {
  derivado: {
    ticketMedioCents: number | null;
    /** 0–1+ (pode passar de 1 quando bate a meta). null = sem meta. */
    progressoMeta: number | null;
    faltaParaMetaCents: number | null;
    /** Quanto vender por dia de funcionamento restante para bater a meta. */
    porDiaParaMetaCents: number | null;
    /** Onde o mês termina no ritmo atual (por dia de funcionamento já passado). */
    projecaoMesCents: number | null;
    /** Variação % contra o mês anterior até o mesmo dia. null = sem base. */
    variacaoMesAnterior: number | null;
    taxaConversaoAvaliacao: number | null;
  };
}

/** Números do banco chegam como number OU string (bigint no jsonb); normaliza. */
const n = (v: unknown): number => {
  const x = typeof v === "string" ? Number(v) : typeof v === "number" ? v : 0;
  return Number.isFinite(x) ? x : 0;
};
const nOuNull = (v: unknown): number | null => (v === null || v === undefined ? null : n(v));

export function normalizarPainel(raw: unknown): PainelVendasBruto | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const v = (r.vendas ?? {}) as Record<string, unknown>;
  const i = (r.itens ?? {}) as Record<string, unknown>;
  const a = (r.avaliacoes ?? {}) as Record<string, unknown>;
  return {
    hoje: String(r.hoje ?? ""),
    mes: String(r.mes ?? ""),
    dia_do_mes: nOuNull(r.dia_do_mes) ?? undefined,
    dias_funcionamento_mes: n(r.dias_funcionamento_mes),
    dias_funcionamento_restantes: n(r.dias_funcionamento_restantes),
    meta_vendas_cents: nOuNull(r.meta_vendas_cents),
    meta_ticket_cents: nOuNull(r.meta_ticket_cents),
    vendas: {
      mes_cents: n(v.mes_cents),
      mes_qtd: n(v.mes_qtd),
      hoje_cents: n(v.hoje_cents),
      hoje_qtd: n(v.hoje_qtd),
      ontem_cents: n(v.ontem_cents),
      ant_ate_dia_cents: n(v.ant_ate_dia_cents),
      ant_ate_dia_qtd: n(v.ant_ate_dia_qtd),
      media_3m_cents: n(v.media_3m_cents),
      aguardando_contrato_qtd: n(v.aguardando_contrato_qtd),
      aguardando_contrato_cents: n(v.aguardando_contrato_cents),
      aguardando_aprovacao_qtd: n(v.aguardando_aprovacao_qtd),
      confirmadas_qtd: n(v.confirmadas_qtd),
    },
    itens: { pacotes_cents: n(i.pacotes_cents), produtos_cents: n(i.produtos_cents) },
    avaliacoes: {
      marcadas: n(a.marcadas),
      realizadas: n(a.realizadas),
      convertidas: n(a.convertidas),
      marcadas_anterior: n(a.marcadas_anterior),
      realizadas_anterior: n(a.realizadas_anterior),
      convertidas_anterior: n(a.convertidas_anterior),
    },
  };
}

export function derivarPainel(p: PainelVendasBruto): PainelVendas {
  const { vendas: v } = p;
  const meta = p.meta_vendas_cents;
  const ticketMedioCents = v.mes_qtd > 0 ? Math.round(v.mes_cents / v.mes_qtd) : null;

  const falta = meta !== null ? Math.max(0, meta - v.mes_cents) : null;
  // Hoje ainda conta como dia para vender: `restantes` inclui hoje.
  const porDia =
    falta !== null && falta > 0 && p.dias_funcionamento_restantes > 0
      ? Math.ceil(falta / p.dias_funcionamento_restantes)
      : falta === 0
        ? 0
        : null;

  // Ritmo: dias de funcionamento já passados SEM contar hoje (o dia não acabou);
  // no primeiro dia útil, não há ritmo para projetar.
  const passados = p.dias_funcionamento_mes - p.dias_funcionamento_restantes;
  const projecao = passados > 0 ? Math.round((v.mes_cents / passados) * p.dias_funcionamento_mes) : null;

  const variacao =
    v.ant_ate_dia_cents > 0 ? (v.mes_cents - v.ant_ate_dia_cents) / v.ant_ate_dia_cents : null;

  const conv =
    p.avaliacoes.realizadas > 0 ? p.avaliacoes.convertidas / p.avaliacoes.realizadas : null;

  return {
    ...p,
    derivado: {
      ticketMedioCents,
      progressoMeta: meta !== null && meta > 0 ? v.mes_cents / meta : null,
      faltaParaMetaCents: falta,
      porDiaParaMetaCents: porDia,
      projecaoMesCents: projecao,
      variacaoMesAnterior: variacao,
      taxaConversaoAvaliacao: conv,
    },
  };
}

/** Corpo do PUT da meta: reais na tela, centavos no banco. */
export const metaInputSchema = z.object({
  mes: z.string().regex(/^\d{4}-\d{2}-01$/, "Mês inválido."),
  meta_vendas_cents: z.number().int().positive().max(100_000_000_000),
  meta_ticket_cents: z.number().int().positive().max(100_000_000_000).nullable().optional(),
});
export type MetaInput = z.infer<typeof metaInputSchema>;
