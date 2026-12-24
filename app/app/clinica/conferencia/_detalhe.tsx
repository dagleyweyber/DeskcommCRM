"use client";
/**
 * Detalhe de uma linha da conferência (painel lateral): a venda inteira, o
 * pagamento, a situação, as ações permitidas e a TRILHA DE AUDITORIA. E a
 * janela da equipe financeira (só o dono).
 */
import { AlertTriangle, CheckCircle2, History, MessageSquareReply, Undo2 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import {
  useAcaoConferencia,
  useDefinirMembroFinanceiro,
  useEquipeFinanceira,
  useHistoricoConferencia,
} from "@/hooks/clinica/useConferencia";
import {
  ROTULO_ACAO_CONFERENCIA,
  ROTULO_STATUS_CONFERENCIA,
  linhaValida,
  rotuloForma,
  type LinhaExtrato,
  type PermissoesConferencia,
  type StatusConferencia,
} from "@/lib/clinica/conferencia";
import { ROTULO_STATUS_VENDA } from "@/lib/clinica/vendas";
import { formatCentsBRL } from "@/lib/money";

const VARIANTE_STATUS: Record<StatusConferencia, "neutral" | "success" | "warning" | "info"> = {
  pendente: "neutral",
  conferido: "success",
  divergente: "warning",
  respondido: "info",
};

export function BadgeConferencia({ status }: { status: StatusConferencia }) {
  return <Badge variant={VARIANTE_STATUS[status]}>{ROTULO_STATUS_CONFERENCIA[status]}</Badge>;
}

const dataHora = (iso: string) =>
  new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeStyle: "short", timeZone: "America/Sao_Paulo" }).format(
    new Date(iso),
  );

type Modo = "divergir" | "responder" | "desfazer" | null;

const TEXTO_MODO: Record<Exclude<Modo, null>, { titulo: string; rotulo: string; placeholder: string; botao: string }> = {
  divergir: {
    titulo: "Apontar divergência",
    rotulo: "O que não bate?",
    placeholder: "Ex.: Pix não caiu na conta / valor na maquininha foi R$ 180,00",
    botao: "Apontar divergência",
  },
  responder: {
    titulo: "Responder ao financeiro",
    rotulo: "Resposta da unidade",
    placeholder: "Ex.: cliente pagou no cartão de débito, não no Pix",
    botao: "Enviar resposta",
  },
  desfazer: {
    titulo: "Desfazer conferência",
    rotulo: "Por que desfazer?",
    placeholder: "Ex.: conferi a linha errada",
    botao: "Desfazer",
  },
};

export function DetalheLinha({
  linha,
  linhasDaVenda,
  permissoes,
  onFechar,
}: {
  linha: LinhaExtrato | null;
  linhasDaVenda: LinhaExtrato[];
  permissoes: PermissoesConferencia;
  onFechar: () => void;
}) {
  const acao = useAcaoConferencia();
  const historico = useHistoricoConferencia(linha?.pagamento_id ?? null);
  const [modo, setModo] = useState<Modo>(null);
  const [texto, setTexto] = useState("");
  const [referencia, setReferencia] = useState("");

  if (!linha) {
    return (
      <Sheet open onOpenChange={(o) => !o && onFechar()}>
        <SheetContent className="w-full sm:max-w-xl">
          <SheetHeader>
            <SheetTitle>Linha fora do período</SheetTitle>
            <SheetDescription>
              Este pagamento não está no período escolhido. Ajuste as datas no topo para encontrá-lo.
            </SheetDescription>
          </SheetHeader>
        </SheetContent>
      </Sheet>
    );
  }

  const l = linha;
  const valida = linhaValida(l);
  const s = l.conferencia_status;
  const podeConferir = permissoes.conferir && valida && s !== "conferido";
  const podeDivergir = permissoes.conferir && valida && s !== "divergente";
  const podeResponder = permissoes.responder && s === "divergente";
  const podeDesfazer = permissoes.conferir && s === "conferido";

  function executar(input: Parameters<typeof acao.mutate>[0], ok: string) {
    acao.mutate(input, {
      onSuccess: () => {
        toast.success(ok);
        setModo(null);
        setTexto("");
        setReferencia("");
      },
      onError: (e) => toast.error(e instanceof Error ? e.message : "Não foi possível salvar."),
    });
  }

  return (
    <Sheet open onOpenChange={(o) => !o && onFechar()}>
      <SheetContent className="w-full overflow-y-auto sm:max-w-xl">
        <div className="space-y-5">
          <SheetHeader>
            <SheetTitle className="flex flex-wrap items-center gap-2">
              {formatCentsBRL(l.valor_cents)} · {rotuloForma(l.forma, l.parcelas)}
              {valida ? <BadgeConferencia status={s} /> : <Badge variant="neutral">{ROTULO_STATUS_VENDA[l.venda_status]}</Badge>}
            </SheetTitle>
            <SheetDescription>
              {l.cliente} · {dataHora(l.criado_em)}
              {l.vendedor && ` · vendido por ${l.vendedor}`}
            </SheetDescription>
          </SheetHeader>

          {/* Situação */}
          {(l.motivo || l.resposta || l.referencia) && (
            <div className="space-y-2 text-sm">
              {l.referencia && s === "conferido" && (
                <p className="rounded-md bg-success-bg p-3 text-success-fg">
                  <CheckCircle2 className="mr-1.5 inline size-4" aria-hidden />
                  Referência: {l.referencia}
                </p>
              )}
              {l.motivo && (s === "divergente" || s === "respondido") && (
                <p className="rounded-md bg-warning-bg p-3 text-warning-fg">
                  <AlertTriangle className="mr-1.5 inline size-4" aria-hidden />
                  <strong>Divergência:</strong> {l.motivo}
                </p>
              )}
              {l.resposta && s === "respondido" && (
                <p className="rounded-md bg-info-bg p-3 text-info-fg">
                  <MessageSquareReply className="mr-1.5 inline size-4" aria-hidden />
                  <strong>Resposta da unidade:</strong> {l.resposta}
                </p>
              )}
            </div>
          )}

          {/* Ações */}
          {modo ? (
            <form
              className="grid gap-3 rounded-md border p-3"
              onSubmit={(e) => {
                e.preventDefault();
                if (texto.trim().length < 5) return;
                executar(
                  { acao: modo, pagamento: l.pagamento_id, texto: texto.trim() },
                  modo === "divergir" ? "Divergência apontada. A unidade foi avisada." : modo === "responder" ? "Resposta enviada ao financeiro." : "Conferência desfeita.",
                );
              }}
            >
              <p className="font-medium">{TEXTO_MODO[modo].titulo}</p>
              <div className="grid gap-1.5">
                <Label htmlFor="texto-acao">{TEXTO_MODO[modo].rotulo}</Label>
                <Textarea
                  id="texto-acao"
                  rows={3}
                  maxLength={1000}
                  placeholder={TEXTO_MODO[modo].placeholder}
                  value={texto}
                  onChange={(e) => setTexto(e.target.value)}
                  autoFocus
                />
              </div>
              <div className="flex justify-end gap-2">
                <Button type="button" variant="outline" onClick={() => setModo(null)}>
                  Cancelar
                </Button>
                <Button type="submit" disabled={texto.trim().length < 5 || acao.isPending}>
                  {acao.isPending ? "Salvando..." : TEXTO_MODO[modo].botao}
                </Button>
              </div>
            </form>
          ) : (
            (podeConferir || podeDivergir || podeResponder || podeDesfazer) && (
              <div className="grid gap-2">
                {podeConferir && (
                  <div className="flex gap-2">
                    <Input
                      className="h-9"
                      placeholder="Referência (opcional): NSU, extrato..."
                      maxLength={120}
                      value={referencia}
                      onChange={(e) => setReferencia(e.target.value)}
                    />
                    <Button
                      disabled={acao.isPending}
                      onClick={() =>
                        executar(
                          { acao: "conferir", pagamentos: [l.pagamento_id], referencia: referencia.trim() || null },
                          "Pagamento conferido.",
                        )
                      }
                    >
                      <CheckCircle2 className="mr-1.5 size-4" aria-hidden />
                      Conferido
                    </Button>
                  </div>
                )}
                <div className="flex flex-wrap gap-2">
                  {podeDivergir && (
                    <Button variant="outline" onClick={() => setModo("divergir")}>
                      <AlertTriangle className="mr-1.5 size-4" aria-hidden />
                      Apontar divergência
                    </Button>
                  )}
                  {podeResponder && (
                    <Button variant="outline" onClick={() => setModo("responder")}>
                      <MessageSquareReply className="mr-1.5 size-4" aria-hidden />
                      Responder
                    </Button>
                  )}
                  {podeDesfazer && (
                    <Button variant="ghost" onClick={() => setModo("desfazer")}>
                      <Undo2 className="mr-1.5 size-4" aria-hidden />
                      Desfazer conferência
                    </Button>
                  )}
                </div>
              </div>
            )
          )}

          {/* A venda */}
          <section className="space-y-2 text-sm">
            <h3 className="font-medium">Venda</h3>
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
              <dt className="text-muted-foreground">Situação</dt>
              <dd>
                {ROTULO_STATUS_VENDA[l.venda_status]}
                {l.cancelamento_motivo && ` — ${l.cancelamento_motivo}`}
              </dd>
              <dt className="text-muted-foreground">O que comprou</dt>
              <dd>{l.itens}</dd>
              {l.cliente_telefone && (
                <>
                  <dt className="text-muted-foreground">Telefone</dt>
                  <dd>{l.cliente_telefone}</dd>
                </>
              )}
              <dt className="text-muted-foreground">Subtotal</dt>
              <dd className="tabular-nums">{formatCentsBRL(l.venda_subtotal_cents)}</dd>
              {l.venda_desconto_cents > 0 && (
                <>
                  <dt className="text-muted-foreground">Desconto</dt>
                  <dd className="tabular-nums">− {formatCentsBRL(l.venda_desconto_cents)}</dd>
                </>
              )}
              <dt className="text-muted-foreground">Total</dt>
              <dd className="font-medium tabular-nums">{formatCentsBRL(l.venda_total_cents)}</dd>
            </dl>
            <h4 className="pt-2 text-xs font-medium text-muted-foreground">Pagamentos desta venda</h4>
            <ul className="divide-y rounded-md border">
              {linhasDaVenda.map((p) => (
                <li key={p.pagamento_id} className="flex items-center justify-between gap-2 p-2">
                  <span>
                    {rotuloForma(p.forma, p.parcelas)}
                    {p.primeiro_vencimento && (
                      <span className="text-xs text-muted-foreground"> · 1º venc. {p.primeiro_vencimento.split("-").reverse().join("/")}</span>
                    )}
                    {p.observacao && <span className="block text-xs text-muted-foreground">{p.observacao}</span>}
                  </span>
                  <span className="flex items-center gap-2">
                    <span className="tabular-nums">{formatCentsBRL(p.valor_cents)}</span>
                    {linhaValida(p) && <BadgeConferencia status={p.conferencia_status} />}
                  </span>
                </li>
              ))}
            </ul>
          </section>

          {/* Histórico */}
          <section className="space-y-2 text-sm">
            <h3 className="flex items-center gap-1.5 font-medium">
              <History className="size-4" aria-hidden />
              Histórico (auditoria)
            </h3>
            {historico.isLoading ? (
              <Skeleton className="h-16 w-full" />
            ) : (historico.data ?? []).length === 0 ? (
              <p className="text-muted-foreground">Nenhuma ação ainda.</p>
            ) : (
              <ol className="space-y-2 border-l pl-4">
                {(historico.data ?? []).map((e) => (
                  <li key={e.id}>
                    <p>
                      <strong>{e.ator_nome ?? "Alguém"}</strong> {ROTULO_ACAO_CONFERENCIA[e.acao]}
                      <span className="text-xs text-muted-foreground"> · {dataHora(e.criado_em)}</span>
                    </p>
                    <p className="text-xs text-muted-foreground">
                      {ROTULO_STATUS_CONFERENCIA[e.status_de]} → {ROTULO_STATUS_CONFERENCIA[e.status_para]}
                    </p>
                    {e.texto && <p className="mt-0.5 whitespace-pre-wrap">“{e.texto}”</p>}
                  </li>
                ))}
              </ol>
            )}
          </section>
        </div>
      </SheetContent>
    </Sheet>
  );
}

const ROTULO_PAPEL: Record<string, string> = {
  viewer: "Leitor",
  agent: "Atendente",
  manager: "Gerente",
  admin: "Dono",
};

export function DialogoEquipe({ onFechar }: { onFechar: () => void }) {
  const equipe = useEquipeFinanceira(true);
  const definir = useDefinirMembroFinanceiro();

  return (
    <Dialog open onOpenChange={(o) => !o && onFechar()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Equipe financeira</DialogTitle>
          <DialogDescription>
            Quem está aqui confere as vendas desta unidade, mesmo com papel de leitor. Não vende, não cancela, não mexe na
            agenda. Para incluir alguém de fora, convide a pessoa para a unidade como Leitor primeiro.
          </DialogDescription>
        </DialogHeader>
        {equipe.isLoading ? (
          <Skeleton className="h-32 w-full" />
        ) : (
          <ul className="max-h-80 divide-y overflow-y-auto">
            {(equipe.data ?? []).map((m) => (
              <li key={m.user_id} className="flex items-center justify-between gap-3 py-2 text-sm">
                <span>
                  {m.nome}
                  <span className="block text-xs text-muted-foreground">{ROTULO_PAPEL[m.papel] ?? m.papel}</span>
                </span>
                <Switch
                  checked={m.financeiro}
                  disabled={definir.isPending}
                  aria-label={`${m.nome} na equipe financeira`}
                  onCheckedChange={(v) =>
                    definir.mutate(
                      { user_id: m.user_id, financeiro: v },
                      {
                        onSuccess: () => toast.success(v ? `${m.nome} entrou na equipe financeira.` : `${m.nome} saiu da equipe financeira.`),
                        onError: (e) => toast.error(e instanceof Error ? e.message : "Não foi possível salvar."),
                      },
                    )
                  }
                />
              </li>
            ))}
          </ul>
        )}
      </DialogContent>
    </Dialog>
  );
}
