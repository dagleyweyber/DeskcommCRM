"use client";
/**
 * Consolidado da rede (F5): as lojas lado a lado, a DRE da rede e a
 * conciliação intercompany. Os cálculos são de lib/financeiro/consolidado.ts.
 */
import { useMemo, useState } from "react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useConsolidadoRede, useRedesVisiveis } from "@/hooks/financeiro/useFinanceiro";
import { conciliar, paraResumoAnual, porLoja, ranking, type LinhaLoja } from "@/lib/financeiro/consolidado";
import { baixarArquivo, centsParaPlanilha, paraCsv } from "@/lib/financeiro/csv";
import { montarDre } from "@/lib/financeiro/dre";
import type { ConsolidadoRedeBruto, Regime } from "@/lib/financeiro";
import { formatCentsBRL } from "@/lib/money";
import { DownloadSimple, Storefront } from "@/lib/ui/icons";

import { CardValor, MESES_CURTOS, dataFmt, hojeIso } from "../_comum";
import { SeletoresPeriodo, TabelaDre, linhasCsvDre, textoRegime, useGruposAbertos } from "../_tabela-dre";

const TODAS = "todas";
const ANO = "ano";

const pctFmt = (v: number | null) => (v === null ? "—" : `${(v * 100).toFixed(1).replace(".", ",")}%`);

export function ConsolidadoRedeClient() {
  const redes = useRedesVisiveis();
  const lista = useMemo(() => redes.data?.data ?? [], [redes.data]);
  const [escolhida, setEscolhida] = useState<string | null>(null);
  const redeId = escolhida ?? lista[0]?.id ?? null;

  const [ano, setAno] = useState(() => Number(hojeIso().slice(0, 4)));
  const [regime, setRegime] = useState<Regime>("caixa");
  const { data, isLoading, error } = useConsolidadoRede(redeId, ano, regime);
  const bruto = data?.data ?? null;

  if (redes.isLoading) return <Skeleton className="h-96 w-full" />;
  if (redes.error) {
    return <p className="text-sm text-destructive">Não foi possível carregar: {(redes.error as Error).message}</p>;
  }
  if (lista.length === 0) return <SemAcesso />;

  return (
    <>
      <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-xl font-semibold">Consolidado da rede</h1>
          <p className="max-w-3xl text-sm text-muted-foreground">
            {textoRegime(regime)} O que uma unidade da rede paga a outra (royalties, fundo de marketing, produto da central)
            sai do consolidado: para a rede como um todo esse dinheiro não entrou nem saiu.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 print:hidden">
          {lista.length > 1 && (
            <Select value={redeId ?? ""} onValueChange={setEscolhida}>
              <SelectTrigger className="w-48">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {lista.map((r) => (
                  <SelectItem key={r.id} value={r.id}>
                    {r.nome}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
          <SeletoresPeriodo ano={ano} onAno={setAno} regime={regime} onRegime={setRegime} />
          <Button variant="outline" onClick={() => window.print()} disabled={!bruto}>
            Imprimir / PDF
          </Button>
        </div>
      </div>

      {error ? (
        <p className="text-sm text-destructive">Não foi possível carregar: {(error as Error).message}</p>
      ) : isLoading || !bruto ? (
        <Skeleton className="h-96 w-full" />
      ) : bruto.lojas.length === 0 ? (
        <p className="py-8 text-center text-sm text-muted-foreground">
          Nenhuma unidade de {bruto.rede.nome} usa o módulo financeiro neste ano.
        </p>
      ) : (
        <Conteudo bruto={bruto} />
      )}
    </>
  );
}

function SemAcesso() {
  return (
    <div className="mx-auto flex max-w-lg flex-col items-center gap-2 rounded-lg border bg-card p-10 text-center">
      <Storefront size={28} className="text-muted-foreground/60" aria-hidden />
      <p className="text-sm font-medium">Você não tem acesso ao consolidado de nenhuma rede</p>
      <p className="text-xs text-muted-foreground">
        Os números de uma unidade são só dela. Para ver a rede inteira, o administrador da plataforma precisa liberar o seu
        acesso em Redes de franquia.
      </p>
    </div>
  );
}

function Conteudo({ bruto }: { bruto: ConsolidadoRedeBruto }) {
  const [mes, setMes] = useState<string>(ANO);
  const mesNum = mes === ANO ? null : Number(mes);
  const { lojas, totais } = useMemo(() => porLoja(bruto, mesNum), [bruto, mesNum]);
  const nomeDe = useMemo(() => new Map(bruto.lojas.map((l) => [l.organization_id, l.nome])), [bruto]);
  const pares = useMemo(() => conciliar(bruto), [bruto]);
  const divergentes = pares.filter((p) => p.diferenca !== 0).length;
  const periodo = mesNum ? `${MESES_CURTOS[mesNum - 1]}/${bruto.ano}` : String(bruto.ano);

  return (
    <>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <CardValor
          titulo={`Receita da rede — ${periodo}`}
          valor={formatCentsBRL(totais.receita)}
          cor="text-emerald-600"
          detalhe={
            totais.eliminacaoReceita
              ? `${formatCentsBRL(totais.receitaBruta)} somando as unidades − ${formatCentsBRL(totais.eliminacaoReceita)} entre elas`
              : `${lojas.length} unidade${lojas.length === 1 ? "" : "s"}`
          }
        />
        <CardValor
          titulo={`Despesa da rede — ${periodo}`}
          valor={formatCentsBRL(totais.despesa)}
          cor="text-red-600"
          detalhe={
            totais.eliminacaoDespesa
              ? `${formatCentsBRL(totais.despesaBruta)} somando as unidades − ${formatCentsBRL(totais.eliminacaoDespesa)} entre elas`
              : undefined
          }
        />
        <CardValor
          titulo="Resultado consolidado"
          valor={formatCentsBRL(totais.resultado)}
          cor={totais.resultado >= 0 ? "text-emerald-600" : "text-red-600"}
        />
        <CardValor
          titulo="Margem da rede"
          valor={pctFmt(totais.margem)}
          detalhe={divergentes ? `${divergentes} diferença${divergentes === 1 ? "" : "s"} na conciliação` : undefined}
        />
      </div>

      <Tabs defaultValue="unidades">
        <TabsList className="print:hidden">
          <TabsTrigger value="unidades">Unidades</TabsTrigger>
          <TabsTrigger value="dre">DRE da rede</TabsTrigger>
          <TabsTrigger value="conciliacao">
            Entre unidades{divergentes ? ` (${divergentes})` : ""}
          </TabsTrigger>
        </TabsList>

        <TabsContent value="unidades" className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2 print:hidden">
            <Select value={mes} onValueChange={setMes}>
              <SelectTrigger className="w-36">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={ANO}>Ano todo</SelectItem>
                {MESES_CURTOS.map((m, i) => (
                  <SelectItem key={m} value={String(i + 1)}>
                    {m}/{bruto.ano}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Button variant="outline" onClick={() => exportarUnidades(bruto, lojas, totais, periodo)}>
              <DownloadSimple size={16} aria-hidden /> Exportar CSV
            </Button>
          </div>
          <TabelaUnidades lojas={lojas} totais={totais} />
        </TabsContent>

        <TabsContent value="dre">
          <DreDaRede bruto={bruto} />
        </TabsContent>

        <TabsContent value="conciliacao">
          <Conciliacao pares={pares} nomeDe={nomeDe} regime={bruto.regime} />
        </TabsContent>
      </Tabs>
    </>
  );
}

function TabelaUnidades({ lojas, totais }: { lojas: LinhaLoja[]; totais: ReturnType<typeof porLoja>["totais"] }) {
  const ordenadas = ranking(lojas);
  const temIntercompany = totais.eliminacaoReceita !== 0 || totais.eliminacaoDespesa !== 0;
  const temOrcamento = lojas.some((l) => l.previsto > 0);
  return (
    <div className="overflow-auto rounded-lg border">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead className="w-8">#</TableHead>
            <TableHead>Unidade</TableHead>
            <TableHead className="text-right">Receita</TableHead>
            <TableHead className="text-right">Despesa</TableHead>
            <TableHead className="text-right">Resultado</TableHead>
            <TableHead className="text-right">Margem</TableHead>
            <TableHead className="text-right">% da receita</TableHead>
            {temOrcamento && <TableHead className="text-right">Despesa × orçamento</TableHead>}
            {temIntercompany && <TableHead className="text-right">Entre unidades (rec. / desp.)</TableHead>}
          </TableRow>
        </TableHeader>
        <TableBody>
          {ordenadas.map((l, i) => (
            <TableRow key={l.organization_id}>
              <TableCell className="text-muted-foreground">{i + 1}</TableCell>
              <TableCell>
                <span className="font-medium">{l.nome}</span>{" "}
                {l.papel === "franchisor" && <Badge variant="info">central</Badge>}{" "}
                {l.saiu_em && <Badge variant="warning">saiu em {dataFmt(l.saiu_em)}</Badge>}
              </TableCell>
              <TableCell className="text-right font-mono">{formatCentsBRL(l.receita)}</TableCell>
              <TableCell className="text-right font-mono">{formatCentsBRL(l.despesa)}</TableCell>
              <TableCell className={`text-right font-mono ${l.resultado < 0 ? "text-red-600" : "text-emerald-600"}`}>
                {formatCentsBRL(l.resultado)}
              </TableCell>
              <TableCell className="text-right font-mono">{pctFmt(l.margem)}</TableCell>
              <TableCell className="text-right font-mono text-muted-foreground">{pctFmt(l.participacao)}</TableCell>
              {temOrcamento && (
                <TableCell className="text-right font-mono text-xs">
                  {l.previsto ? (
                    <span className={l.despesa > l.previsto ? "text-red-600" : "text-emerald-600"}>
                      {pctFmt(l.despesa / l.previsto)}
                    </span>
                  ) : (
                    "—"
                  )}
                </TableCell>
              )}
              {temIntercompany && (
                <TableCell className="text-right font-mono text-xs text-muted-foreground">
                  {formatCentsBRL(l.receitaIntercompany)} / {formatCentsBRL(l.despesaIntercompany)}
                </TableCell>
              )}
            </TableRow>
          ))}
          <TableRow className="bg-muted/40">
            <TableCell />
            <TableCell className="text-muted-foreground">Soma das unidades</TableCell>
            <TableCell className="text-right font-mono">{formatCentsBRL(totais.receitaBruta)}</TableCell>
            <TableCell className="text-right font-mono">{formatCentsBRL(totais.despesaBruta)}</TableCell>
            <TableCell className="text-right font-mono">{formatCentsBRL(totais.receitaBruta - totais.despesaBruta)}</TableCell>
            <TableCell colSpan={2 + (temOrcamento ? 1 : 0) + (temIntercompany ? 1 : 0)} />
          </TableRow>
          {temIntercompany && (
            <TableRow className="bg-muted/40">
              <TableCell />
              <TableCell className="text-muted-foreground">(−) Entre unidades da rede</TableCell>
              <TableCell className="text-right font-mono">−{formatCentsBRL(totais.eliminacaoReceita)}</TableCell>
              <TableCell className="text-right font-mono">−{formatCentsBRL(totais.eliminacaoDespesa)}</TableCell>
              <TableCell className="text-right font-mono">
                {formatCentsBRL(totais.eliminacaoDespesa - totais.eliminacaoReceita)}
              </TableCell>
              <TableCell colSpan={2 + (temOrcamento ? 1 : 0) + 1} />
            </TableRow>
          )}
          <TableRow className="bg-muted font-semibold">
            <TableCell />
            <TableCell>Consolidado da rede</TableCell>
            <TableCell className="text-right font-mono">{formatCentsBRL(totais.receita)}</TableCell>
            <TableCell className="text-right font-mono">{formatCentsBRL(totais.despesa)}</TableCell>
            <TableCell className={`text-right font-mono ${totais.resultado < 0 ? "text-red-600" : ""}`}>
              {formatCentsBRL(totais.resultado)}
            </TableCell>
            <TableCell className="text-right font-mono">{pctFmt(totais.margem)}</TableCell>
            <TableCell colSpan={1 + (temOrcamento ? 1 : 0) + (temIntercompany ? 1 : 0)} />
          </TableRow>
        </TableBody>
      </Table>
    </div>
  );
}

function DreDaRede({ bruto }: { bruto: ConsolidadoRedeBruto }) {
  const [loja, setLoja] = useState<string>(TODAS);
  const { abertos, alternar, abrirTodos } = useGruposAbertos();
  const dre = useMemo(
    () =>
      montarDre(
        paraResumoAnual(
          bruto,
          loja === TODAS ? { eliminar: true } : { eliminar: false, lojas: new Set([loja]) },
        ),
      ),
    [bruto, loja],
  );
  const nomeLoja = bruto.lojas.find((l) => l.organization_id === loja)?.nome;

  function exportar() {
    const quem = loja === TODAS ? `${bruto.rede.nome} (consolidado, sem valores entre unidades)` : nomeLoja;
    const titulo = `DRE ${bruto.ano} — ${quem} — regime de ${bruto.regime === "caixa" ? "caixa" : "competência"}`;
    baixarArquivo(`dre-rede-${bruto.ano}-${bruto.regime}.csv`, paraCsv(linhasCsvDre(titulo, dre)));
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2 print:hidden">
        <Select value={loja} onValueChange={setLoja}>
          <SelectTrigger className="w-64">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={TODAS}>Rede inteira (consolidado)</SelectItem>
            {bruto.lojas.map((l) => (
              <SelectItem key={l.organization_id} value={l.organization_id}>
                {l.nome}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Button variant="outline" onClick={() => abrirTodos(dre)}>
          Abrir tudo
        </Button>
        <Button variant="outline" onClick={exportar}>
          <DownloadSimple size={16} aria-hidden /> CSV
        </Button>
      </div>
      <p className="text-xs text-muted-foreground">
        {loja === TODAS
          ? "Soma das unidades sem os valores lançados entre elas. Subcategoria criada por uma unidade (fora do plano padrão) entra em “Outras subcategorias das unidades” do grupo."
          : `Números de ${nomeLoja}, incluindo o que ela pagou ou recebeu de outras unidades.`}
      </p>
      <TabelaDre dre={dre} abertos={abertos} alternar={alternar} />
    </div>
  );
}

function Conciliacao({
  pares,
  nomeDe,
  regime,
}: {
  pares: ReturnType<typeof conciliar>;
  nomeDe: Map<string, string>;
  regime: Regime;
}) {
  if (pares.length === 0) {
    return (
      <div className="rounded-lg border bg-card p-6 text-sm text-muted-foreground">
        <p className="font-medium text-foreground">Nenhum lançamento entre unidades neste ano.</p>
        <p className="mt-1">
          Ao lançar royalties, fundo de marketing ou compra da central, marque em Lançamentos qual é a outra unidade da
          rede. A unidade que paga lança a despesa; a que recebe lança a receita — cada uma no próprio financeiro.
        </p>
      </div>
    );
  }
  return (
    <div className="space-y-2">
      <p className="text-xs text-muted-foreground">
        O que uma unidade lançou como pago a outra precisa bater com o que a outra lançou como recebido.
        {regime === "caixa" ? " No regime de caixa, pagamento num mês e recebimento no outro aparecem como diferença até os dois caírem no mesmo ano." : ""}
      </p>
      <div className="overflow-auto rounded-lg border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Quem paga</TableHead>
              <TableHead>Quem recebe</TableHead>
              <TableHead className="text-right">Despesa lançada</TableHead>
              <TableHead className="text-right">Receita lançada</TableHead>
              <TableHead className="text-right">Diferença</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {pares.map((p) => (
              <TableRow key={`${p.pagador}>${p.recebedor}`}>
                <TableCell>{nomeDe.get(p.pagador) ?? "—"}</TableCell>
                <TableCell>{nomeDe.get(p.recebedor) ?? "—"}</TableCell>
                <TableCell className="text-right font-mono">{formatCentsBRL(p.despesa)}</TableCell>
                <TableCell className="text-right font-mono">{formatCentsBRL(p.receita)}</TableCell>
                <TableCell className="text-right">
                  {p.diferenca === 0 ? (
                    <Badge variant="success">confere</Badge>
                  ) : (
                    <span className="font-mono text-amber-700">{formatCentsBRL(p.diferenca)}</span>
                  )}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    </div>
  );
}

function exportarUnidades(
  bruto: ConsolidadoRedeBruto,
  lojas: LinhaLoja[],
  totais: ReturnType<typeof porLoja>["totais"],
  periodo: string,
) {
  const pctCsv = (v: number | null) => (v === null ? "" : (v * 100).toFixed(1).replace(".", ","));
  const linhas: string[][] = [
    [`${bruto.rede.nome} — unidades — ${periodo} — regime de ${bruto.regime === "caixa" ? "caixa" : "competência"}`],
    ["Unidade", "Receita", "Despesa", "Resultado", "Margem %", "% da receita", "Receita entre unidades", "Despesa entre unidades"],
    ...ranking(lojas).map((l) => [
      l.nome,
      centsParaPlanilha(l.receita),
      centsParaPlanilha(l.despesa),
      centsParaPlanilha(l.resultado),
      pctCsv(l.margem),
      pctCsv(l.participacao),
      centsParaPlanilha(l.receitaIntercompany),
      centsParaPlanilha(l.despesaIntercompany),
    ]),
    ["Soma das unidades", centsParaPlanilha(totais.receitaBruta), centsParaPlanilha(totais.despesaBruta)],
    ["(-) Entre unidades", centsParaPlanilha(-totais.eliminacaoReceita), centsParaPlanilha(-totais.eliminacaoDespesa)],
    [
      "Consolidado da rede",
      centsParaPlanilha(totais.receita),
      centsParaPlanilha(totais.despesa),
      centsParaPlanilha(totais.resultado),
      pctCsv(totais.margem),
    ],
  ];
  baixarArquivo(`rede-unidades-${bruto.ano}.csv`, paraCsv(linhas));
}
