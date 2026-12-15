"use client";
/**
 * Compras do estoque (Fase 4c — migration 0242): pedidos de compra e
 * fornecedores. O que chega vira entrada `compra` no livro-razão e no custo
 * médio; o recebido de cada item é a soma desses movimentos (não é digitado).
 */
import { format } from "date-fns";
import { ptBR } from "date-fns/locale";
import { useState } from "react";
import { toast } from "sonner";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { useAcaoPedido, useFornecedores, usePedidosCompra, useSalvarFornecedor } from "@/hooks/clinica/useEstoque";
import { ROTULO_UNIDADE, type Unidade } from "@/lib/clinica/catalogo";
import {
  ROTULO_STATUS_PEDIDO,
  STATUS_QUE_CANCELAM,
  STATUS_QUE_RECEBEM,
  faltaReceber,
  formatarQuantidade,
  totalDoPedidoCents,
  type Fornecedor,
  type PedidoCompra,
  type PosicaoProduto,
  type StatusPedidoCompra,
} from "@/lib/clinica/estoque";
import { formatCentsBRL, parseReaisToCents } from "@/lib/money";
import { randomId } from "@/lib/random-id";

const unidade = (u: string) => ROTULO_UNIDADE[u as Unidade] ?? u;
const dataCurta = (iso: string) => format(new Date(iso.length === 10 ? `${iso}T00:00:00` : iso), "dd/MM/yyyy", { locale: ptBR });
const reais = (cents: number) => (cents / 100).toFixed(2).replace(".", ",");

function quantidadeValida(texto: string): number | null {
  const n = Number(texto.replace(",", "."));
  if (!Number.isFinite(n) || n <= 0 || n > 1_000_000) return null;
  if (Math.round(n * 1000) !== n * 1000) return null;
  return n;
}

function Erro({ texto }: { texto: string | null }) {
  if (!texto) return null;
  return (
    <p role="alert" className="text-sm text-error-fg">
      {texto}
    </p>
  );
}

const COR_STATUS: Record<StatusPedidoCompra, string> = {
  rascunho: "",
  enviado: "text-info-fg",
  recebido_parcial: "text-warning-fg",
  recebido: "text-success-fg",
  cancelado: "text-muted-foreground",
};

// ---------------------------------------------------------------------------
// Pedidos de compra
// ---------------------------------------------------------------------------

type DialogoPedido =
  | { tipo: "editar"; pedido: PedidoCompra | null }
  | { tipo: "receber"; pedido: PedidoCompra }
  | { tipo: "cancelar"; pedido: PedidoCompra }
  | null;

export function PedidosDeCompra({ posicao, pode }: { posicao: PosicaoProduto[]; pode: { compra: boolean; receber: boolean } }) {
  const pedidos = usePedidosCompra();
  const acao = useAcaoPedido();
  const [dialogo, setDialogo] = useState<DialogoPedido>(null);

  function enviar(p: PedidoCompra) {
    acao.mutate(
      { tipo: "enviar", id: p.id },
      {
        onSuccess: () => toast.success(`Pedido nº ${p.numero} marcado como enviado`),
        onError: (e) => toast.error(e instanceof Error ? e.message : "Não foi possível enviar."),
      },
    );
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-muted-foreground">
          O pedido nasce como rascunho. Ao chegar a mercadoria, registre o recebimento (pode ser em partes): ela entra no estoque e no custo médio.
        </p>
        {pode.compra && <Button onClick={() => setDialogo({ tipo: "editar", pedido: null })}>Novo pedido</Button>}
      </div>

      {pedidos.isLoading ? (
        <Skeleton className="h-40 w-full" />
      ) : pedidos.isError ? (
        <Card className="p-6 text-center text-sm text-error-fg">Erro ao carregar os pedidos.</Card>
      ) : (pedidos.data ?? []).length === 0 ? (
        <Card className="p-8 text-center text-sm text-muted-foreground">Nenhum pedido de compra ainda.</Card>
      ) : (
        <div className="space-y-3">
          {(pedidos.data ?? []).map((p) => (
            <Card key={p.id} data-testid="pedido-compra">
              <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-2 space-y-0">
                <div className="space-y-1">
                  <CardTitle className="text-base">
                    Pedido nº {p.numero} · {p.fornecedor_nome}
                  </CardTitle>
                  <p className="text-xs text-muted-foreground">
                    Pedido em {dataCurta(p.solicitado_em)}
                    {p.enviado_em && ` · enviado em ${dataCurta(p.enviado_em)}`}
                    {p.previsto_para && ` · previsto para ${dataCurta(p.previsto_para)}`}
                    {p.recebido_em && ` · recebido em ${dataCurta(p.recebido_em)}`}
                  </p>
                  {p.cancelado_motivo && <p className="text-xs text-muted-foreground">Cancelado: {p.cancelado_motivo}</p>}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <Badge variant="outline" className={COR_STATUS[p.status]}>
                    {ROTULO_STATUS_PEDIDO[p.status]}
                  </Badge>
                  <span className="text-sm font-medium tabular-nums">{formatCentsBRL(p.total_cents)}</span>
                </div>
              </CardHeader>
              <CardContent className="space-y-3">
                <ul className="space-y-1 text-sm">
                  {p.itens.map((i) => (
                    <li key={i.item_id} className="flex flex-wrap justify-between gap-2">
                      <span>
                        {i.nome} — {formatarQuantidade(i.quantidade)} {unidade(i.unidade)} × {formatCentsBRL(i.custo_unitario_cents)}
                      </span>
                      {p.status !== "rascunho" && (
                        <span className={`tabular-nums ${i.recebido >= i.quantidade ? "text-success-fg" : "text-muted-foreground"}`}>
                          recebido {formatarQuantidade(i.recebido)} de {formatarQuantidade(i.quantidade)}
                        </span>
                      )}
                    </li>
                  ))}
                </ul>
                <div className="flex flex-wrap gap-2">
                  {pode.compra && p.status === "rascunho" && (
                    <>
                      <Button size="sm" variant="outline" onClick={() => setDialogo({ tipo: "editar", pedido: p })}>
                        Editar
                      </Button>
                      <Button size="sm" onClick={() => enviar(p)} disabled={acao.isPending}>
                        Marcar como enviado
                      </Button>
                    </>
                  )}
                  {pode.receber && STATUS_QUE_RECEBEM.has(p.status) && (
                    <Button size="sm" onClick={() => setDialogo({ tipo: "receber", pedido: p })}>
                      Registrar recebimento
                    </Button>
                  )}
                  {pode.compra && STATUS_QUE_CANCELAM.has(p.status) && (
                    <Button size="sm" variant="ghost" onClick={() => setDialogo({ tipo: "cancelar", pedido: p })}>
                      Cancelar pedido
                    </Button>
                  )}
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      )}

      {dialogo?.tipo === "editar" && <DialogoEditarPedido pedido={dialogo.pedido} posicao={posicao} aoFechar={() => setDialogo(null)} />}
      {dialogo?.tipo === "receber" && <DialogoReceber pedido={dialogo.pedido} aoFechar={() => setDialogo(null)} />}
      {dialogo?.tipo === "cancelar" && <DialogoCancelar pedido={dialogo.pedido} aoFechar={() => setDialogo(null)} />}
    </div>
  );
}

/** Linha que já chega preenchida num pedido NOVO (ex.: a sugestão da aba Repor). */
export interface ItemInicialDoPedido {
  produto_id: string;
  quantidade: number;
  custo_unitario_cents: number;
}

export function DialogoEditarPedido({
  pedido,
  posicao,
  aoFechar,
  itensIniciais,
}: {
  pedido: PedidoCompra | null;
  posicao: PosicaoProduto[];
  aoFechar: () => void;
  itensIniciais?: ItemInicialDoPedido[];
}) {
  const acao = useAcaoPedido();
  const fornecedores = useFornecedores();
  const [chave] = useState(() => randomId());
  const [fornecedorId, setFornecedorId] = useState(pedido?.fornecedor_id ?? "");
  const [previsto, setPrevisto] = useState(pedido?.previsto_para ?? "");
  const [observacao, setObservacao] = useState(pedido?.observacao ?? "");
  const [linhas, setLinhas] = useState(() =>
    (pedido?.itens ?? itensIniciais ?? []).map((i) => ({
      produto_id: i.produto_id,
      quantidade: String(i.quantidade).replace(".", ","),
      custo: reais(i.custo_unitario_cents),
    })),
  );
  const [erro, setErro] = useState<string | null>(null);

  const ativos = (fornecedores.data ?? []).filter((f) => f.ativo);
  const usados = new Set(linhas.map((l) => l.produto_id));
  const itens = linhas.map((l) => ({ produto_id: l.produto_id, quantidade: quantidadeValida(l.quantidade), custo: parseReaisToCents(l.custo) }));
  const valido = !!fornecedorId && itens.length > 0 && itens.every((i) => !!i.produto_id && i.quantidade !== null && i.custo !== null);
  const total = valido ? totalDoPedidoCents(itens.map((i) => ({ quantidade: i.quantidade ?? 0, custo_unitario_cents: i.custo ?? 0 }))) : null;

  function salvar() {
    setErro(null);
    acao.mutate(
      {
        tipo: "salvar",
        id: pedido?.id ?? null,
        dados: {
          idempotency_key: chave,
          fornecedor_id: fornecedorId,
          ...(previsto ? { previsto_para: previsto } : {}),
          ...(observacao.trim() ? { observacao: observacao.trim() } : {}),
          itens: itens.map((i) => ({ produto_id: i.produto_id, quantidade: i.quantidade ?? 0, custo_unitario_cents: i.custo ?? 0 })),
        },
      },
      {
        onSuccess: () => {
          toast.success(pedido ? "Pedido atualizado" : "Pedido criado como rascunho");
          aoFechar();
        },
        onError: (e) => setErro(e instanceof Error ? e.message : "Não foi possível salvar."),
      },
    );
  }

  return (
    <Dialog open onOpenChange={(aberto) => !aberto && aoFechar()}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>{pedido ? `Editar pedido nº ${pedido.numero}` : "Novo pedido de compra"}</DialogTitle>
          <DialogDescription>Produtos, quantidade e o custo combinado com o fornecedor.</DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          {ativos.length === 0 && !fornecedores.isLoading && (
            <p className="text-sm text-warning-fg">Cadastre um fornecedor na aba Fornecedores antes de criar o pedido.</p>
          )}
          <div className="flex flex-wrap gap-3">
            <div className="min-w-56 flex-1 space-y-1">
              <Label htmlFor="pedido-fornecedor">Fornecedor</Label>
              <Select value={fornecedorId} onValueChange={setFornecedorId}>
                <SelectTrigger id="pedido-fornecedor">
                  <SelectValue placeholder="Escolha o fornecedor" />
                </SelectTrigger>
                <SelectContent>
                  {ativos.map((f) => (
                    <SelectItem key={f.id} value={f.id}>
                      {f.nome}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1">
              <Label htmlFor="pedido-previsto">Previsto para</Label>
              <Input id="pedido-previsto" type="date" className="w-44" value={previsto} onChange={(e) => setPrevisto(e.target.value)} />
            </div>
          </div>

          {linhas.map((l, i) => {
            const produto = posicao.find((p) => p.produto_id === l.produto_id);
            return (
              <div key={i} className="flex flex-wrap items-end gap-2">
                <div className="min-w-48 flex-1 space-y-1">
                  <Label htmlFor={`pedido-produto-${i}`}>Produto</Label>
                  <Select value={l.produto_id} onValueChange={(v) => setLinhas((ls) => ls.map((x, j) => (j === i ? { ...x, produto_id: v } : x)))}>
                    <SelectTrigger id={`pedido-produto-${i}`}>
                      <SelectValue placeholder="Escolha o produto" />
                    </SelectTrigger>
                    <SelectContent>
                      {posicao
                        .filter((p) => p.produto_id === l.produto_id || !usados.has(p.produto_id))
                        .map((p) => (
                          <SelectItem key={p.produto_id} value={p.produto_id}>
                            {p.nome} (saldo {formatarQuantidade(p.quantidade)})
                          </SelectItem>
                        ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1">
                  <Label htmlFor={`pedido-qtd-${i}`}>Qtd{produto ? ` (${unidade(produto.unidade)})` : ""}</Label>
                  <Input
                    id={`pedido-qtd-${i}`}
                    inputMode="decimal"
                    className="w-24"
                    value={l.quantidade}
                    onChange={(e) => setLinhas((ls) => ls.map((x, j) => (j === i ? { ...x, quantidade: e.target.value } : x)))}
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor={`pedido-custo-${i}`}>Custo unit. (R$)</Label>
                  <Input
                    id={`pedido-custo-${i}`}
                    inputMode="decimal"
                    className="w-28"
                    placeholder="0,00"
                    value={l.custo}
                    onChange={(e) => setLinhas((ls) => ls.map((x, j) => (j === i ? { ...x, custo: e.target.value } : x)))}
                  />
                </div>
                <Button variant="ghost" size="sm" onClick={() => setLinhas((ls) => ls.filter((_, j) => j !== i))}>
                  Remover
                </Button>
              </div>
            );
          })}
          {posicao.length > usados.size && (
            <Button variant="outline" size="sm" onClick={() => setLinhas((ls) => [...ls, { produto_id: "", quantidade: "1", custo: "" }])}>
              Adicionar produto
            </Button>
          )}
          <div className="space-y-1">
            <Label htmlFor="pedido-obs">Observação</Label>
            <Textarea id="pedido-obs" maxLength={1000} value={observacao} onChange={(e) => setObservacao(e.target.value)} />
          </div>
          {total !== null && <p className="text-sm font-medium">Total: {formatCentsBRL(total)}</p>}
          <Erro texto={erro} />
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={aoFechar}>
            Voltar
          </Button>
          <Button onClick={salvar} disabled={!valido || acao.isPending}>
            {acao.isPending ? "Salvando…" : pedido ? "Salvar" : "Criar rascunho"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function DialogoReceber({ pedido, aoFechar }: { pedido: PedidoCompra; aoFechar: () => void }) {
  const acao = useAcaoPedido();
  const [chave] = useState(() => randomId());
  const pendentes = pedido.itens.filter((i) => faltaReceber(i) > 0);
  const [linhas, setLinhas] = useState(() =>
    pendentes.map((i) => ({
      item_id: i.item_id,
      quantidade: String(faltaReceber(i)).replace(".", ","),
      custo: reais(i.custo_unitario_cents),
      lote: "",
      validade: "",
    })),
  );
  const [observacao, setObservacao] = useState("");
  const [erro, setErro] = useState<string | null>(null);

  // Linha com quantidade vazia = esse item não chegou agora.
  const preenchidas = linhas
    .map((l, idx) => ({ l, item: pendentes[idx] }))
    .filter(({ l }) => l.quantidade.trim() !== "" && l.quantidade.trim() !== "0");
  const validas = preenchidas.every(({ l, item }) => {
    const q = quantidadeValida(l.quantidade);
    return !!item && q !== null && q <= faltaReceber(item) && parseReaisToCents(l.custo) !== null && (!item.controla_lote || l.lote.trim().length > 0);
  });
  const valido = preenchidas.length > 0 && validas;

  function salvar() {
    setErro(null);
    acao.mutate(
      {
        tipo: "receber",
        id: pedido.id,
        dados: {
          idempotency_key: chave,
          ...(observacao.trim() ? { observacao: observacao.trim() } : {}),
          itens: preenchidas.map(({ l, item }) => ({
            item_id: l.item_id,
            quantidade: quantidadeValida(l.quantidade) ?? 0,
            custo_unitario_cents: parseReaisToCents(l.custo) ?? 0,
            ...(item?.controla_lote ? { lote_codigo: l.lote.trim(), ...(l.validade ? { validade: l.validade } : {}) } : {}),
          })),
        },
      },
      {
        onSuccess: () => {
          toast.success("Recebimento registrado — estoque atualizado");
          aoFechar();
        },
        onError: (e) => setErro(e instanceof Error ? e.message : "Não foi possível registrar."),
      },
    );
  }

  return (
    <Dialog open onOpenChange={(aberto) => !aberto && aoFechar()}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>Recebimento — pedido nº {pedido.numero}</DialogTitle>
          <DialogDescription>
            Confira o que chegou. Deixe a quantidade vazia no item que não veio. O custo pode ser ajustado ao valor da nota.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          {pendentes.map((item, i) => {
            const l = linhas[i];
            if (!l) return null;
            const muda = (campo: "quantidade" | "custo" | "lote" | "validade", v: string) =>
              setLinhas((ls) => ls.map((x, j) => (j === i ? { ...x, [campo]: v } : x)));
            return (
              <div key={item.item_id} className="space-y-2 rounded-md border p-3">
                <p className="text-sm font-medium">
                  {item.nome} <span className="font-normal text-muted-foreground">— falta {formatarQuantidade(faltaReceber(item))} {unidade(item.unidade)}</span>
                </p>
                <div className="flex flex-wrap gap-3">
                  <div className="space-y-1">
                    <Label htmlFor={`rec-qtd-${i}`}>Chegou</Label>
                    <Input id={`rec-qtd-${i}`} inputMode="decimal" className="w-24" value={l.quantidade} onChange={(e) => muda("quantidade", e.target.value)} />
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor={`rec-custo-${i}`}>Custo unit. (R$)</Label>
                    <Input id={`rec-custo-${i}`} inputMode="decimal" className="w-28" value={l.custo} onChange={(e) => muda("custo", e.target.value)} />
                  </div>
                  {item.controla_lote && (
                    <>
                      <div className="space-y-1">
                        <Label htmlFor={`rec-lote-${i}`}>Lote</Label>
                        <Input id={`rec-lote-${i}`} className="w-32" maxLength={60} value={l.lote} onChange={(e) => muda("lote", e.target.value)} />
                      </div>
                      <div className="space-y-1">
                        <Label htmlFor={`rec-val-${i}`}>Validade</Label>
                        <Input id={`rec-val-${i}`} type="date" className="w-40" value={l.validade} onChange={(e) => muda("validade", e.target.value)} />
                      </div>
                    </>
                  )}
                </div>
              </div>
            );
          })}
          <div className="space-y-1">
            <Label htmlFor="rec-obs">Observação (nº da nota, conferência…)</Label>
            <Textarea id="rec-obs" maxLength={500} value={observacao} onChange={(e) => setObservacao(e.target.value)} />
          </div>
          <Erro texto={erro} />
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={aoFechar}>
            Voltar
          </Button>
          <Button onClick={salvar} disabled={!valido || acao.isPending}>
            {acao.isPending ? "Salvando…" : "Registrar recebimento"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function DialogoCancelar({ pedido, aoFechar }: { pedido: PedidoCompra; aoFechar: () => void }) {
  const acao = useAcaoPedido();
  const [motivo, setMotivo] = useState("");
  const [erro, setErro] = useState<string | null>(null);
  return (
    <Dialog open onOpenChange={(aberto) => !aberto && aoFechar()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Cancelar pedido nº {pedido.numero}</DialogTitle>
          <DialogDescription>
            O que já foi recebido continua no estoque. Para desfazer um recebimento, estorne o movimento na aba Movimentos.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-1">
          <Label htmlFor="cancelar-motivo">Motivo</Label>
          <Textarea id="cancelar-motivo" maxLength={500} value={motivo} onChange={(e) => setMotivo(e.target.value)} />
        </div>
        <Erro texto={erro} />
        <DialogFooter>
          <Button variant="outline" onClick={aoFechar}>
            Voltar
          </Button>
          <Button
            variant="destructive"
            disabled={motivo.trim().length < 5 || acao.isPending}
            onClick={() =>
              acao.mutate(
                { tipo: "cancelar", id: pedido.id, motivo: motivo.trim() },
                {
                  onSuccess: () => {
                    toast.success("Pedido cancelado");
                    aoFechar();
                  },
                  onError: (e) => setErro(e instanceof Error ? e.message : "Não foi possível cancelar."),
                },
              )
            }
          >
            Cancelar pedido
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
// Fornecedores
// ---------------------------------------------------------------------------

export function Fornecedores({ podeEditar }: { podeEditar: boolean }) {
  const q = useFornecedores();
  const [editando, setEditando] = useState<Fornecedor | "novo" | null>(null);

  return (
    <div className="space-y-3">
      {podeEditar && (
        <div className="flex justify-end">
          <Button onClick={() => setEditando("novo")}>Novo fornecedor</Button>
        </div>
      )}
      {q.isLoading ? (
        <Skeleton className="h-32 w-full" />
      ) : q.isError ? (
        <Card className="p-6 text-center text-sm text-error-fg">Erro ao carregar os fornecedores.</Card>
      ) : (q.data ?? []).length === 0 ? (
        <Card className="p-8 text-center text-sm text-muted-foreground">Nenhum fornecedor cadastrado.</Card>
      ) : (
        <div className="grid gap-3 md:grid-cols-2">
          {(q.data ?? []).map((f) => (
            <Card key={f.id} className={f.ativo ? "" : "opacity-70"} data-testid="fornecedor">
              <CardHeader className="flex flex-row items-start justify-between gap-2 space-y-0">
                <div>
                  <CardTitle className="text-base">{f.nome}</CardTitle>
                  {!f.ativo && <p className="text-xs text-muted-foreground">Desativado</p>}
                </div>
                {podeEditar && (
                  <Button size="sm" variant="outline" onClick={() => setEditando(f)}>
                    Editar
                  </Button>
                )}
              </CardHeader>
              <CardContent className="space-y-0.5 text-sm text-muted-foreground">
                {f.cnpj && <p>CNPJ {f.cnpj.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, "$1.$2.$3/$4-$5")}</p>}
                {f.telefone && <p>{f.telefone}</p>}
                {f.email && <p>{f.email}</p>}
                {f.observacao && <p>{f.observacao}</p>}
              </CardContent>
            </Card>
          ))}
        </div>
      )}
      {editando && <DialogoFornecedor fornecedor={editando === "novo" ? null : editando} aoFechar={() => setEditando(null)} />}
    </div>
  );
}

function DialogoFornecedor({ fornecedor, aoFechar }: { fornecedor: Fornecedor | null; aoFechar: () => void }) {
  const salvar = useSalvarFornecedor();
  const [nome, setNome] = useState(fornecedor?.nome ?? "");
  const [cnpj, setCnpj] = useState(fornecedor?.cnpj ?? "");
  const [telefone, setTelefone] = useState(fornecedor?.telefone ?? "");
  const [email, setEmail] = useState(fornecedor?.email ?? "");
  const [observacao, setObservacao] = useState(fornecedor?.observacao ?? "");
  const [ativo, setAtivo] = useState(fornecedor?.ativo ?? true);
  const [erro, setErro] = useState<string | null>(null);

  const cnpjDigitos = cnpj.replace(/\D/g, "");
  const valido = nome.trim().length > 0 && (cnpjDigitos.length === 0 || cnpjDigitos.length === 14);

  function gravar() {
    setErro(null);
    salvar.mutate(
      {
        id: fornecedor?.id ?? null,
        dados: {
          nome: nome.trim(),
          ...(cnpjDigitos ? { cnpj: cnpjDigitos } : {}),
          ...(telefone.trim() ? { telefone: telefone.trim() } : {}),
          ...(email.trim() ? { email: email.trim() } : {}),
          ...(observacao.trim() ? { observacao: observacao.trim() } : {}),
          ...(fornecedor ? { ativo } : {}),
        },
      },
      {
        onSuccess: () => {
          toast.success("Fornecedor salvo");
          aoFechar();
        },
        onError: (e) => setErro(e instanceof Error ? e.message : "Não foi possível salvar."),
      },
    );
  }

  return (
    <Dialog open onOpenChange={(aberto) => !aberto && aoFechar()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{fornecedor ? "Editar fornecedor" : "Novo fornecedor"}</DialogTitle>
          <DialogDescription>Só o nome é obrigatório.</DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div className="space-y-1">
            <Label htmlFor="forn-nome">Nome</Label>
            <Input id="forn-nome" maxLength={120} value={nome} onChange={(e) => setNome(e.target.value)} />
          </div>
          <div className="flex flex-wrap gap-3">
            <div className="space-y-1">
              <Label htmlFor="forn-cnpj">CNPJ</Label>
              <Input id="forn-cnpj" inputMode="numeric" className="w-48" value={cnpj} onChange={(e) => setCnpj(e.target.value)} />
            </div>
            <div className="space-y-1">
              <Label htmlFor="forn-tel">Telefone</Label>
              <Input id="forn-tel" className="w-44" maxLength={30} value={telefone} onChange={(e) => setTelefone(e.target.value)} />
            </div>
          </div>
          <div className="space-y-1">
            <Label htmlFor="forn-email">E-mail</Label>
            <Input id="forn-email" type="email" maxLength={200} value={email} onChange={(e) => setEmail(e.target.value)} />
          </div>
          <div className="space-y-1">
            <Label htmlFor="forn-obs">Observação</Label>
            <Textarea id="forn-obs" maxLength={500} value={observacao} onChange={(e) => setObservacao(e.target.value)} />
          </div>
          {fornecedor && (
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={ativo} onChange={(e) => setAtivo(e.target.checked)} />
              Ativo (desmarque para não aparecer em pedidos novos)
            </label>
          )}
          <Erro texto={erro} />
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={aoFechar}>
            Voltar
          </Button>
          <Button onClick={gravar} disabled={!valido || salvar.isPending}>
            {salvar.isPending ? "Salvando…" : "Salvar"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
