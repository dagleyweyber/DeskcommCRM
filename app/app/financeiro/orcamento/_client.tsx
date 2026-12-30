"use client";
import { Fragment, useMemo, useState } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { useResumoAnual, useSalvarOrcamento } from "@/hooks/financeiro/useFinanceiro";
import { montarDre, type GrupoDre, type LinhaDre } from "@/lib/financeiro/dre";
import type { PodeFinanceiro } from "@/lib/financeiro/pagina";
import type { Regime } from "@/lib/financeiro";
import { formatCentsBRL, parseReaisToCents } from "@/lib/money";

import { CardValor, MESES_CURTOS, mesAtual } from "../_comum";

const reaisCampo = (cents: number) => (cents ? (cents / 100).toFixed(2).replace(".", ",") : "");

function Barra({ realizado, previsto, despesa }: { realizado: number; previsto: number; despesa: boolean }) {
  if (!previsto) return <span className="text-xs text-muted-foreground">sem previsão</span>;
  const p = realizado / previsto;
  // Despesa acima do previsto é ruim; receita acima do previsto é bom.
  const ruim = despesa ? p > 1 : p < 1;
  return (
    <div className="flex items-center gap-2">
      <div className="h-2 w-24 overflow-hidden rounded bg-muted">
        <div className={`h-full ${ruim ? "bg-red-500" : "bg-emerald-500"}`} style={{ width: `${Math.min(p, 1) * 100}%` }} />
      </div>
      <span className={`text-xs font-mono ${ruim ? "text-red-600" : "text-muted-foreground"}`}>{Math.round(p * 100)}%</span>
    </div>
  );
}

export function OrcamentoClient({ pode }: { pode: PodeFinanceiro }) {
  const [mesRef, setMesRef] = useState(mesAtual);
  const [regime, setRegime] = useState<Regime>("caixa");
  const ano = Number(mesRef.slice(0, 4));
  const mes = Number(mesRef.slice(5, 7));
  const i = mes - 1;
  const { data, isLoading, error } = useResumoAnual(ano, regime);
  const dre = useMemo(() => (data?.data ? montarDre(data.data) : null), [data]);

  return (
    <>
      <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-xl font-semibold">Orçamento</h1>
          <p className="text-sm text-muted-foreground">
            Quanto se planejou gastar e receber em cada categoria, contra o que aconteceu.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Input type="month" value={mesRef} onChange={(e) => e.target.value && setMesRef(e.target.value)} className="w-40" />
          <Select value={regime} onValueChange={(v) => setRegime(v as Regime)}>
            <SelectTrigger className="w-44">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="caixa">Realizado por caixa</SelectItem>
              <SelectItem value="competencia">Realizado por competência</SelectItem>
            </SelectContent>
          </Select>
        </div>
      </div>

      {error ? (
        <p className="text-sm text-destructive">Não foi possível carregar: {(error as Error).message}</p>
      ) : isLoading || !dre ? (
        <Skeleton className="h-96 w-full" />
      ) : (
        <Tabela key={`${mesRef}-${regime}`} dre={dre} ano={ano} mes={mes} indice={i} pode={pode} />
      )}
    </>
  );
}

function Tabela({
  dre,
  ano,
  mes,
  indice,
  pode,
}: {
  dre: ReturnType<typeof montarDre>;
  ano: number;
  mes: number;
  indice: number;
  pode: PodeFinanceiro;
}) {
  const salvar = useSalvarOrcamento();
  const [rascunho, setRascunho] = useState<Record<string, string>>({});
  const [copiando, setCopiando] = useState(false);

  const prevDespesa = dre.despesas.reduce((a, g) => a + (g.previsto[indice] ?? 0), 0);
  const realDespesa = dre.totalDespesas[indice] ?? 0;
  const prevReceita = dre.receitas.reduce((a, g) => a + (g.previsto[indice] ?? 0), 0);
  const realReceita = dre.totalReceitas[indice] ?? 0;

  function gravar(linha: LinhaDre) {
    const texto = rascunho[linha.id];
    if (texto === undefined) return;
    const cents = texto.trim() === "" ? 0 : parseReaisToCents(texto);
    if (cents === null) {
      toast.error(`Valor inválido em ${linha.nome}`);
      return;
    }
    if (cents === (linha.previsto[indice] ?? 0)) return;
    salvar.mutate({ categoria_id: linha.id, ano, mes, previsto_cents: cents });
  }

  async function copiarMesAnterior() {
    const alvos = [...dre.despesas, ...dre.receitas]
      .flatMap((g) => g.filhas)
      .filter((f) => (f.previsto[indice - 1] ?? 0) > 0 && (f.previsto[indice] ?? 0) === 0);
    if (alvos.length === 0) {
      toast.info("Nada para copiar: o mês anterior não tem previsão em categoria vazia deste mês.");
      return;
    }
    setCopiando(true);
    try {
      for (const f of alvos) {
        await salvar.mutateAsync({ categoria_id: f.id, ano, mes, previsto_cents: f.previsto[indice - 1]! });
      }
      toast.success(`${alvos.length} categoria(s) copiada(s) de ${MESES_CURTOS[indice - 1]}.`);
    } finally {
      setCopiando(false);
    }
  }

  const linhaEditavel = (f: LinhaDre, despesa: boolean) => {
    const previsto = f.previsto[indice] ?? 0;
    const realizado = f.meses[indice] ?? 0;
    const diferenca = despesa ? previsto - realizado : realizado - previsto;
    return (
      <tr key={f.id} className="border-b">
        <td className="px-2 py-1 pl-6">
          <span className="font-mono text-xs text-muted-foreground">{f.codigo}</span> {f.nome}
        </td>
        <td className="px-2 py-1">
          {pode.gerenciar ? (
            <Input
              className="h-8 w-32 text-right font-mono"
              inputMode="decimal"
              value={rascunho[f.id] ?? reaisCampo(previsto)}
              placeholder="0,00"
              onChange={(e) => setRascunho((r) => ({ ...r, [f.id]: e.target.value }))}
              onBlur={() => gravar(f)}
              onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
            />
          ) : (
            <span className="font-mono">{formatCentsBRL(previsto)}</span>
          )}
        </td>
        <td className="px-2 py-1 text-right font-mono">{formatCentsBRL(realizado)}</td>
        <td className={`px-2 py-1 text-right font-mono ${previsto && diferenca < 0 ? "text-red-600" : ""}`}>
          {previsto ? formatCentsBRL(diferenca) : "—"}
        </td>
        <td className="px-2 py-1">
          <Barra realizado={realizado} previsto={previsto} despesa={despesa} />
        </td>
      </tr>
    );
  };

  const secao = (titulo: string, lista: GrupoDre[], despesa: boolean) => (
    <>
      <tr className="bg-muted/60">
        <td colSpan={5} className="px-2 py-1.5 text-xs font-semibold uppercase tracking-wide">
          {titulo}
        </td>
      </tr>
      {lista.map((g) => (
        <Fragment key={g.id}>
          <tr className="border-b bg-muted/20 font-medium">
            <td className="px-2 py-1">
              {g.codigo} {g.nome}
            </td>
            <td className="px-2 py-1 font-mono">{formatCentsBRL(g.previsto[indice] ?? 0)}</td>
            <td className="px-2 py-1 text-right font-mono">{formatCentsBRL(g.meses[indice] ?? 0)}</td>
            <td />
            <td className="px-2 py-1">
              <Barra realizado={g.meses[indice] ?? 0} previsto={g.previsto[indice] ?? 0} despesa={despesa} />
            </td>
          </tr>
          {g.filhas.map((f) => linhaEditavel(f, despesa))}
        </Fragment>
      ))}
    </>
  );

  return (
    <>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <CardValor
          titulo={`Despesas de ${MESES_CURTOS[indice]}`}
          valor={formatCentsBRL(realDespesa)}
          cor={prevDespesa && realDespesa > prevDespesa ? "text-red-600" : undefined}
          detalhe={prevDespesa ? `previsto ${formatCentsBRL(prevDespesa)}` : "sem previsão"}
        />
        <CardValor
          titulo={`Receitas de ${MESES_CURTOS[indice]}`}
          valor={formatCentsBRL(realReceita)}
          detalhe={prevReceita ? `previsto ${formatCentsBRL(prevReceita)}` : "sem previsão"}
        />
        <CardValor
          titulo="Resultado"
          valor={formatCentsBRL(realReceita - realDespesa)}
          cor={realReceita - realDespesa < 0 ? "text-red-600" : "text-emerald-600"}
          detalhe={prevReceita || prevDespesa ? `previsto ${formatCentsBRL(prevReceita - prevDespesa)}` : undefined}
        />
      </div>

      {pode.gerenciar && (
        <div className="flex items-center justify-between gap-2">
          <p className="text-xs text-muted-foreground">Digite o previsto e saia do campo (ou Enter) para gravar.</p>
          <Button variant="outline" size="sm" disabled={indice === 0 || copiando} onClick={copiarMesAnterior}>
            {copiando ? "Copiando..." : indice === 0 ? "Copiar do mês anterior (só dentro do ano)" : `Copiar previsões de ${MESES_CURTOS[indice - 1]}`}
          </Button>
        </div>
      )}

      <div className="overflow-auto rounded-lg border bg-card">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b text-xs text-muted-foreground">
              <th className="px-2 py-2 text-left">Categoria</th>
              <th className="px-2 py-2 text-left">Previsto</th>
              <th className="px-2 py-2 text-right">Realizado</th>
              <th className="px-2 py-2 text-right">Sobra / estouro</th>
              <th className="px-2 py-2 text-left">Uso</th>
            </tr>
          </thead>
          <tbody>
            {secao("Despesas", dre.despesas, true)}
            {secao("Receitas", dre.receitas, false)}
          </tbody>
        </table>
      </div>
    </>
  );
}
