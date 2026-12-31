/**
 * Ferramentas do Agente Financeiro (F6a — só consulta).
 *
 * Cada ferramenta roda "vestida" como o usuário (identidade.ts), numa
 * transação READ ONLY: as mesmas funções e políticas da tela decidem o que ele
 * vê. Antes disso, a unidade pedida precisa estar na lista de unidades que a
 * pessoa gere (fn_fin_agente_unidades) — o modelo não consegue apontar para
 * outra empresa nem que o texto da mensagem tente.
 *
 * Os valores voltam já formatados em reais e com os totais somados: o modelo
 * repete números, não faz conta (onde modelo de linguagem mais erra).
 */
import type pg from "pg";
import { z } from "zod";

import { tool, type ToolSet } from "@/lib/agent-engine/edge/llm/run-model-call";
import { formatCentsBRL } from "@/lib/money";

import { indicadores, mesesDoPeriodo, montarExecutivo } from "../executivo";
import type { ResumoAnual } from "../index";
import { comoUsuario } from "./identidade";

export interface Unidade {
  organization_id: string;
  nome: string;
  papel: string;
}

export interface ContextoDasFerramentas {
  pool: pg.Pool;
  userId: string;
  unidades: Unidade[];
  /** "AAAA-MM-DD" no fuso de Brasília. */
  hoje: string;
}

export const TODAS = "todas";
const LIMITE_LINHAS = 25;
const dataIso = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "use AAAA-MM-DD");
const brl = (cents: number) => formatCentsBRL(cents).replace(/ /g, " ");

/** Resolve "todas" ou o id pedido; erro legível para o modelo se não pode. */
export function resolverUnidades(ctx: Pick<ContextoDasFerramentas, "unidades">, pedido: string): Unidade[] | { erro: string } {
  if (pedido === TODAS) return ctx.unidades;
  const u = ctx.unidades.find((x) => x.organization_id === pedido);
  if (!u) {
    return { erro: "Unidade fora das que esta pessoa gere. Use um id da lista de unidades do contexto ou 'todas'." };
  }
  return [u];
}

const campoUnidade = z
  .string()
  .describe("id (uuid) da unidade, da lista do contexto, ou 'todas' para somar todas as unidades da pessoa");

interface LinhaLancamento {
  descricao: string;
  beneficiario: string | null;
  tipo: "receita" | "despesa" | "transferencia" | "estorno";
  valor_cents: number;
  status: string;
  data_vencimento: string | null;
  data_pagamento: string | null;
  data_competencia: string;
  categoria: string | null;
  conta: string | null;
}

const SELECT_LANCAMENTO = `
  select l.descricao, l.beneficiario, l.tipo, l.valor_cents::int as valor_cents, l.status,
         to_char(l.data_vencimento, 'YYYY-MM-DD') as data_vencimento,
         to_char(l.data_pagamento, 'YYYY-MM-DD') as data_pagamento,
         to_char(l.data_competencia, 'YYYY-MM-DD') as data_competencia,
         case when c.id is null then null else c.codigo || ' ' || c.nome end as categoria,
         cb.nome as conta
    from public.fin_lancamentos l
    left join public.fin_plano_contas c on c.id = l.categoria_id
    left join public.fin_contas_bancarias cb on cb.id = l.conta_id`;

const formatarLinha = (l: LinhaLancamento) => ({
  descricao: l.descricao,
  ...(l.beneficiario ? { favorecido: l.beneficiario } : {}),
  tipo: l.tipo,
  valor: brl(l.valor_cents),
  situacao: l.status,
  ...(l.data_vencimento ? { vencimento: l.data_vencimento } : {}),
  ...(l.data_pagamento ? { pago_em: l.data_pagamento } : {}),
  competencia: l.data_competencia,
  ...(l.categoria ? { categoria: l.categoria } : {}),
  ...(l.conta ? { conta: l.conta } : {}),
});

export function criarFerramentas(ctx: ContextoDasFerramentas): ToolSet {
  const ler = <T>(fn: (db: pg.PoolClient) => Promise<T>) =>
    comoUsuario(ctx.pool, ctx.userId, { somenteLeitura: true }, fn);

  return {
    saldos_das_contas: tool({
      description:
        "Saldo atual de cada conta (caixa, banco) de uma unidade ou de todas, considerando só o que foi pago/recebido.",
      inputSchema: z.object({ unidade: campoUnidade }),
      execute: async ({ unidade }) => {
        const alvo = resolverUnidades(ctx, unidade);
        if ("erro" in alvo) return alvo;
        return ler(async (db) => {
          let totalGeral = 0;
          const porUnidade = [];
          for (const u of alvo) {
            const contas = await db.query<{ id: string; nome: string; tipo: string; saldo_inicial_cents: number }>(
              `select id, nome, tipo, saldo_inicial_cents::int as saldo_inicial_cents
                 from public.fin_contas_bancarias
                where organization_id = $1 and ativa
                order by nome`,
              [u.organization_id],
            );
            const saldos = await db.query<{ s: Array<{ conta_id: string; saldo_cents: number }> }>(
              "select public.fn_fin_saldos_contas($1) as s",
              [u.organization_id],
            );
            const mapa = new Map((saldos.rows[0]?.s ?? []).map((x) => [x.conta_id, Number(x.saldo_cents)]));
            const linhas = contas.rows.map((c) => ({
              conta: c.nome,
              tipo: c.tipo,
              saldo_cents: mapa.get(c.id) ?? c.saldo_inicial_cents,
            }));
            const total = linhas.reduce((s, l) => s + l.saldo_cents, 0);
            totalGeral += total;
            porUnidade.push({
              unidade: u.nome,
              contas: linhas.map((l) => ({ conta: l.conta, tipo: l.tipo, saldo: brl(l.saldo_cents) })),
              total: brl(total),
            });
          }
          return { unidades: porUnidade, ...(alvo.length > 1 ? { total_geral: brl(totalGeral) } : {}) };
        });
      },
    }),

    contas_a_pagar_e_receber: tool({
      description:
        "Lançamentos pendentes (a pagar e/ou a receber) com vencimento até uma data, incluindo os já vencidos. " +
        "Use para 'o que vence hoje', 'contas da semana', 'o que está atrasado'.",
      inputSchema: z.object({
        unidade: campoUnidade,
        ate: dataIso.describe("vencimento até esta data (inclusive)"),
        tipo: z.enum(["pagar", "receber", "ambos"]).default("ambos"),
        incluir_vencidas: z.boolean().default(true).describe("incluir o que venceu antes de hoje e não foi pago"),
      }),
      execute: async ({ unidade, ate, tipo, incluir_vencidas }) => {
        const alvo = resolverUnidades(ctx, unidade);
        if ("erro" in alvo) return alvo;
        const tipos = tipo === "pagar" ? ["despesa"] : tipo === "receber" ? ["receita"] : ["despesa", "receita"];
        const desde = incluir_vencidas ? "1900-01-01" : ctx.hoje;
        return ler(async (db) => {
          const porUnidade = [];
          for (const u of alvo) {
            const { rows } = await db.query<LinhaLancamento>(
              `${SELECT_LANCAMENTO}
                where l.organization_id = $1 and l.status = 'pendente' and l.tipo = any($2)
                  and coalesce(l.data_vencimento, l.data_competencia) between $3 and $4
                order by coalesce(l.data_vencimento, l.data_competencia), l.valor_cents desc`,
              [u.organization_id, tipos, desde, ate],
            );
            const vencidas = rows.filter((r) => (r.data_vencimento ?? r.data_competencia) < ctx.hoje);
            const soma = (lista: LinhaLancamento[], t: string) =>
              lista.filter((r) => r.tipo === t).reduce((s, r) => s + r.valor_cents, 0);
            porUnidade.push({
              unidade: u.nome,
              quantidade: rows.length,
              a_pagar: brl(soma(rows, "despesa")),
              a_receber: brl(soma(rows, "receita")),
              vencidas: { quantidade: vencidas.length, a_pagar: brl(soma(vencidas, "despesa")), a_receber: brl(soma(vencidas, "receita")) },
              itens: rows.slice(0, LIMITE_LINHAS).map(formatarLinha),
              ...(rows.length > LIMITE_LINHAS ? { observacao: `mostrando ${LIMITE_LINHAS} de ${rows.length}` } : {}),
            });
          }
          return { hoje: ctx.hoje, ate, unidades: porUnidade };
        });
      },
    }),

    resumo_financeiro: tool({
      description:
        "Resultado de um mês ou do acumulado do ano: receita, impostos, custos variáveis, margem de contribuição, " +
        "despesas fixas, folha, EBITDA, juros, lucro líquido, geração de caixa e ponto de equilíbrio (mesma conta do Painel executivo).",
      inputSchema: z.object({
        unidade: campoUnidade,
        ano: z.number().int().min(2020).max(2099),
        mes: z.number().int().min(1).max(12),
        acumulado: z.boolean().default(false).describe("true = de janeiro até o mês"),
        regime: z.enum(["caixa", "competencia"]).default("caixa"),
      }),
      execute: async ({ unidade, ano, mes, acumulado, regime }) => {
        const alvo = resolverUnidades(ctx, unidade);
        if ("erro" in alvo) return alvo;
        return ler(async (db) => {
          const meses = mesesDoPeriodo(mes, acumulado);
          const porUnidade = [];
          for (const u of alvo) {
            const { rows } = await db.query<{ r: ResumoAnual }>("select public.fn_fin_resumo_anual($1, $2, $3) as r", [
              u.organization_id,
              ano,
              regime,
            ]);
            const resumo = rows[0]?.r;
            if (!resumo) continue;
            const ind = indicadores(montarExecutivo(resumo).realizado, meses);
            const pct = (v: number | null) => (v === null ? null : `${(v * 100).toFixed(1).replace(".", ",")}%`);
            porUnidade.push({
              unidade: u.nome,
              receita_bruta: brl(ind.receitaBruta),
              impostos: brl(ind.impostos),
              custos_variaveis: brl(ind.variaveis),
              margem_de_contribuicao: brl(ind.margemContribuicao),
              margem_de_contribuicao_pct: pct(ind.margemContribuicaoPct),
              despesas_fixas: brl(ind.fixas),
              folha: brl(ind.folha),
              outras_despesas: brl(ind.outras),
              ebitda: brl(ind.ebitda),
              margem_ebitda: pct(ind.margemEbitda),
              juros: brl(ind.juros),
              lucro_liquido: brl(ind.lucroLiquido),
              amortizacoes: brl(ind.amortizacao),
              investimentos: brl(ind.investimento),
              retiradas_de_socios: brl(ind.retirada),
              geracao_de_caixa: brl(ind.geracaoCaixa),
              ponto_de_equilibrio: ind.pontoEquilibrio === null ? null : brl(ind.pontoEquilibrio),
            });
          }
          return { periodo: acumulado ? `jan a ${mes}/${ano}` : `${mes}/${ano}`, regime, unidades: porUnidade };
        });
      },
    }),

    buscar_lancamentos: tool({
      description:
        "Procura lançamentos por texto (descrição ou favorecido) e período. Use para 'quanto paguei de energia', 'a conta do fornecedor X'.",
      inputSchema: z.object({
        unidade: campoUnidade,
        texto: z.string().trim().max(80).optional().describe("parte da descrição ou do favorecido"),
        de: dataIso,
        ate: dataIso,
        status: z.enum(["pendente", "pago", "todos"]).default("todos"),
        tipo: z.enum(["receita", "despesa", "todos"]).default("todos"),
      }),
      execute: async ({ unidade, texto, de, ate, status, tipo }) => {
        const alvo = resolverUnidades(ctx, unidade);
        if ("erro" in alvo) return alvo;
        const filtroTexto = texto ? `%${texto.replace(/[%_\\]/g, (c) => `\\${c}`)}%` : null;
        return ler(async (db) => {
          const porUnidade = [];
          const filtro = `
                where l.organization_id = $1 and l.status <> 'cancelado'
                  and l.data_competencia between $2 and $3
                  and ($4::text is null or l.descricao ilike $4 or l.beneficiario ilike $4)
                  and ($5 = 'todos' or l.status = $5)
                  and ($6 = 'todos' or l.tipo = $6)`;
          for (const u of alvo) {
            const params = [u.organization_id, de, ate, filtroTexto, status, tipo];
            const totais = await db.query<{ n: number; despesas: number; receitas: number }>(
              `select count(*)::int as n,
                      coalesce(sum(l.valor_cents) filter (where l.tipo = 'despesa'), 0)::bigint::float8 as despesas,
                      coalesce(sum(l.valor_cents) filter (where l.tipo = 'receita'), 0)::bigint::float8 as receitas
                 from public.fin_lancamentos l ${filtro}`,
              params,
            );
            const { rows } = await db.query<LinhaLancamento>(
              `${SELECT_LANCAMENTO} ${filtro}
                order by l.data_competencia desc, l.valor_cents desc
                limit ${LIMITE_LINHAS}`,
              params,
            );
            const t = totais.rows[0] ?? { n: 0, despesas: 0, receitas: 0 };
            porUnidade.push({
              unidade: u.nome,
              quantidade: t.n,
              total_despesas: brl(Number(t.despesas)),
              total_receitas: brl(Number(t.receitas)),
              itens: rows.map(formatarLinha),
              ...(t.n > LIMITE_LINHAS ? { observacao: `mostrando os ${LIMITE_LINHAS} mais recentes de ${t.n}` } : {}),
            });
          }
          return { de, ate, unidades: porUnidade };
        });
      },
    }),
  };
}
