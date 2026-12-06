"use client";
import { format } from "date-fns";
import { ptBR } from "date-fns/locale";
import Link from "next/link";
import { useMemo, useState } from "react";
import { toast } from "sonner";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { useAcaoEstoque, useMovimentosEstoque, usePosicaoEstoque } from "@/hooks/clinica/useEstoque";
import { ROTULO_UNIDADE, type Unidade } from "@/lib/clinica/catalogo";
import {
  ROTULO_MOVIMENTO_ESTOQUE,
  TIPOS_ESTORNAVEIS,
  formatarQuantidade,
  loteVencendo,
  type MovimentoEstoque,
  type PosicaoProduto,
} from "@/lib/clinica/estoque";
import { formatCentsBRL, parseReaisToCents } from "@/lib/money";
import { randomId } from "@/lib/random-id";

interface Pode {
  receber: boolean;
  ajustar: boolean;
  catalogo: boolean;
}

const dataHora = (iso: string) => format(new Date(iso), "dd/MM/yyyy HH:mm", { locale: ptBR });
const dataCurta = (d: string) => format(new Date(`${d}T00:00:00`), "dd/MM/yyyy", { locale: ptBR });
const unidade = (u: string) => ROTULO_UNIDADE[u as Unidade] ?? u;

type Dialogo = { tipo: "entrada"; produtoId?: string } | { tipo: "ajuste"; produtoId?: string } | { tipo: "estorno"; movimento: MovimentoEstoque } | null;

export function EstoqueClient({ pode }: { pode: Pode }) {
  const { data: posicao, isLoading, isError } = usePosicaoEstoque();
  const [dialogo, setDialogo] = useState<Dialogo>(null);
  const [aba, setAba] = useState("posicao");
  const [produtoFiltro, setProdutoFiltro] = useState<string | undefined>(undefined);

  const resumo = useMemo(() => {
    const lista = posicao ?? [];
    return {
      valor: lista.reduce((s, p) => s + p.valor_cents, 0),
      negativos: lista.filter((p) => p.quantidade < 0).length,
      vencendo: lista.reduce((s, p) => s + p.lotes.filter((l) => l.quantidade > 0 && loteVencendo(l.validade)).length, 0),
    };
  }, [posicao]);

  function verMovimentos(produtoId: string) {
    setProdutoFiltro(produtoId);
    setAba("movimentos");
  }

  return (
    <div className="flex max-w-6xl flex-col gap-4">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <h1 className="text-2xl font-semibold tracking-tight">Estoque</h1>
          <p className="text-sm text-muted-foreground">
            O saldo é a soma das entradas e saídas. Nada se edita: para corrigir, faça um ajuste com motivo ou estorne o movimento.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {pode.receber && <Button onClick={() => setDialogo({ tipo: "entrada" })}>Registrar entrada</Button>}
          {pode.ajustar && (
            <Button variant="outline" onClick={() => setDialogo({ tipo: "ajuste" })}>
              Ajuste ou perda
            </Button>
          )}
        </div>
      </header>

      {posicao && posicao.length > 0 && (
        <div className="grid gap-3 sm:grid-cols-3">
          <Card className="p-4">
            <p className="text-xs text-muted-foreground">Valor em estoque (custo médio)</p>
            <p className="text-xl font-semibold" data-testid="estoque-valor-total">
              {formatCentsBRL(resumo.valor)}
            </p>
          </Card>
          <Card className="p-4">
            <p className="text-xs text-muted-foreground">Produtos com saldo negativo</p>
            <p className={`text-xl font-semibold ${resumo.negativos > 0 ? "text-error-fg" : ""}`}>{resumo.negativos}</p>
          </Card>
          <Card className="p-4">
            <p className="text-xs text-muted-foreground">Lotes vencendo em 30 dias (ou vencidos)</p>
            <p className={`text-xl font-semibold ${resumo.vencendo > 0 ? "text-warning-fg" : ""}`}>{resumo.vencendo}</p>
          </Card>
        </div>
      )}

      <Tabs value={aba} onValueChange={setAba}>
        <TabsList>
          <TabsTrigger value="posicao">Posição</TabsTrigger>
          <TabsTrigger value="movimentos">Movimentos</TabsTrigger>
        </TabsList>

        <TabsContent value="posicao" className="mt-3">
          {isLoading ? (
            <Skeleton className="h-48 w-full" />
          ) : isError ? (
            <Card className="p-6 text-center text-sm text-error-fg">Erro ao carregar o estoque.</Card>
          ) : !posicao || posicao.length === 0 ? (
            <Card className="space-y-2 p-8 text-center text-sm text-muted-foreground">
              <p>Nenhum produto cadastrado. O estoque usa os produtos do catálogo da clínica.</p>
              {pode.catalogo && (
                <Link href="/app/clinica/catalogo" className="font-medium text-foreground underline underline-offset-2">
                  Cadastrar produtos no catálogo
                </Link>
              )}
            </Card>
          ) : (
            <TabelaPosicao
              posicao={posicao}
              pode={pode}
              aoEntrada={(id) => setDialogo({ tipo: "entrada", produtoId: id })}
              aoAjuste={(id) => setDialogo({ tipo: "ajuste", produtoId: id })}
              aoMovimentos={verMovimentos}
            />
          )}
        </TabsContent>

        <TabsContent value="movimentos" className="mt-3">
          <Movimentos
            posicao={posicao ?? []}
            produtoId={produtoFiltro}
            aoFiltrar={setProdutoFiltro}
            podeEstornar={pode.ajustar}
            aoEstornar={(m) => setDialogo({ tipo: "estorno", movimento: m })}
          />
        </TabsContent>
      </Tabs>

      {dialogo?.tipo === "entrada" && (
        <DialogoEntrada posicao={posicao ?? []} produtoInicial={dialogo.produtoId} aoFechar={() => setDialogo(null)} />
      )}
      {dialogo?.tipo === "ajuste" && (
        <DialogoAjuste posicao={posicao ?? []} produtoInicial={dialogo.produtoId} aoFechar={() => setDialogo(null)} />
      )}
      {dialogo?.tipo === "estorno" && <DialogoEstorno movimento={dialogo.movimento} aoFechar={() => setDialogo(null)} />}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Posição
// ---------------------------------------------------------------------------

function TabelaPosicao({
  posicao,
  pode,
  aoEntrada,
  aoAjuste,
  aoMovimentos,
}: {
  posicao: PosicaoProduto[];
  pode: Pode;
  aoEntrada: (id: string) => void;
  aoAjuste: (id: string) => void;
  aoMovimentos: (id: string) => void;
}) {
  return (
    <Card>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Produto</TableHead>
            <TableHead className="text-right">Saldo</TableHead>
            <TableHead className="hidden text-right md:table-cell">Custo médio</TableHead>
            <TableHead className="hidden text-right md:table-cell">Valor</TableHead>
            <TableHead className="text-right">Ações</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {posicao.map((p) => (
            <TableRow key={p.produto_id} data-testid="estoque-linha">
              <TableCell className="align-top">
                <div className="font-medium">{p.nome}</div>
                <div className="flex flex-wrap gap-1 pt-1">
                  {p.revenda && <Badge variant="outline">Revenda</Badge>}
                  {p.insumo && <Badge variant="outline">Insumo</Badge>}
                  {p.sku && <span className="text-xs text-muted-foreground">SKU {p.sku}</span>}
                </div>
                {p.lotes.length > 0 && (
                  <ul className="space-y-0.5 pt-2 text-xs text-muted-foreground">
                    {p.lotes.map((l) => (
                      <li key={l.lote_id} className={loteVencendo(l.validade) && l.quantidade > 0 ? "text-warning-fg" : ""}>
                        Lote {l.codigo}: {formatarQuantidade(l.quantidade)} {unidade(p.unidade)}
                        {l.validade && ` · vence ${dataCurta(l.validade)}`}
                      </li>
                    ))}
                  </ul>
                )}
              </TableCell>
              <TableCell className={`text-right align-top font-medium tabular-nums ${p.quantidade < 0 ? "text-error-fg" : ""}`}>
                {formatarQuantidade(p.quantidade)} {unidade(p.unidade)}
              </TableCell>
              <TableCell className="hidden text-right align-top tabular-nums md:table-cell">
                {p.ultimo_movimento_em ? formatCentsBRL(Math.round(p.custo_medio_cents)) : "—"}
              </TableCell>
              <TableCell className="hidden text-right align-top tabular-nums md:table-cell">{formatCentsBRL(p.valor_cents)}</TableCell>
              <TableCell className="text-right align-top">
                <div className="flex flex-wrap justify-end gap-1">
                  {pode.receber && (
                    <Button size="sm" variant="outline" onClick={() => aoEntrada(p.produto_id)}>
                      Entrada
                    </Button>
                  )}
                  {pode.ajustar && p.ultimo_movimento_em && (
                    <Button size="sm" variant="outline" onClick={() => aoAjuste(p.produto_id)}>
                      Ajustar
                    </Button>
                  )}
                  {p.ultimo_movimento_em && (
                    <Button size="sm" variant="ghost" onClick={() => aoMovimentos(p.produto_id)}>
                      Movimentos
                    </Button>
                  )}
                </div>
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </Card>
  );
}

// ---------------------------------------------------------------------------
// Movimentos
// ---------------------------------------------------------------------------

const TODOS = "__todos__";

function Movimentos({
  posicao,
  produtoId,
  aoFiltrar,
  podeEstornar,
  aoEstornar,
}: {
  posicao: PosicaoProduto[];
  produtoId: string | undefined;
  aoFiltrar: (id: string | undefined) => void;
  podeEstornar: boolean;
  aoEstornar: (m: MovimentoEstoque) => void;
}) {
  const q = useMovimentosEstoque(produtoId);
  const movimentos = q.data?.pages.flatMap((p) => p.data) ?? [];

  return (
    <Card>
      <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2 space-y-0">
        <CardTitle className="text-base">Livro de movimentos</CardTitle>
        <Select value={produtoId ?? TODOS} onValueChange={(v) => aoFiltrar(v === TODOS ? undefined : v)}>
          <SelectTrigger className="w-64" aria-label="Filtrar por produto">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={TODOS}>Todos os produtos</SelectItem>
            {posicao.map((p) => (
              <SelectItem key={p.produto_id} value={p.produto_id}>
                {p.nome}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </CardHeader>
      <CardContent>
        {q.isLoading ? (
          <Skeleton className="h-32 w-full" />
        ) : q.isError ? (
          <p className="text-sm text-error-fg">Erro ao carregar os movimentos.</p>
        ) : movimentos.length === 0 ? (
          <p className="text-sm text-muted-foreground">Nenhum movimento ainda.</p>
        ) : (
          <ol className="divide-y text-sm">
            {movimentos.map((m) => (
              <li key={m.id} className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1 py-2" data-testid="estoque-movimento">
                <div className="min-w-0 space-y-0.5">
                  <div>
                    <span className="font-medium">{ROTULO_MOVIMENTO_ESTOQUE[m.tipo]}</span>
                    {" · "}
                    <span className={`tabular-nums ${m.quantidade < 0 ? "text-error-fg" : "text-success-fg"}`}>
                      {m.quantidade > 0 ? "+" : ""}
                      {formatarQuantidade(m.quantidade)}
                    </span>{" "}
                    {m.produto_nome}
                    {m.lote_codigo && <span className="text-muted-foreground"> · lote {m.lote_codigo}</span>}
                    {m.estornado && (
                      <Badge variant="outline" className="ml-2">
                        Estornado
                      </Badge>
                    )}
                  </div>
                  {m.custo_unitario_cents !== null && (
                    <div className="text-xs text-muted-foreground">Custo unitário {formatCentsBRL(Math.round(m.custo_unitario_cents))}</div>
                  )}
                  {m.motivo && <div className="text-xs text-muted-foreground">{m.motivo}</div>}
                </div>
                <div className="flex items-center gap-2">
                  <span className="text-xs text-muted-foreground">{dataHora(m.created_at)}</span>
                  {podeEstornar && TIPOS_ESTORNAVEIS.has(m.tipo) && !m.estornado && (
                    <Button size="sm" variant="ghost" onClick={() => aoEstornar(m)}>
                      Estornar
                    </Button>
                  )}
                </div>
              </li>
            ))}
          </ol>
        )}
        {q.hasNextPage && (
          <div className="pt-3 text-center">
            <Button variant="outline" size="sm" onClick={() => void q.fetchNextPage()} disabled={q.isFetchingNextPage}>
              {q.isFetchingNextPage ? "Carregando…" : "Carregar mais"}
            </Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

// ---------------------------------------------------------------------------
// Diálogos
// ---------------------------------------------------------------------------

function quantidadeValida(texto: string): number | null {
  const n = Number(texto.replace(",", "."));
  if (!Number.isFinite(n) || n === 0 || Math.abs(n) > 1_000_000) return null;
  if (Math.round(n * 1000) !== n * 1000) return null;
  return n;
}

function useChave() {
  // Uma chave por abertura do diálogo: clique duplo ou reenvio não grava duas vezes.
  const [chave] = useState(() => randomId());
  return chave;
}

function SeletorProduto({ posicao, valor, aoMudar }: { posicao: PosicaoProduto[]; valor: string; aoMudar: (id: string) => void }) {
  return (
    <div className="space-y-1">
      <Label htmlFor="estoque-produto">Produto</Label>
      <Select value={valor} onValueChange={aoMudar}>
        <SelectTrigger id="estoque-produto">
          <SelectValue placeholder="Escolha o produto" />
        </SelectTrigger>
        <SelectContent>
          {posicao.map((p) => (
            <SelectItem key={p.produto_id} value={p.produto_id}>
              {p.nome} (saldo {formatarQuantidade(p.quantidade)} {unidade(p.unidade)})
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}

function Erro({ texto }: { texto: string | null }) {
  if (!texto) return null;
  return (
    <p role="alert" className="text-sm text-error-fg">
      {texto}
    </p>
  );
}

function DialogoEntrada({ posicao, produtoInicial, aoFechar }: { posicao: PosicaoProduto[]; produtoInicial?: string; aoFechar: () => void }) {
  const acao = useAcaoEstoque();
  const chave = useChave();
  const [produtoId, setProdutoId] = useState(produtoInicial ?? "");
  const [quantidade, setQuantidade] = useState("");
  const [custo, setCusto] = useState("");
  const [lote, setLote] = useState("");
  const [validade, setValidade] = useState("");
  const [observacao, setObservacao] = useState("");
  const [erro, setErro] = useState<string | null>(null);

  const produto = posicao.find((p) => p.produto_id === produtoId);
  const qtd = quantidadeValida(quantidade);
  const custoCents = parseReaisToCents(custo);
  const valido = !!produto && qtd !== null && qtd > 0 && custoCents !== null && (!produto.controla_lote || lote.trim().length > 0);

  function salvar() {
    if (!produto || qtd === null || custoCents === null) return;
    setErro(null);
    acao.mutate(
      {
        tipo: "entrada",
        dados: {
          idempotency_key: chave,
          produto_id: produto.produto_id,
          quantidade: qtd,
          custo_unitario_cents: custoCents,
          ...(produto.controla_lote ? { lote_codigo: lote.trim(), ...(validade ? { validade } : {}) } : {}),
          ...(observacao.trim() ? { observacao: observacao.trim() } : {}),
        },
      },
      {
        onSuccess: () => {
          toast.success("Entrada registrada");
          aoFechar();
        },
        onError: (e) => setErro(e instanceof Error ? e.message : "Não foi possível registrar."),
      },
    );
  }

  return (
    <Dialog open onOpenChange={(aberto) => !aberto && aoFechar()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Registrar entrada</DialogTitle>
          <DialogDescription>Mercadoria que chegou. O custo unitário entra no custo médio do produto.</DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <SeletorProduto posicao={posicao} valor={produtoId} aoMudar={setProdutoId} />
          <div className="flex flex-wrap gap-3">
            <div className="space-y-1">
              <Label htmlFor="entrada-qtd">Quantidade{produto ? ` (${unidade(produto.unidade)})` : ""}</Label>
              <Input id="entrada-qtd" inputMode="decimal" className="w-36" value={quantidade} onChange={(e) => setQuantidade(e.target.value)} />
            </div>
            <div className="space-y-1">
              <Label htmlFor="entrada-custo">Custo unitário (R$)</Label>
              <Input id="entrada-custo" inputMode="decimal" className="w-36" placeholder="0,00" value={custo} onChange={(e) => setCusto(e.target.value)} />
            </div>
          </div>
          {produto?.controla_lote && (
            <div className="flex flex-wrap gap-3">
              <div className="space-y-1">
                <Label htmlFor="entrada-lote">Lote</Label>
                <Input id="entrada-lote" className="w-40" maxLength={60} value={lote} onChange={(e) => setLote(e.target.value)} />
              </div>
              <div className="space-y-1">
                <Label htmlFor="entrada-validade">Validade</Label>
                <Input id="entrada-validade" type="date" className="w-44" value={validade} onChange={(e) => setValidade(e.target.value)} />
              </div>
            </div>
          )}
          <div className="space-y-1">
            <Label htmlFor="entrada-obs">Observação (nota fiscal, fornecedor…)</Label>
            <Textarea id="entrada-obs" maxLength={500} value={observacao} onChange={(e) => setObservacao(e.target.value)} />
          </div>
          <Erro texto={erro} />
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={aoFechar}>
            Voltar
          </Button>
          <Button onClick={salvar} disabled={!valido || acao.isPending}>
            {acao.isPending ? "Salvando…" : "Registrar entrada"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function DialogoAjuste({ posicao, produtoInicial, aoFechar }: { posicao: PosicaoProduto[]; produtoInicial?: string; aoFechar: () => void }) {
  const acao = useAcaoEstoque();
  const chave = useChave();
  const comMovimento = posicao.filter((p) => p.ultimo_movimento_em);
  const [produtoId, setProdutoId] = useState(produtoInicial ?? "");
  const [tipo, setTipo] = useState<"ajuste" | "perda">("ajuste");
  const [quantidade, setQuantidade] = useState("");
  const [loteId, setLoteId] = useState("");
  const [motivo, setMotivo] = useState("");
  const [erro, setErro] = useState<string | null>(null);

  const produto = comMovimento.find((p) => p.produto_id === produtoId);
  const qtdDigitada = quantidadeValida(quantidade);
  // Perda é sempre saída: o usuário digita o número, o sinal vem do tipo.
  const qtd = qtdDigitada === null ? null : tipo === "perda" ? -Math.abs(qtdDigitada) : qtdDigitada;
  const valido = !!produto && qtd !== null && motivo.trim().length >= 5 && (!produto.controla_lote || !!loteId);

  function salvar() {
    if (!produto || qtd === null) return;
    setErro(null);
    acao.mutate(
      {
        tipo: "ajuste",
        dados: {
          idempotency_key: chave,
          produto_id: produto.produto_id,
          tipo,
          quantidade: qtd,
          motivo: motivo.trim(),
          ...(produto.controla_lote && loteId ? { lote_id: loteId } : {}),
        },
      },
      {
        onSuccess: () => {
          toast.success(tipo === "perda" ? "Perda registrada" : "Ajuste registrado");
          aoFechar();
        },
        onError: (e) => setErro(e instanceof Error ? e.message : "Não foi possível registrar."),
      },
    );
  }

  return (
    <Dialog open onOpenChange={(aberto) => !aberto && aoFechar()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Ajuste ou perda</DialogTitle>
          <DialogDescription>
            Cria um movimento com o seu motivo. O saldo nunca é editado direto e a saída não pode deixá-lo negativo.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <SeletorProduto
            posicao={comMovimento}
            valor={produtoId}
            aoMudar={(id) => {
              setProdutoId(id);
              setLoteId("");
            }}
          />
          <div className="flex flex-wrap gap-3">
            <div className="space-y-1">
              <Label htmlFor="ajuste-tipo">Tipo</Label>
              <Select value={tipo} onValueChange={(v) => setTipo(v as "ajuste" | "perda")}>
                <SelectTrigger id="ajuste-tipo" className="w-44">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="ajuste">Ajuste (+ ou −)</SelectItem>
                  <SelectItem value="perda">Perda (sai do estoque)</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1">
              <Label htmlFor="ajuste-qtd">{tipo === "perda" ? "Quantidade perdida" : "Quantidade (+ ou −)"}</Label>
              <Input id="ajuste-qtd" inputMode="decimal" className="w-36" value={quantidade} onChange={(e) => setQuantidade(e.target.value)} />
            </div>
          </div>
          {produto?.controla_lote && (
            <div className="space-y-1">
              <Label htmlFor="ajuste-lote">Lote</Label>
              <Select value={loteId} onValueChange={setLoteId}>
                <SelectTrigger id="ajuste-lote">
                  <SelectValue placeholder="Escolha o lote" />
                </SelectTrigger>
                <SelectContent>
                  {produto.lotes.map((l) => (
                    <SelectItem key={l.lote_id} value={l.lote_id}>
                      {l.codigo} — saldo {formatarQuantidade(l.quantidade)}
                      {l.validade ? ` · vence ${dataCurta(l.validade)}` : ""}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}
          <div className="space-y-1">
            <Label htmlFor="ajuste-motivo">Motivo</Label>
            <Textarea id="ajuste-motivo" maxLength={500} value={motivo} onChange={(e) => setMotivo(e.target.value)} />
          </div>
          <Erro texto={erro} />
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={aoFechar}>
            Voltar
          </Button>
          <Button onClick={salvar} disabled={!valido || acao.isPending}>
            {acao.isPending ? "Salvando…" : "Registrar"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function DialogoEstorno({ movimento, aoFechar }: { movimento: MovimentoEstoque; aoFechar: () => void }) {
  const acao = useAcaoEstoque();
  const [motivo, setMotivo] = useState("");
  const [erro, setErro] = useState<string | null>(null);

  function salvar() {
    setErro(null);
    acao.mutate(
      { tipo: "estorno", movimentoId: movimento.id, motivo: motivo.trim() },
      {
        onSuccess: () => {
          toast.success("Movimento estornado");
          aoFechar();
        },
        onError: (e) => setErro(e instanceof Error ? e.message : "Não foi possível estornar."),
      },
    );
  }

  return (
    <Dialog open onOpenChange={(aberto) => !aberto && aoFechar()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Estornar movimento</DialogTitle>
          <DialogDescription>
            {ROTULO_MOVIMENTO_ESTOQUE[movimento.tipo]} de {movimento.quantidade > 0 ? "+" : ""}
            {formatarQuantidade(movimento.quantidade)} {movimento.produto_nome}. O estorno cria o movimento oposto; o original continua no
            histórico.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-1">
          <Label htmlFor="estorno-motivo">Motivo</Label>
          <Textarea id="estorno-motivo" maxLength={500} value={motivo} onChange={(e) => setMotivo(e.target.value)} />
        </div>
        <Erro texto={erro} />
        <DialogFooter>
          <Button variant="outline" onClick={aoFechar}>
            Voltar
          </Button>
          <Button onClick={salvar} disabled={motivo.trim().length < 5 || acao.isPending}>
            {acao.isPending ? "Salvando…" : "Estornar"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
