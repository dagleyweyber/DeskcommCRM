"use client";
import { useMemo, useState } from "react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import {
  useCategorias,
  useContas,
  useCriarEmprestimo,
  useEmprestimos,
  useEncerrarEmprestimo,
  usePagarParcela,
  useParcelasDoEmprestimo,
} from "@/hooks/financeiro/useFinanceiro";
import {
  ROTULO_SISTEMA,
  ROTULO_SITUACAO,
  SISTEMAS,
  calcularCronograma,
  type Emprestimo,
  type ParcelaEmprestimo,
  type Sistema,
} from "@/lib/financeiro/emprestimos";
import type { PodeFinanceiro } from "@/lib/financeiro/pagina";
import { formatCentsBRL, parseReaisToCents } from "@/lib/money";
import { randomId } from "@/lib/random-id";

import { CardValor, SeletorCategoria, dataFmt, hojeIso } from "../_comum";

type Dialogo =
  | { tipo: "novo" }
  | { tipo: "parcelas"; emprestimo: Emprestimo }
  | { tipo: "encerrar"; emprestimo: Emprestimo };

const ROTULO_STATUS: Record<Emprestimo["status"], string> = {
  ativo: "Ativo",
  quitado: "Quitado",
  cancelado: "Cancelado",
};

export function EmprestimosClient({ pode }: { pode: PodeFinanceiro }) {
  const { data, isLoading, error } = useEmprestimos();
  const [dialogo, setDialogo] = useState<Dialogo | null>(null);
  const [mostrarEncerrados, setMostrarEncerrados] = useState(false);

  const todos = data?.data ?? [];
  const ativos = todos.filter((e) => e.status === "ativo");
  const visiveis = mostrarEncerrados ? todos : ativos;

  const saldo = ativos.reduce((s, e) => s + e.saldo_devedor_cents, 0);
  const juros = ativos.reduce((s, e) => s + e.juros_a_pagar_cents, 0);
  const atrasadas = ativos.reduce((s, e) => s + e.parcelas_atrasadas, 0);
  const mes = hojeIso().slice(0, 7);
  const doMes = ativos
    .filter((e) => e.proxima && e.proxima.vencimento.slice(0, 7) <= mes)
    .reduce((s, e) => s + (e.proxima?.valor_cents ?? 0), 0);

  return (
    <>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold">Empréstimos e financiamentos</h1>
          <p className="text-sm text-muted-foreground">
            Cada parcela fica a pagar em Lançamentos e no fluxo de caixa, com os juros separados da amortização.
          </p>
        </div>
        {pode.gerenciar && <Button onClick={() => setDialogo({ tipo: "novo" })}>Novo contrato</Button>}
      </div>

      <div className="grid gap-3 sm:grid-cols-4">
        <CardValor titulo="Saldo devedor" valor={formatCentsBRL(saldo)} detalhe={`${ativos.length} contrato(s) ativo(s)`} />
        <CardValor titulo="Juros ainda a pagar" valor={formatCentsBRL(juros)} />
        <CardValor titulo="Parcelas deste mês" valor={formatCentsBRL(doMes)} detalhe="Próxima parcela de cada contrato" />
        <CardValor
          titulo="Parcelas atrasadas"
          valor={String(atrasadas)}
          cor={atrasadas ? "text-red-600" : undefined}
          detalhe={atrasadas ? "Vencidas e não pagas" : "Nenhuma"}
        />
      </div>

      {todos.some((e) => e.status !== "ativo") && (
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={mostrarEncerrados} onChange={(e) => setMostrarEncerrados(e.target.checked)} />
          Mostrar contratos encerrados
        </label>
      )}

      {isLoading ? (
        <Skeleton className="h-40 w-full" />
      ) : error ? (
        <p className="py-8 text-center text-sm text-destructive">Não foi possível carregar: {(error as Error).message}</p>
      ) : visiveis.length === 0 ? (
        <div className="rounded-lg border p-8 text-center text-sm text-muted-foreground">
          Nenhum contrato {mostrarEncerrados ? "" : "ativo"}.
          {pode.gerenciar ? " Cadastre em Novo contrato — contratos já em andamento entram com as parcelas já pagas marcadas." : ""}
        </div>
      ) : (
        <div className="overflow-auto rounded-lg border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Credor</TableHead>
                <TableHead className="text-right">Contratado</TableHead>
                <TableHead>Parcelas</TableHead>
                <TableHead>Próxima</TableHead>
                <TableHead className="text-right">Saldo devedor</TableHead>
                <TableHead>Situação</TableHead>
                <TableHead />
              </TableRow>
            </TableHeader>
            <TableBody>
              {visiveis.map((e) => (
                <TableRow key={e.id} className={e.status === "ativo" ? undefined : "opacity-60"}>
                  <TableCell>
                    <div className="font-medium">{e.credor}</div>
                    <div className="text-xs text-muted-foreground">
                      {e.modalidade === "financiamento" ? "Financiamento" : "Empréstimo"}
                      {e.descricao ? ` · ${e.descricao}` : ""}
                      {e.taxa_mensal_pct !== null ? ` · ${String(e.taxa_mensal_pct).replace(".", ",")}% a.m.` : ""}
                    </div>
                  </TableCell>
                  <TableCell className="whitespace-nowrap text-right font-mono">
                    {formatCentsBRL(e.valor_contratado_cents)}
                  </TableCell>
                  <TableCell className="whitespace-nowrap">
                    {e.parcelas_pagas}/{e.numero_parcelas}
                    {e.parcelas_atrasadas > 0 && (
                      <Badge variant="error" className="ml-1">
                        {e.parcelas_atrasadas} atrasada(s)
                      </Badge>
                    )}
                  </TableCell>
                  <TableCell className="whitespace-nowrap text-xs">
                    {e.proxima ? (
                      <>
                        {e.proxima.numero}ª · {dataFmt(e.proxima.vencimento)} ·{" "}
                        <span className="font-mono">{formatCentsBRL(e.proxima.valor_cents)}</span>
                      </>
                    ) : (
                      "—"
                    )}
                  </TableCell>
                  <TableCell className="whitespace-nowrap text-right font-mono">
                    {formatCentsBRL(e.saldo_devedor_cents)}
                  </TableCell>
                  <TableCell>
                    <Badge variant={e.status === "ativo" ? "info" : "neutral"}>{ROTULO_STATUS[e.status]}</Badge>
                  </TableCell>
                  <TableCell>
                    <div className="flex justify-end gap-1">
                      <Button size="sm" variant="outline" onClick={() => setDialogo({ tipo: "parcelas", emprestimo: e })}>
                        Parcelas
                      </Button>
                      {pode.gerenciar && e.status === "ativo" && (
                        <Button size="sm" variant="ghost" onClick={() => setDialogo({ tipo: "encerrar", emprestimo: e })}>
                          Encerrar
                        </Button>
                      )}
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
      <p className="text-xs text-muted-foreground">
        Saldo devedor = principal das parcelas ainda não pagas. Juros entram na DRE como despesa financeira; a amortização
        é pagamento da dívida.
      </p>

      {dialogo?.tipo === "novo" && <DialogoNovo onClose={() => setDialogo(null)} />}
      {dialogo?.tipo === "parcelas" && (
        <DialogoParcelas emprestimo={dialogo.emprestimo} pode={pode} onClose={() => setDialogo(null)} />
      )}
      {dialogo?.tipo === "encerrar" && <DialogoEncerrar emprestimo={dialogo.emprestimo} onClose={() => setDialogo(null)} />}
    </>
  );
}

// ---------------------------------------------------------------------------
// Novo contrato
// ---------------------------------------------------------------------------

const SEM_JUROS = "__junto__";

function DialogoNovo({ onClose }: { onClose: () => void }) {
  const criar = useCriarEmprestimo();
  const { data: contasData } = useContas();
  const { data: catData } = useCategorias();
  const categorias = catData?.data ?? [];
  const contas = contasData?.data ?? [];
  const [chave] = useState(randomId);

  const [credor, setCredor] = useState("");
  const [modalidade, setModalidade] = useState<"emprestimo" | "financiamento">("emprestimo");
  const [descricao, setDescricao] = useState("");
  const [valorStr, setValorStr] = useState("");
  const [nStr, setNStr] = useState("");
  const [sistema, setSistema] = useState<Sistema>("parcela_fixa");
  const [taxaStr, setTaxaStr] = useState("");
  const [parcelaStr, setParcelaStr] = useState("");
  const [primeiroVenc, setPrimeiroVenc] = useState("");
  const [jaPagasStr, setJaPagasStr] = useState("0");
  const [contaId, setContaId] = useState("");
  const [catPrincipal, setCatPrincipal] = useState<string | null>(null);
  const [catJuros, setCatJuros] = useState<string | null>(null);
  const [dataContratacao, setDataContratacao] = useState("");
  const [verTodas, setVerTodas] = useState(false);

  const porCodigo = (codigo: string) => categorias.find((c) => c.codigo === codigo && c.tipo === "despesa")?.id ?? "";
  const catPrincipalEf = catPrincipal ?? porCodigo(modalidade === "financiamento" ? "3.03" : "3.02");
  const catJurosEf = catJuros ?? (porCodigo("3.05") || SEM_JUROS);
  const contaEf = contaId || (contas.length === 1 ? contas[0]!.id : "");

  const valor = parseReaisToCents(valorStr);
  const n = Number(nStr);
  const jaPagas = Number(jaPagasStr);
  const taxa = Number(taxaStr.replace(",", "."));
  const parcela = parseReaisToCents(parcelaStr);

  const resultado = useMemo(() => {
    if (valor === null || !Number.isInteger(n) || n < 1 || !primeiroVenc) return null;
    if (sistema === "parcela_fixa") {
      if (parcela === null || parcela <= 0) return null;
      return calcularCronograma({ sistema, principalCents: valor, n, parcelaCents: parcela, primeiroVencimento: primeiroVenc });
    }
    if (taxaStr.trim() === "" || !Number.isFinite(taxa)) return null;
    return calcularCronograma({ sistema, principalCents: valor, n, taxaMensalPct: taxa, primeiroVencimento: primeiroVenc });
  }, [valor, n, primeiroVenc, sistema, parcela, taxa, taxaStr]);

  const cronograma = resultado?.ok ? resultado.parcelas : [];
  const jaPagasOk = Number.isInteger(jaPagas) && jaPagas >= 0 && jaPagas < n;
  const totalJuros = cronograma.reduce((s, p) => s + p.juros_cents, 0);
  const totalPago = cronograma.reduce((s, p) => s + p.principal_cents + p.juros_cents, 0);
  const emAberto = cronograma.slice(jaPagasOk ? jaPagas : 0);

  const valido =
    credor.trim().length >= 2 && cronograma.length > 0 && jaPagasOk && contaEf !== "" && catPrincipalEf !== "";

  const linhas = verTodas || cronograma.length <= 8 ? cronograma : [...cronograma.slice(0, 4), null, ...cronograma.slice(-2)];

  return (
    <Dialog open onOpenChange={(aberto) => !aberto && onClose()}>
      <DialogContent className="max-h-[92vh] max-w-2xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Novo contrato</DialogTitle>
          <DialogDescription>
            As parcelas viram contas a pagar com vencimento. Contrato já em andamento: informe quantas parcelas já foram
            pagas — elas não geram lançamento.
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-3 py-2">
          <div className="grid grid-cols-3 gap-3">
            <div className="col-span-2">
              <Label>Credor</Label>
              <Input value={credor} onChange={(e) => setCredor(e.target.value)} placeholder="Ex.: Unicred, Milesman" />
            </div>
            <div>
              <Label>Tipo</Label>
              <Select
                value={modalidade}
                onValueChange={(v) => {
                  setModalidade(v as "emprestimo" | "financiamento");
                  setCatPrincipal(null);
                }}
              >
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="emprestimo">Empréstimo</SelectItem>
                  <SelectItem value="financiamento">Financiamento</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
          <div>
            <Label>Descrição (opcional)</Label>
            <Input value={descricao} onChange={(e) => setDescricao(e.target.value)} placeholder="Ex.: Capital de giro, laser Soprano" />
          </div>
          <div className="grid grid-cols-3 gap-3">
            <div>
              <Label>Valor contratado (R$)</Label>
              <Input value={valorStr} onChange={(e) => setValorStr(e.target.value)} placeholder="0,00" inputMode="decimal" />
            </div>
            <div>
              <Label>Nº de parcelas</Label>
              <Input type="number" min={1} max={480} value={nStr} onChange={(e) => setNStr(e.target.value)} />
            </div>
            <div>
              <Label>1º vencimento</Label>
              <Input type="date" value={primeiroVenc} onChange={(e) => setPrimeiroVenc(e.target.value)} />
            </div>
          </div>
          <div className="grid grid-cols-3 gap-3">
            <div className="col-span-2">
              <Label>Como calcular as parcelas</Label>
              <Select value={sistema} onValueChange={(v) => setSistema(v as Sistema)}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {SISTEMAS.map((s) => (
                    <SelectItem key={s} value={s}>
                      {ROTULO_SISTEMA[s]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            {sistema === "parcela_fixa" ? (
              <div>
                <Label>Valor da parcela (R$)</Label>
                <Input value={parcelaStr} onChange={(e) => setParcelaStr(e.target.value)} placeholder="0,00" inputMode="decimal" />
              </div>
            ) : (
              <div>
                <Label>Taxa ao mês (%)</Label>
                <Input value={taxaStr} onChange={(e) => setTaxaStr(e.target.value)} placeholder="1,49" inputMode="decimal" />
              </div>
            )}
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <Label>Parcelas já pagas antes</Label>
              <Input type="number" min={0} value={jaPagasStr} onChange={(e) => setJaPagasStr(e.target.value)} />
            </div>
            <div>
              <Label>Data da contratação (opcional)</Label>
              <Input type="date" value={dataContratacao} onChange={(e) => setDataContratacao(e.target.value)} />
            </div>
          </div>
          <div>
            <Label>Conta que paga as parcelas</Label>
            <Select value={contaEf} onValueChange={setContaId}>
              <SelectTrigger>
                <SelectValue placeholder="Selecione" />
              </SelectTrigger>
              <SelectContent>
                {contas.map((c) => (
                  <SelectItem key={c.id} value={c.id}>
                    {c.nome}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <Label>Categoria da amortização</Label>
              <SeletorCategoria categorias={categorias} tipo="despesa" value={catPrincipalEf} onChange={setCatPrincipal} />
            </div>
            <div>
              <Label>Categoria dos juros</Label>
              <Select value={catJurosEf} onValueChange={setCatJuros}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={SEM_JUROS}>Não separar (parcela inteira numa categoria)</SelectItem>
                  {categorias
                    .filter((c) => c.tipo === "despesa" && c.parent_id !== null)
                    .map((c) => (
                      <SelectItem key={c.id} value={c.id}>
                        {c.codigo} — {c.nome}
                      </SelectItem>
                    ))}
                </SelectContent>
              </Select>
            </div>
          </div>

          {resultado && !resultado.ok && <p className="text-sm text-red-600">{resultado.erro}</p>}
          {cronograma.length > 0 && (
            <div className="space-y-2 rounded-md border p-2">
              <div className="flex flex-wrap justify-between gap-2 text-xs">
                <span>
                  Taxa {resultado?.ok ? String(resultado.taxaMensalPct.toFixed(4)).replace(".", ",") : "—"}% a.m. · juros
                  total {formatCentsBRL(totalJuros)} · total pago {formatCentsBRL(totalPago)}
                </span>
                <span>
                  {jaPagasOk ? `${emAberto.length} parcela(s) a lançar` : "Parcelas já pagas: entre 0 e o total − 1"}
                </span>
              </div>
              <div className="max-h-64 overflow-auto">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>#</TableHead>
                      <TableHead>Vencimento</TableHead>
                      <TableHead className="text-right">Amortização</TableHead>
                      <TableHead className="text-right">Juros</TableHead>
                      <TableHead className="text-right">Parcela</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {linhas.map((p, i) =>
                      p === null ? (
                        <TableRow key={`gap-${i}`}>
                          <TableCell colSpan={5} className="text-center text-xs">
                            <button type="button" className="underline" onClick={() => setVerTodas(true)}>
                              ver todas as {cronograma.length} parcelas
                            </button>
                          </TableCell>
                        </TableRow>
                      ) : (
                        <TableRow key={p.numero} className={p.numero <= jaPagas ? "opacity-50" : undefined}>
                          <TableCell className="text-xs">{p.numero}</TableCell>
                          <TableCell className="text-xs">
                            {dataFmt(p.vencimento)}
                            {p.numero <= jaPagas ? " · já paga" : ""}
                          </TableCell>
                          <TableCell className="text-right font-mono text-xs">{formatCentsBRL(p.principal_cents)}</TableCell>
                          <TableCell className="text-right font-mono text-xs">{formatCentsBRL(p.juros_cents)}</TableCell>
                          <TableCell className="text-right font-mono text-xs">
                            {formatCentsBRL(p.principal_cents + p.juros_cents)}
                          </TableCell>
                        </TableRow>
                      ),
                    )}
                  </TableBody>
                </Table>
              </div>
              <p className="text-xs text-muted-foreground">
                Confira com o contrato. Diferença de centavos fica na última parcela.
              </p>
            </div>
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancelar
          </Button>
          <Button
            disabled={!valido || criar.isPending}
            onClick={() =>
              valor !== null &&
              resultado?.ok &&
              criar.mutate(
                {
                  idempotency_key: chave,
                  credor: credor.trim(),
                  descricao: descricao.trim() || null,
                  modalidade,
                  valor_contratado_cents: valor,
                  taxa_mensal_pct: resultado.taxaMensalPct,
                  sistema,
                  data_contratacao: dataContratacao || null,
                  conta_pagamento_id: contaEf,
                  categoria_principal_id: catPrincipalEf,
                  categoria_juros_id: catJurosEf === SEM_JUROS ? null : catJurosEf,
                  primeira_em_aberto: jaPagas + 1,
                  parcelas: cronograma,
                },
                { onSuccess: onClose },
              )
            }
          >
            {criar.isPending ? "Salvando..." : "Cadastrar contrato"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
// Parcelas do contrato
// ---------------------------------------------------------------------------

const COR_SITUACAO: Record<ParcelaEmprestimo["situacao"], "success" | "neutral" | "info" | "error"> = {
  paga: "success",
  quitada_fora: "neutral",
  pendente: "info",
  cancelada: "neutral",
};

function DialogoParcelas({ emprestimo, pode, onClose }: { emprestimo: Emprestimo; pode: PodeFinanceiro; onClose: () => void }) {
  const { data, isLoading } = useParcelasDoEmprestimo(emprestimo.id);
  const pagar = usePagarParcela();
  const [pagando, setPagando] = useState<ParcelaEmprestimo | null>(null);
  const [dataPag, setDataPag] = useState(hojeIso);
  const parcelas = data?.data ?? [];
  const hoje = hojeIso();

  return (
    <Dialog open onOpenChange={(aberto) => !aberto && onClose()}>
      <DialogContent className="max-h-[92vh] max-w-3xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>
            {emprestimo.credor} — {emprestimo.numero_parcelas} parcelas
          </DialogTitle>
          <DialogDescription>
            Contratado {formatCentsBRL(emprestimo.valor_contratado_cents)} · saldo devedor{" "}
            {formatCentsBRL(emprestimo.saldo_devedor_cents)} · juros do contrato {formatCentsBRL(emprestimo.juros_total_cents)}
            {emprestimo.motivo_encerramento ? ` · encerrado: ${emprestimo.motivo_encerramento}` : ""}
          </DialogDescription>
        </DialogHeader>
        {pagando && (
          <div className="flex flex-wrap items-end gap-2 rounded-md border p-3">
            <div>
              <Label>
                Pagar parcela {pagando.numero} — {formatCentsBRL(pagando.principal_cents + pagando.juros_cents)}
              </Label>
              <Input type="date" value={dataPag} onChange={(e) => setDataPag(e.target.value)} />
            </div>
            <Button variant="outline" size="sm" onClick={() => setPagando(null)}>
              Voltar
            </Button>
            <Button
              size="sm"
              disabled={!dataPag || pagar.isPending}
              onClick={() =>
                pagar.mutate({ id: pagando.id, data_pagamento: dataPag }, { onSuccess: () => setPagando(null) })
              }
            >
              {pagar.isPending ? "Pagando..." : "Confirmar pagamento"}
            </Button>
          </div>
        )}
        {isLoading ? (
          <Skeleton className="h-40 w-full" />
        ) : (
          <div className="overflow-auto rounded-lg border">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>#</TableHead>
                  <TableHead>Vencimento</TableHead>
                  <TableHead className="text-right">Amortização</TableHead>
                  <TableHead className="text-right">Juros</TableHead>
                  <TableHead className="text-right">Parcela</TableHead>
                  <TableHead>Situação</TableHead>
                  <TableHead />
                </TableRow>
              </TableHeader>
              <TableBody>
                {parcelas.map((p) => {
                  const atrasada = p.situacao === "pendente" && p.vencimento < hoje;
                  return (
                    <TableRow key={p.id}>
                      <TableCell className="text-xs">{p.numero}</TableCell>
                      <TableCell className="whitespace-nowrap text-xs">{dataFmt(p.vencimento)}</TableCell>
                      <TableCell className="text-right font-mono text-xs">{formatCentsBRL(p.principal_cents)}</TableCell>
                      <TableCell className="text-right font-mono text-xs">{formatCentsBRL(p.juros_cents)}</TableCell>
                      <TableCell className="text-right font-mono text-xs">
                        {formatCentsBRL(p.principal_cents + p.juros_cents)}
                      </TableCell>
                      <TableCell>
                        <Badge variant={atrasada ? "error" : COR_SITUACAO[p.situacao]}>
                          {atrasada ? "Atrasada" : ROTULO_SITUACAO[p.situacao]}
                          {p.situacao === "paga" && p.pago_em ? ` ${dataFmt(p.pago_em)}` : ""}
                        </Badge>
                      </TableCell>
                      <TableCell>
                        {pode.lancar && emprestimo.status === "ativo" && p.situacao === "pendente" && (
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => {
                              setPagando(p);
                              setDataPag(hojeIso());
                            }}
                          >
                            Pagar
                          </Button>
                        )}
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Fechar
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function DialogoEncerrar({ emprestimo, onClose }: { emprestimo: Emprestimo; onClose: () => void }) {
  const encerrar = useEncerrarEmprestimo();
  const [situacao, setSituacao] = useState<"quitado" | "cancelado">("quitado");
  const [motivo, setMotivo] = useState("");

  return (
    <Dialog open onOpenChange={(aberto) => !aberto && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Encerrar contrato {emprestimo.credor}</DialogTitle>
          <DialogDescription>
            As parcelas ainda a pagar são canceladas. As já pagas continuam. Quitação antecipada: lance o pagamento da
            quitação em Lançamentos, na categoria da amortização.
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-3 py-2">
          <div>
            <Label>Situação</Label>
            <Select value={situacao} onValueChange={(v) => setSituacao(v as "quitado" | "cancelado")}>
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="quitado">Quitado antes do prazo</SelectItem>
                <SelectItem value="cancelado">Cadastrado errado (cancelar)</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div>
            <Label>Motivo (mín. 5 caracteres)</Label>
            <Textarea value={motivo} onChange={(e) => setMotivo(e.target.value)} />
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Voltar
          </Button>
          <Button
            variant="destructive"
            disabled={motivo.trim().length < 5 || encerrar.isPending}
            onClick={() => encerrar.mutate({ id: emprestimo.id, situacao, motivo: motivo.trim() }, { onSuccess: onClose })}
          >
            {encerrar.isPending ? "Encerrando..." : "Encerrar contrato"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
