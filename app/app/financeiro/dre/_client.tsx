"use client";
import { useMemo, useState } from "react";

import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useResumoAnual } from "@/hooks/financeiro/useFinanceiro";
import { baixarArquivo, paraCsv } from "@/lib/financeiro/csv";
import { montarDre } from "@/lib/financeiro/dre";
import type { Regime } from "@/lib/financeiro";
import { DownloadSimple } from "@/lib/ui/icons";

import { hojeIso } from "../_comum";
import { SeletoresPeriodo, TabelaDre, linhasCsvDre, textoRegime, useGruposAbertos } from "../_tabela-dre";

export function DreClient() {
  const [ano, setAno] = useState(() => Number(hojeIso().slice(0, 4)));
  const [regime, setRegime] = useState<Regime>("caixa");
  const { abertos, alternar, abrirTodos } = useGruposAbertos();
  const { data, isLoading, error } = useResumoAnual(ano, regime);
  const dre = useMemo(() => (data?.data ? montarDre(data.data) : null), [data]);

  function exportar() {
    if (!dre) return;
    const titulo = `DRE ${ano} — regime de ${regime === "caixa" ? "caixa" : "competência"}`;
    baixarArquivo(`dre-${ano}-${regime}.csv`, paraCsv(linhasCsvDre(titulo, dre)));
  }

  return (
    <>
      <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-xl font-semibold">DRE</h1>
          <p className="text-sm text-muted-foreground">{textoRegime(regime)} Valores em reais.</p>
        </div>
        <div className="flex flex-wrap items-center gap-2 print:hidden">
          <SeletoresPeriodo ano={ano} onAno={setAno} regime={regime} onRegime={setRegime} />
          <Button variant="outline" onClick={() => abrirTodos(dre)}>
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
        <TabelaDre dre={dre} abertos={abertos} alternar={alternar} />
      )}
    </>
  );
}
