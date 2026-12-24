"use client";
/**
 * Caixa do dia — o fluxo da recepção em três estados:
 *   1. sem caixa  → abrir (a abertura vem do fechamento anterior);
 *   2. aberto     → recebido do dia (automático, das vendas), gaveta esperada,
 *                   lançamentos (entrada, saída, sangria) e "Fechar caixa";
 *   3. fechado    → resultado da contagem + mensagem pronta para o gestor.
 * Toda conta vem do banco (`fn_clinica_caixa_dia`); a tela só formata.
 */
import {
  AlertTriangle,
  ArrowDownCircle,
  ArrowUpCircle,
  CheckCircle2,
  Copy,
  Landmark,
  Lock,
  LockOpen,
  MessageCircle,
  Trash2,
  Wallet,
} from "lucide-react";
import { useMemo, useState } from "react";
import { toast } from "sonner";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { useAbrirCaixa, useDiaDoCaixa, useExcluirMovimento } from "@/hooks/clinica/useCaixa";
import {
  LIMITE_GAVETA_CENTS,
  LINHAS_RECEBIDO,
  ROTULO_DESTINO_SANGRIA,
  compararContagem,
  dataPorExtenso,
  linkWhatsApp,
  montarMensagemFechamento,
  precisaSangria,
  vendasDepoisDoFechamento,
  type DiaDoCaixa,
  type MovimentoCaixa,
  type TipoMovimentoCaixa,
} from "@/lib/clinica/caixa";
import { copyToClipboard } from "@/lib/clipboard";
import { formatCentsBRL, parseReaisToCents } from "@/lib/money";
import { cn } from "@/lib/utils";

import { DialogoFechar, DialogoMovimento, DialogoReabrir } from "./_dialogos";

const ddmm = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}`;

export function CaixaClient({
  unidade,
  usuarioId,
  usuarioNome,
  podeReabrir,
}: {
  unidade: string;
  usuarioId: string;
  usuarioNome: string | null;
  podeReabrir: boolean;
}) {
  const [data, setData] = useState<string | undefined>(undefined);
  const { data: dia, isLoading, isError, refetch } = useDiaDoCaixa(data);

  if (isLoading) {
    return (
      <div className="grid gap-3">
        <Skeleton className="h-10 w-64" />
        <Skeleton className="h-48 w-full" />
      </div>
    );
  }
  if (isError || !dia) {
    return (
      <Card className="p-6 text-sm">
        Não foi possível carregar o caixa.{" "}
        <Button variant="link" className="h-auto p-0" onClick={() => void refetch()}>
          Tentar de novo
        </Button>
      </Card>
    );
  }

  const ehHoje = dia.data === dia.hoje;

  return (
    <div className="mx-auto grid w-full max-w-5xl gap-4">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold">Caixa do dia</h1>
          <p className="text-sm text-muted-foreground">
            {dataPorExtenso(dia.data)}
            {!ehHoje && " · dia anterior"}
          </p>
        </div>
        <Historico dia={dia} onEscolher={(d) => setData(d === dia.hoje ? undefined : d)} />
      </header>

      {dia.caixa_aberto_anterior && ehHoje && !dia.caixa && (
        <Card className="flex flex-wrap items-center gap-3 border-warning-fg/40 bg-warning-bg p-4 text-sm">
          <AlertTriangle className="size-5 text-warning-fg" aria-hidden />
          <span className="flex-1">
            O caixa de <strong>{ddmm(dia.caixa_aberto_anterior)}</strong> ficou aberto. Feche ele primeiro para abrir o
            de hoje.
          </span>
          <Button size="sm" variant="outline" onClick={() => setData(dia.caixa_aberto_anterior ?? undefined)}>
            Ir para o caixa de {ddmm(dia.caixa_aberto_anterior)}
          </Button>
        </Card>
      )}

      {!dia.caixa &&
        (ehHoje ? (
          !dia.caixa_aberto_anterior && <CartaoAbrir dia={dia} />
        ) : (
          <Card className="p-6 text-sm text-muted-foreground">Não houve caixa neste dia.</Card>
        ))}

      {dia.caixa?.status === "aberto" && <CaixaAberto dia={dia} />}

      {dia.caixa?.status === "fechado" && (
        <CaixaFechado
          dia={dia}
          unidade={unidade}
          fechadoPor={dia.caixa.fechado_por === usuarioId ? usuarioNome : null}
          podeReabrir={podeReabrir && dia.historico[0]?.data === dia.data}
        />
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Histórico (últimos dias)
// ---------------------------------------------------------------------------

function Historico({ dia, onEscolher }: { dia: DiaDoCaixa; onEscolher: (data: string) => void }) {
  const dias = dia.historico.slice(0, 7);
  return (
    <nav aria-label="Caixas anteriores" className="flex flex-wrap items-center gap-1.5">
      {dia.data !== dia.hoje && (
        <Button size="sm" variant="outline" onClick={() => onEscolher(dia.hoje)}>
          Hoje
        </Button>
      )}
      {dias.map((h) => (
        <button
          key={h.data}
          type="button"
          onClick={() => onEscolher(h.data)}
          className={cn(
            "flex items-center gap-1 rounded-md border px-2 py-1 text-xs transition-colors hover:bg-surface-elevated",
            h.data === dia.data && "border-accent bg-accent-soft",
          )}
          title={h.status === "aberto" ? "Aberto" : h.diferenca_cents ? "Fechado com diferença" : "Fechado"}
        >
          {ddmm(h.data)}
          {h.status === "aberto" ? (
            <LockOpen className="size-3 text-warning-fg" aria-label="aberto" />
          ) : h.diferenca_cents ? (
            <AlertTriangle className="size-3 text-warning-fg" aria-label="com diferença" />
          ) : (
            <CheckCircle2 className="size-3 text-success-fg" aria-label="fechado" />
          )}
        </button>
      ))}
    </nav>
  );
}

// ---------------------------------------------------------------------------
// 1. Abrir
// ---------------------------------------------------------------------------

function CartaoAbrir({ dia }: { dia: DiaDoCaixa }) {
  const abrir = useAbrirCaixa();
  const primeiro = !dia.ultimo_fechado;
  const [valor, setValor] = useState("");
  const aberturaCents = primeiro ? parseReaisToCents(valor || "0") : null;

  function confirmar() {
    if (primeiro && aberturaCents === null) return;
    abrir.mutate(
      { abertura_cents: aberturaCents },
      {
        onSuccess: () => toast.success("Caixa aberto."),
        onError: (e) => toast.error(e instanceof Error ? e.message : "Não foi possível abrir o caixa."),
      },
    );
  }

  return (
    <Card className="grid gap-4 p-6">
      <div className="flex items-center gap-3">
        <Wallet className="size-6 text-accent" aria-hidden />
        <div>
          <h2 className="font-semibold">Abrir o caixa de hoje</h2>
          <p className="text-sm text-muted-foreground">
            As vendas do dia entram sozinhas. Na saída, você confere a gaveta e manda o resumo ao gestor.
          </p>
        </div>
      </div>

      {primeiro ? (
        <div className="grid max-w-xs gap-1.5">
          <Label htmlFor="abertura">Quanto tem de dinheiro na gaveta agora? (R$)</Label>
          <Input
            id="abertura"
            inputMode="decimal"
            placeholder="0,00"
            value={valor}
            onChange={(e) => setValor(e.target.value)}
            autoFocus
          />
          <p className="text-xs text-muted-foreground">Só no primeiro caixa. Depois, a abertura é o que ficou no fechamento.</p>
        </div>
      ) : (
        dia.ultimo_fechado && (
          <p className="rounded-md bg-surface-elevated p-3 text-sm">
            Abre com <strong>{formatCentsBRL(dia.ultimo_fechado.contado_cents)}</strong> — o que ficou na loja no
            fechamento de {ddmm(dia.ultimo_fechado.data)}.
          </p>
        )
      )}

      <div>
        <Button onClick={confirmar} disabled={abrir.isPending || (primeiro && aberturaCents === null)} size="lg">
          <LockOpen className="mr-2 size-4" aria-hidden />
          {abrir.isPending ? "Abrindo..." : "Abrir caixa"}
        </Button>
      </div>
    </Card>
  );
}

// ---------------------------------------------------------------------------
// 2. Aberto
// ---------------------------------------------------------------------------

function CaixaAberto({ dia }: { dia: DiaDoCaixa }) {
  const caixa = dia.caixa!;
  const r = dia.resumo;
  const [movimento, setMovimento] = useState<TipoMovimentoCaixa | null>(null);
  const [fechando, setFechando] = useState(false);
  const sangria = precisaSangria(r.esperado_gaveta_cents);

  return (
    <>
      <div className="grid gap-4 md:grid-cols-2">
        <CartaoRecebido dia={dia} />

        <Card className={cn("grid content-start gap-3 p-5", sangria && "border-warning-fg/50")}>
          <h2 className="text-sm font-medium text-muted-foreground">Dinheiro na gaveta (esperado)</h2>
          <p className="text-3xl font-semibold tabular-nums">{formatCentsBRL(r.esperado_gaveta_cents)}</p>
          <ContaDaGaveta dia={dia} />
          {sangria && (
            <p className="flex items-start gap-2 rounded-md bg-warning-bg p-3 text-sm text-warning-fg">
              <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
              Passou de {formatCentsBRL(LIMITE_GAVETA_CENTS)}. Chame o gestor para fazer a sangria.
            </p>
          )}
          <div className="flex flex-wrap gap-2 pt-1">
            <Button size="sm" variant={sangria ? "default" : "outline"} onClick={() => setMovimento("sangria")}>
              <Landmark className="mr-1.5 size-4" aria-hidden />
              Sangria
            </Button>
            <Button size="sm" variant="outline" onClick={() => setMovimento("saida")}>
              <ArrowUpCircle className="mr-1.5 size-4" aria-hidden />
              Saída
            </Button>
            <Button size="sm" variant="outline" onClick={() => setMovimento("entrada")}>
              <ArrowDownCircle className="mr-1.5 size-4" aria-hidden />
              Entrada
            </Button>
          </div>
        </Card>
      </div>

      <ListaMovimentos movimentos={dia.movimentos} podeExcluir />

      <Card className="flex flex-wrap items-center justify-between gap-3 p-5">
        <p className="text-sm text-muted-foreground">
          Fim do expediente? Conte o dinheiro da gaveta e feche o caixa.
          {dia.data !== dia.hoje && " Este caixa é de um dia anterior."}
        </p>
        <Button size="lg" onClick={() => setFechando(true)}>
          <Lock className="mr-2 size-4" aria-hidden />
          Fechar caixa
        </Button>
      </Card>

      {movimento && (
        <DialogoMovimento caixaId={caixa.id} tipo={movimento} aberto onFechar={() => setMovimento(null)} />
      )}
      {fechando && <DialogoFechar caixaId={caixa.id} esperadoCents={r.esperado_gaveta_cents} onFechar={() => setFechando(false)} />}
    </>
  );
}

function CartaoRecebido({ dia }: { dia: DiaDoCaixa }) {
  const r = dia.caixa?.resumo ?? dia.resumo;
  const linhas = LINHAS_RECEBIDO.filter(([k]) => r.recebido[k] > 0);
  return (
    <Card className="grid content-start gap-3 p-5">
      <div className="flex items-baseline justify-between gap-2">
        <h2 className="text-sm font-medium text-muted-foreground">Recebido no dia</h2>
        <span className="text-xs text-muted-foreground">
          {r.vendas.qtd} {r.vendas.qtd === 1 ? "venda" : "vendas"}
        </span>
      </div>
      <p className="text-3xl font-semibold tabular-nums">{formatCentsBRL(r.recebido.total)}</p>
      {linhas.length === 0 ? (
        <p className="text-sm text-muted-foreground">Nenhuma venda registrada ainda. Elas aparecem aqui sozinhas.</p>
      ) : (
        <dl className="grid gap-1 text-sm">
          {linhas.map(([k, rotulo]) => (
            <div key={k} className="flex justify-between gap-2">
              <dt className="text-muted-foreground">{rotulo}</dt>
              <dd className="tabular-nums">{formatCentsBRL(r.recebido[k])}</dd>
            </div>
          ))}
        </dl>
      )}
      {r.vendas.qtd > 0 && (
        <p className="border-t pt-2 text-xs text-muted-foreground">
          Serviços {formatCentsBRL(r.vendas.servicos_cents)} · Produtos {formatCentsBRL(r.vendas.produtos_cents)}
        </p>
      )}
    </Card>
  );
}

function ContaDaGaveta({ dia }: { dia: DiaDoCaixa }) {
  const r = dia.caixa?.resumo ?? dia.resumo;
  const m = r.movimentos;
  const linhas: [string, number, "+" | "−" | ""][] = [
    ["Abertura", r.abertura_cents, ""],
    ["Dinheiro das vendas", r.recebido.dinheiro, "+"],
    ["Entradas avulsas", m.entradas_cents, "+"],
    ["Saídas", m.saidas_cents, "−"],
    ["Sangrias", m.sangrias_cents, "−"],
  ];
  return (
    <dl className="grid gap-1 text-sm">
      {linhas
        .filter(([, v, s]) => s === "" || v > 0)
        .map(([rotulo, v, s]) => (
          <div key={rotulo} className="flex justify-between gap-2">
            <dt className="text-muted-foreground">{rotulo}</dt>
            <dd className="tabular-nums">
              {s && `${s} `}
              {formatCentsBRL(v)}
            </dd>
          </div>
        ))}
    </dl>
  );
}

function ListaMovimentos({ movimentos, podeExcluir }: { movimentos: MovimentoCaixa[]; podeExcluir: boolean }) {
  const excluir = useExcluirMovimento();
  if (movimentos.length === 0) return null;
  return (
    <Card className="p-5">
      <h2 className="mb-2 text-sm font-medium text-muted-foreground">Lançamentos do caixa</h2>
      <ul className="divide-y text-sm">
        {movimentos.map((m) => (
          <li key={m.id} className="flex items-center gap-3 py-2">
            <Badge variant={m.tipo === "entrada" ? "success" : m.tipo === "sangria" ? "info" : "neutral"}>
              {m.tipo === "entrada" ? "Entrada" : m.tipo === "saida" ? "Saída" : "Sangria"}
            </Badge>
            <span className="flex-1 truncate">
              {m.tipo === "sangria"
                ? `${m.responsavel ?? "Gestor"} · ${m.destino ? ROTULO_DESTINO_SANGRIA[m.destino] : ""}`
                : (m.descricao ?? "—")}
            </span>
            <span className="tabular-nums">
              {m.tipo === "entrada" ? "+" : "−"} {formatCentsBRL(m.valor_cents)}
            </span>
            {podeExcluir && (
              <Button
                size="icon"
                variant="ghost"
                aria-label="Desfazer lançamento"
                disabled={excluir.isPending}
                onClick={() => {
                  if (!window.confirm("Desfazer este lançamento?")) return;
                  excluir.mutate(m.id, {
                    onSuccess: () => toast.success("Lançamento desfeito."),
                    onError: (e) => toast.error(e instanceof Error ? e.message : "Não foi possível desfazer."),
                  });
                }}
              >
                <Trash2 className="size-4" />
              </Button>
            )}
          </li>
        ))}
      </ul>
    </Card>
  );
}

// ---------------------------------------------------------------------------
// 3. Fechado
// ---------------------------------------------------------------------------

function CaixaFechado({
  dia,
  unidade,
  fechadoPor,
  podeReabrir,
}: {
  dia: DiaDoCaixa;
  unidade: string;
  fechadoPor: string | null;
  podeReabrir: boolean;
}) {
  const caixa = dia.caixa!;
  const resumo = caixa.resumo ?? dia.resumo;
  const [reabrindo, setReabrindo] = useState(false);
  const mensagem = useMemo(
    () => montarMensagemFechamento({ unidade, caixa, resumo, movimentos: dia.movimentos, fechadoPor }),
    [unidade, caixa, resumo, dia.movimentos, fechadoPor],
  );
  const { situacao, diferencaCents } = compararContagem(resumo.esperado_gaveta_cents, caixa.contado_cents ?? 0);
  const depois = vendasDepoisDoFechamento(dia);

  async function copiar() {
    if (await copyToClipboard(mensagem)) toast.success("Mensagem copiada. É só colar no WhatsApp do gestor.");
    else toast.error("Não deu para copiar. Selecione o texto e copie.");
  }

  return (
    <>
      <div className="grid gap-4 md:grid-cols-2">
        <Card className="grid content-start gap-3 p-5">
          <div className="flex items-center gap-2">
            <Lock className="size-4 text-muted-foreground" aria-hidden />
            <h2 className="text-sm font-medium text-muted-foreground">Caixa fechado</h2>
          </div>
          <p className="text-3xl font-semibold tabular-nums">{formatCentsBRL(caixa.contado_cents ?? 0)}</p>
          <p className="text-sm text-muted-foreground">fica na loja e abre o próximo caixa</p>
          <p
            className={cn(
              "flex items-center gap-2 rounded-md p-3 text-sm",
              situacao === "confere" ? "bg-success-bg text-success-fg" : "bg-warning-bg text-warning-fg",
            )}
          >
            {situacao === "confere" ? (
              <>
                <CheckCircle2 className="size-4" aria-hidden /> Contagem confere com o esperado.
              </>
            ) : (
              <>
                <AlertTriangle className="size-4" aria-hidden />
                {situacao === "falta" ? "Faltaram" : "Sobraram"} {formatCentsBRL(Math.abs(diferencaCents))}
                {caixa.justificativa && ` — ${caixa.justificativa}`}
              </>
            )}
          </p>
          {depois !== 0 && (
            <p className="text-xs text-warning-fg">
              Entraram {formatCentsBRL(Math.abs(depois))} em vendas deste dia depois do fechamento. O resumo abaixo é o do
              fechamento.
            </p>
          )}
          {podeReabrir && (
            <div>
              <Button size="sm" variant="outline" onClick={() => setReabrindo(true)}>
                <LockOpen className="mr-1.5 size-4" aria-hidden />
                Reabrir caixa
              </Button>
            </div>
          )}
        </Card>

        <CartaoRecebido dia={dia} />
      </div>

      <Card className="grid gap-3 p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="font-semibold">Mensagem para o gestor</h2>
          <div className="flex gap-2">
            <Button variant="outline" onClick={() => void copiar()}>
              <Copy className="mr-1.5 size-4" aria-hidden />
              Copiar
            </Button>
            <Button asChild>
              <a href={linkWhatsApp(mensagem)} target="_blank" rel="noopener noreferrer">
                <MessageCircle className="mr-1.5 size-4" aria-hidden />
                Enviar no WhatsApp
              </a>
            </Button>
          </div>
        </div>
        <pre className="max-h-[28rem] overflow-auto whitespace-pre-wrap rounded-md bg-surface-elevated p-4 font-sans text-sm leading-relaxed">
          {mensagem}
        </pre>
      </Card>

      <ListaMovimentos movimentos={dia.movimentos} podeExcluir={false} />

      {reabrindo && <DialogoReabrir caixaId={caixa.id} onFechar={() => setReabrindo(false)} />}
    </>
  );
}
