/**
 * Consolidado da rede (F5) — funções puras sobre a saída de
 * fn_fin_consolidado_rede (migration 0281). O banco entrega os números de cada
 * loja por código do plano e mês, com a parte intercompany separada; aqui se
 * soma, elimina e concilia. Sem I/O: tudo testável em
 * tests/unit/financeiro-consolidado.test.ts.
 *
 * Eliminação intercompany (prática de consolidação): o que uma empresa da rede
 * paga a outra (royalties, fundo de marketing, produto da central) é receita de
 * uma e despesa da outra — para a rede como um todo não entrou nem saiu
 * dinheiro. No consolidado as duas pontas saem; na visão por loja ficam (é
 * custo/receita real daquela empresa). Se as pontas não batem, a diferença
 * aparece na conciliação e o resultado consolidado muda por ela.
 */
import { somaMeses, type Meses } from "./dre";
import type { ConsolidadoRedeBruto, ResumoAnual } from "./index";

const zeros = (): Meses => Array.from({ length: 12 }, () => 0);

/** Sufixo da linha que junta subcategorias próprias das lojas dentro do grupo. */
export const SUFIXO_OUTRAS = "#outras";

export interface OpcoesResumo {
  /** Só estas lojas (ausente = todas do perímetro). */
  lojas?: ReadonlySet<string>;
  /** Tira a parte intercompany (consolidado da rede). */
  eliminar: boolean;
}

/**
 * Converte o consolidado no formato da DRE de uma empresa (ResumoAnual), com o
 * código do plano como id da categoria — assim a mesma montarDre desenha a DRE
 * da rede. Valor lançado direto num grupo (subcategoria da loja que não é do
 * plano padrão) vira a linha "Outras subcategorias das unidades".
 */
export function paraResumoAnual(c: ConsolidadoRedeBruto, opcoes: OpcoesResumo): ResumoAnual {
  const incluir = (org: string) => !opcoes.lojas || opcoes.lojas.has(org);
  const grupos = new Set(c.categorias.filter((k) => k.parent_codigo === null).map((k) => k.codigo));
  const comOutras = new Set<string>();

  const realizado: ResumoAnual["realizado"] = [];
  for (const r of c.realizado) {
    if (!incluir(r.organization_id)) continue;
    const valor = r.valor_cents - (opcoes.eliminar ? r.intercompany_cents : 0);
    if (valor === 0) continue;
    let categoria = r.codigo;
    if (categoria && grupos.has(categoria)) {
      comOutras.add(categoria);
      categoria = `${categoria}${SUFIXO_OUTRAS}`;
    }
    realizado.push({ categoria_id: categoria, tipo: r.tipo, mes: r.mes, valor_cents: valor });
  }

  const previsto: ResumoAnual["previsto"] = [];
  for (const p of c.previsto) {
    if (!incluir(p.organization_id)) continue;
    let categoria = p.codigo;
    if (grupos.has(categoria)) {
      comOutras.add(categoria);
      categoria = `${categoria}${SUFIXO_OUTRAS}`;
    }
    previsto.push({ categoria_id: categoria, mes: p.mes, valor_cents: p.valor_cents });
  }

  const categorias: ResumoAnual["categorias"] = c.categorias.map((k) => ({
    id: k.codigo,
    parent_id: k.parent_codigo,
    codigo: k.codigo,
    nome: k.nome,
    tipo: k.tipo,
    natureza: k.natureza,
    ativa: true,
  }));
  for (const g of comOutras) {
    const grupo = c.categorias.find((k) => k.codigo === g)!;
    categorias.push({
      id: `${g}${SUFIXO_OUTRAS}`,
      parent_id: g,
      codigo: `${g}.*`,
      nome: "Outras subcategorias das unidades",
      tipo: grupo.tipo,
      natureza: grupo.natureza,
      ativa: true,
    });
  }

  return { ano: c.ano, regime: c.regime, categorias, realizado, previsto };
}

export interface LinhaLoja {
  organization_id: string;
  nome: string;
  papel: "franchisor" | "franchisee";
  saiu_em: string | null;
  receita: number;
  despesa: number;
  resultado: number;
  /** resultado / receita; null sem receita. */
  margem: number | null;
  /** Parte da receita da loja na receita total das lojas (antes de eliminar). */
  participacao: number | null;
  receitaIntercompany: number;
  despesaIntercompany: number;
  previsto: number;
}

export interface TotaisRede {
  /** Soma simples das lojas. */
  receitaBruta: number;
  despesaBruta: number;
  /** O que sai na eliminação. */
  eliminacaoReceita: number;
  eliminacaoDespesa: number;
  /** Consolidado = bruto − eliminação. */
  receita: number;
  despesa: number;
  resultado: number;
  margem: number | null;
}

/** `mes` 1-12 filtra um mês; ausente = ano todo. */
export function porLoja(c: ConsolidadoRedeBruto, mes?: number | null): { lojas: LinhaLoja[]; totais: TotaisRede } {
  const acumulado = new Map<string, Omit<LinhaLoja, "nome" | "papel" | "saiu_em" | "resultado" | "margem" | "participacao">>();
  const de = (org: string) => {
    let a = acumulado.get(org);
    if (!a) {
      a = { organization_id: org, receita: 0, despesa: 0, receitaIntercompany: 0, despesaIntercompany: 0, previsto: 0 };
      acumulado.set(org, a);
    }
    return a;
  };

  for (const r of c.realizado) {
    if (mes && r.mes !== mes) continue;
    const a = de(r.organization_id);
    if (r.tipo === "receita") {
      a.receita += r.valor_cents;
      a.receitaIntercompany += r.intercompany_cents;
    } else {
      a.despesa += r.valor_cents;
      a.despesaIntercompany += r.intercompany_cents;
    }
  }
  // Orçamento de despesa por loja, para o desvio.
  const tipoDoCodigo = new Map(c.categorias.map((k) => [k.codigo, k.tipo]));
  for (const p of c.previsto) {
    if (mes && p.mes !== mes) continue;
    if (tipoDoCodigo.get(p.codigo) === "despesa") de(p.organization_id).previsto += p.valor_cents;
  }

  const receitaBruta = [...acumulado.values()].reduce((s, a) => s + a.receita, 0);
  const lojas: LinhaLoja[] = c.lojas.map((l) => {
    const a = acumulado.get(l.organization_id) ?? de(l.organization_id);
    const resultado = a.receita - a.despesa;
    return {
      ...a,
      nome: l.nome,
      papel: l.papel,
      saiu_em: l.saiu_em,
      resultado,
      margem: a.receita ? resultado / a.receita : null,
      participacao: receitaBruta ? a.receita / receitaBruta : null,
    };
  });

  const despesaBruta = lojas.reduce((s, l) => s + l.despesa, 0);
  const eliminacaoReceita = lojas.reduce((s, l) => s + l.receitaIntercompany, 0);
  const eliminacaoDespesa = lojas.reduce((s, l) => s + l.despesaIntercompany, 0);
  const receita = receitaBruta - eliminacaoReceita;
  const despesa = despesaBruta - eliminacaoDespesa;
  return {
    lojas,
    totais: {
      receitaBruta,
      despesaBruta,
      eliminacaoReceita,
      eliminacaoDespesa,
      receita,
      despesa,
      resultado: receita - despesa,
      margem: receita ? (receita - despesa) / receita : null,
    },
  };
}

/** Ranking: maior resultado primeiro; empate pela receita. */
export function ranking(lojas: LinhaLoja[]): LinhaLoja[] {
  return [...lojas].sort((a, b) => b.resultado - a.resultado || b.receita - a.receita);
}

export interface ParIntercompany {
  /** Quem lançou a despesa (paga). */
  pagador: string;
  /** Quem lançou a receita (recebe). */
  recebedor: string;
  despesa: number;
  receita: number;
  /** despesa − receita; 0 = conciliado. */
  diferenca: number;
}

/**
 * Conciliação intercompany: para cada sentido A → B, a despesa que A lançou
 * contra B deve ser igual à receita que B lançou contra A. Diferença = uma das
 * pontas faltou, foi lançada com outro valor ou em outro mês (regime de caixa).
 */
export function conciliar(c: ConsolidadoRedeBruto): ParIntercompany[] {
  const pares = new Map<string, ParIntercompany>();
  const par = (pagador: string, recebedor: string) => {
    const k = `${pagador}>${recebedor}`;
    let p = pares.get(k);
    if (!p) {
      p = { pagador, recebedor, despesa: 0, receita: 0, diferenca: 0 };
      pares.set(k, p);
    }
    return p;
  };
  for (const i of c.intercompany) {
    if (i.tipo === "despesa") par(i.organization_id, i.contraparte_org_id).despesa += i.valor_cents;
    else par(i.contraparte_org_id, i.organization_id).receita += i.valor_cents;
  }
  return [...pares.values()]
    .map((p) => ({ ...p, diferenca: p.despesa - p.receita }))
    .sort((a, b) => Math.abs(b.diferenca) - Math.abs(a.diferenca) || b.despesa - a.despesa);
}

/** Resultado de cada loja por mês (para a tabela "Lojas × meses"). */
export function resultadoMensalPorLoja(c: ConsolidadoRedeBruto): Map<string, Meses> {
  const m = new Map<string, Meses>();
  for (const l of c.lojas) m.set(l.organization_id, zeros());
  for (const r of c.realizado) {
    const meses = m.get(r.organization_id);
    if (!meses) continue;
    meses[r.mes - 1]! += r.tipo === "receita" ? r.valor_cents : -r.valor_cents;
  }
  return m;
}

export { somaMeses };
