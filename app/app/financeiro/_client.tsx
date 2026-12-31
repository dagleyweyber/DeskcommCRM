"use client";
import Link from "next/link";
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
  useCriarLancamento,
  useDesfazerTransferencia,
  useEstornarLancamento,
  useLancamentos,
  useMarcarIntercompany,
  usePagarLancamento,
  useTransferir,
  useUnidadesDaRede,
} from "@/hooks/financeiro/useFinanceiro";
import { baixarArquivo, centsParaPlanilha, paraCsv } from "@/lib/financeiro/csv";
import {
  FORMAS_PAGAMENTO,
  ROTULO_FORMA,
  ROTULO_STATUS,
  ROTULO_TIPO,
  type FormaPagamento,
  type Lancamento,
  type StatusLancamento,
  type TipoLancamento,
  type UnidadeDaRede,
  pernaDaTransferencia,
  transferenciaDesfazivel,
} from "@/lib/financeiro";
import type { PodeFinanceiro } from "@/lib/financeiro/pagina";
import { ArrowsLeftRight, DownloadSimple, UploadSimple } from "@/lib/ui/icons";
import { formatCentsBRL, parseReaisToCents } from "@/lib/money";
import { randomId } from "@/lib/random-id";

import { CardValor, SeletorCategoria, dataFmt, hojeIso, mesAtual } from "./_comum";

type Dialogo =
  | { tipo: "criar" }
  | { tipo: "pagar"; lancamento: Lancamento }
  | { tipo: "estornar"; lancamento: Lancamento }
  | { tipo: "transferir" }
  | { tipo: "desfazer"; lancamento: Lancamento }
  | { tipo: "rede"; lancamento: Lancamento }
  | null;

const TODOS = "todos";
const NENHUMA = "nenhuma";

const COR_STATUS: Record<StatusLancamento, "success" | "warning" | "neutral"> = {
  pago: "success",
  pendente: "warning",
  cancelado: "neutral",
};

const COR_TIPO: Record<TipoLancamento, string> = {
  receita: "text-emerald-600",
  despesa: "text-red-600",
  estorno: "text-amber-600",
  transferencia: "text-blue-600",
};

/**
 * Totais do mês. Estorno não entra: o lançamento estornado já fica "cancelado",
 * e somar o estorno também descontaria o mesmo valor duas vezes.
 */
export function totaisDoMes(lancamentos: Lancamento[]) {
  let receita = 0;
  let despesa = 0;
  let aPagar = 0;
  let aReceber = 0;
  for (const l of lancamentos) {
    if (l.status === "cancelado") continue;
    if (l.tipo === "receita") {
      receita += l.valor_cents;
      if (l.status === "pendente") aReceber += l.valor_cents;
    } else if (l.tipo === "despesa") {
      despesa += l.valor_cents;
      if (l.status === "pendente") aPagar += l.valor_cents;
    }
  }
  return { receita, despesa, saldo: receita - despesa, aPagar, aReceber };
}

export function FinanceiroClient({ pode }: { pode: PodeFinanceiro }) {
  const [mes, setMes] = useState(mesAtual);
  const [filtroStatus, setFiltroStatus] = useState<string>(TODOS);
  const { data, isLoading, error } = useLancamentos({
    mes,
    status: filtroStatus === TODOS ? undefined : filtroStatus,
  });
  const [dialogo, setDialogo] = useState<Dialogo>(null);
  const { data: unidadesData } = useUnidadesDaRede();
  const unidades = useMemo(() => unidadesData?.data ?? [], [unidadesData]);
  const nomeUnidade = useMemo(() => new Map(unidades.map((u) => [u.organization_id, u.nome])), [unidades]);

  const lancamentos: Lancamento[] = useMemo(() => data?.data ?? [], [data]);
  const totais = useMemo(() => totaisDoMes(lancamentos), [lancamentos]);

  function exportar() {
    const linhas = [
      ["Competência", "Vencimento", "Pagamento", "Tipo", "Descrição", "Categoria", "Conta", "Forma", "Beneficiário", "Situação", "Valor"],
      ...lancamentos.map((l) => [
        dataFmt(l.data_competencia),
        l.data_vencimento ? dataFmt(l.data_vencimento) : "",
        l.data_pagamento ? dataFmt(l.data_pagamento) : "",
        ROTULO_TIPO[l.tipo],
        l.descricao,
        l.categoria_codigo ? `${l.categoria_codigo} ${l.categoria_nome}` : "",
        l.conta_nome ?? "",
        l.forma_pagamento ? (ROTULO_FORMA[l.forma_pagamento as FormaPagamento] ?? l.forma_pagamento) : "",
        l.beneficiario ?? "",
        ROTULO_STATUS[l.status],
        centsParaPlanilha(l.tipo === "despesa" ? -l.valor_cents : l.valor_cents),
      ]),
    ];
    baixarArquivo(`lancamentos-${mes}.csv`, paraCsv(linhas));
  }

  return (
    <>
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <h1 className="text-xl font-semibold">Lançamentos</h1>
        <div className="flex flex-wrap items-center gap-2">
          <Input type="month" value={mes} onChange={(e) => e.target.value && setMes(e.target.value)} className="w-40" />
          <Select value={filtroStatus} onValueChange={setFiltroStatus}>
            <SelectTrigger className="w-36">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={TODOS}>Todas as situações</SelectItem>
              <SelectItem value="pendente">Pendente</SelectItem>
              <SelectItem value="pago">Pago</SelectItem>
              <SelectItem value="cancelado">Cancelado</SelectItem>
            </SelectContent>
          </Select>
          <Button variant="outline" onClick={exportar} disabled={lancamentos.length === 0}>
            <DownloadSimple size={16} aria-hidden /> Exportar CSV
          </Button>
          {pode.importar && (
            <Button variant="outline" asChild>
              <Link href="/app/financeiro/importar">
                <UploadSimple size={16} aria-hidden /> Importar
              </Link>
            </Button>
          )}
          {pode.gerenciar && (
            <Button variant="outline" onClick={() => setDialogo({ tipo: "transferir" })}>
              <ArrowsLeftRight size={16} aria-hidden /> Transferir
            </Button>
          )}
          {pode.lancar && <Button onClick={() => setDialogo({ tipo: "criar" })}>Novo lançamento</Button>}
        </div>
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <CardValor
          titulo="Receita"
          valor={formatCentsBRL(totais.receita)}
          cor="text-emerald-600"
          detalhe={totais.aReceber ? `${formatCentsBRL(totais.aReceber)} ainda a receber` : undefined}
        />
        <CardValor
          titulo="Despesa"
          valor={formatCentsBRL(totais.despesa)}
          cor="text-red-600"
          detalhe={totais.aPagar ? `${formatCentsBRL(totais.aPagar)} ainda a pagar` : undefined}
        />
        <CardValor
          titulo="Resultado do mês"
          valor={formatCentsBRL(totais.saldo)}
          cor={totais.saldo >= 0 ? "text-emerald-600" : "text-red-600"}
        />
      </div>

      {isLoading ? (
        <Skeleton className="h-64 w-full rounded-md" />
      ) : error ? (
        <p className="py-8 text-center text-sm text-destructive">Não foi possível carregar: {(error as Error).message}</p>
      ) : lancamentos.length === 0 ? (
        <p className="py-8 text-center text-sm text-muted-foreground">Nenhum lançamento neste período.</p>
      ) : (
        <div className="overflow-auto rounded-lg border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Competência</TableHead>
                <TableHead>Tipo</TableHead>
                <TableHead>Descrição</TableHead>
                <TableHead>Categoria</TableHead>
                <TableHead>Conta</TableHead>
                <TableHead className="text-right">Valor</TableHead>
                <TableHead>Situação</TableHead>
                <TableHead>Vencimento</TableHead>
                <TableHead />
              </TableRow>
            </TableHeader>
            <TableBody>
              {lancamentos.map((l) => (
                <TableRow key={l.id} className={l.status === "cancelado" ? "opacity-60" : undefined}>
                  <TableCell className="whitespace-nowrap">{dataFmt(l.data_competencia)}</TableCell>
                  <TableCell>
                    <span className={COR_TIPO[l.tipo]}>{ROTULO_TIPO[l.tipo]}</span>
                  </TableCell>
                  <TableCell className="max-w-[240px] truncate" title={l.descricao}>
                    {l.descricao}
                    {l.fatura_id && (
                      <Badge variant="neutral" className="ml-1" title="Compra no cartão: paga-se pela fatura, em Cartões">
                        cartão
                      </Badge>
                    )}
                    {l.origem_tipo === "emprestimo" && (
                      <Badge variant="neutral" className="ml-1" title="Parcela de empréstimo: veja em Empréstimos">
                        empréstimo
                      </Badge>
                    )}
                    {l.contraparte_org_id && (
                      <Badge variant="info" className="ml-1" title="Lançamento entre unidades da rede: sai do consolidado">
                        rede · {nomeUnidade.get(l.contraparte_org_id) ?? "outra unidade"}
                      </Badge>
                    )}
                  </TableCell>
                  <TableCell className="text-xs text-muted-foreground">
                    {l.categoria_codigo ? `${l.categoria_codigo} ${l.categoria_nome}` : "—"}
                  </TableCell>
                  <TableCell className="text-xs text-muted-foreground">{l.conta_nome ?? "—"}</TableCell>
                  <TableCell className={`whitespace-nowrap text-right font-mono ${COR_TIPO[l.tipo]}`}>
                    {l.tipo === "transferencia" && pernaDaTransferencia(l.descricao) === "saida" ? "− " : ""}
                    {formatCentsBRL(l.valor_cents)}
                  </TableCell>
                  <TableCell>
                    <Badge variant={COR_STATUS[l.status]}>{ROTULO_STATUS[l.status]}</Badge>
                  </TableCell>
                  <TableCell className="whitespace-nowrap">{dataFmt(l.data_vencimento)}</TableCell>
                  <TableCell>
                    <div className="flex gap-1">
                      {pode.lancar && l.status === "pendente" && !l.fatura_id && (
                        <Button size="sm" variant="outline" onClick={() => setDialogo({ tipo: "pagar", lancamento: l })}>
                          {l.tipo === "receita" ? "Receber" : "Pagar"}
                        </Button>
                      )}
                      {pode.gerenciar && l.status === "pago" && !l.fatura_id && (l.tipo === "receita" || l.tipo === "despesa") && (
                        <Button size="sm" variant="ghost" onClick={() => setDialogo({ tipo: "estornar", lancamento: l })}>
                          Estornar
                        </Button>
                      )}
                      {pode.gerenciar &&
                        unidades.length > 0 &&
                        (l.tipo === "receita" || l.tipo === "despesa") &&
                        l.status !== "cancelado" && (
                          <Button size="sm" variant="ghost" onClick={() => setDialogo({ tipo: "rede", lancamento: l })}>
                            Rede
                          </Button>
                        )}
                      {pode.gerenciar && transferenciaDesfazivel(l) && (
                        <Button size="sm" variant="ghost" onClick={() => setDialogo({ tipo: "desfazer", lancamento: l })}>
                          Desfazer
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

      {dialogo?.tipo === "criar" && <DialogoCriar unidades={unidades} onClose={() => setDialogo(null)} />}
      {dialogo?.tipo === "rede" && (
        <DialogoRede lancamento={dialogo.lancamento} unidades={unidades} onClose={() => setDialogo(null)} />
      )}
      {dialogo?.tipo === "pagar" && <DialogoPagar lancamento={dialogo.lancamento} onClose={() => setDialogo(null)} />}
      {dialogo?.tipo === "estornar" && (
        <DialogoEstornar lancamento={dialogo.lancamento} onClose={() => setDialogo(null)} />
      )}
      {dialogo?.tipo === "transferir" && <DialogoTransferir onClose={() => setDialogo(null)} />}
      {dialogo?.tipo === "desfazer" && (
        <DialogoDesfazer lancamento={dialogo.lancamento} onClose={() => setDialogo(null)} />
      )}
    </>
  );
}

function DialogoCriar({ unidades, onClose }: { unidades: UnidadeDaRede[]; onClose: () => void }) {
  const { data: catData } = useCategorias();
  const { data: contasData } = useContas();
  const criar = useCriarLancamento();
  // Uma chave por abertura do diálogo: clique duplo ou reenvio não duplicam.
  const [chave] = useState(randomId);

  const [tipo, setTipo] = useState<"receita" | "despesa">("despesa");
  const [descricao, setDescricao] = useState("");
  const [valorStr, setValorStr] = useState("");
  const [data, setData] = useState(hojeIso);
  const [vencimento, setVencimento] = useState("");
  const [categoriaId, setCategoriaId] = useState("");
  const [contaId, setContaId] = useState("");
  const [forma, setForma] = useState<FormaPagamento | "">("");
  const [beneficiario, setBeneficiario] = useState("");
  const [status, setStatus] = useState<"pendente" | "pago">("pendente");
  const [contraparte, setContraparte] = useState(NENHUMA);

  const categorias = catData?.data ?? [];
  const contas = contasData?.data ?? [];
  const contaEfetiva = contaId || (contas.length === 1 ? contas[0]!.id : "");

  const valorCents = parseReaisToCents(valorStr);
  const valido =
    descricao.trim().length >= 3 && valorCents !== null && valorCents > 0 && categoriaId !== "" && contaEfetiva !== "";

  function salvar() {
    if (!valido || valorCents === null) return;
    criar.mutate(
      {
        idempotency_key: chave,
        tipo,
        descricao: descricao.trim(),
        valor_cents: valorCents,
        data_competencia: data,
        data_vencimento: vencimento || null,
        categoria_id: categoriaId,
        conta_id: contaEfetiva,
        forma_pagamento: forma || null,
        beneficiario: beneficiario.trim() || null,
        status,
        contraparte_org_id: contraparte === NENHUMA ? null : contraparte,
      },
      { onSuccess: onClose },
    );
  }

  return (
    <Dialog open onOpenChange={(aberto) => !aberto && onClose()}>
      <DialogContent className="max-h-[90vh] max-w-lg overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Novo lançamento</DialogTitle>
          <DialogDescription>Registre uma receita ou despesa manual.</DialogDescription>
        </DialogHeader>

        <div className="grid gap-3 py-2">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <Label>Tipo</Label>
              <Select
                value={tipo}
                onValueChange={(v) => {
                  setTipo(v as "receita" | "despesa");
                  setCategoriaId("");
                }}
              >
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="despesa">Despesa</SelectItem>
                  <SelectItem value="receita">Receita</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label>Situação</Label>
              <Select value={status} onValueChange={(v) => setStatus(v as "pendente" | "pago")}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="pendente">{tipo === "receita" ? "A receber" : "A pagar"}</SelectItem>
                  <SelectItem value="pago">{tipo === "receita" ? "Recebido" : "Pago"}</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>

          <div>
            <Label>Descrição</Label>
            <Input value={descricao} onChange={(e) => setDescricao(e.target.value)} placeholder="Ex.: Aluguel dezembro" />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <Label>Valor (R$)</Label>
              <Input value={valorStr} onChange={(e) => setValorStr(e.target.value)} placeholder="0,00" inputMode="decimal" />
              {valorCents !== null && valorCents > 0 && (
                <p className="mt-1 text-xs text-muted-foreground">{formatCentsBRL(valorCents)}</p>
              )}
            </div>
            <div>
              <Label>Forma</Label>
              <Select value={forma} onValueChange={(v) => setForma(v as FormaPagamento)}>
                <SelectTrigger>
                  <SelectValue placeholder="—" />
                </SelectTrigger>
                <SelectContent>
                  {FORMAS_PAGAMENTO.map((f) => (
                    <SelectItem key={f} value={f}>
                      {ROTULO_FORMA[f]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <Label>{status === "pago" ? "Data (competência e pagamento)" : "Data competência"}</Label>
              <Input type="date" value={data} onChange={(e) => setData(e.target.value)} />
            </div>
            <div>
              <Label>Vencimento</Label>
              <Input type="date" value={vencimento} onChange={(e) => setVencimento(e.target.value)} />
            </div>
          </div>

          <div>
            <Label>Categoria</Label>
            <SeletorCategoria categorias={categorias} tipo={tipo} value={categoriaId} onChange={setCategoriaId} />
          </div>

          <div>
            <Label>Conta</Label>
            <Select value={contaEfetiva} onValueChange={setContaId}>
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

          <div>
            <Label>Beneficiário / Fornecedor</Label>
            <Input value={beneficiario} onChange={(e) => setBeneficiario(e.target.value)} placeholder="Opcional" />
          </div>

          {unidades.length > 0 && (
            <SeletorContraparte unidades={unidades} value={contraparte} onChange={setContraparte} />
          )}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancelar
          </Button>
          <Button disabled={!valido || criar.isPending} onClick={salvar}>
            {criar.isPending ? "Salvando..." : "Criar"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function DialogoPagar({ lancamento, onClose }: { lancamento: Lancamento; onClose: () => void }) {
  const pagar = usePagarLancamento();
  const [dataPag, setDataPag] = useState(hojeIso);
  const receita = lancamento.tipo === "receita";

  return (
    <Dialog open onOpenChange={(aberto) => !aberto && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{receita ? "Confirmar recebimento" : "Confirmar pagamento"}</DialogTitle>
          <DialogDescription>
            {lancamento.descricao} — {formatCentsBRL(lancamento.valor_cents)}
          </DialogDescription>
        </DialogHeader>
        <div className="py-2">
          <Label>{receita ? "Data do recebimento" : "Data do pagamento"}</Label>
          <Input type="date" value={dataPag} onChange={(e) => setDataPag(e.target.value)} />
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancelar
          </Button>
          <Button
            disabled={pagar.isPending || !dataPag}
            onClick={() => pagar.mutate({ id: lancamento.id, data_pagamento: dataPag }, { onSuccess: onClose })}
          >
            {pagar.isPending ? "Salvando..." : "Confirmar"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function DialogoEstornar({ lancamento, onClose }: { lancamento: Lancamento; onClose: () => void }) {
  const estornar = useEstornarLancamento();
  const [motivo, setMotivo] = useState("");

  return (
    <Dialog open onOpenChange={(aberto) => !aberto && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Estornar lançamento</DialogTitle>
          <DialogDescription>
            {lancamento.descricao} — {formatCentsBRL(lancamento.valor_cents)}. O lançamento fica cancelado e o estorno
            fica registrado com o motivo.
          </DialogDescription>
        </DialogHeader>
        <div className="py-2">
          <Label>Motivo do estorno (mín. 5 caracteres)</Label>
          <Textarea value={motivo} onChange={(e) => setMotivo(e.target.value)} placeholder="Ex.: Pagamento duplicado" />
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancelar
          </Button>
          <Button
            variant="destructive"
            disabled={motivo.trim().length < 5 || estornar.isPending}
            onClick={() => estornar.mutate({ id: lancamento.id, motivo: motivo.trim() }, { onSuccess: onClose })}
          >
            {estornar.isPending ? "Estornando..." : "Confirmar estorno"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function DialogoTransferir({ onClose }: { onClose: () => void }) {
  // ?todas=1 traz o saldo atual; inativas ficam de fora da escolha.
  const { data: contasData, isLoading } = useContas(true);
  const transferir = useTransferir();
  // Uma chave por abertura do diálogo: clique duplo ou reenvio não duplicam.
  const [chave] = useState(randomId);

  const [origem, setOrigem] = useState("");
  const [destino, setDestino] = useState("");
  const [valorStr, setValorStr] = useState("");
  const [data, setData] = useState(hojeIso);
  const [descricao, setDescricao] = useState("");
  const [observacoes, setObservacoes] = useState("");

  const contas = (contasData?.data ?? []).filter((c) => c.ativa);
  const contaOrigem = contas.find((c) => c.id === origem);
  const valorCents = parseReaisToCents(valorStr);
  const valido =
    origem !== "" && destino !== "" && origem !== destino && valorCents !== null && valorCents > 0 && data !== "";
  const deixaNegativo =
    contaOrigem?.saldo_cents !== undefined && valorCents !== null && valorCents > contaOrigem.saldo_cents;

  function salvar() {
    if (!valido || valorCents === null) return;
    transferir.mutate(
      {
        idempotency_key: chave,
        conta_origem: origem,
        conta_destino: destino,
        valor_cents: valorCents,
        data_competencia: data,
        descricao: descricao.trim() || null,
        observacoes: observacoes.trim() || null,
      },
      { onSuccess: onClose },
    );
  }

  const rotuloConta = (c: (typeof contas)[number]) =>
    c.saldo_cents !== undefined ? `${c.nome} · saldo ${formatCentsBRL(c.saldo_cents)}` : c.nome;

  return (
    <Dialog open onOpenChange={(aberto) => !aberto && onClose()}>
      <DialogContent className="max-h-[90vh] max-w-lg overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Transferir entre contas</DialogTitle>
          <DialogDescription>
            Ex.: depósito do dinheiro do caixa no banco. Sai de uma conta e entra na outra no mesmo dia; não conta como
            receita nem despesa.
          </DialogDescription>
        </DialogHeader>

        {!isLoading && contas.length < 2 ? (
          <p className="py-4 text-sm text-muted-foreground">
            É preciso ter pelo menos duas contas ativas. Cadastre a conta do banco em{" "}
            <Link href="/app/financeiro/cadastros" className="underline">
              Cadastros
            </Link>
            .
          </p>
        ) : (
          <div className="grid gap-3 py-2">
            <div>
              <Label>De (sai daqui)</Label>
              <Select
                value={origem}
                onValueChange={(v) => {
                  setOrigem(v);
                  if (v === destino) setDestino("");
                }}
              >
                <SelectTrigger>
                  <SelectValue placeholder="Selecione" />
                </SelectTrigger>
                <SelectContent>
                  {contas.map((c) => (
                    <SelectItem key={c.id} value={c.id}>
                      {rotuloConta(c)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div>
              <Label>Para (entra aqui)</Label>
              <Select value={destino} onValueChange={setDestino}>
                <SelectTrigger>
                  <SelectValue placeholder="Selecione" />
                </SelectTrigger>
                <SelectContent>
                  {contas
                    .filter((c) => c.id !== origem)
                    .map((c) => (
                      <SelectItem key={c.id} value={c.id}>
                        {rotuloConta(c)}
                      </SelectItem>
                    ))}
                </SelectContent>
              </Select>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label>Valor (R$)</Label>
                <Input value={valorStr} onChange={(e) => setValorStr(e.target.value)} placeholder="0,00" inputMode="decimal" />
                {valorCents !== null && valorCents > 0 && (
                  <p className="mt-1 text-xs text-muted-foreground">{formatCentsBRL(valorCents)}</p>
                )}
              </div>
              <div>
                <Label>Data</Label>
                <Input type="date" value={data} onChange={(e) => setData(e.target.value)} />
              </div>
            </div>

            {deixaNegativo && (
              <p className="text-xs text-amber-600">
                O valor é maior que o saldo de {contaOrigem?.nome}; a conta vai ficar negativa.
              </p>
            )}

            <div>
              <Label>Descrição</Label>
              <Input
                value={descricao}
                onChange={(e) => setDescricao(e.target.value)}
                placeholder="Transferência entre contas"
                maxLength={200}
              />
            </div>

            <div>
              <Label>Observações</Label>
              <Textarea
                value={observacoes}
                onChange={(e) => setObservacoes(e.target.value)}
                placeholder="Opcional (ex.: número do comprovante)"
                maxLength={500}
              />
            </div>
          </div>
        )}

        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancelar
          </Button>
          <Button disabled={!valido || transferir.isPending} onClick={salvar}>
            {transferir.isPending ? "Salvando..." : "Transferir"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function DialogoDesfazer({ lancamento, onClose }: { lancamento: Lancamento; onClose: () => void }) {
  const desfazer = useDesfazerTransferencia();
  const [motivo, setMotivo] = useState("");

  return (
    <Dialog open onOpenChange={(aberto) => !aberto && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Desfazer transferência</DialogTitle>
          <DialogDescription>
            {formatCentsBRL(lancamento.valor_cents)} em {dataFmt(lancamento.data_competencia)}. A saída e a entrada ficam
            canceladas juntas, e os saldos das duas contas voltam ao que eram.
          </DialogDescription>
        </DialogHeader>
        <div className="py-2">
          <Label>Motivo (mín. 5 caracteres)</Label>
          <Textarea value={motivo} onChange={(e) => setMotivo(e.target.value)} placeholder="Ex.: Conta errada" />
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancelar
          </Button>
          <Button
            variant="destructive"
            disabled={motivo.trim().length < 5 || desfazer.isPending}
            onClick={() => desfazer.mutate({ id: lancamento.id, motivo: motivo.trim() }, { onSuccess: onClose })}
          >
            {desfazer.isPending ? "Desfazendo..." : "Desfazer"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function SeletorContraparte({
  unidades,
  value,
  onChange,
}: {
  unidades: UnidadeDaRede[];
  value: string;
  onChange: (v: string) => void;
}) {
  return (
    <div>
      <Label>Com outra unidade da rede?</Label>
      <Select value={value} onValueChange={onChange}>
        <SelectTrigger>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={NENHUMA}>Não — cliente ou fornecedor de fora</SelectItem>
          {unidades.map((u) => (
            <SelectItem key={u.organization_id} value={u.organization_id}>
              {u.nome}
              {u.papel === "franchisor" ? " (central)" : ""}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <p className="mt-1 text-xs text-muted-foreground">
        Royalties, fundo de marketing, compra da central: marque a outra unidade para o valor sair do consolidado da rede.
      </p>
    </div>
  );
}

function DialogoRede({
  lancamento,
  unidades,
  onClose,
}: {
  lancamento: Lancamento;
  unidades: UnidadeDaRede[];
  onClose: () => void;
}) {
  const marcar = useMarcarIntercompany();
  const atual = lancamento.contraparte_org_id ?? NENHUMA;
  const [contraparte, setContraparte] = useState(atual);

  return (
    <Dialog open onOpenChange={(aberto) => !aberto && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Lançamento entre unidades da rede</DialogTitle>
          <DialogDescription>
            {lancamento.descricao} — {formatCentsBRL(lancamento.valor_cents)}. Muda só a classificação: valor, data e situação
            continuam iguais.
          </DialogDescription>
        </DialogHeader>
        <div className="py-2">
          <SeletorContraparte unidades={unidades} value={contraparte} onChange={setContraparte} />
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancelar
          </Button>
          <Button
            disabled={marcar.isPending || contraparte === atual}
            onClick={() =>
              marcar.mutate(
                { id: lancamento.id, contraparte_org_id: contraparte === NENHUMA ? null : contraparte },
                { onSuccess: onClose },
              )
            }
          >
            {marcar.isPending ? "Salvando..." : "Salvar"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
