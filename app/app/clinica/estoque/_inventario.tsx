"use client";
/**
 * Inventário do estoque (Fase 4e — migration 0249).
 *
 * Fluxo: gerente abre (geral ou só alguns produtos) → equipe conta a prateleira
 * → gerente revisa (sistema × contado × diferença em R$) e conclui. Concluir lança
 * um movimento `inventario` por diferença; nada é sobrescrito (R-EST-07).
 *
 * Contagem às cegas: quem conta não vê o saldo do sistema (evita "contar para
 * bater"). A coluna do sistema só aparece na revisão, para quem pode concluir.
 */
import { format } from "date-fns";
import { ptBR } from "date-fns/locale";
import { useMemo, useState } from "react";
import { toast } from "sonner";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import { useAcaoInventario, useInventario, useInventarios } from "@/hooks/clinica/useEstoque";
import { ROTULO_UNIDADE, type Unidade } from "@/lib/clinica/catalogo";
import {
  ROTULO_STATUS_INVENTARIO,
  diferencaDaLinha,
  formatarQuantidade,
  linhaSemLoteDeProdutoComLote,
  resumoDoInventario,
  type InventarioDetalhado,
  type ItemDoInventario,
  type PosicaoProduto,
  type StatusInventario,
} from "@/lib/clinica/estoque";
import { formatCentsBRL } from "@/lib/money";
import { randomId } from "@/lib/random-id";

interface Pode {
  inventario: boolean;
  contar: boolean;
}

const unidade = (u: string) => ROTULO_UNIDADE[u as Unidade] ?? u;
const dataHora = (iso: string) => format(new Date(iso), "dd/MM/yyyy HH:mm", { locale: ptBR });
const dataCurta = (d: string) => format(new Date(`${d}T00:00:00`), "dd/MM/yyyy", { locale: ptBR });

const COR_STATUS: Record<StatusInventario, string> = {
  aberto: "text-info-fg",
  concluido: "text-success-fg",
  cancelado: "text-muted-foreground",
};

/** "12,5" → 12.5 · vazio → null · inválido → NaN. */
function lerContagem(texto: string): number | null {
  const t = texto.trim();
  if (!t) return null;
  const n = Number(t.replace(",", "."));
  if (!Number.isFinite(n) || n < 0 || n > 1_000_000 || Math.round(n * 1000) !== n * 1000) return Number.NaN;
  return n;
}

const textoDe = (n: number | null) => (n === null ? "" : String(n).replace(".", ","));

function Erro({ texto }: { texto: string | null }) {
  if (!texto) return null;
  return (
    <p role="alert" className="text-sm text-error-fg">
      {texto}
    </p>
  );
}

// ---------------------------------------------------------------------------
// Lista
// ---------------------------------------------------------------------------

export function Inventarios({ posicao, pode }: { posicao: PosicaoProduto[]; pode: Pode }) {
  const lista = useInventarios();
  const [abrindo, setAbrindo] = useState(false);
  const [aberto, setAberto] = useState<string | null>(null);

  if (aberto) return <DetalheDoInventario id={aberto} posicao={posicao} pode={pode} aoVoltar={() => setAberto(null)} />;

  const emContagem = (lista.data ?? []).some((i) => i.status === "aberto");

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-muted-foreground">
          Conte a prateleira e compare com o sistema. Ao concluir, cada diferença vira um ajuste &quot;Inventário nº&quot; no livro de movimentos — o
          saldo nunca é sobrescrito.
        </p>
        {pode.inventario && (
          <Button onClick={() => setAbrindo(true)} disabled={emContagem} title={emContagem ? "Conclua ou cancele o inventário em contagem" : undefined}>
            Novo inventário
          </Button>
        )}
      </div>

      {lista.isLoading ? (
        <Skeleton className="h-32 w-full" />
      ) : lista.isError ? (
        <Card className="p-6 text-center text-sm text-error-fg">Erro ao carregar os inventários.</Card>
      ) : (lista.data ?? []).length === 0 ? (
        <Card className="p-8 text-center text-sm text-muted-foreground">Nenhum inventário ainda.</Card>
      ) : (
        <Card>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Inventário</TableHead>
                <TableHead>Situação</TableHead>
                <TableHead className="text-right">Contados</TableHead>
                <TableHead className="text-right">Ações</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {(lista.data ?? []).map((i) => (
                <TableRow key={i.id} data-testid="inventario-linha">
                  <TableCell>
                    <div className="font-medium">Nº {i.numero}</div>
                    <div className="text-xs text-muted-foreground">
                      Aberto em {dataHora(i.aberto_em)}
                      {i.concluido_em && ` · concluído em ${dataHora(i.concluido_em)}`}
                      {i.cancelado_em && ` · cancelado em ${dataHora(i.cancelado_em)}`}
                    </div>
                    {i.observacao && <div className="text-xs text-muted-foreground">{i.observacao}</div>}
                  </TableCell>
                  <TableCell>
                    <Badge variant="outline" className={COR_STATUS[i.status]}>
                      {ROTULO_STATUS_INVENTARIO[i.status]}
                    </Badge>
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {i.contados} de {i.total_itens}
                  </TableCell>
                  <TableCell className="text-right">
                    <Button size="sm" variant={i.status === "aberto" ? "default" : "outline"} onClick={() => setAberto(i.id)}>
                      {i.status === "aberto" && pode.contar ? "Contar" : "Ver"}
                    </Button>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Card>
      )}

      {abrindo && (
        <DialogoAbrir
          posicao={posicao}
          aoFechar={() => setAbrindo(false)}
          aoAbrir={(id) => {
            setAbrindo(false);
            setAberto(id);
          }}
        />
      )}
    </div>
  );
}

function DialogoAbrir({ posicao, aoFechar, aoAbrir }: { posicao: PosicaoProduto[]; aoFechar: () => void; aoAbrir: (id: string) => void }) {
  const acao = useAcaoInventario();
  const [chave] = useState(() => randomId());
  const [modo, setModo] = useState<"geral" | "escolher">("geral");
  const [escolhidos, setEscolhidos] = useState<Set<string>>(new Set());
  const [busca, setBusca] = useState("");
  const [observacao, setObservacao] = useState("");
  const [erro, setErro] = useState<string | null>(null);

  const filtrados = posicao.filter((p) => p.nome.toLowerCase().includes(busca.trim().toLowerCase()));
  const valido = modo === "geral" || escolhidos.size > 0;

  function alternar(id: string) {
    setEscolhidos((atual) => {
      const novo = new Set(atual);
      if (novo.has(id)) novo.delete(id);
      else novo.add(id);
      return novo;
    });
  }

  function abrir() {
    setErro(null);
    acao.mutate(
      {
        tipo: "abrir",
        dados: {
          idempotency_key: chave,
          ...(observacao.trim() ? { observacao: observacao.trim() } : {}),
          ...(modo === "escolher" ? { produto_ids: [...escolhidos] } : {}),
        },
      },
      {
        onSuccess: (res) => {
          const d = (res as { data: { id: string; numero?: number } }).data;
          toast.success(d.numero ? `Inventário nº ${d.numero} aberto` : "Inventário aberto");
          aoAbrir(d.id);
        },
        onError: (e) => setErro(e instanceof Error ? e.message : "Não foi possível abrir."),
      },
    );
  }

  return (
    <Dialog open onOpenChange={(a) => !a && aoFechar()}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>Novo inventário</DialogTitle>
          <DialogDescription>
            Gera uma lista para contar: um item por produto e, no produto com lote, um por lote. Enquanto a contagem estiver aberta, vendas e sessões
            continuam normalmente.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <Select value={modo} onValueChange={(v) => setModo(v as "geral" | "escolher")}>
            <SelectTrigger aria-label="O que contar">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="geral">Todos os produtos (inventário geral)</SelectItem>
              <SelectItem value="escolher">Só alguns produtos</SelectItem>
            </SelectContent>
          </Select>
          {modo === "escolher" && (
            <div className="space-y-2">
              <Input placeholder="Buscar produto" value={busca} onChange={(e) => setBusca(e.target.value)} />
              <ul className="max-h-56 space-y-1 overflow-y-auto rounded-md border p-2 text-sm">
                {filtrados.map((p) => (
                  <li key={p.produto_id}>
                    <label className="flex cursor-pointer items-center gap-2">
                      <input type="checkbox" checked={escolhidos.has(p.produto_id)} onChange={() => alternar(p.produto_id)} />
                      {p.nome}
                    </label>
                  </li>
                ))}
                {filtrados.length === 0 && <li className="text-muted-foreground">Nenhum produto.</li>}
              </ul>
              <p className="text-xs text-muted-foreground">{escolhidos.size} escolhido(s)</p>
            </div>
          )}
          <div className="space-y-1">
            <Label htmlFor="inv-obs">Observação (opcional)</Label>
            <Textarea id="inv-obs" value={observacao} onChange={(e) => setObservacao(e.target.value)} maxLength={500} rows={2} />
          </div>
          <Erro texto={erro} />
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={aoFechar}>
            Cancelar
          </Button>
          <Button onClick={abrir} disabled={!valido || acao.isPending}>
            Abrir inventário
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
// Contagem e revisão
// ---------------------------------------------------------------------------

function DetalheDoInventario({ id, posicao, pode, aoVoltar }: { id: string; posicao: PosicaoProduto[]; pode: Pode; aoVoltar: () => void }) {
  const q = useInventario(id);
  if (q.isLoading) return <Skeleton className="h-48 w-full" />;
  if (q.isError || !q.data)
    return (
      <Card className="space-y-2 p-6 text-center text-sm">
        <p className="text-error-fg">Erro ao carregar o inventário.</p>
        <Button variant="outline" size="sm" onClick={aoVoltar}>
          Voltar
        </Button>
      </Card>
    );
  // `key`: ao recarregar depois de salvar, o formulário recomeça com o que foi gravado.
  return <Contagem key={q.dataUpdatedAt} inventario={q.data} posicao={posicao} pode={pode} aoVoltar={aoVoltar} />;
}

function Contagem({
  inventario,
  posicao,
  pode,
  aoVoltar,
}: {
  inventario: InventarioDetalhado;
  posicao: PosicaoProduto[];
  pode: Pode;
  aoVoltar: () => void;
}) {
  const acao = useAcaoInventario();
  const aberto = inventario.status === "aberto";
  const podeContar = aberto && pode.contar;
  const [textos, setTextos] = useState<Record<string, string>>(() =>
    Object.fromEntries(inventario.itens.map((i) => [i.item_id, textoDe(i.contado)])),
  );
  const [busca, setBusca] = useState("");
  const [soPendentes, setSoPendentes] = useState(false);
  // Contagem às cegas: o sistema aparece só na revisão (quem conclui) ou depois de fechado.
  const [revisao, setRevisao] = useState(!aberto);
  const [dialogo, setDialogo] = useState<"lote" | "concluir" | "cancelar" | null>(null);

  const alterados = useMemo(
    () => inventario.itens.filter((i) => (textos[i.item_id] ?? "") !== textoDe(i.contado)),
    [inventario.itens, textos],
  );
  const invalidos = alterados.filter((i) => {
    const n = lerContagem(textos[i.item_id] ?? "");
    return n === null || Number.isNaN(n) || (linhaSemLoteDeProdutoComLote(i) && n !== 0);
  });
  const resumo = resumoDoInventario(inventario.itens);

  const visiveis = inventario.itens.filter(
    (i) =>
      (!soPendentes || i.contado === null) &&
      `${i.nome} ${i.lote_codigo ?? ""}`.toLowerCase().includes(busca.trim().toLowerCase()),
  );

  function salvar() {
    const itens = alterados.map((i) => ({ item_id: i.item_id, contado: lerContagem(textos[i.item_id] ?? "") as number }));
    acao.mutate(
      { tipo: "contar", id: inventario.id, dados: { itens } },
      {
        onSuccess: () => toast.success(`${itens.length} contagem(ns) salva(s)`),
        onError: (e) => toast.error(e instanceof Error ? e.message : "Não foi possível salvar."),
      },
    );
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="space-y-1">
          <Button variant="ghost" size="sm" onClick={aoVoltar}>
            ← Inventários
          </Button>
          <h2 className="text-lg font-semibold">
            Inventário nº {inventario.numero}{" "}
            <Badge variant="outline" className={COR_STATUS[inventario.status]}>
              {ROTULO_STATUS_INVENTARIO[inventario.status]}
            </Badge>
          </h2>
          <p className="text-xs text-muted-foreground">
            {resumo.contados} de {inventario.itens.length} contados
            {inventario.cancelado_motivo && ` · cancelado: ${inventario.cancelado_motivo}`}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {podeContar && (
            <Button variant="outline" onClick={() => setDialogo("lote")}>
              Lote achado
            </Button>
          )}
          {aberto && pode.inventario && (
            <>
              <Button variant="outline" onClick={() => setRevisao((v) => !v)}>
                {revisao ? "Esconder saldo do sistema" : "Revisar (mostrar sistema)"}
              </Button>
              <Button onClick={() => setDialogo("concluir")} disabled={alterados.length > 0 || resumo.contados === 0}>
                Concluir
              </Button>
              <Button variant="ghost" onClick={() => setDialogo("cancelar")}>
                Cancelar inventário
              </Button>
            </>
          )}
        </div>
      </div>

      {revisao && (
        <div className="grid gap-3 sm:grid-cols-4">
          <Card className="p-3">
            <p className="text-xs text-muted-foreground">Com diferença</p>
            <p className="text-lg font-semibold">{resumo.comDiferenca}</p>
          </Card>
          <Card className="p-3">
            <p className="text-xs text-muted-foreground">Sobrou / faltou</p>
            <p className="text-lg font-semibold">
              {resumo.sobra} / {resumo.falta}
            </p>
          </Card>
          <Card className="p-3">
            <p className="text-xs text-muted-foreground">Não contados (ficam sem ajuste)</p>
            <p className={`text-lg font-semibold ${resumo.faltam > 0 ? "text-warning-fg" : ""}`}>{resumo.faltam}</p>
          </Card>
          <Card className="p-3">
            <p className="text-xs text-muted-foreground">Diferença ao custo médio</p>
            <p className={`text-lg font-semibold ${resumo.diferencaCents < 0 ? "text-error-fg" : ""}`} data-testid="inventario-diferenca">
              {formatCentsBRL(resumo.diferencaCents)}
            </p>
          </Card>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-3">
        <Input className="max-w-xs" placeholder="Buscar produto ou lote" value={busca} onChange={(e) => setBusca(e.target.value)} />
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={soPendentes} onChange={(e) => setSoPendentes(e.target.checked)} />
          Só os não contados
        </label>
      </div>

      <Card>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Produto</TableHead>
              <TableHead className="w-40 text-right">Contado</TableHead>
              {revisao && <TableHead className="text-right">Sistema na contagem</TableHead>}
              {revisao && <TableHead className="text-right">Diferença</TableHead>}
            </TableRow>
          </TableHeader>
          <TableBody>
            {visiveis.map((i) => (
              <LinhaDaContagem
                key={i.item_id}
                item={i}
                texto={textos[i.item_id] ?? ""}
                editavel={podeContar}
                revisao={revisao}
                aoMudar={(t) => setTextos((atual) => ({ ...atual, [i.item_id]: t }))}
              />
            ))}
            {visiveis.length === 0 && (
              <TableRow>
                <TableCell colSpan={4} className="text-center text-sm text-muted-foreground">
                  Nada para mostrar.
                </TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
      </Card>

      {podeContar && (
        <div className="sticky bottom-0 flex flex-wrap items-center justify-end gap-3 border-t bg-background py-3">
          {invalidos.length > 0 && <span className="text-sm text-error-fg">{invalidos.length} contagem(ns) inválida(s)</span>}
          <span className="text-sm text-muted-foreground">{alterados.length} alteração(ões) não salva(s)</span>
          <Button onClick={salvar} disabled={alterados.length === 0 || invalidos.length > 0 || acao.isPending} data-testid="inventario-salvar">
            Salvar contagem
          </Button>
        </div>
      )}

      {dialogo === "lote" && <DialogoLoteAchado inventarioId={inventario.id} posicao={posicao} aoFechar={() => setDialogo(null)} />}
      {dialogo === "concluir" && <DialogoConcluir inventario={inventario} aoFechar={() => setDialogo(null)} aoConcluir={aoVoltar} />}
      {dialogo === "cancelar" && <DialogoCancelar inventarioId={inventario.id} aoFechar={() => setDialogo(null)} aoCancelar={aoVoltar} />}
    </div>
  );
}

function LinhaDaContagem({
  item,
  texto,
  editavel,
  revisao,
  aoMudar,
}: {
  item: ItemDoInventario;
  texto: string;
  editavel: boolean;
  revisao: boolean;
  aoMudar: (t: string) => void;
}) {
  const semLote = linhaSemLoteDeProdutoComLote(item);
  const n = lerContagem(texto);
  const invalido = texto.trim() !== "" && (n === null || Number.isNaN(n) || (semLote && n !== 0));
  const dif = diferencaDaLinha(item);
  return (
    <TableRow data-testid="inventario-item">
      <TableCell>
        <div className="font-medium">{item.nome}</div>
        <div className="text-xs text-muted-foreground">
          {item.lote_codigo
            ? `Lote ${item.lote_codigo}${item.validade ? ` · vence ${dataCurta(item.validade)}` : ""}`
            : semLote
              ? "Sem lote — saída registrada sem lote; na prateleira tudo tem lote, conte 0"
              : null}
        </div>
      </TableCell>
      <TableCell className="text-right">
        {editavel ? (
          <div className="flex items-center justify-end gap-1">
            <Input
              aria-label={`Contagem de ${item.nome}${item.lote_codigo ? ` lote ${item.lote_codigo}` : ""}`}
              inputMode="decimal"
              className={`w-24 text-right ${invalido ? "border-error-fg" : ""}`}
              value={texto}
              onChange={(e) => aoMudar(e.target.value)}
              placeholder={semLote ? "0" : "—"}
            />
            <span className="text-xs text-muted-foreground">{unidade(item.unidade)}</span>
          </div>
        ) : (
          <span className="tabular-nums">{item.contado === null ? "—" : `${formatarQuantidade(item.contado)} ${unidade(item.unidade)}`}</span>
        )}
      </TableCell>
      {revisao && (
        <TableCell className="text-right tabular-nums text-muted-foreground">
          {item.saldo_sistema === null ? "—" : formatarQuantidade(item.saldo_sistema)}
        </TableCell>
      )}
      {revisao && (
        <TableCell className={`text-right tabular-nums ${dif === null || dif === 0 ? "" : dif < 0 ? "text-error-fg" : "text-success-fg"}`}>
          {dif === null ? "—" : `${dif > 0 ? "+" : ""}${formatarQuantidade(dif)}`}
          {dif !== null && dif !== 0 && (
            <div className="text-xs text-muted-foreground">{formatCentsBRL(Math.round(dif * item.custo_medio_cents))}</div>
          )}
        </TableCell>
      )}
    </TableRow>
  );
}

function DialogoLoteAchado({ inventarioId, posicao, aoFechar }: { inventarioId: string; posicao: PosicaoProduto[]; aoFechar: () => void }) {
  const acao = useAcaoInventario();
  const comLote = posicao.filter((p) => p.controla_lote);
  const [produtoId, setProdutoId] = useState("");
  const [codigo, setCodigo] = useState("");
  const [validade, setValidade] = useState("");
  const [qtd, setQtd] = useState("");
  const [erro, setErro] = useState<string | null>(null);
  const n = lerContagem(qtd);
  const valido = !!produtoId && codigo.trim().length > 0 && n !== null && !Number.isNaN(n);

  function gravar() {
    setErro(null);
    acao.mutate(
      {
        tipo: "contar",
        id: inventarioId,
        dados: {
          novos_lotes: [
            { produto_id: produtoId, lote_codigo: codigo.trim(), ...(validade ? { validade } : {}), contado: n as number },
          ],
        },
      },
      {
        onSuccess: () => {
          toast.success("Lote incluído na contagem");
          aoFechar();
        },
        onError: (e) => setErro(e instanceof Error ? e.message : "Não foi possível incluir."),
      },
    );
  }

  return (
    <Dialog open onOpenChange={(a) => !a && aoFechar()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Lote achado na prateleira</DialogTitle>
          <DialogDescription>Para um lote que não está na lista (o sistema não tinha, ou estava zerado). Ele entra contado.</DialogDescription>
        </DialogHeader>
        {comLote.length === 0 ? (
          <p className="text-sm text-muted-foreground">Nenhum produto controla lote.</p>
        ) : (
          <div className="space-y-3">
            <Select value={produtoId} onValueChange={setProdutoId}>
              <SelectTrigger aria-label="Produto">
                <SelectValue placeholder="Produto" />
              </SelectTrigger>
              <SelectContent>
                {comLote.map((p) => (
                  <SelectItem key={p.produto_id} value={p.produto_id}>
                    {p.nome}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <div className="grid gap-3 sm:grid-cols-3">
              <div className="space-y-1">
                <Label htmlFor="la-codigo">Lote</Label>
                <Input id="la-codigo" value={codigo} onChange={(e) => setCodigo(e.target.value)} maxLength={60} />
              </div>
              <div className="space-y-1">
                <Label htmlFor="la-validade">Validade</Label>
                <Input id="la-validade" type="date" value={validade} onChange={(e) => setValidade(e.target.value)} />
              </div>
              <div className="space-y-1">
                <Label htmlFor="la-qtd">Contado</Label>
                <Input id="la-qtd" inputMode="decimal" value={qtd} onChange={(e) => setQtd(e.target.value)} />
              </div>
            </div>
            <Erro texto={erro} />
          </div>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={aoFechar}>
            Cancelar
          </Button>
          <Button onClick={gravar} disabled={!valido || acao.isPending}>
            Incluir
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function DialogoConcluir({ inventario, aoFechar, aoConcluir }: { inventario: InventarioDetalhado; aoFechar: () => void; aoConcluir: () => void }) {
  const acao = useAcaoInventario();
  const [erro, setErro] = useState<string | null>(null);
  const r = resumoDoInventario(inventario.itens);

  function concluir() {
    setErro(null);
    acao.mutate(
      { tipo: "concluir", id: inventario.id },
      {
        onSuccess: (res) => {
          const d = (res as { data: { ajustes: number } }).data;
          toast.success(`Inventário nº ${inventario.numero} concluído: ${d.ajustes} ajuste(s) lançado(s)`);
          aoConcluir();
        },
        onError: (e) => setErro(e instanceof Error ? e.message : "Não foi possível concluir."),
      },
    );
  }

  return (
    <Dialog open onOpenChange={(a) => !a && aoFechar()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Concluir o inventário nº {inventario.numero}?</DialogTitle>
          <DialogDescription>
            Cada diferença vira um ajuste &quot;Inventário nº {inventario.numero}&quot; no livro de movimentos. Não dá para reabrir: para corrigir depois,
            faça um ajuste com motivo.
          </DialogDescription>
        </DialogHeader>
        <ul className="space-y-1 text-sm">
          <li>
            {r.contados} item(ns) contado(s), {r.comDiferenca} com diferença ({r.sobra} sobrando, {r.falta} faltando)
          </li>
          <li>
            Diferença ao custo médio: <strong>{formatCentsBRL(r.diferencaCents)}</strong>
          </li>
          {r.faltam > 0 && <li className="text-warning-fg">{r.faltam} item(ns) não contado(s) ficam como estão (sem ajuste).</li>}
        </ul>
        <Erro texto={erro} />
        <DialogFooter>
          <Button variant="outline" onClick={aoFechar}>
            Voltar
          </Button>
          <Button onClick={concluir} disabled={acao.isPending}>
            Concluir e lançar ajustes
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function DialogoCancelar({ inventarioId, aoFechar, aoCancelar }: { inventarioId: string; aoFechar: () => void; aoCancelar: () => void }) {
  const acao = useAcaoInventario();
  const [motivo, setMotivo] = useState("");
  const [erro, setErro] = useState<string | null>(null);

  function cancelar() {
    setErro(null);
    acao.mutate(
      { tipo: "cancelar", id: inventarioId, motivo: motivo.trim() },
      {
        onSuccess: () => {
          toast.success("Inventário cancelado");
          aoCancelar();
        },
        onError: (e) => setErro(e instanceof Error ? e.message : "Não foi possível cancelar."),
      },
    );
  }

  return (
    <Dialog open onOpenChange={(a) => !a && aoFechar()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Cancelar o inventário?</DialogTitle>
          <DialogDescription>Nada foi lançado no estoque. As contagens ficam registradas, mas não geram ajuste.</DialogDescription>
        </DialogHeader>
        <div className="space-y-1">
          <Label htmlFor="inv-motivo">Motivo</Label>
          <Textarea id="inv-motivo" value={motivo} onChange={(e) => setMotivo(e.target.value)} maxLength={500} rows={2} />
        </div>
        <Erro texto={erro} />
        <DialogFooter>
          <Button variant="outline" onClick={aoFechar}>
            Voltar
          </Button>
          <Button variant="destructive" onClick={cancelar} disabled={motivo.trim().length < 5 || acao.isPending}>
            Cancelar inventário
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
