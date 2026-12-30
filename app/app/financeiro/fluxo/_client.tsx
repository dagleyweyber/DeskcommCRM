"use client";
import { useMemo, useState } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useFluxoCaixa } from "@/hooks/financeiro/useFinanceiro";
import { baixarArquivo, centsParaPlanilha, paraCsv } from "@/lib/financeiro/csv";
import { acumularFluxo } from "@/lib/financeiro/fluxo";
import { DownloadSimple } from "@/lib/ui/icons";
import { formatCentsBRL } from "@/lib/money";

import { CardValor, dataFmt, hojeIso } from "../_comum";

function periodoPadrao() {
  const [a, m] = hojeIso().split("-").map(Number) as [number, number];
  const inicio = `${a}-${String(m).padStart(2, "0")}-01`;
  // Último dia do mês seguinte: dia 0 do mês m+2.
  const fimData = new Date(Date.UTC(a, m + 1, 0));
  return { inicio, fim: fimData.toISOString().slice(0, 10) };
}

const vazio = (v: number) => (v ? formatCentsBRL(v) : "—");

export function FluxoClient() {
  const [padrao] = useState(periodoPadrao);
  const [inicio, setInicio] = useState(padrao.inicio);
  const [fim, setFim] = useState(padrao.fim);
  const { data, isLoading, error } = useFluxoCaixa(inicio, fim);
  const fluxo = data?.data;
  const calc = useMemo(() => (fluxo ? acumularFluxo(fluxo) : null), [fluxo]);
  const hoje = hojeIso();

  function exportar() {
    if (!fluxo || !calc) return;
    baixarArquivo(
      `fluxo-de-caixa-${inicio}-a-${fim}.csv`,
      paraCsv([
        ["Dia", "Entradas", "Saídas", "Entradas previstas", "Saídas previstas", "Saldo realizado", "Saldo projetado"],
        ["Saldo inicial", "", "", "", "", centsParaPlanilha(fluxo.saldo_inicial_cents), centsParaPlanilha(fluxo.saldo_inicial_cents)],
        ...calc.linhas.map((l) => [
          dataFmt(l.dia),
          centsParaPlanilha(l.entradas),
          centsParaPlanilha(l.saidas),
          centsParaPlanilha(l.entradasPrevistas),
          centsParaPlanilha(l.saidasPrevistas),
          centsParaPlanilha(l.saldoRealizado),
          centsParaPlanilha(l.saldoProjetado),
        ]),
      ]),
    );
  }

  return (
    <>
      <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-xl font-semibold">Fluxo de caixa</h1>
          <p className="text-sm text-muted-foreground">
            O que já entrou e saiu (pela data de pagamento) e o que ainda vai entrar e sair (pelo vencimento).
          </p>
        </div>
        <div className="flex flex-wrap items-end gap-2">
          <div>
            <Label className="text-xs">De</Label>
            <Input type="date" value={inicio} onChange={(e) => e.target.value && setInicio(e.target.value)} className="w-40" />
          </div>
          <div>
            <Label className="text-xs">Até</Label>
            <Input type="date" value={fim} onChange={(e) => e.target.value && setFim(e.target.value)} className="w-40" />
          </div>
          <Button variant="outline" onClick={exportar} disabled={!calc}>
            <DownloadSimple size={16} aria-hidden /> Exportar CSV
          </Button>
        </div>
      </div>

      {fim < inicio ? (
        <p className="text-sm text-destructive">A data final é anterior à inicial.</p>
      ) : isLoading || !fluxo || !calc ? (
        error ? (
          <p className="text-sm text-destructive">Não foi possível carregar: {(error as Error).message}</p>
        ) : (
          <Skeleton className="h-64 w-full" />
        )
      ) : (
        <>
          {fluxo.vencidos.quantidade > 0 && (
            <div className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-700 dark:bg-amber-950 dark:text-amber-100">
              {fluxo.vencidos.quantidade} lançamento(s) vencido(s) e não baixado(s):{" "}
              {fluxo.vencidos.pagar_cents > 0 && <>{formatCentsBRL(fluxo.vencidos.pagar_cents)} a pagar</>}
              {fluxo.vencidos.pagar_cents > 0 && fluxo.vencidos.receber_cents > 0 && " e "}
              {fluxo.vencidos.receber_cents > 0 && <>{formatCentsBRL(fluxo.vencidos.receber_cents)} a receber</>}. Confira em
              Lançamentos.
            </div>
          )}

          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <CardValor titulo={`Saldo em ${dataFmt(inicio)}`} valor={formatCentsBRL(fluxo.saldo_inicial_cents)} />
            <CardValor
              titulo="Entradas"
              valor={formatCentsBRL(calc.totais.entradas)}
              cor="text-emerald-600"
              detalhe={calc.totais.entradasPrevistas ? `+ ${formatCentsBRL(calc.totais.entradasPrevistas)} previstas` : undefined}
            />
            <CardValor
              titulo="Saídas"
              valor={formatCentsBRL(calc.totais.saidas)}
              cor="text-red-600"
              detalhe={calc.totais.saidasPrevistas ? `+ ${formatCentsBRL(calc.totais.saidasPrevistas)} previstas` : undefined}
            />
            <CardValor
              titulo={`Saldo projetado em ${dataFmt(fim)}`}
              valor={formatCentsBRL(calc.saldoFinalProjetado)}
              cor={calc.saldoFinalProjetado < 0 ? "text-red-600" : "text-emerald-600"}
              detalhe={`Só o realizado: ${formatCentsBRL(calc.saldoFinalRealizado)}`}
            />
          </div>

          {calc.linhas.length === 0 ? (
            <p className="py-8 text-center text-sm text-muted-foreground">Nenhum movimento no período.</p>
          ) : (
            <div className="overflow-auto rounded-lg border">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Dia</TableHead>
                    <TableHead className="text-right">Entradas</TableHead>
                    <TableHead className="text-right">Saídas</TableHead>
                    <TableHead className="text-right">A receber</TableHead>
                    <TableHead className="text-right">A pagar</TableHead>
                    <TableHead className="text-right">Saldo projetado</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {calc.linhas.map((l) => (
                    <TableRow key={l.dia} className={l.dia === hoje ? "bg-accent/40" : undefined}>
                      <TableCell className="whitespace-nowrap">
                        {dataFmt(l.dia)} {l.dia === hoje && <span className="text-xs text-muted-foreground">(hoje)</span>}
                      </TableCell>
                      <TableCell className="text-right font-mono text-emerald-600">{vazio(l.entradas)}</TableCell>
                      <TableCell className="text-right font-mono text-red-600">{vazio(l.saidas)}</TableCell>
                      <TableCell className="text-right font-mono text-emerald-600/70">{vazio(l.entradasPrevistas)}</TableCell>
                      <TableCell className="text-right font-mono text-red-600/70">{vazio(l.saidasPrevistas)}</TableCell>
                      <TableCell className={`text-right font-mono ${l.saldoProjetado < 0 ? "text-red-600" : ""}`}>
                        {formatCentsBRL(l.saldoProjetado)}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
          <p className="text-xs text-muted-foreground">
            Saldo = saldo inicial das contas ativas + tudo que foi pago ou recebido. Transferências entre contas não mudam o
            total; estornos não entram (o lançamento estornado fica cancelado).
          </p>
        </>
      )}
    </>
  );
}
