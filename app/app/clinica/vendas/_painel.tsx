"use client";
/**
 * Painel de vendas do mês — só o que decide o dia da unidade:
 *   1. a meta (quanto já vendeu, quanto falta, quanto por dia);
 *   2. o pulso (hoje, ontem, ticket médio, quantidade);
 *   3. o funil das avaliações (marcadas → realizadas → convertidas);
 *   4. o que está travado (assinatura, aprovação de desconto) — clicável.
 *
 * Referências: "Painel Geral" do Zandu e o resumo do Uno. Toda conta vem pronta
 * de `lib/clinica/vendas/painel.ts`; a tela só formata.
 */
import { format, parseISO } from "date-fns";
import { ptBR } from "date-fns/locale";
import { ArrowDownRight, ArrowUpRight, Pencil, Target } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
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
import { Skeleton } from "@/components/ui/skeleton";
import { useDefinirMeta, usePainelVendas } from "@/hooks/clinica/usePainelVendas";
import type { PainelVendas, StatusVenda } from "@/lib/clinica/vendas";
import { formatCentsBRL, parseReaisToCents } from "@/lib/money";
import { cn } from "@/lib/utils";

const pct = (x: number) => `${Math.round(x * 100)}%`;

export function PainelVendasMes({
  podeDefinirMeta,
  onFiltrar,
}: {
  podeDefinirMeta: boolean;
  onFiltrar: (status: StatusVenda) => void;
}) {
  const { data: p, isLoading, isError } = usePainelVendas();
  const [editando, setEditando] = useState(false);

  if (isLoading) {
    return (
      <div className="grid gap-3">
        <Skeleton className="h-36 w-full" />
        <Skeleton className="h-20 w-full" />
      </div>
    );
  }
  if (isError || !p) return null; // o painel nunca derruba a lista de vendas

  const nomeMes = format(parseISO(p.mes), "MMMM", { locale: ptBR });

  return (
    <section aria-label="Resumo do mês" className="grid gap-3">
      <CartaoMeta p={p} nomeMes={nomeMes} podeDefinirMeta={podeDefinirMeta} onEditar={() => setEditando(true)} />

      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Indicador titulo="Hoje" valor={formatCentsBRL(p.vendas.hoje_cents)} detalhe={qtdVendas(p.vendas.hoje_qtd)} destaque />
        <Indicador titulo="Ontem" valor={formatCentsBRL(p.vendas.ontem_cents)} />
        <Indicador
          titulo="Ticket médio"
          valor={p.derivado.ticketMedioCents !== null ? formatCentsBRL(p.derivado.ticketMedioCents) : "—"}
          detalhe={p.meta_ticket_cents ? `meta ${formatCentsBRL(p.meta_ticket_cents)}` : undefined}
          alerta={
            p.meta_ticket_cents !== null &&
            p.derivado.ticketMedioCents !== null &&
            p.derivado.ticketMedioCents < p.meta_ticket_cents
          }
        />
        <Indicador
          titulo={`Vendas em ${nomeMes}`}
          valor={String(p.vendas.mes_qtd)}
          detalhe={`pacotes ${formatCentsBRL(p.itens.pacotes_cents)} · produtos ${formatCentsBRL(p.itens.produtos_cents)}`}
        />
      </div>

      <div className="grid gap-3 md:grid-cols-[2fr_1fr]">
        <FunilAvaliacoes p={p} />
        <Pendencias p={p} onFiltrar={onFiltrar} />
      </div>

      {podeDefinirMeta && (
        <DialogoMeta
          aberto={editando}
          onFechar={() => setEditando(false)}
          mes={p.mes}
          nomeMes={nomeMes}
          metaAtual={p.meta_vendas_cents}
          ticketAtual={p.meta_ticket_cents}
        />
      )}
    </section>
  );
}

function qtdVendas(n: number) {
  return n === 1 ? "1 venda" : `${n} vendas`;
}

function CartaoMeta({
  p,
  nomeMes,
  podeDefinirMeta,
  onEditar,
}: {
  p: PainelVendas;
  nomeMes: string;
  podeDefinirMeta: boolean;
  onEditar: () => void;
}) {
  const { derivado: d } = p;
  const temMeta = p.meta_vendas_cents !== null;
  const progresso = d.progressoMeta ?? 0;
  const bateu = temMeta && progresso >= 1;

  return (
    <Card className="p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <p className="text-sm font-medium capitalize text-muted-foreground">Vendido em {nomeMes}</p>
          <p className="text-3xl font-semibold tabular-nums tracking-tight">
            {formatCentsBRL(p.vendas.mes_cents)}
            {temMeta && (
              <span className="ml-2 text-base font-normal text-muted-foreground">
                de {formatCentsBRL(p.meta_vendas_cents as number)}
              </span>
            )}
          </p>
          <Variacao valor={d.variacaoMesAnterior} />
        </div>
        {podeDefinirMeta && (
          <Button size="sm" variant="outline" onClick={onEditar} className="gap-1.5">
            {temMeta ? <Pencil className="size-3.5" aria-hidden /> : <Target className="size-3.5" aria-hidden />}
            {temMeta ? "Editar meta" : "Definir meta do mês"}
          </Button>
        )}
      </div>

      {temMeta ? (
        <div className="mt-4 space-y-2">
          <div
            className="h-3 w-full overflow-hidden rounded-full bg-muted"
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.min(100, Math.round(progresso * 100))}
            aria-label="Progresso da meta do mês"
          >
            <div
              className={cn("h-full rounded-full transition-all", bateu ? "bg-success-fg" : "bg-primary")}
              style={{ width: `${Math.min(100, progresso * 100)}%` }}
            />
          </div>
          <div className="flex flex-wrap justify-between gap-x-4 gap-y-1 text-sm">
            <span className="font-medium tabular-nums">{pct(progresso)} da meta</span>
            {bateu ? (
              <span className="font-medium text-success-fg">Meta batida 🎉</span>
            ) : (
              <span className="text-muted-foreground">
                Faltam <strong className="text-foreground tabular-nums">{formatCentsBRL(d.faltaParaMetaCents ?? 0)}</strong>
                {d.porDiaParaMetaCents !== null && p.dias_funcionamento_restantes > 0 && (
                  <>
                    {" "}· <strong className="text-foreground tabular-nums">{formatCentsBRL(d.porDiaParaMetaCents)}</strong> por dia
                    ({p.dias_funcionamento_restantes} {p.dias_funcionamento_restantes === 1 ? "dia útil" : "dias úteis"})
                  </>
                )}
              </span>
            )}
          </div>
          {d.projecaoMesCents !== null && !bateu && (
            <p className="text-xs text-muted-foreground">
              No ritmo atual o mês fecha em{" "}
              <span
                className={cn(
                  "font-medium tabular-nums",
                  d.projecaoMesCents >= (p.meta_vendas_cents as number) ? "text-success-fg" : "text-warning-fg",
                )}
              >
                {formatCentsBRL(d.projecaoMesCents)}
              </span>
            </p>
          )}
        </div>
      ) : (
        <p className="mt-3 text-sm text-muted-foreground">
          {podeDefinirMeta
            ? "Defina a meta do mês para acompanhar quanto falta e quanto vender por dia."
            : "A meta do mês ainda não foi definida pelo gerente."}
        </p>
      )}
    </Card>
  );
}

function Variacao({ valor }: { valor: number | null }) {
  if (valor === null) {
    return <p className="text-xs text-muted-foreground">Sem vendas no mesmo período do mês passado</p>;
  }
  const subiu = valor >= 0;
  const Icone = subiu ? ArrowUpRight : ArrowDownRight;
  return (
    <p className={cn("flex items-center gap-1 text-xs font-medium", subiu ? "text-success-fg" : "text-error-fg")}>
      <Icone className="size-3.5" aria-hidden />
      {subiu ? "+" : "−"}
      {pct(Math.abs(valor))} contra o mês passado até hoje
    </p>
  );
}

function Indicador({
  titulo,
  valor,
  detalhe,
  destaque,
  alerta,
}: {
  titulo: string;
  valor: string;
  detalhe?: string;
  destaque?: boolean;
  alerta?: boolean;
}) {
  return (
    <Card className="p-4">
      <p className="text-xs font-medium capitalize text-muted-foreground">{titulo}</p>
      <p
        className={cn(
          "mt-1 truncate text-xl font-semibold tabular-nums",
          destaque && "text-primary",
          alerta && "text-warning-fg",
        )}
      >
        {valor}
      </p>
      {detalhe && <p className="mt-0.5 truncate text-xs text-muted-foreground">{detalhe}</p>}
    </Card>
  );
}

function FunilAvaliacoes({ p }: { p: PainelVendas }) {
  const a = p.avaliacoes;
  const etapas = [
    { nome: "Marcadas", atual: a.marcadas, anterior: a.marcadas_anterior },
    { nome: "Realizadas", atual: a.realizadas, anterior: a.realizadas_anterior },
    { nome: "Viraram venda", atual: a.convertidas, anterior: a.convertidas_anterior },
  ];
  return (
    <Card className="p-4">
      <div className="flex items-baseline justify-between gap-2">
        <p className="text-sm font-medium">Avaliações do mês</p>
        {p.derivado.taxaConversaoAvaliacao !== null && (
          <p className="text-xs text-muted-foreground">
            conversão <strong className="text-foreground">{pct(p.derivado.taxaConversaoAvaliacao)}</strong>
          </p>
        )}
      </div>
      <ol className="mt-3 grid grid-cols-3 gap-2">
        {etapas.map((e) => (
          <li key={e.nome} className="rounded-md bg-muted/60 px-3 py-2">
            <p className="text-xs text-muted-foreground">{e.nome}</p>
            <p className="text-xl font-semibold tabular-nums">{e.atual}</p>
            <p className="text-[11px] text-muted-foreground">mês passado: {e.anterior}</p>
          </li>
        ))}
      </ol>
    </Card>
  );
}

function Pendencias({ p, onFiltrar }: { p: PainelVendas; onFiltrar: (s: StatusVenda) => void }) {
  const v = p.vendas;
  const nada = v.aguardando_contrato_qtd === 0 && v.aguardando_aprovacao_qtd === 0;
  return (
    <Card className="p-4">
      <p className="text-sm font-medium">Precisa de atenção</p>
      {nada ? (
        <p className="mt-3 text-sm text-muted-foreground">Nenhuma venda travada. 👍</p>
      ) : (
        <ul className="mt-2 space-y-1">
          {v.aguardando_contrato_qtd > 0 && (
            <li>
              <button
                type="button"
                onClick={() => onFiltrar("aguardando_contrato")}
                className="w-full rounded-md px-2 py-1.5 text-left text-sm hover:bg-muted focus-visible:bg-muted focus-visible:outline-none"
              >
                <strong className="tabular-nums">{v.aguardando_contrato_qtd}</strong> aguardando assinatura
                <span className="block text-xs text-muted-foreground tabular-nums">
                  {formatCentsBRL(v.aguardando_contrato_cents)} a confirmar
                </span>
              </button>
            </li>
          )}
          {v.aguardando_aprovacao_qtd > 0 && (
            <li>
              <button
                type="button"
                onClick={() => onFiltrar("aguardando_aprovacao")}
                className="w-full rounded-md px-2 py-1.5 text-left text-sm hover:bg-muted focus-visible:bg-muted focus-visible:outline-none"
              >
                <strong className="tabular-nums">{v.aguardando_aprovacao_qtd}</strong> aguardando aprovação de desconto
              </button>
            </li>
          )}
        </ul>
      )}
    </Card>
  );
}

function DialogoMeta({
  aberto,
  onFechar,
  mes,
  nomeMes,
  metaAtual,
  ticketAtual,
}: {
  aberto: boolean;
  onFechar: () => void;
  mes: string;
  nomeMes: string;
  metaAtual: number | null;
  ticketAtual: number | null;
}) {
  const definir = useDefinirMeta();
  const [meta, setMeta] = useState(metaAtual ? String(metaAtual / 100).replace(".", ",") : "");
  const [ticket, setTicket] = useState(ticketAtual ? String(ticketAtual / 100).replace(".", ",") : "");
  const metaCents = parseReaisToCents(meta);
  const ticketCents = ticket.trim() === "" ? null : parseReaisToCents(ticket);
  const valido = metaCents !== null && metaCents > 0 && (ticket.trim() === "" || (ticketCents !== null && ticketCents > 0));

  function salvar() {
    if (!valido || metaCents === null) return;
    definir.mutate(
      { mes, meta_vendas_cents: metaCents, meta_ticket_cents: ticketCents },
      {
        onSuccess: () => {
          toast.success("Meta salva.");
          onFechar();
        },
        onError: (e) => toast.error(e instanceof Error ? e.message : "Não foi possível salvar a meta."),
      },
    );
  }

  return (
    <Dialog open={aberto} onOpenChange={(o) => !o && onFechar()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="capitalize">Meta de {nomeMes}</DialogTitle>
          <DialogDescription>Vale para esta unidade. Dá para corrigir a qualquer momento.</DialogDescription>
        </DialogHeader>
        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            salvar();
          }}
        >
          <div className="grid gap-1.5">
            <Label htmlFor="meta-vendas">Meta de vendas (R$)</Label>
            <Input
              id="meta-vendas"
              inputMode="decimal"
              placeholder="50.000,00"
              value={meta}
              onChange={(e) => setMeta(e.target.value)}
              autoFocus
            />
            {metaCents !== null && metaCents > 0 && (
              <p className="text-xs text-muted-foreground">{formatCentsBRL(metaCents)}</p>
            )}
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="meta-ticket">
              Meta de ticket médio (R$) <span className="font-normal text-muted-foreground">— opcional</span>
            </Label>
            <Input
              id="meta-ticket"
              inputMode="decimal"
              placeholder="1.500,00"
              value={ticket}
              onChange={(e) => setTicket(e.target.value)}
            />
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onFechar}>
              Cancelar
            </Button>
            <Button type="submit" disabled={!valido || definir.isPending}>
              {definir.isPending ? "Salvando..." : "Salvar meta"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
