import type { ResumoAnual } from "./index";

/** 12 posições, janeiro = 0. */
export type Meses = number[];

export interface LinhaDre {
  id: string;
  codigo: string;
  nome: string;
  meses: Meses;
  total: number;
  previsto: Meses;
  totalPrevisto: number;
}

export interface GrupoDre extends LinhaDre {
  tipo: "receita" | "despesa";
  natureza: string | null;
  filhas: LinhaDre[];
}

export interface Dre {
  receitas: GrupoDre[];
  despesas: GrupoDre[];
  totalReceitas: Meses;
  totalDespesas: Meses;
  resultado: Meses;
  /** Lançamentos sem categoria — aparecem para ninguém achar que o total está errado. */
  semCategoria: { receita: Meses; despesa: Meses };
}

const zeros = (): Meses => Array.from({ length: 12 }, () => 0);
const soma = (m: Meses) => m.reduce((a, b) => a + b, 0);
const somar = (a: Meses, b: Meses) => a.map((v, i) => v + (b[i] ?? 0));

export function montarDre(resumo: ResumoAnual): Dre {
  const realizado = new Map<string, Meses>();
  const previsto = new Map<string, Meses>();
  const semCategoria = { receita: zeros(), despesa: zeros() };

  for (const r of resumo.realizado) {
    if (!r.categoria_id) {
      semCategoria[r.tipo][r.mes - 1]! += r.valor_cents;
      continue;
    }
    const m = realizado.get(r.categoria_id) ?? zeros();
    m[r.mes - 1]! += r.valor_cents;
    realizado.set(r.categoria_id, m);
  }
  for (const p of resumo.previsto) {
    const m = previsto.get(p.categoria_id) ?? zeros();
    m[p.mes - 1]! += p.valor_cents;
    previsto.set(p.categoria_id, m);
  }

  const linha = (c: ResumoAnual["categorias"][number]): LinhaDre => {
    const meses = realizado.get(c.id) ?? zeros();
    const prev = previsto.get(c.id) ?? zeros();
    return { id: c.id, codigo: c.codigo, nome: c.nome, meses, total: soma(meses), previsto: prev, totalPrevisto: soma(prev) };
  };

  // Categoria inativa só aparece se teve movimento ou orçamento no ano.
  const relevante = (l: LinhaDre, ativa: boolean) => ativa || l.total !== 0 || l.totalPrevisto !== 0;

  const grupos: GrupoDre[] = resumo.categorias
    .filter((c) => c.parent_id === null)
    .map((g) => {
      const filhas = resumo.categorias
        .filter((c) => c.parent_id === g.id)
        .map((c) => ({ l: linha(c), ativa: c.ativa }))
        .filter(({ l, ativa }) => relevante(l, ativa))
        .map(({ l }) => l);
      // Lançamento direto no grupo (sem subcategoria) também conta no grupo.
      const proprio = linha(g);
      const meses = filhas.reduce((acc, f) => somar(acc, f.meses), proprio.meses);
      const prev = filhas.reduce((acc, f) => somar(acc, f.previsto), proprio.previsto);
      const grupo: GrupoDre = {
        ...proprio,
        tipo: g.tipo,
        natureza: g.natureza,
        filhas,
        meses,
        total: soma(meses),
        previsto: prev,
        totalPrevisto: soma(prev),
      };
      return { grupo, ativa: g.ativa };
    })
    .filter(({ grupo, ativa }) => ativa || grupo.total !== 0 || grupo.totalPrevisto !== 0 || grupo.filhas.length > 0)
    .map(({ grupo }) => grupo);

  const receitas = grupos.filter((g) => g.tipo === "receita");
  const despesas = grupos.filter((g) => g.tipo === "despesa");
  const totalReceitas = receitas.reduce((acc, g) => somar(acc, g.meses), semCategoria.receita);
  const totalDespesas = despesas.reduce((acc, g) => somar(acc, g.meses), semCategoria.despesa);

  return {
    receitas,
    despesas,
    totalReceitas,
    totalDespesas,
    resultado: totalReceitas.map((v, i) => v - (totalDespesas[i] ?? 0)),
    semCategoria,
  };
}

export const somaMeses = soma;
