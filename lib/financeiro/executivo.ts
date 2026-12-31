/**
 * Painel executivo (F3) — funções puras sobre o ResumoAnual (o mesmo da DRE).
 *
 * A DRE mostra o plano de contas como ele é; o painel reorganiza as mesmas
 * categorias na estrutura gerencial (receita → margem de contribuição →
 * EBITDA → lucro → geração de caixa), pelo código do plano padrão:
 *
 *   6.x                         Receita bruta
 *   4.10 Impostos (DAS/ISS…)    Impostos sobre a receita
 *   2.x                         Custos variáveis
 *   1.x                         Despesas fixas
 *   4.x (menos 4.10)            Folha e encargos
 *   3.04, 3.x novos, 5.x, sem   Outras despesas operacionais
 *   categoria
 *   3.05 Juros e multas         Resultado financeiro (abaixo do EBITDA)
 *   3.01, 3.02, 3.03            Amortização de dívidas (abaixo do lucro)
 *   3.06                        Investimentos em equipamento (abaixo do lucro)
 *   5.01 Retirada de sócios     Distribuição (abaixo do lucro)
 *
 * Grupo criado pela empresa (código 7, 8…): receita entra na receita; despesa
 * fixa nas despesas fixas e variável nos custos variáveis. Subcategoria nova
 * dentro de um grupo do padrão segue o grupo.
 *
 * A última linha (geração de caixa) é igual ao "Resultado" da DRE: o painel
 * só reorganiza, nunca muda o total. Sem I/O — testes em
 * tests/unit/financeiro-executivo.test.ts.
 */
import { paraResumoAnual } from "./consolidado";
import type { Meses } from "./dre";
import type { ConsolidadoRedeBruto, ResumoAnual } from "./index";

export const CLASSES = [
  "receita",
  "impostos",
  "variaveis",
  "fixas",
  "folha",
  "outras",
  "juros",
  "amortizacao",
  "investimento",
  "retirada",
] as const;
export type Classe = (typeof CLASSES)[number];

export const ROTULO_CLASSE: Record<Classe, string> = {
  receita: "Receita bruta",
  impostos: "Impostos sobre a receita",
  variaveis: "Custos variáveis",
  fixas: "Despesas fixas",
  folha: "Folha e encargos",
  outras: "Outras despesas operacionais",
  juros: "Juros e multas",
  amortizacao: "Amortização de empréstimos e equipamentos",
  investimento: "Investimentos em equipamento",
  retirada: "Retirada de sócios",
};

/** Códigos do plano padrão com classe própria (vencem a regra do grupo). */
const POR_CODIGO: Record<string, Classe> = {
  "4.10": "impostos",
  "3.01": "amortizacao",
  "3.02": "amortizacao",
  "3.03": "amortizacao",
  "3.05": "juros",
  "3.06": "investimento",
  "5.01": "retirada",
};

const POR_GRUPO: Record<string, Classe> = {
  "1": "fixas",
  "2": "variaveis",
  "3": "outras",
  "4": "folha",
  "5": "outras",
  "6": "receita",
};

export function classificar(
  codigo: string | null,
  tipo: "receita" | "despesa",
  natureza: string | null,
): Classe {
  if (tipo === "receita") return "receita";
  if (!codigo) return "outras";
  const exato = POR_CODIGO[codigo];
  if (exato) return exato;
  const grupo = codigo.split(".")[0]!;
  const doGrupo = POR_GRUPO[grupo];
  // Grupo do padrão usado como despesa (ex.: 6.x marcado como despesa) não
  // existe; mas se um dia existir, despesa nunca vira receita.
  if (doGrupo && doGrupo !== "receita") return doGrupo;
  return natureza === "fixa" ? "fixas" : "variaveis";
}

const zeros = (): Meses => Array.from({ length: 12 }, () => 0);
const vazio = (): Record<Classe, Meses> =>
  Object.fromEntries(CLASSES.map((c) => [c, zeros()])) as Record<Classe, Meses>;

export interface Executivo {
  ano: number;
  realizado: Record<Classe, Meses>;
  previsto: Record<Classe, Meses>;
}

export function montarExecutivo(resumo: ResumoAnual): Executivo {
  const categorias = new Map(resumo.categorias.map((c) => [c.id, c]));
  const realizado = vazio();
  const previsto = vazio();

  for (const r of resumo.realizado) {
    const c = r.categoria_id ? categorias.get(r.categoria_id) : undefined;
    const classe = classificar(c?.codigo ?? null, r.tipo, c?.natureza ?? null);
    realizado[classe][r.mes - 1]! += r.valor_cents;
  }
  for (const p of resumo.previsto) {
    const c = categorias.get(p.categoria_id);
    if (!c) continue;
    const classe = classificar(c.codigo, c.tipo, c.natureza);
    previsto[classe][p.mes - 1]! += p.valor_cents;
  }
  return { ano: resumo.ano, realizado, previsto };
}

/** Índices 0-11 do período: só o mês, ou de janeiro até ele. */
export function mesesDoPeriodo(mes: number, acumulado: boolean): number[] {
  const fim = Math.min(Math.max(mes, 1), 12);
  return acumulado ? Array.from({ length: fim }, (_, i) => i) : [fim - 1];
}

export interface Indicadores {
  receitaBruta: number;
  impostos: number;
  receitaLiquida: number;
  variaveis: number;
  margemContribuicao: number;
  fixas: number;
  folha: number;
  outras: number;
  /** fixas + folha + outras: o que não varia com a venda (base do ponto de equilíbrio). */
  despesasOperacionais: number;
  ebitda: number;
  juros: number;
  lucroLiquido: number;
  amortizacao: number;
  investimento: number;
  retirada: number;
  /** = Resultado da DRE. */
  geracaoCaixa: number;
  /** Proporções sobre a receita bruta; null sem receita. */
  margemContribuicaoPct: number | null;
  margemEbitda: number | null;
  margemLiquida: number | null;
  /** Receita bruta que zera o EBITDA com a margem de contribuição do período; null se a margem não é positiva. */
  pontoEquilibrio: number | null;
}

export function indicadores(serie: Record<Classe, Meses>, meses: number[]): Indicadores {
  const s = (c: Classe) => meses.reduce((acc, i) => acc + (serie[c][i] ?? 0), 0);
  const receitaBruta = s("receita");
  const impostos = s("impostos");
  const variaveis = s("variaveis");
  const fixas = s("fixas");
  const folha = s("folha");
  const outras = s("outras");
  const juros = s("juros");
  const amortizacao = s("amortizacao");
  const investimento = s("investimento");
  const retirada = s("retirada");

  const receitaLiquida = receitaBruta - impostos;
  const margemContribuicao = receitaLiquida - variaveis;
  const despesasOperacionais = fixas + folha + outras;
  const ebitda = margemContribuicao - despesasOperacionais;
  const lucroLiquido = ebitda - juros;
  const geracaoCaixa = lucroLiquido - amortizacao - investimento - retirada;
  const sobre = (v: number) => (receitaBruta ? v / receitaBruta : null);
  const imc = receitaBruta ? margemContribuicao / receitaBruta : 0;

  return {
    receitaBruta,
    impostos,
    receitaLiquida,
    variaveis,
    margemContribuicao,
    fixas,
    folha,
    outras,
    despesasOperacionais,
    ebitda,
    juros,
    lucroLiquido,
    amortizacao,
    investimento,
    retirada,
    geracaoCaixa,
    margemContribuicaoPct: sobre(margemContribuicao),
    margemEbitda: sobre(ebitda),
    margemLiquida: sobre(lucroLiquido),
    pontoEquilibrio: imc > 0 ? Math.round(despesasOperacionais / imc) : null,
  };
}

/** Variação relativa; null quando a base é zero. Base negativa usa o módulo (piora = negativo). */
export function variacao(atual: number, anterior: number): number | null {
  if (!anterior) return null;
  return (atual - anterior) / Math.abs(anterior);
}

/** Linhas da DRE executiva, na ordem de leitura. */
export interface LinhaExecutiva {
  chave: keyof Indicadores;
  rotulo: string;
  /** subtotal = negrito; sinal −1 = linha que subtrai (mostrada com "(−)"). */
  subtotal: boolean;
  sinal: 1 | -1;
  /** Classe com orçamento próprio (para o desvio); subtotais somam as suas. */
  classes: Classe[];
}

export const LINHAS: LinhaExecutiva[] = [
  { chave: "receitaBruta", rotulo: "Receita bruta", subtotal: true, sinal: 1, classes: ["receita"] },
  { chave: "impostos", rotulo: "Impostos sobre a receita", subtotal: false, sinal: -1, classes: ["impostos"] },
  { chave: "receitaLiquida", rotulo: "Receita líquida", subtotal: true, sinal: 1, classes: [] },
  { chave: "variaveis", rotulo: "Custos variáveis", subtotal: false, sinal: -1, classes: ["variaveis"] },
  { chave: "margemContribuicao", rotulo: "Margem de contribuição", subtotal: true, sinal: 1, classes: [] },
  { chave: "fixas", rotulo: "Despesas fixas", subtotal: false, sinal: -1, classes: ["fixas"] },
  { chave: "folha", rotulo: "Folha e encargos", subtotal: false, sinal: -1, classes: ["folha"] },
  { chave: "outras", rotulo: "Outras despesas operacionais", subtotal: false, sinal: -1, classes: ["outras"] },
  { chave: "ebitda", rotulo: "EBITDA", subtotal: true, sinal: 1, classes: [] },
  { chave: "juros", rotulo: "Juros e multas", subtotal: false, sinal: -1, classes: ["juros"] },
  { chave: "lucroLiquido", rotulo: "Lucro líquido", subtotal: true, sinal: 1, classes: [] },
  { chave: "amortizacao", rotulo: "Amortização de empréstimos e equipamentos", subtotal: false, sinal: -1, classes: ["amortizacao"] },
  { chave: "investimento", rotulo: "Investimentos em equipamento", subtotal: false, sinal: -1, classes: ["investimento"] },
  { chave: "retirada", rotulo: "Retirada de sócios", subtotal: false, sinal: -1, classes: ["retirada"] },
  { chave: "geracaoCaixa", rotulo: "Geração de caixa (resultado da DRE)", subtotal: true, sinal: 1, classes: [] },
];

export interface Desvio {
  classe: Classe;
  rotulo: string;
  realizado: number;
  previsto: number;
  /** realizado − previsto. */
  desvio: number;
  /** desvio / previsto; null sem orçamento. */
  pct: number | null;
  /** Receita acima do previsto ou despesa abaixo = favorável; sem orçamento = null. */
  favoravel: boolean | null;
}

/** Orçado × realizado por classe, só das classes que têm orçamento ou movimento. */
export function desvios(exec: Executivo, meses: number[]): Desvio[] {
  const s = (serie: Record<Classe, Meses>, c: Classe) => meses.reduce((acc, i) => acc + (serie[c][i] ?? 0), 0);
  return CLASSES.map((classe) => {
    const realizado = s(exec.realizado, classe);
    const previsto = s(exec.previsto, classe);
    const desvio = realizado - previsto;
    return {
      classe,
      rotulo: ROTULO_CLASSE[classe],
      realizado,
      previsto,
      desvio,
      pct: previsto ? desvio / previsto : null,
      favoravel: previsto ? (classe === "receita" ? desvio >= 0 : desvio <= 0) : null,
    };
  }).filter((d) => d.previsto !== 0 || d.realizado !== 0);
}

export const temOrcamento = (exec: Executivo) => CLASSES.some((c) => exec.previsto[c].some((v) => v !== 0));

export interface PontoMensal {
  mes: number;
  receitaLiquida: number;
  ebitda: number;
  margemEbitda: number | null;
}

export function serieMensal(exec: Executivo): PontoMensal[] {
  return Array.from({ length: 12 }, (_, i) => {
    const ind = indicadores(exec.realizado, [i]);
    return { mes: i + 1, receitaLiquida: ind.receitaLiquida, ebitda: ind.ebitda, margemEbitda: ind.margemEbitda };
  });
}

export interface LinhaRanking {
  organization_id: string;
  nome: string;
  saiu_em: string | null;
  ind: Indicadores;
  /** Despesa operacional (impostos + variáveis + fixas + folha + outras) realizada − orçada; null sem orçamento. */
  desvioDespesa: number | null;
  desvioDespesaPct: number | null;
}

const OPERACIONAIS: Classe[] = ["impostos", "variaveis", "fixas", "folha", "outras"];

/**
 * Unidades da rede pelo EBITDA do período. Cada loja com os números dela
 * (intercompany fica: royalty é custo real da franqueada).
 */
export function rankingUnidades(bruto: ConsolidadoRedeBruto, meses: number[]): LinhaRanking[] {
  return bruto.lojas
    .map((l) => {
      const exec = montarExecutivo(paraResumoAnual(bruto, { lojas: new Set([l.organization_id]), eliminar: false }));
      const soma = (serie: Record<Classe, Meses>) =>
        OPERACIONAIS.reduce((acc, c) => acc + meses.reduce((a, i) => a + (serie[c][i] ?? 0), 0), 0);
      const previsto = soma(exec.previsto);
      const desvio = previsto ? soma(exec.realizado) - previsto : null;
      return {
        organization_id: l.organization_id,
        nome: l.nome,
        saiu_em: l.saiu_em,
        ind: indicadores(exec.realizado, meses),
        desvioDespesa: desvio,
        desvioDespesaPct: desvio === null ? null : desvio / previsto,
      };
    })
    .sort((a, b) => b.ind.ebitda - a.ind.ebitda || b.ind.receitaBruta - a.ind.receitaBruta);
}

/** Executivo da rede inteira, sem o que uma unidade paga a outra. */
export function executivoDaRede(bruto: ConsolidadoRedeBruto): Executivo {
  return montarExecutivo(paraResumoAnual(bruto, { eliminar: true }));
}
