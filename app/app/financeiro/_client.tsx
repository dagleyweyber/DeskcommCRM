"use client";
import { format } from "date-fns";
import { ptBR } from "date-fns/locale";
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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import {
  useCategorias,
  useContas,
  useCriarLancamento,
  useEstornarLancamento,
  useLancamentos,
  usePagarLancamento,
} from "@/hooks/financeiro/useFinanceiro";
import {
  FORMAS_PAGAMENTO,
  ROTULO_FORMA,
  ROTULO_STATUS,
  ROTULO_TIPO,
  TIPOS_LANCAMENTO,
  type Lancamento,
  type StatusLancamento,
  type TipoLancamento,
} from "@/lib/financeiro";
import { formatCentsBRL, parseReaisToCents } from "@/lib/money";
import { randomId } from "@/lib/random-id";

interface Pode {
  criar: boolean;
  pagar: boolean;
  estornar: boolean;
  importar: boolean;
}

type Dialogo =
  | { tipo: "criar" }
  | { tipo: "pagar"; lancamento: Lancamento }
  | { tipo: "estornar"; lancamento: Lancamento }
  | null;

const dataFmt = (iso: string | null) =>
  iso ? format(new Date(`${iso.slice(0, 10)}T12:00:00`), "dd/MM/yyyy", { locale: ptBR }) : "—";

const mesAtual = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
};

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

export function FinanceiroClient({ pode }: { pode: Pode }) {
  const [mes, setMes] = useState(mesAtual);
  const [filtroStatus, setFiltroStatus] = useState<string>("");
  const { data, isLoading } = useLancamentos({
    mes,
    status: filtroStatus || undefined,
  });
  const [dialogo, setDialogo] = useState<Dialogo>(null);

  const lancamentos: Lancamento[] = data?.data ?? [];

  const totais = useMemo(() => {
    let receita = 0, despesa = 0;
    for (const l of lancamentos) {
      if (l.status === "cancelado") continue;
      if (l.tipo === "receita") receita += l.valor_cents;
      else if (l.tipo === "despesa") despesa += l.valor_cents;
      else if (l.tipo === "estorno") despesa -= l.valor_cents;
    }
    return { receita, despesa, saldo: receita - despesa };
  }, [lancamentos]);

  return (
    <>
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <h1 className="text-xl font-semibold">Financeiro</h1>
        <div className="flex items-center gap-2">
          <Input
            type="month"
            value={mes}
            onChange={(e) => setMes(e.target.value)}
            className="w-40"
          />
          <Select value={filtroStatus} onValueChange={setFiltroStatus}>
            <SelectTrigger className="w-32">
              <SelectValue placeholder="Status" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="">Todos</SelectItem>
              <SelectItem value="pendente">Pendente</SelectItem>
              <SelectItem value="pago">Pago</SelectItem>
              <SelectItem value="cancelado">Cancelado</SelectItem>
            </SelectContent>
          </Select>
          {pode.criar && (
            <Button onClick={() => setDialogo({ tipo: "criar" })}>Novo lançamento</Button>
          )}
        </div>
      </div>

      {/* Resumo */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <CardResumo titulo="Receita" valor={totais.receita} cor="text-emerald-600" />
        <CardResumo titulo="Despesa" valor={totais.despesa} cor="text-red-600" />
        <CardResumo titulo="Saldo" valor={totais.saldo} cor={totais.saldo >= 0 ? "text-emerald-600" : "text-red-600"} />
      </div>

      {/* Tabela de lançamentos */}
      {isLoading ? (
        <Skeleton className="h-64 w-full rounded-md" />
      ) : lancamentos.length === 0 ? (
        <p className="py-8 text-center text-sm text-muted-foreground">
          Nenhum lançamento neste período.
        </p>
      ) : (
        <div className="rounded-lg border overflow-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Data</TableHead>
                <TableHead>Tipo</TableHead>
                <TableHead>Descrição</TableHead>
                <TableHead>Categoria</TableHead>
                <TableHead className="text-right">Valor</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Vencimento</TableHead>
                <TableHead />
              </TableRow>
            </TableHeader>
            <TableBody>
              {lancamentos.map((l) => (
                <TableRow key={l.id}>
                  <TableCell className="whitespace-nowrap">{dataFmt(l.data_competencia)}</TableCell>
                  <TableCell>
                    <span className={COR_TIPO[l.tipo]}>{ROTULO_TIPO[l.tipo]}</span>
                  </TableCell>
                  <TableCell className="max-w-[200px] truncate">{l.descricao}</TableCell>
                  <TableCell className="text-xs text-muted-foreground">
                    {l.categoria_codigo ? `${l.categoria_codigo} ${l.categoria_nome}` : "—"}
                  </TableCell>
                  <TableCell className={`text-right font-mono whitespace-nowrap ${COR_TIPO[l.tipo]}`}>
                    {formatCentsBRL(l.valor_cents)}
                  </TableCell>
                  <TableCell>
                    <Badge variant={COR_STATUS[l.status]}>{ROTULO_STATUS[l.status]}</Badge>
                  </TableCell>
                  <TableCell className="whitespace-nowrap">{dataFmt(l.data_vencimento)}</TableCell>
                  <TableCell>
                    <div className="flex gap-1">
                      {pode.pagar && l.status === "pendente" && (
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => setDialogo({ tipo: "pagar", lancamento: l })}
                        >
                          Pagar
                        </Button>
                      )}
                      {pode.estornar && l.status === "pago" && l.tipo !== "estorno" && (
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => setDialogo({ tipo: "estornar", lancamento: l })}
                        >
                          Estornar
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

      {dialogo?.tipo === "criar" && (
        <DialogoCriar onClose={() => setDialogo(null)} />
      )}
      {dialogo?.tipo === "pagar" && (
        <DialogoPagar lancamento={dialogo.lancamento} onClose={() => setDialogo(null)} />
      )}
      {dialogo?.tipo === "estornar" && (
        <DialogoEstornar lancamento={dialogo.lancamento} onClose={() => setDialogo(null)} />
      )}
    </>
  );
}

function CardResumo({ titulo, valor, cor }: { titulo: string; valor: number; cor: string }) {
  return (
    <div className="rounded-lg border bg-card p-4">
      <p className="text-xs text-muted-foreground">{titulo}</p>
      <p className={`text-lg font-semibold font-mono ${cor}`}>{formatCentsBRL(valor)}</p>
    </div>
  );
}

function DialogoCriar({ onClose }: { onClose: () => void }) {
  const { data: catData } = useCategorias();
  const { data: contasData } = useContas();
  const criar = useCriarLancamento();

  const [tipo, setTipo] = useState<TipoLancamento>("despesa");
  const [descricao, setDescricao] = useState("");
  const [valorStr, setValorStr] = useState("");
  const [data, setData] = useState(new Date().toISOString().slice(0, 10));
  const [vencimento, setVencimento] = useState("");
  const [categoriaId, setCategoriaId] = useState("");
  const [contaId, setContaId] = useState("");
  const [forma, setForma] = useState("");
  const [beneficiario, setBeneficiario] = useState("");
  const [status, setStatus] = useState<"pendente" | "pago">("pendente");

  const categorias = catData?.data ?? [];
  const contas = contasData?.data ?? [];

  const catsFiltradas = categorias.filter(
    (c) => c.parent_id !== null && (tipo === "estorno" || c.tipo === tipo),
  );

  const valorCents = parseReaisToCents(valorStr);
  const valido =
    descricao.trim().length >= 2 &&
    valorCents !== null &&
    valorCents > 0 &&
    categoriaId !== "" &&
    contaId !== "";

  function salvar() {
    if (!valido || valorCents === null) return;
    criar.mutate(
      {
        idempotency_key: randomId(),
        tipo,
        descricao: descricao.trim(),
        valor_cents: valorCents,
        data_competencia: data,
        data_vencimento: vencimento || null,
        categoria_id: categoriaId || null,
        conta_id: contaId || null,
        forma_pagamento: forma || null,
        beneficiario: beneficiario.trim() || null,
        status,
      },
      { onSuccess: onClose },
    );
  }

  return (
    <Dialog open onOpenChange={(aberto) => !aberto && onClose()}>
      <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Novo lançamento</DialogTitle>
          <DialogDescription>Registre uma receita ou despesa manual.</DialogDescription>
        </DialogHeader>

        <div className="grid gap-3 py-2">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <Label>Tipo</Label>
              <Select value={tipo} onValueChange={(v) => setTipo(v as TipoLancamento)}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  {TIPOS_LANCAMENTO.filter((t) => t !== "estorno" && t !== "transferencia").map((t) => (
                    <SelectItem key={t} value={t}>{ROTULO_TIPO[t]}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label>Status</Label>
              <Select value={status} onValueChange={(v) => setStatus(v as "pendente" | "pago")}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="pendente">Pendente</SelectItem>
                  <SelectItem value="pago">Pago</SelectItem>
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
            </div>
            <div>
              <Label>Forma</Label>
              <Select value={forma} onValueChange={setForma}>
                <SelectTrigger><SelectValue placeholder="—" /></SelectTrigger>
                <SelectContent>
                  {FORMAS_PAGAMENTO.map((f) => (
                    <SelectItem key={f} value={f}>{ROTULO_FORMA[f]}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <Label>Data competência</Label>
              <Input type="date" value={data} onChange={(e) => setData(e.target.value)} />
            </div>
            <div>
              <Label>Vencimento</Label>
              <Input type="date" value={vencimento} onChange={(e) => setVencimento(e.target.value)} />
            </div>
          </div>

          <div>
            <Label>Categoria</Label>
            <Select value={categoriaId} onValueChange={setCategoriaId}>
              <SelectTrigger><SelectValue placeholder="Selecione" /></SelectTrigger>
              <SelectContent>
                {catsFiltradas.map((c) => (
                  <SelectItem key={c.id} value={c.id}>{c.codigo} — {c.nome}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div>
            <Label>Conta</Label>
            <Select value={contaId} onValueChange={setContaId}>
              <SelectTrigger><SelectValue placeholder="Selecione" /></SelectTrigger>
              <SelectContent>
                {contas.map((c) => (
                  <SelectItem key={c.id} value={c.id}>{c.nome}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div>
            <Label>Beneficiário / Fornecedor</Label>
            <Input value={beneficiario} onChange={(e) => setBeneficiario(e.target.value)} placeholder="Opcional" />
          </div>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancelar</Button>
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
  const [dataPag, setDataPag] = useState(new Date().toISOString().slice(0, 10));

  return (
    <Dialog open onOpenChange={(aberto) => !aberto && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Confirmar pagamento</DialogTitle>
          <DialogDescription>
            {lancamento.descricao} — {formatCentsBRL(lancamento.valor_cents)}
          </DialogDescription>
        </DialogHeader>
        <div className="py-2">
          <Label>Data do pagamento</Label>
          <Input type="date" value={dataPag} onChange={(e) => setDataPag(e.target.value)} />
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancelar</Button>
          <Button
            disabled={pagar.isPending}
            onClick={() => pagar.mutate({ id: lancamento.id, data_pagamento: dataPag }, { onSuccess: onClose })}
          >
            {pagar.isPending ? "Salvando..." : "Confirmar pagamento"}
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
            {lancamento.descricao} — {formatCentsBRL(lancamento.valor_cents)}
          </DialogDescription>
        </DialogHeader>
        <div className="py-2">
          <Label>Motivo do estorno (mín. 5 caracteres)</Label>
          <Textarea value={motivo} onChange={(e) => setMotivo(e.target.value)} placeholder="Ex.: Pagamento duplicado" />
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancelar</Button>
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
