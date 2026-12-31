"use client";
/**
 * Painel executivo (F3): a DRE reorganizada em receita → margem de
 * contribuição → EBITDA → lucro → geração de caixa, com orçado × realizado,
 * comparação com o ano anterior, evolução mensal e ranking das unidades (quando
 * a pessoa tem acesso ao consolidado da rede). Cálculos em
 * lib/financeiro/executivo.ts.
 */
import { useTheme } from "next-themes";
import { useMemo, useState } from "react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useConsolidadoRede, useRedesVisiveis, useResumoAnual } from "@/hooks/financeiro/useFinanceiro";
import { baixarArquivo, centsParaPlanilha, paraCsv } from "@/lib/financeiro/csv";
import {
  LINHAS,
  desvios,
  executivoDaRede,
  indicadores,
  mesesDoPeriodo,
  montarExecutivo,
  rankingUnidades,
  serieMensal,
  temOrcamento,
  variacao,
  type Classe,
  type Executivo,
  type Indicadores,
  type LinhaRanking,
} from "@/lib/financeiro/executivo";
import type { ConsolidadoRedeBruto, Regime } from "@/lib/financeiro";
import { formatCentsBRL } from "@/lib/money";
import { DownloadSimple } from "@/lib/ui/icons";

import { CardValor, MESES_CURTOS, hojeIso } from "../_comum";
import { SeletoresPeriodo, textoRegime } from "../_tabela-dre";

const EMPRESA = "empresa";

const pctFmt = (v: number | null) => (v === null ? "—" : `${(v * 100).toFixed(1).replace(".", ",")}%`);
const varFmt = (v: number | null) =>
  v === null ? "—" : `${v > 0 ? "+" : ""}${(v * 100).toFixed(1).replace(".", ",")}%`;

/** Cores das duas séries do gráfico (paleta validada para daltonismo, claro e escuro). */
const CORES = {
  light: { receita: "#257de0", ebitda: "#f47230" },
  dark: { receita: "#338ced", ebitda: "#e76624" },
};

export function PainelExecutivoClient() {
  const anoAtual = Number(hojeIso().slice(0, 4));
  const mesHoje = Number(hojeIso().slice(5, 7));
  const [ano, setAno] = useState(anoAtual);
  const [regime, setRegime] = useState<Regime>("caixa");
  const [mesEscolhido, setMesEscolhido] = useState<number | null>(null);
  const mes = mesEscolhido ?? (ano === anoAtual ? mesHoje : 12);
  const [acumulado, setAcumulado] = useState(false);
  const [escopo, setEscopo] = useState(EMPRESA);

  const redes = useRedesVisiveis();
  const listaRedes = redes.data?.data ?? [];
  const redeId = escopo === EMPRESA ? null : escopo;

  // Empresa: resumo do ano e do anterior. Rede: consolidado do ano e do anterior.
  // Os hooks da rede ficam desligados com redeId nulo.
  const resumo = useResumoAnual(ano, regime);
  const resumoAnterior = useResumoAnual(ano - 1, regime);
  const rede = useConsolidadoRede(redeId, ano, regime);
  const redeAnterior = useConsolidadoRede(redeId, ano - 1, regime);

  const atual = redeId ? rede : resumo;
  const anterior = redeId ? redeAnterior : resumoAnterior;

  const exec = useMemo<Executivo | null>(() => {
    if (redeId) return rede.data?.data ? executivoDaRede(rede.data.data) : null;
    return resumo.data?.data ? montarExecutivo(resumo.data.data) : null;
  }, [redeId, rede.data, resumo.data]);
  const execAnterior = useMemo<Executivo | null>(() => {
    if (redeId) return redeAnterior.data?.data ? executivoDaRede(redeAnterior.data.data) : null;
    return resumoAnterior.data?.data ? montarExecutivo(resumoAnterior.data.data) : null;
  }, [redeId, redeAnterior.data, resumoAnterior.data]);

  const meses = mesesDoPeriodo(mes, acumulado);
  const periodo = acumulado ? `Jan–${MESES_CURTOS[mes - 1]}/${ano}` : `${MESES_CURTOS[mes - 1]}/${ano}`;
  const nomeEscopo = redeId ? (listaRedes.find((r) => r.id === redeId)?.nome ?? "Rede") : "Esta empresa";

  function exportar() {
    if (!exec) return;
    const ind = indicadores(exec.realizado, meses);
    const prev = indicadores(exec.previsto, meses);
    const ant = execAnterior ? indicadores(execAnterior.realizado, meses) : null;
    const linhas: (string | number)[][] = [
      [`Painel executivo — ${nomeEscopo} — ${periodo} — regime de ${regime === "caixa" ? "caixa" : "competência"}`],
      [],
      ["Linha", "Realizado", "% receita", "Orçado", "Desvio", `${ano - 1}`],
      ...LINHAS.map((l) => [
        l.rotulo,
        centsParaPlanilha(ind[l.chave] as number),
        pctFmt(ind.receitaBruta ? (ind[l.chave] as number) / ind.receitaBruta : null),
        centsParaPlanilha(prev[l.chave] as number),
        centsParaPlanilha((ind[l.chave] as number) - (prev[l.chave] as number)),
        ant ? centsParaPlanilha(ant[l.chave] as number) : "",
      ]),
    ];
    baixarArquivo(`painel-executivo-${ano}-${String(mes).padStart(2, "0")}${acumulado ? "-acumulado" : ""}.csv`, paraCsv(linhas));
  }

  return (
    <>
      <div className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
        <div>
          <h1 className="text-xl font-semibold">Painel executivo</h1>
          <p className="max-w-3xl text-sm text-muted-foreground">
            {textoRegime(regime)} EBITDA = resultado antes de juros, amortização de empréstimos, investimentos e retirada de
            sócios. Percentuais sobre a receita bruta.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 print:hidden">
          {listaRedes.length > 0 && (
            <Select value={escopo} onValueChange={setEscopo}>
              <SelectTrigger className="w-48" aria-label="Empresa ou rede">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={EMPRESA}>Esta empresa</SelectItem>
                {listaRedes.map((r) => (
                  <SelectItem key={r.id} value={r.id}>
                    Rede: {r.nome}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
          <SeletoresPeriodo ano={ano} onAno={setAno} regime={regime} onRegime={setRegime} />
          <Select value={String(mes)} onValueChange={(v) => setMesEscolhido(Number(v))}>
            <SelectTrigger className="w-24" aria-label="Mês">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {MESES_CURTOS.map((m, i) => (
                <SelectItem key={m} value={String(i + 1)}>
                  {m}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Select value={acumulado ? "acumulado" : "mes"} onValueChange={(v) => setAcumulado(v === "acumulado")}>
            <SelectTrigger className="w-44" aria-label="Visão">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="mes">Só o mês</SelectItem>
              <SelectItem value="acumulado">Acumulado no ano</SelectItem>
            </SelectContent>
          </Select>
          <Button variant="outline" onClick={exportar} disabled={!exec}>
            <DownloadSimple size={16} aria-hidden /> CSV
          </Button>
          <Button variant="outline" onClick={() => window.print()} disabled={!exec}>
            Imprimir / PDF
          </Button>
        </div>
      </div>

      {atual.error ? (
        <p className="text-sm text-destructive">Não foi possível carregar: {(atual.error as Error).message}</p>
      ) : atual.isLoading || !exec ? (
        <Skeleton className="h-96 w-full" />
      ) : (
        <Conteudo
          exec={exec}
          execAnterior={anterior.isLoading ? null : execAnterior}
          meses={meses}
          mes={mes}
          acumulado={acumulado}
          periodo={periodo}
          bruto={redeId ? (rede.data?.data ?? null) : null}
        />
      )}
    </>
  );
}

function Conteudo({
  exec,
  execAnterior,
  meses,
  mes,
  acumulado,
  periodo,
  bruto,
}: {
  exec: Executivo;
  execAnterior: Executivo | null;
  meses: number[];
  mes: number;
  acumulado: boolean;
  periodo: string;
  bruto: ConsolidadoRedeBruto | null;
}) {
  const ind = indicadores(exec.realizado, meses);
  const prev = indicadores(exec.previsto, meses);
  const ant = execAnterior ? indicadores(execAnterior.realizado, meses) : null;
  // Mês anterior: só na visão do mês. Janeiro compara com dezembro do ano anterior.
  const mesAnterior: Indicadores | null = acumulado
    ? null
    : mes > 1
      ? indicadores(exec.realizado, [mes - 2])
      : execAnterior
        ? indicadores(execAnterior.realizado, [11])
        : null;
  const comOrcamento = temOrcamento(exec);
  const semMovimento = ind.receitaBruta === 0 && ind.geracaoCaixa === 0 && ind.despesasOperacionais === 0;

  const comparacoes = (atualV: number, f: (i: Indicadores) => number) =>
    [
      mesAnterior ? `${varFmt(variacao(atualV, f(mesAnterior)))} vs mês anterior` : null,
      ant ? `${varFmt(variacao(atualV, f(ant)))} vs ${exec.ano - 1}` : null,
    ]
      .filter(Boolean)
      .join(" · ") || undefined;

  return (
    <>
      {semMovimento && (
        <p className="rounded-lg border border-dashed p-3 text-sm text-muted-foreground">
          Nenhum lançamento pago em {periodo}. No regime de caixa só entra o que foi pago; troque para competência para ver o
          que foi lançado no período.
        </p>
      )}

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
        <CardValor
          titulo={`Receita bruta — ${periodo}`}
          valor={formatCentsBRL(ind.receitaBruta)}
          detalhe={comparacoes(ind.receitaBruta, (i) => i.receitaBruta)}
        />
        <CardValor
          titulo="Margem de contribuição"
          valor={pctFmt(ind.margemContribuicaoPct)}
          detalhe={`${formatCentsBRL(ind.margemContribuicao)} depois de impostos e custos variáveis`}
        />
        <CardValor
          titulo="EBITDA"
          valor={formatCentsBRL(ind.ebitda)}
          cor={ind.ebitda >= 0 ? "text-emerald-600" : "text-red-600"}
          detalhe={[`Margem ${pctFmt(ind.margemEbitda)}`, comparacoes(ind.ebitda, (i) => i.ebitda)].filter(Boolean).join(" · ")}
        />
        <CardValor
          titulo="Lucro líquido"
          valor={formatCentsBRL(ind.lucroLiquido)}
          cor={ind.lucroLiquido >= 0 ? "text-emerald-600" : "text-red-600"}
          detalhe={`Margem ${pctFmt(ind.margemLiquida)} · juros de ${formatCentsBRL(ind.juros)}`}
        />
        <CardValor
          titulo="Geração de caixa"
          valor={formatCentsBRL(ind.geracaoCaixa)}
          cor={ind.geracaoCaixa >= 0 ? "text-emerald-600" : "text-red-600"}
          detalhe="Depois de amortizações, investimentos e retiradas (= resultado da DRE)"
        />
        <CardValor
          titulo="Ponto de equilíbrio"
          valor={ind.pontoEquilibrio === null ? "—" : formatCentsBRL(ind.pontoEquilibrio)}
          detalhe={
            ind.pontoEquilibrio === null
              ? "Sem margem de contribuição positiva no período"
              : ind.receitaBruta >= ind.pontoEquilibrio
                ? `Receita ${pctFmt(ind.receitaBruta / ind.pontoEquilibrio - 1)} acima do necessário para EBITDA zero`
                : `Faltaram ${formatCentsBRL(ind.pontoEquilibrio - ind.receitaBruta)} de receita para EBITDA zero`
          }
        />
      </div>

      <div className="grid grid-cols-1 gap-4 xl:grid-cols-5">
        <section className="xl:col-span-3">
          <h2 className="mb-2 text-sm font-semibold">Resultado — {periodo}</h2>
          <TabelaExecutiva ind={ind} prev={prev} ant={ant} anoAnterior={exec.ano - 1} comOrcamento={comOrcamento} />
        </section>
        <section className="xl:col-span-2">
          <h2 className="mb-2 text-sm font-semibold">Evolução em {exec.ano}</h2>
          <GraficoMensal exec={exec} />
        </section>
      </div>

      {comOrcamento && <TabelaDesvios exec={exec} meses={meses} periodo={periodo} />}

      {bruto && bruto.lojas.length > 0 && <RankingUnidades bruto={bruto} meses={meses} periodo={periodo} />}
    </>
  );
}

function TabelaExecutiva({
  ind,
  prev,
  ant,
  anoAnterior,
  comOrcamento,
}: {
  ind: Indicadores;
  prev: Indicadores;
  ant: Indicadores | null;
  anoAnterior: number;
  comOrcamento: boolean;
}) {
  return (
    <div className="overflow-auto rounded-lg border">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Linha</TableHead>
            <TableHead className="text-right">Realizado</TableHead>
            <TableHead className="text-right">% receita</TableHead>
            {comOrcamento && <TableHead className="text-right">Orçado</TableHead>}
            {ant && <TableHead className="text-right">{anoAnterior}</TableHead>}
          </TableRow>
        </TableHeader>
        <TableBody>
          {LINHAS.map((l) => {
            const v = ind[l.chave] as number;
            const destaque = l.chave === "ebitda";
            return (
              <TableRow key={l.chave} className={`${l.subtotal ? "font-semibold" : ""} ${destaque ? "bg-accent/30" : ""}`}>
                <TableCell className={l.subtotal ? "" : "pl-6 text-muted-foreground"}>
                  {l.sinal < 0 ? "(−) " : l.subtotal && l.chave !== "receitaBruta" ? "= " : ""}
                  {l.rotulo}
                </TableCell>
                <TableCell className={`text-right font-mono ${l.subtotal && v < 0 ? "text-red-600" : ""}`}>
                  {formatCentsBRL(v)}
                </TableCell>
                <TableCell className="text-right font-mono text-xs text-muted-foreground">
                  {pctFmt(ind.receitaBruta ? v / ind.receitaBruta : null)}
                </TableCell>
                {comOrcamento && (
                  <TableCell className="text-right font-mono text-muted-foreground">
                    {formatCentsBRL(prev[l.chave] as number)}
                  </TableCell>
                )}
                {ant && (
                  <TableCell className="text-right font-mono text-muted-foreground">
                    {formatCentsBRL(ant[l.chave] as number)}
                  </TableCell>
                )}
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </div>
  );
}

function GraficoMensal({ exec }: { exec: Executivo }) {
  const { resolvedTheme } = useTheme();
  const cores = resolvedTheme === "dark" ? CORES.dark : CORES.light;
  const [comoTabela, setComoTabela] = useState(false);
  const dados = serieMensal(exec).map((p) => ({ ...p, rotulo: MESES_CURTOS[p.mes - 1] }));
  const vazio = dados.every((p) => p.receitaLiquida === 0 && p.ebitda === 0);
  const nome = (k: string) => (k === "receitaLiquida" ? "Receita líquida" : "EBITDA");
  const mil = (cents: number) => `${Math.round(cents / 100_000).toLocaleString("pt-BR")} mil`;

  return (
    <div className="rounded-lg border bg-card p-3">
      {vazio ? (
        <p className="py-16 text-center text-sm text-muted-foreground">Sem movimento no ano.</p>
      ) : comoTabela ? (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Mês</TableHead>
              <TableHead className="text-right">Receita líquida</TableHead>
              <TableHead className="text-right">EBITDA</TableHead>
              <TableHead className="text-right">Margem</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {dados.map((p) => (
              <TableRow key={p.mes}>
                <TableCell>{p.rotulo}</TableCell>
                <TableCell className="text-right font-mono">{formatCentsBRL(p.receitaLiquida)}</TableCell>
                <TableCell className={`text-right font-mono ${p.ebitda < 0 ? "text-red-600" : ""}`}>
                  {formatCentsBRL(p.ebitda)}
                </TableCell>
                <TableCell className="text-right font-mono text-xs text-muted-foreground">{pctFmt(p.margemEbitda)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      ) : (
        <ResponsiveContainer width="100%" height={300}>
          <BarChart data={dados} margin={{ top: 8, right: 8, bottom: 0, left: 0 }} barGap={2}>
            <CartesianGrid vertical={false} strokeDasharray="3 3" className="stroke-border/50" />
            <XAxis dataKey="rotulo" tick={{ fontSize: 11 }} tickLine={false} axisLine={false} />
            <YAxis tick={{ fontSize: 11 }} tickLine={false} axisLine={false} width={56} tickFormatter={mil} />
            <ReferenceLine y={0} className="stroke-border" />
            <Tooltip
              formatter={(value, name) => [formatCentsBRL(Number(value)), nome(String(name))]}
              contentStyle={{ borderRadius: "8px", fontSize: "12px", border: "1px solid var(--color-border)" }}
              cursor={{ fillOpacity: 0.08 }}
            />
            <Legend formatter={(v) => nome(String(v))} wrapperStyle={{ fontSize: "12px" }} />
            <Bar dataKey="receitaLiquida" fill={cores.receita} radius={[4, 4, 0, 0]} maxBarSize={18} />
            <Bar dataKey="ebitda" fill={cores.ebitda} radius={[4, 4, 0, 0]} maxBarSize={18} />
          </BarChart>
        </ResponsiveContainer>
      )}
      {!vazio && (
        <div className="mt-1 flex justify-end print:hidden">
          <Button variant="ghost" size="sm" onClick={() => setComoTabela((v) => !v)}>
            {comoTabela ? "Ver gráfico" : "Ver como tabela"}
          </Button>
        </div>
      )}
    </div>
  );
}

function TabelaDesvios({ exec, meses, periodo }: { exec: Executivo; meses: number[]; periodo: string }) {
  const linhas = desvios(exec, meses);
  return (
    <section>
      <h2 className="mb-2 text-sm font-semibold">Orçado × realizado — {periodo}</h2>
      <div className="overflow-auto rounded-lg border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Linha</TableHead>
              <TableHead className="text-right">Orçado</TableHead>
              <TableHead className="text-right">Realizado</TableHead>
              <TableHead className="text-right">Desvio</TableHead>
              <TableHead className="text-right">Desvio %</TableHead>
              <TableHead />
            </TableRow>
          </TableHeader>
          <TableBody>
            {linhas.map((d) => (
              <TableRow key={d.classe}>
                <TableCell>{d.rotulo}</TableCell>
                <TableCell className="text-right font-mono text-muted-foreground">
                  {d.previsto ? formatCentsBRL(d.previsto) : "sem orçamento"}
                </TableCell>
                <TableCell className="text-right font-mono">{formatCentsBRL(d.realizado)}</TableCell>
                <TableCell className="text-right font-mono">{d.previsto ? formatCentsBRL(d.desvio) : "—"}</TableCell>
                <TableCell className="text-right font-mono">{varFmt(d.pct)}</TableCell>
                <TableCell className="text-right">
                  <SituacaoDesvio d={d} />
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    </section>
  );
}

function SituacaoDesvio({ d }: { d: { classe: Classe; favoravel: boolean | null; desvio: number } }) {
  if (d.favoravel === null) return null;
  if (d.desvio === 0) return <Badge variant="outline">no orçado</Badge>;
  return d.favoravel ? (
    <Badge variant="outline" className="border-emerald-600/40 text-emerald-700 dark:text-emerald-400">
      ✓ {d.classe === "receita" ? "acima do previsto" : "abaixo do previsto"}
    </Badge>
  ) : (
    <Badge variant="outline" className="border-red-600/40 text-red-700 dark:text-red-400">
      ! {d.classe === "receita" ? "abaixo do previsto" : "acima do previsto"}
    </Badge>
  );
}

function RankingUnidades({ bruto, meses, periodo }: { bruto: ConsolidadoRedeBruto; meses: number[]; periodo: string }) {
  const linhas: LinhaRanking[] = rankingUnidades(bruto, meses);
  const algumOrcamento = linhas.some((l) => l.desvioDespesa !== null);
  return (
    <section>
      <h2 className="mb-1 text-sm font-semibold">Ranking das unidades — {periodo}</h2>
      <p className="mb-2 text-xs text-muted-foreground">
        Pelo EBITDA. Cada unidade com os próprios números: royalties e o que paga à rede contam como custo dela.
      </p>
      <div className="overflow-auto rounded-lg border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="w-10">#</TableHead>
              <TableHead>Unidade</TableHead>
              <TableHead className="text-right">Receita bruta</TableHead>
              <TableHead className="text-right">Margem contrib.</TableHead>
              <TableHead className="text-right">EBITDA</TableHead>
              <TableHead className="text-right">Margem EBITDA</TableHead>
              <TableHead className="text-right">Lucro líquido</TableHead>
              {algumOrcamento && <TableHead className="text-right">Despesa vs orçado</TableHead>}
            </TableRow>
          </TableHeader>
          <TableBody>
            {linhas.map((l, i) => (
              <TableRow key={l.organization_id}>
                <TableCell className="font-mono text-muted-foreground">{i + 1}</TableCell>
                <TableCell>
                  {l.nome}
                  {l.saiu_em && (
                    <Badge variant="outline" className="ml-2">
                      saiu da rede
                    </Badge>
                  )}
                </TableCell>
                <TableCell className="text-right font-mono">{formatCentsBRL(l.ind.receitaBruta)}</TableCell>
                <TableCell className="text-right font-mono text-muted-foreground">{pctFmt(l.ind.margemContribuicaoPct)}</TableCell>
                <TableCell className={`text-right font-mono font-semibold ${l.ind.ebitda < 0 ? "text-red-600" : ""}`}>
                  {formatCentsBRL(l.ind.ebitda)}
                </TableCell>
                <TableCell className="text-right font-mono">{pctFmt(l.ind.margemEbitda)}</TableCell>
                <TableCell className={`text-right font-mono ${l.ind.lucroLiquido < 0 ? "text-red-600" : ""}`}>
                  {formatCentsBRL(l.ind.lucroLiquido)}
                </TableCell>
                {algumOrcamento && (
                  <TableCell
                    className={`text-right font-mono ${
                      l.desvioDespesa === null ? "text-muted-foreground" : l.desvioDespesa > 0 ? "text-red-600" : "text-emerald-600"
                    }`}
                  >
                    {l.desvioDespesa === null ? "sem orçamento" : varFmt(l.desvioDespesaPct)}
                  </TableCell>
                )}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    </section>
  );
}
