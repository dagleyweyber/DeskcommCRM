"use client";
/** Tabela da DRE (grupos × meses) — usada pela DRE da empresa e pela da rede. */
import { Fragment, useState } from "react";

import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { centsParaPlanilha } from "@/lib/financeiro/csv";
import { somaMeses, type Dre, type GrupoDre, type Meses } from "@/lib/financeiro/dre";
import type { Regime } from "@/lib/financeiro";

import { MESES_CURTOS, hojeIso } from "./_comum";

/** Reais inteiros; zero vira traço para a tabela respirar. */
export const fmtReais = (cents: number) =>
  cents === 0 ? "—" : (cents / 100).toLocaleString("pt-BR", { minimumFractionDigits: 0, maximumFractionDigits: 0 });

export const pct = (parte: number, todo: number) =>
  todo ? `${((parte / todo) * 100).toFixed(1).replace(".", ",")}%` : "—";

export function useGruposAbertos() {
  const [abertos, setAbertos] = useState<Set<string>>(new Set());
  const alternar = (id: string) =>
    setAbertos((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  const abrirTodos = (dre: Dre | null) =>
    setAbertos(new Set(dre ? [...dre.receitas, ...dre.despesas].map((g) => g.id) : []));
  return { abertos, alternar, abrirTodos };
}

export function LinhaDre({
  rotulo,
  meses,
  base,
  classe,
  onClick,
  recuo,
}: {
  rotulo: string;
  meses: Meses;
  /** Receita total do ano, para a coluna "% receita". */
  base: number;
  classe?: string;
  onClick?: () => void;
  recuo?: boolean;
}) {
  const total = somaMeses(meses);
  return (
    <tr className={`border-b ${classe ?? ""} ${onClick ? "cursor-pointer hover:bg-accent/40" : ""}`} onClick={onClick}>
      <td className={`sticky left-0 z-10 whitespace-nowrap bg-card px-2 py-1 ${recuo ? "pl-6 text-muted-foreground" : ""}`}>
        {rotulo}
      </td>
      {meses.map((v, i) => (
        <td key={i} className={`px-2 py-1 text-right font-mono ${v < 0 ? "text-red-600" : ""}`}>
          {fmtReais(v)}
        </td>
      ))}
      <td className={`px-2 py-1 text-right font-mono font-semibold ${total < 0 ? "text-red-600" : ""}`}>{fmtReais(total)}</td>
      <td className="px-2 py-1 text-right font-mono text-xs text-muted-foreground">{pct(total, base)}</td>
    </tr>
  );
}

export function TabelaDre({
  dre,
  abertos,
  alternar,
}: {
  dre: Dre;
  abertos: ReadonlySet<string>;
  alternar: (id: string) => void;
}) {
  const base = somaMeses(dre.totalReceitas);
  const grupos = (lista: GrupoDre[]) =>
    lista.map((g) => (
      <Fragment key={g.id}>
        <LinhaDre
          rotulo={`${g.filhas.length ? (abertos.has(g.id) ? "▾" : "▸") : " "} ${g.codigo} ${g.nome}`}
          meses={g.meses}
          base={base}
          onClick={g.filhas.length ? () => alternar(g.id) : undefined}
        />
        {abertos.has(g.id) &&
          g.filhas.map((f) => <LinhaDre key={f.id} rotulo={`${f.codigo} ${f.nome}`} meses={f.meses} base={base} recuo />)}
      </Fragment>
    ));

  return (
    <div className="overflow-auto rounded-lg border bg-card">
      <table className="w-full text-sm">
        <thead>
          <tr className="border-b bg-muted/40 text-xs text-muted-foreground">
            <th className="sticky left-0 z-10 bg-muted px-2 py-2 text-left">Conta</th>
            {MESES_CURTOS.map((m) => (
              <th key={m} className="px-2 py-2 text-right">
                {m}
              </th>
            ))}
            <th className="px-2 py-2 text-right">Total</th>
            <th className="px-2 py-2 text-right">% receita</th>
          </tr>
        </thead>
        <tbody>
          {grupos(dre.receitas)}
          {somaMeses(dre.semCategoria.receita) !== 0 && (
            <LinhaDre rotulo="  Receitas sem categoria" meses={dre.semCategoria.receita} base={base} classe="text-amber-700" />
          )}
          <LinhaDre
            rotulo="TOTAL RECEITAS"
            meses={dre.totalReceitas}
            base={base}
            classe="bg-emerald-50 font-semibold dark:bg-emerald-950"
          />
          {grupos(dre.despesas)}
          {somaMeses(dre.semCategoria.despesa) !== 0 && (
            <LinhaDre rotulo="  Despesas sem categoria" meses={dre.semCategoria.despesa} base={base} classe="text-amber-700" />
          )}
          <LinhaDre rotulo="TOTAL DESPESAS" meses={dre.totalDespesas} base={base} classe="bg-red-50 font-semibold dark:bg-red-950" />
          <LinhaDre rotulo="RESULTADO" meses={dre.resultado} base={base} classe="bg-muted font-bold" />
        </tbody>
      </table>
    </div>
  );
}

/** Linhas da DRE em CSV (o mesmo formato para a DRE da empresa e da rede). */
export function linhasCsvDre(titulo: string, dre: Dre): string[][] {
  const linha = (rotulo: string, m: Meses) => [rotulo, ...m.map(centsParaPlanilha), centsParaPlanilha(somaMeses(m))];
  const grupoLinhas = (g: GrupoDre) => [
    linha(`${g.codigo} ${g.nome}`, g.meses),
    ...g.filhas.map((f) => linha(`   ${f.codigo} ${f.nome}`, f.meses)),
  ];
  return [
    [titulo],
    ["Conta", ...MESES_CURTOS, "Total"],
    ...dre.receitas.flatMap(grupoLinhas),
    ...(somaMeses(dre.semCategoria.receita) ? [linha("Receitas sem categoria", dre.semCategoria.receita)] : []),
    linha("TOTAL RECEITAS", dre.totalReceitas),
    ...dre.despesas.flatMap(grupoLinhas),
    ...(somaMeses(dre.semCategoria.despesa) ? [linha("Despesas sem categoria", dre.semCategoria.despesa)] : []),
    linha("TOTAL DESPESAS", dre.totalDespesas),
    linha("RESULTADO", dre.resultado),
  ];
}

export function SeletoresPeriodo({
  ano,
  onAno,
  regime,
  onRegime,
}: {
  ano: number;
  onAno: (a: number) => void;
  regime: Regime;
  onRegime: (r: Regime) => void;
}) {
  const anoAtual = Number(hojeIso().slice(0, 4));
  return (
    <>
      <Select value={String(ano)} onValueChange={(v) => onAno(Number(v))}>
        <SelectTrigger className="w-24">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {[anoAtual + 1, anoAtual, anoAtual - 1, anoAtual - 2].map((a) => (
            <SelectItem key={a} value={String(a)}>
              {a}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <Select value={regime} onValueChange={(v) => onRegime(v as Regime)}>
        <SelectTrigger className="w-40">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="caixa">Regime de caixa</SelectItem>
          <SelectItem value="competencia">Regime de competência</SelectItem>
        </SelectContent>
      </Select>
    </>
  );
}

export const textoRegime = (regime: Regime) =>
  regime === "caixa"
    ? "Regime de caixa: o que foi efetivamente pago e recebido, pelo mês do pagamento."
    : "Regime de competência: pagos e pendentes, pelo mês a que se referem.";
