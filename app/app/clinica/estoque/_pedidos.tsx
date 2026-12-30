"use client";
/**
 * Pedidos da rede (Fase 4f — migration 0253): a loja pede à central; a central
 * recebe, separa e despacha; a loja confere e dá o recebimento.
 *
 * Experiência de app de delivery: catálogo com carrinho, a fila da central com
 * "Novos" em destaque, a guia com a linha do tempo de cada passo, e tudo
 * atualizando sozinho a cada 30 s. Os botões são os do lado e do status
 * (`acoesDaTransferencia`); o banco confere de novo.
 */
import { format, formatDistanceToNowStrict } from "date-fns";
import { ptBR } from "date-fns/locale";
import { useMemo, useState } from "react";
import { toast } from "sonner";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import {
  useAcaoTransferencia,
  useRedeDoEstoque,
  useTransferencia,
  useTransferencias,
  type RedeDoEstoque,
} from "@/hooks/clinica/useEstoque";
import { ROTULO_UNIDADE, type Unidade } from "@/lib/clinica/catalogo";
import {
  ETAPAS_TRANSFERENCIA,
  ROTULO_STATUS_TRANSFERENCIA,
  acoesDaTransferencia,
  custoDeEntradaCents,
  divergenciaDaTransferencia,
  formatarQuantidade,
  numeroDoPedido,
  transferenciaEmAndamento,
  valorDaGuiaCents,
  type EnvioDaTransferencia,
  type ProdutoDaCentral,
  type StatusTransferencia,
  type Transferencia,
  type TransferenciaDetalhada,
} from "@/lib/clinica/estoque";
import { formatCentsBRL, parseReaisToCents } from "@/lib/money";
import { randomId } from "@/lib/random-id";
import { CheckCircle, Clock, Minus, Package, Plus, ShoppingCart, Truck, XCircle } from "@/lib/ui/icons";

export interface PodePedidos {
  pedir: boolean;
  atender: boolean;
  recusar: boolean;
  receber: boolean;
}

const unidade = (u: string) => ROTULO_UNIDADE[u as Unidade] ?? u;
const dataHora = (iso: string) => format(new Date(iso), "dd/MM 'às' HH:mm", { locale: ptBR });
const haQuanto = (iso: string) => formatDistanceToNowStrict(new Date(iso), { addSuffix: true, locale: ptBR });
const erroDe = (e: unknown, padrao: string) => (e instanceof Error ? e.message : padrao);

const VARIANTE_STATUS: Record<StatusTransferencia, "default" | "info" | "warning" | "success" | "error" | "neutral"> = {
  solicitado: "warning",
  aceito: "info",
  em_separacao: "info",
  despachado: "default",
  recebido: "success",
  recusado: "error",
  cancelado: "neutral",
};

function SeloStatus({ status, divergente }: { status: StatusTransferencia; divergente?: boolean }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      <Badge variant={VARIANTE_STATUS[status]}>{ROTULO_STATUS_TRANSFERENCIA[status]}</Badge>
      {divergente ? <Badge variant="warning">com divergência</Badge> : null}
    </span>
  );
}

// ---------------------------------------------------------------------------
// Aba
// ---------------------------------------------------------------------------

export function PedidosDaRede({ pode, pedidoInicial }: { pode: PodePedidos; pedidoInicial?: string | null }) {
  const rede = useRedeDoEstoque();
  const emRede = Boolean(rede.data?.rede);
  const lista = useTransferencias(emRede);
  const [aberto, setAberto] = useState<string | null>(pedidoInicial ?? null);
  const [novo, setNovo] = useState(false);

  if (rede.isLoading) return <Skeleton className="h-40 w-full" />;
  if (rede.isError || !rede.data) {
    return <p className="rounded-md border border-destructive/30 bg-destructive/5 p-4 text-sm text-destructive">Não foi possível carregar a rede.</p>;
  }
  if (!rede.data.rede) {
    return (
      <Card className="flex flex-col items-center gap-2 p-10 text-center">
        <Package size={28} className="text-muted-foreground/60" aria-hidden />
        <p className="text-sm font-medium">Esta clínica não faz parte de uma rede</p>
        <p className="max-w-md text-xs text-muted-foreground">
          Quando a clínica estiver ligada a uma franqueadora, os pedidos de reposição à central aparecem aqui. Fale com o suporte
          para configurar a rede.
        </p>
      </Card>
    );
  }

  const ehCentral = rede.data.papel === "franchisor";
  const pedidos = lista.data ?? [];

  return (
    <div className="space-y-4">
      <CabecalhoDaRede rede={rede.data} onNovo={() => setNovo(true)} podePedir={pode.pedir && !ehCentral} />
      {lista.isLoading ? (
        <Skeleton className="h-40 w-full" />
      ) : ehCentral ? (
        <FilaDaCentral pedidos={pedidos} onAbrir={setAberto} />
      ) : (
        <PedidosDaLoja pedidos={pedidos} onAbrir={setAberto} onNovo={pode.pedir ? () => setNovo(true) : undefined} />
      )}
      {novo && rede.data.catalogo ? (
        <NovoPedido
          central={rede.data.catalogo.central?.nome ?? rede.data.central?.nome ?? "central"}
          produtos={rede.data.catalogo.produtos}
          motivo={rede.data.catalogo.motivo}
          onClose={() => setNovo(false)}
          onCriado={(id) => {
            setNovo(false);
            setAberto(id);
          }}
        />
      ) : null}
      {aberto ? <GuiaDoPedido id={aberto} pode={pode} onClose={() => setAberto(null)} /> : null}
    </div>
  );
}

function CabecalhoDaRede({ rede, onNovo, podePedir }: { rede: RedeDoEstoque; onNovo: () => void; podePedir: boolean }) {
  const ehCentral = rede.papel === "franchisor";
  return (
    <Card className="flex flex-wrap items-center justify-between gap-3 p-4">
      <div>
        <p className="text-xs text-muted-foreground">Rede {rede.rede?.nome}</p>
        <p className="text-sm font-medium">
          {ehCentral
            ? `Você é a central · ${rede.unidades?.length ?? 0} loja(s) na rede`
            : `Os pedidos vão para a central ${rede.central?.nome ?? ""}`}
        </p>
      </div>
      <div className="flex items-center gap-3">
        {ehCentral && rede.pendencias.novos > 0 ? (
          <span className="inline-flex items-center gap-2 text-sm font-medium text-warning-fg" data-testid="pedidos-novos">
            <span className="relative flex h-2.5 w-2.5">
              <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-amber-500 opacity-75" />
              <span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-amber-500" />
            </span>
            {rede.pendencias.novos} pedido(s) novo(s)
          </span>
        ) : null}
        {!ehCentral && rede.pendencias.a_caminho > 0 ? (
          <span className="inline-flex items-center gap-1.5 text-sm font-medium">
            <Truck size={16} aria-hidden /> {rede.pendencias.a_caminho} a caminho — confira ao chegar
          </span>
        ) : null}
        {podePedir ? (
          <Button size="sm" onClick={onNovo}>
            <ShoppingCart size={16} aria-hidden />
            Novo pedido
          </Button>
        ) : null}
      </div>
    </Card>
  );
}

function CartaoDoPedido({ p, onAbrir }: { p: Transferencia; onAbrir: (id: string) => void }) {
  const novo = p.lado === "central" && p.status === "solicitado";
  return (
    <button
      type="button"
      onClick={() => onAbrir(p.id)}
      className={`w-full rounded-lg border p-3 text-left transition-colors hover:bg-muted/50 ${novo ? "border-amber-500/60 bg-amber-500/5" : "border-border"}`}
      data-testid="cartao-pedido"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="text-sm font-semibold">
            Pedido {numeroDoPedido(p.numero)} · {p.lado === "central" ? p.destino_nome : p.origem_nome}
          </p>
          <p className="text-xs text-muted-foreground">
            {p.total_itens} {p.total_itens === 1 ? "item" : "itens"} · {p.solicitado_por_nome ?? "—"} · {haQuanto(p.solicitado_em)}
          </p>
        </div>
        <SeloStatus status={p.status} divergente={p.divergente} />
      </div>
      {transferenciaEmAndamento(p.status) ? <BarraDeEtapas status={p.status} compacta /> : null}
    </button>
  );
}

function Secao({ titulo, vazio, pedidos, onAbrir }: { titulo: string; vazio: string; pedidos: Transferencia[]; onAbrir: (id: string) => void }) {
  return (
    <section className="space-y-2">
      <h3 className="text-sm font-semibold">
        {titulo} <span className="font-normal text-muted-foreground">({pedidos.length})</span>
      </h3>
      {pedidos.length === 0 ? (
        <p className="rounded-md border border-dashed border-border p-4 text-center text-xs text-muted-foreground">{vazio}</p>
      ) : (
        <div className="space-y-2">
          {pedidos.map((p) => (
            <CartaoDoPedido key={p.id} p={p} onAbrir={onAbrir} />
          ))}
        </div>
      )}
    </section>
  );
}

function FilaDaCentral({ pedidos, onAbrir }: { pedidos: Transferencia[]; onAbrir: (id: string) => void }) {
  const recebidos = pedidos.filter((p) => p.lado === "central");
  return (
    <div className="grid gap-4 lg:grid-cols-3">
      <Secao titulo="Novos" vazio="Nenhum pedido novo." pedidos={recebidos.filter((p) => p.status === "solicitado")} onAbrir={onAbrir} />
      <Secao
        titulo="Em andamento"
        vazio="Nada em separação ou a caminho."
        pedidos={recebidos.filter((p) => ["aceito", "em_separacao", "despachado"].includes(p.status))}
        onAbrir={onAbrir}
      />
      <Secao titulo="Concluídos" vazio="Nenhum pedido concluído ainda." pedidos={recebidos.filter((p) => !transferenciaEmAndamento(p.status))} onAbrir={onAbrir} />
    </div>
  );
}

function PedidosDaLoja({ pedidos, onAbrir, onNovo }: { pedidos: Transferencia[]; onAbrir: (id: string) => void; onNovo?: () => void }) {
  const meus = pedidos.filter((p) => p.lado === "loja");
  if (meus.length === 0) {
    return (
      <Card className="flex flex-col items-center gap-3 p-10 text-center">
        <ShoppingCart size={28} className="text-muted-foreground/60" aria-hidden />
        <p className="text-sm font-medium">Nenhum pedido ainda</p>
        <p className="text-xs text-muted-foreground">Peça produtos à central da rede: ela recebe o aviso na hora e você acompanha cada passo aqui.</p>
        {onNovo ? (
          <Button size="sm" onClick={onNovo}>
            Fazer o primeiro pedido
          </Button>
        ) : null}
      </Card>
    );
  }
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Secao titulo="Em andamento" vazio="Nenhum pedido em andamento." pedidos={meus.filter((p) => transferenciaEmAndamento(p.status))} onAbrir={onAbrir} />
      <Secao titulo="Concluídos" vazio="Nenhum pedido concluído ainda." pedidos={meus.filter((p) => !transferenciaEmAndamento(p.status))} onAbrir={onAbrir} />
    </div>
  );
}

// ---------------------------------------------------------------------------
// Etapas e linha do tempo
// ---------------------------------------------------------------------------

function BarraDeEtapas({ status, compacta }: { status: StatusTransferencia; compacta?: boolean }) {
  const atual = (ETAPAS_TRANSFERENCIA as readonly StatusTransferencia[]).indexOf(status);
  return (
    <ol className={`flex items-center gap-1 ${compacta ? "mt-2" : "mt-1"}`} aria-label="Etapas do pedido">
      {ETAPAS_TRANSFERENCIA.map((e, i) => (
        <li key={e} className="flex flex-1 flex-col gap-1">
          <span className={`h-1.5 rounded-full ${i <= atual ? "bg-primary" : "bg-muted"}`} />
          {!compacta ? (
            <span className={`text-[11px] ${i <= atual ? "font-medium text-foreground" : "text-muted-foreground"}`}>
              {ROTULO_STATUS_TRANSFERENCIA[e]}
            </span>
          ) : null}
        </li>
      ))}
    </ol>
  );
}

function LinhaDoTempo({ t }: { t: TransferenciaDetalhada }) {
  return (
    <ol className="space-y-3">
      {t.eventos.map((e) => {
        const ruim = e.status === "recusado" || e.status === "cancelado";
        return (
          <li key={e.id} className="flex gap-3">
            <span className="mt-0.5">
              {ruim ? <XCircle size={18} className="text-error-fg" aria-hidden /> : <CheckCircle size={18} className="text-success-fg" aria-hidden />}
            </span>
            <div className="min-w-0">
              <p className="text-sm font-medium">{ROTULO_STATUS_TRANSFERENCIA[e.status] ?? e.status}</p>
              <p className="text-xs text-muted-foreground">
                {dataHora(e.em)} · {e.ator_nome ?? "—"} ({e.lado === "central" ? t.origem_nome : t.destino_nome})
              </p>
              {e.nota ? <p className="mt-0.5 text-xs">“{e.nota}”</p> : null}
            </div>
          </li>
        );
      })}
      {transferenciaEmAndamento(t.status) ? (
        <li className="flex gap-3 text-muted-foreground">
          <Clock size={18} aria-hidden />
          <p className="text-sm">{proximoPasso(t)}</p>
        </li>
      ) : null}
    </ol>
  );
}

function proximoPasso(t: Transferencia): string {
  const central = t.lado === "central";
  switch (t.status) {
    case "solicitado":
      return central ? "Toque em \"Receber pedido\" para a loja saber que a central viu." : "Aguardando a central receber o pedido.";
    case "aceito":
    case "em_separacao":
      return central ? "Separe os produtos e despache." : "A central está preparando o seu pedido.";
    case "despachado":
      return central
        ? "Aguardando a loja conferir e dar o recebimento."
        : `A caminho${t.previsao_entrega ? ` (previsão ${format(new Date(`${t.previsao_entrega}T00:00:00`), "dd/MM")})` : ""}. Confira ao chegar.`;
    default:
      return "";
  }
}

// ---------------------------------------------------------------------------
// Guia do pedido (detalhe)
// ---------------------------------------------------------------------------

type DialogoGuia = "despachar" | "receber" | "cancelar" | "recusar" | null;

function GuiaDoPedido({ id, pode, onClose }: { id: string; pode: PodePedidos; onClose: () => void }) {
  const q = useTransferencia(id);
  const acao = useAcaoTransferencia();
  const [dialogo, setDialogo] = useState<DialogoGuia>(null);
  const t = q.data;

  const permitido = (a: ReturnType<typeof acoesDaTransferencia>[number]) => {
    if (a === "aceitar" || a === "separar" || a === "despachar") return pode.atender;
    if (a === "recusar") return pode.recusar;
    if (a === "receber") return pode.receber;
    return pode.pedir;
  };
  const acoes = t ? acoesDaTransferencia(t.status, t.lado).filter(permitido) : [];

  const passoSimples = (tipo: "aceitar" | "separar", ok: string) =>
    acao.mutate({ tipo, id }, { onSuccess: () => toast.success(ok), onError: (e) => toast.error(erroDe(e, "Não foi possível atualizar o pedido.")) });

  return (
    <Sheet open onOpenChange={(o) => !o && onClose()}>
      <SheetContent className="w-full overflow-y-auto sm:max-w-2xl">
        {q.isLoading || !t ? (
          q.isError ? (
            <p className="p-4 text-sm text-destructive">Pedido não encontrado.</p>
          ) : (
            <Skeleton className="m-4 h-64" />
          )
        ) : (
          <div className="space-y-5">
            <SheetHeader>
              <SheetTitle className="flex flex-wrap items-center gap-2">
                Pedido {numeroDoPedido(t.numero)} <SeloStatus status={t.status} divergente={t.divergente} />
              </SheetTitle>
              <SheetDescription>
                {t.destino_nome} → {t.origem_nome} · pedido por {t.solicitado_por_nome ?? "—"} em {dataHora(t.solicitado_em)}
              </SheetDescription>
            </SheetHeader>

            {transferenciaEmAndamento(t.status) ? <BarraDeEtapas status={t.status} /> : null}
            {t.encerrado_motivo ? (
              <p className="rounded-md border border-destructive/30 bg-destructive/5 p-3 text-sm">
                {t.status === "recusado" ? "Recusado pela central" : "Cancelado pela loja"}: {t.encerrado_motivo}
              </p>
            ) : null}
            {t.observacao ? <p className="rounded-md bg-muted/50 p-3 text-sm">Observação da loja: {t.observacao}</p> : null}

            {acoes.length > 0 ? (
              <div className="flex flex-wrap gap-2">
                {acoes.includes("aceitar") ? (
                  <Button disabled={acao.isPending} onClick={() => passoSimples("aceitar", "Pedido recebido — a loja foi avisada")}>
                    <CheckCircle size={16} aria-hidden /> Receber pedido
                  </Button>
                ) : null}
                {acoes.includes("separar") ? (
                  <Button variant="outline" disabled={acao.isPending} onClick={() => passoSimples("separar", "Separação iniciada — a loja foi avisada")}>
                    <Package size={16} aria-hidden /> Iniciar separação
                  </Button>
                ) : null}
                {acoes.includes("despachar") ? (
                  <Button disabled={acao.isPending} onClick={() => setDialogo("despachar")}>
                    <Truck size={16} aria-hidden /> Despachar
                  </Button>
                ) : null}
                {acoes.includes("receber") ? (
                  <Button disabled={acao.isPending} onClick={() => setDialogo("receber")}>
                    <CheckCircle size={16} aria-hidden /> Conferir e receber
                  </Button>
                ) : null}
                {acoes.includes("recusar") ? (
                  <Button variant="ghost" disabled={acao.isPending} onClick={() => setDialogo("recusar")}>
                    Recusar
                  </Button>
                ) : null}
                {acoes.includes("cancelar") ? (
                  <Button variant="ghost" disabled={acao.isPending} onClick={() => setDialogo("cancelar")}>
                    Cancelar pedido
                  </Button>
                ) : null}
              </div>
            ) : null}

            <ItensDaGuia t={t} />

            <section className="space-y-2">
              <h3 className="text-sm font-semibold">Linha do tempo</h3>
              <LinhaDoTempo t={t} />
            </section>

            {dialogo === "despachar" ? <DialogoDespachar t={t} onClose={() => setDialogo(null)} /> : null}
            {dialogo === "receber" ? <DialogoReceber t={t} onClose={() => setDialogo(null)} /> : null}
            {dialogo === "cancelar" || dialogo === "recusar" ? (
              <DialogoMotivo t={t} tipo={dialogo} onClose={() => setDialogo(null)} />
            ) : null}
          </div>
        )}
      </SheetContent>
    </Sheet>
  );
}

function ItensDaGuia({ t }: { t: TransferenciaDetalhada }) {
  const despachado = t.itens.some((i) => i.envios.length > 0);
  const conferido = t.status === "recebido";
  const resumo = divergenciaDaTransferencia(t.itens);
  return (
    <section className="space-y-2">
      <h3 className="text-sm font-semibold">Itens</h3>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Produto</TableHead>
            <TableHead className="text-right">Pedido</TableHead>
            {despachado ? <TableHead className="text-right">Enviado</TableHead> : null}
            {conferido ? <TableHead className="text-right">Recebido</TableHead> : null}
          </TableRow>
        </TableHeader>
        <TableBody>
          {t.itens.map((i) => {
            const recebido = i.envios.reduce((s, e) => s + (e.quantidade_recebida ?? 0), 0);
            const diferente = conferido && i.quantidade_enviada !== null && recebido !== i.quantidade_enviada;
            return (
              <TableRow key={i.id}>
                <TableCell>
                  <p className="font-medium">{i.nome}</p>
                  {i.envios
                    .filter((e) => e.lote_codigo)
                    .map((e) => (
                      <p key={e.id} className="text-xs text-muted-foreground">
                        Lote {e.lote_codigo}
                        {e.validade ? ` · val. ${format(new Date(`${e.validade}T00:00:00`), "dd/MM/yyyy")}` : ""} · {formatarQuantidade(e.quantidade_enviada)}
                      </p>
                    ))}
                  {i.envios.filter((e) => e.observacao).map((e) => (
                    <p key={`${e.id}-obs`} className="text-xs text-warning-fg">
                      “{e.observacao}”
                    </p>
                  ))}
                </TableCell>
                <TableCell className="text-right">
                  {formatarQuantidade(i.quantidade_solicitada)} {unidade(i.unidade)}
                </TableCell>
                {despachado ? (
                  <TableCell className={`text-right ${i.quantidade_enviada !== null && i.quantidade_enviada < i.quantidade_solicitada ? "text-warning-fg" : ""}`}>
                    {i.quantidade_enviada === null ? "—" : formatarQuantidade(i.quantidade_enviada)}
                  </TableCell>
                ) : null}
                {conferido ? <TableCell className={`text-right ${diferente ? "font-semibold text-error-fg" : ""}`}>{formatarQuantidade(recebido)}</TableCell> : null}
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
      {despachado ? (
        <p className="text-xs text-muted-foreground">
          Valor a custo: {formatCentsBRL(valorDaGuiaCents(t.itens))} · Frete: {formatCentsBRL(t.frete_cents)}
          {t.previsao_entrega ? ` · Previsão: ${format(new Date(`${t.previsao_entrega}T00:00:00`), "dd/MM/yyyy")}` : ""}
          {conferido && resumo.faltou !== 0 ? ` · Diferença na conferência: ${formatarQuantidade(resumo.faltou)}` : ""}
        </p>
      ) : null}
    </section>
  );
}

// ---------------------------------------------------------------------------
// Novo pedido (catálogo da central + carrinho)
// ---------------------------------------------------------------------------

function NovoPedido({
  central,
  produtos,
  motivo,
  onClose,
  onCriado,
}: {
  central: string;
  produtos: ProdutoDaCentral[];
  motivo?: string;
  onClose: () => void;
  onCriado: (id: string) => void;
}) {
  const acao = useAcaoTransferencia();
  const [busca, setBusca] = useState("");
  const [carrinho, setCarrinho] = useState<Record<string, number>>({});
  const [obs, setObs] = useState("");
  const [erro, setErro] = useState<string | null>(null);
  // Uma chave por tentativa de envio: reenviar o mesmo pedido (clique duplo, rede lenta) não duplica.
  const [chave] = useState(() => randomId());

  const visiveis = useMemo(() => {
    const b = busca.trim().toLowerCase();
    return produtos.filter((p) => !b || p.nome.toLowerCase().includes(b) || (p.sku ?? "").toLowerCase().includes(b));
  }, [produtos, busca]);
  const itens = Object.entries(carrinho).filter(([, q]) => q > 0);
  const mudar = (id: string, q: number) => setCarrinho((c) => ({ ...c, [id]: Math.max(0, Math.min(1_000_000, Math.round(q * 1000) / 1000)) }));

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>Novo pedido à central {central}</DialogTitle>
          <DialogDescription>Escolha os produtos e as quantidades. A central recebe o aviso na hora.</DialogDescription>
        </DialogHeader>
        {motivo === "central_sem_estoque" || produtos.length === 0 ? (
          <p className="rounded-md bg-muted/50 p-4 text-sm">A central ainda não tem produtos no catálogo para pedir.</p>
        ) : (
          <div className="space-y-3">
            <Input placeholder="Buscar produto" value={busca} onChange={(e) => setBusca(e.target.value)} />
            <ul className="max-h-80 divide-y divide-border overflow-y-auto rounded-md border border-border">
              {visiveis.map((p) => {
                const q = carrinho[p.id] ?? 0;
                return (
                  <li key={p.id} className="flex items-center justify-between gap-3 px-3 py-2">
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium">{p.nome}</p>
                      <p className="text-xs text-muted-foreground">
                        {unidade(p.unidade)}
                        {p.sku ? ` · ${p.sku}` : ""} ·{" "}
                        {p.disponivel ? <span className="text-success-fg">disponível</span> : <span className="text-warning-fg">sem saldo na central agora</span>}
                      </p>
                    </div>
                    {q === 0 ? (
                      <Button size="sm" variant="outline" onClick={() => mudar(p.id, 1)}>
                        <Plus size={14} aria-hidden /> Adicionar
                      </Button>
                    ) : (
                      <div className="flex items-center gap-1">
                        <Button size="icon" variant="outline" className="h-8 w-8" aria-label="Menos" onClick={() => mudar(p.id, q - 1)}>
                          <Minus size={14} aria-hidden />
                        </Button>
                        <Input
                          className="h-8 w-20 text-center"
                          inputMode="decimal"
                          value={String(q)}
                          onChange={(e) => {
                            const n = Number(e.target.value.replace(",", "."));
                            if (Number.isFinite(n)) mudar(p.id, n);
                          }}
                        />
                        <Button size="icon" variant="outline" className="h-8 w-8" aria-label="Mais" onClick={() => mudar(p.id, q + 1)}>
                          <Plus size={14} aria-hidden />
                        </Button>
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
            <div className="space-y-1.5">
              <Label htmlFor="pedido-obs">Observação para a central (opcional)</Label>
              <Textarea id="pedido-obs" value={obs} onChange={(e) => setObs(e.target.value)} maxLength={500} rows={2} />
            </div>
            {erro ? <p className="text-sm text-destructive">{erro}</p> : null}
          </div>
        )}
        <DialogFooter className="items-center gap-2 sm:justify-between">
          <p className="text-sm text-muted-foreground">
            {itens.length} {itens.length === 1 ? "produto" : "produtos"} no pedido
          </p>
          <div className="flex gap-2">
            <Button variant="ghost" onClick={onClose}>
              Cancelar
            </Button>
            <Button
              disabled={acao.isPending || itens.length === 0}
              onClick={() =>
                acao.mutate(
                  {
                    tipo: "solicitar",
                    dados: {
                      idempotency_key: chave,
                      observacao: obs.trim() || undefined,
                      itens: itens.map(([produto_id, quantidade]) => ({ produto_id, quantidade })),
                    },
                  },
                  {
                    onSuccess: (res) => {
                      const d = (res as { data: { id: string; numero: number } }).data;
                      toast.success(`Pedido ${numeroDoPedido(d.numero)} enviado — a central foi avisada`);
                      onCriado(d.id);
                    },
                    onError: (e) => setErro(erroDe(e, "Não foi possível enviar o pedido.")),
                  },
                )
              }
            >
              Enviar pedido
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
// Despachar (central)
// ---------------------------------------------------------------------------

function DialogoDespachar({ t, onClose }: { t: TransferenciaDetalhada; onClose: () => void }) {
  const acao = useAcaoTransferencia();
  const [qtd, setQtd] = useState<Record<string, string>>(() => Object.fromEntries(t.itens.map((i) => [i.id, String(i.quantidade_solicitada)])));
  const [frete, setFrete] = useState("");
  const [previsao, setPrevisao] = useState("");
  const [obs, setObs] = useState("");
  const [erro, setErro] = useState<string | null>(null);

  const numeros = t.itens.map((i) => ({ i, n: Number((qtd[i.id] ?? "").replace(",", ".")) }));
  const invalido = numeros.some(({ n }) => !Number.isFinite(n) || n < 0) || numeros.every(({ n }) => n === 0);
  const freteCents = frete.trim() ? parseReaisToCents(frete) : 0;

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-xl">
        <DialogHeader>
          <DialogTitle>Despachar pedido {numeroDoPedido(t.numero)}</DialogTitle>
          <DialogDescription>
            Confira o que vai na caixa. Pode mandar menos (ou zero) de um item. Os lotes saem do que vence primeiro; lote vencido não sai.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <ul className="divide-y divide-border rounded-md border border-border">
            {t.itens.map((i) => (
              <li key={i.id} className="flex items-center justify-between gap-3 px-3 py-2">
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium">{i.nome}</p>
                  <p className="text-xs text-muted-foreground">
                    Pedido: {formatarQuantidade(i.quantidade_solicitada)} {unidade(i.unidade)}
                  </p>
                </div>
                <Input
                  className="h-8 w-24 text-right"
                  inputMode="decimal"
                  aria-label={`Quantidade a enviar de ${i.nome}`}
                  value={qtd[i.id] ?? ""}
                  onChange={(e) => setQtd((q) => ({ ...q, [i.id]: e.target.value }))}
                />
              </li>
            ))}
          </ul>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="frete">Frete (R$)</Label>
              <Input id="frete" inputMode="decimal" placeholder="0,00" value={frete} onChange={(e) => setFrete(e.target.value)} />
              <p className="text-xs text-muted-foreground">Entra no custo dos produtos na loja. A transferência em si não é cobrada.</p>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="previsao">Previsão de entrega</Label>
              <Input id="previsao" type="date" value={previsao} onChange={(e) => setPrevisao(e.target.value)} />
            </div>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="despacho-obs">Observação para a loja (opcional)</Label>
            <Textarea id="despacho-obs" rows={2} maxLength={500} value={obs} onChange={(e) => setObs(e.target.value)} />
          </div>
          {freteCents === null ? <p className="text-sm text-destructive">Frete inválido.</p> : null}
          {erro ? <p className="text-sm text-destructive">{erro}</p> : null}
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            Voltar
          </Button>
          <Button
            disabled={acao.isPending || invalido || freteCents === null}
            onClick={() =>
              acao.mutate(
                {
                  tipo: "despachar",
                  id: t.id,
                  dados: {
                    itens: numeros.map(({ i, n }) => ({ item_id: i.id, quantidade: n })),
                    frete_cents: freteCents ?? 0,
                    previsao_entrega: previsao || undefined,
                    observacao: obs.trim() || undefined,
                  },
                },
                {
                  onSuccess: () => {
                    toast.success("Pedido despachado — a loja foi avisada");
                    onClose();
                  },
                  onError: (e) => setErro(erroDe(e, "Não foi possível despachar.")),
                },
              )
            }
          >
            <Truck size={16} aria-hidden /> Despachar
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
// Receber com conferência (loja)
// ---------------------------------------------------------------------------

function DialogoReceber({ t, onClose }: { t: TransferenciaDetalhada; onClose: () => void }) {
  const acao = useAcaoTransferencia();
  const envios = useMemo(() => t.itens.flatMap((i) => i.envios.map((e) => ({ item: i, e }))), [t.itens]);
  const [recebido, setRecebido] = useState<Record<string, string>>(() => Object.fromEntries(envios.map(({ e }) => [e.id, String(e.quantidade_enviada)])));
  const [notas, setNotas] = useState<Record<string, string>>({});
  const [obs, setObs] = useState("");
  const [erro, setErro] = useState<string | null>(null);

  const valor = (e: EnvioDaTransferencia) => Number((recebido[e.id] ?? "").replace(",", "."));
  const invalido = envios.some(({ e }) => {
    const n = valor(e);
    return !Number.isFinite(n) || n < 0 || n > e.quantidade_enviada;
  });
  const comDiferenca = envios.filter(({ e }) => valor(e) !== e.quantidade_enviada).length;

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>Conferir e receber o pedido {numeroDoPedido(t.numero)}</DialogTitle>
          <DialogDescription>
            Confira cada linha com o que chegou. Se faltou ou veio avariado, ajuste a quantidade e diga o que houve. Só o que você confirmar
            entra no seu estoque.
          </DialogDescription>
        </DialogHeader>
        <ul className="max-h-96 divide-y divide-border overflow-y-auto rounded-md border border-border">
          {envios.map(({ item, e }) => {
            const diferente = valor(e) !== e.quantidade_enviada;
            return (
              <li key={e.id} className="space-y-2 px-3 py-2">
                <div className="flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <p className="truncate text-sm font-medium">{item.nome}</p>
                    <p className="text-xs text-muted-foreground">
                      {e.lote_codigo ? `Lote ${e.lote_codigo}${e.validade ? ` · val. ${format(new Date(`${e.validade}T00:00:00`), "dd/MM/yyyy")}` : ""} · ` : ""}
                      enviado {formatarQuantidade(e.quantidade_enviada)} {unidade(item.unidade)} · custo {formatCentsBRL(custoDeEntradaCents(e))}/un
                    </p>
                  </div>
                  <Input
                    className={`h-8 w-24 text-right ${diferente ? "border-warning-fg" : ""}`}
                    inputMode="decimal"
                    aria-label={`Quantidade recebida de ${item.nome}`}
                    value={recebido[e.id] ?? ""}
                    onChange={(ev) => {
                      setErro(null);
                      setRecebido((r) => ({ ...r, [e.id]: ev.target.value }));
                    }}
                  />
                </div>
                {diferente ? (
                  <Input
                    placeholder="O que houve? (ex.: 2 frascos quebrados)"
                    maxLength={300}
                    value={notas[e.id] ?? ""}
                    onChange={(ev) => setNotas((n) => ({ ...n, [e.id]: ev.target.value }))}
                  />
                ) : null}
              </li>
            );
          })}
        </ul>
        <div className="space-y-1.5">
          <Label htmlFor="receb-obs">Observação (opcional)</Label>
          <Textarea id="receb-obs" rows={2} maxLength={500} value={obs} onChange={(e) => setObs(e.target.value)} />
        </div>
        {comDiferenca > 0 ? (
          <p className="rounded-md border border-amber-500/40 bg-amber-500/10 p-3 text-sm">
            {comDiferenca} linha(s) com diferença. A central será avisada da divergência.
          </p>
        ) : null}
        {invalido ? <p className="text-sm text-destructive">A quantidade recebida vai de 0 até o que foi enviado.</p> : null}
        {erro ? <p className="text-sm text-destructive">{erro}</p> : null}
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            Voltar
          </Button>
          <Button
            disabled={acao.isPending || invalido}
            onClick={() =>
              acao.mutate(
                {
                  tipo: "receber",
                  id: t.id,
                  dados: {
                    linhas: envios.map(({ e }) => ({
                      envio_id: e.id,
                      quantidade_recebida: valor(e),
                      observacao: notas[e.id]?.trim() || undefined,
                    })),
                    observacao: obs.trim() || undefined,
                  },
                },
                {
                  onSuccess: () => {
                    toast.success(comDiferenca > 0 ? "Recebido com divergência — a central foi avisada" : "Pedido recebido — produtos no seu estoque");
                    onClose();
                  },
                  onError: (er) => setErro(erroDe(er, "Não foi possível dar o recebimento.")),
                },
              )
            }
          >
            Confirmar recebimento
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function DialogoMotivo({ t, tipo, onClose }: { t: TransferenciaDetalhada; tipo: "cancelar" | "recusar"; onClose: () => void }) {
  const acao = useAcaoTransferencia();
  const [motivo, setMotivo] = useState("");
  const [erro, setErro] = useState<string | null>(null);
  const titulo = tipo === "cancelar" ? `Cancelar o pedido ${numeroDoPedido(t.numero)}?` : `Recusar o pedido ${numeroDoPedido(t.numero)}?`;
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{titulo}</DialogTitle>
          <DialogDescription>
            {tipo === "cancelar" ? "A central será avisada." : "A loja será avisada com o motivo."} Nada saiu do estoque ainda.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-1.5">
          <Label htmlFor="motivo">Motivo</Label>
          <Textarea id="motivo" rows={3} maxLength={500} value={motivo} onChange={(e) => setMotivo(e.target.value)} />
          {erro ? <p className="text-sm text-destructive">{erro}</p> : null}
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            Voltar
          </Button>
          <Button
            variant="destructive"
            disabled={acao.isPending || motivo.trim().length < 5}
            onClick={() =>
              acao.mutate(
                { tipo, id: t.id, motivo: motivo.trim() },
                {
                  onSuccess: () => {
                    toast.success(tipo === "cancelar" ? "Pedido cancelado" : "Pedido recusado");
                    onClose();
                  },
                  onError: (e) => setErro(erroDe(e, "Não foi possível concluir.")),
                },
              )
            }
          >
            {tipo === "cancelar" ? "Cancelar pedido" : "Recusar pedido"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
