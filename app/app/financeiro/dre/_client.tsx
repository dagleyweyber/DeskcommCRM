"use client";
import { Fragment, useMemo, useState } from "react";

import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { useResumoAnual } from "@/hooks/financeiro/useFinanceiro";
import { baixarArquivo, centsParaPlanilha, paraCsv } from "@/lib/financeiro/csv";
import { montarDre, somaMeses, type GrupoDre, type Meses } from "@/lib/financeiro/dre";
import type { Regime } from "@/lib/financeiro";
import { DownloadSimple } from "@/lib/ui/icons";

import { MESES_CURTOS, hojeIso } from "../_comum";

const fmt = (cents: number) =>
  cents === 0 ? "—" : (cents / 100).toLocaleString("pt-BR", { minimumFractionDigits: 0, maximumFractionDigits: 0 });

const pct = (parte: number, todo: number) => (todo ? `${((parte / todo) * 100).toFixed(1).replace(".", ",")}%` : "—");

function Linha({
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
          {fmt(v)}
        </td>
      ))}
      <td className={`px-2 py-1 text-right font-mono font-semibold ${total < 0 ? "text-red-600" : ""}`}>{fmt(total)}</td>
      <td className="px-2 py-1 text-right font-mono text-xs text-muted-foreground">{pct(total, base)}</td>
    </tr>
  );
}

export function DreClient() {
  const anoAtual = Number(hojeIso().slice(0, 4));
  const [ano, setAno] = useState(anoAtual);
  const [regime, setRegime] = useState<Regime>("caixa");
  const [abertos, setAbertos] = useState<Set<string>>(new Set());
  const { data, isLoading, error } = useResumoAnual(ano, regime);
  const dre = useMemo(() => (data?.data ? montarDre(data.data) : null), [data]);

  const alternar = (id: string) =>
    setAbertos((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });

  function exportar() {
    if (!dre) return;
    const linha = (rotulo: string, m: Meses) => [rotulo, ...m.map(centsParaPlanilha), centsParaPlanilha(somaMeses(m))];
    const grupoLinhas = (g: GrupoDre) => [
      linha(`${g.codigo} ${g.nome}`, g.meses),
      ...g.filhas.map((f) => linha(`   ${f.codigo} ${f.nome}`, f.meses)),
    ];
    baixarArquivo(
      `dre-${ano}-${regime}.csv`,
      paraCsv([
        [`DRE ${ano} — regime de ${regime === "caixa" ? "caixa" : "competência"}`],
        ["Conta", ...MESES_CURTOS, "Total"],
        ...dre.receitas.flatMap(grupoLinhas),
        ...(somaMeses(dre.semCategoria.receita) ? [linha("Receitas sem categoria", dre.semCategoria.receita)] : []),
        linha("TOTAL RECEITAS", dre.totalReceitas),
        ...dre.despesas.flatMap(grupoLinhas),
        ...(somaMeses(dre.semCategoria.despesa) ? [linha("Despesas sem categoria", dre.semCategoria.despesa)] : []),
        linha("TOTAL DESPESAS", dre.totalDespesas),
        linha("RESULTADO", dre.resultado),
      ]),
    );
  }

  const base = dre ? somaMeses(dre.totalReceitas) : 0;

  const grupos = (lista: GrupoDre[]) =>
    lista.map((g) => (
      <Fragment key={g.id}>
        <Linha
          rotulo={`${g.filhas.length ? (abertos.has(g.id) ? "▾" : "▸") : " "} ${g.codigo} ${g.nome}`}
          meses={g.meses}
          base={base}
          onClick={g.filhas.length ? () => alternar(g.id) : undefined}
        />
        {abertos.has(g.id) &&
          g.filhas.map((f) => <Linha key={f.id} rotulo={`${f.codigo} ${f.nome}`} meses={f.meses} base={base} recuo />)}
      </Fragment>
    ));

  return (
    <>
      <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-xl font-semibold">DRE</h1>
          <p className="text-sm text-muted-foreground">
            {regime === "caixa"
              ? "Regime de caixa: o que foi efetivamente pago e recebido, pelo mês do pagamento."
              : "Regime de competência: pagos e pendentes, pelo mês a que se referem."}{" "}
            Valores em reais.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 print:hidden">
          <Select value={String(ano)} onValueChange={(v) => setAno(Number(v))}>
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
          <Select value={regime} onValueChange={(v) => setRegime(v as Regime)}>
            <SelectTrigger className="w-40">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="caixa">Regime de caixa</SelectItem>
              <SelectItem value="competencia">Regime de competência</SelectItem>
            </SelectContent>
          </Select>
          <Button variant="outline" onClick={() => setAbertos(new Set(dre ? [...dre.receitas, ...dre.despesas].map((g) => g.id) : []))}>
            Abrir tudo
          </Button>
          <Button variant="outline" onClick={exportar} disabled={!dre}>
            <DownloadSimple size={16} aria-hidden /> CSV para o contador
          </Button>
          <Button variant="outline" onClick={() => window.print()} disabled={!dre}>
            Imprimir / PDF
          </Button>
        </div>
      </div>

      {error ? (
        <p className="text-sm text-destructive">Não foi possível carregar: {(error as Error).message}</p>
      ) : isLoading || !dre ? (
        <Skeleton className="h-96 w-full" />
      ) : (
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
                <Linha rotulo="  Receitas sem categoria" meses={dre.semCategoria.receita} base={base} classe="text-amber-700" />
              )}
              <Linha
                rotulo="TOTAL RECEITAS"
                meses={dre.totalReceitas}
                base={base}
                classe="bg-emerald-50 font-semibold dark:bg-emerald-950"
              />
              {grupos(dre.despesas)}
              {somaMeses(dre.semCategoria.despesa) !== 0 && (
                <Linha rotulo="  Despesas sem categoria" meses={dre.semCategoria.despesa} base={base} classe="text-amber-700" />
              )}
              <Linha rotulo="TOTAL DESPESAS" meses={dre.totalDespesas} base={base} classe="bg-red-50 font-semibold dark:bg-red-950" />
              <Linha rotulo="RESULTADO" meses={dre.resultado} base={base} classe="bg-muted font-bold" />
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
