"use client";
import { format } from "date-fns";
import { ptBR } from "date-fns/locale";
import { ArrowLeft } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { useAprovarDesconto, useCancelarVenda, useVenda } from "@/hooks/clinica/useVendas";
import {
  ROTULO_FORMA_PAGAMENTO,
  parcelasDoPagamento,
  percentualDoDesconto,
  type Venda,
  type VendaItem,
} from "@/lib/clinica/vendas";
import { formatCentsBRL } from "@/lib/money";

import { BadgeStatusVenda } from "../_status";

const dataHora = (iso: string) => format(new Date(iso), "dd/MM/yyyy 'às' HH:mm", { locale: ptBR });
const data = (isoDia: string) => format(new Date(`${isoDia}T12:00:00`), "dd/MM/yyyy", { locale: ptBR });

interface Props {
  id: string;
  podeAprovar: boolean;
  podeCancelar: boolean;
}

export function VendaDetalheClient({ id, podeAprovar, podeCancelar }: Props) {
  const { data: venda, isLoading, isError } = useVenda(id);
  const [acao, setAcao] = useState<"aprovar" | "cancelar" | null>(null);

  if (isLoading) {
    return (
      <div className="max-w-4xl space-y-3">
        <Skeleton className="h-8 w-64" />
        <Skeleton className="h-40 w-full" />
      </div>
    );
  }
  if (isError || !venda) {
    return <Card className="max-w-4xl p-6 text-center text-sm text-error-fg">Venda não encontrada.</Card>;
  }

  const aberta = venda.status === "aguardando_aprovacao" || venda.status === "aguardando_contrato";

  return (
    <div className="flex max-w-4xl flex-col gap-4">
      <Link
        href="/app/clinica/vendas"
        className="inline-flex w-fit items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft className="size-4" aria-hidden /> Vendas
      </Link>

      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-2xl font-semibold tracking-tight">Venda para {venda.contato_nome ?? "Sem nome"}</h1>
            <BadgeStatusVenda status={venda.status} />
          </div>
          <p className="text-sm text-muted-foreground">
            {dataHora(venda.created_at)} ·{" "}
            <Link href={`/app/contacts/${venda.contact_id}`} className="underline underline-offset-2">
              ficha do contato
            </Link>
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {venda.status === "aguardando_aprovacao" && podeAprovar && (
            <Button onClick={() => setAcao("aprovar")}>Aprovar desconto</Button>
          )}
          {aberta && podeCancelar && (
            <Button variant="outline" onClick={() => setAcao("cancelar")}>
              Cancelar venda
            </Button>
          )}
        </div>
      </header>

      <AvisoDaSituacao venda={venda} />

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Itens</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <ul className="divide-y">
            {venda.itens.map((item) => (
              <LinhaItem key={item.id} item={item} />
            ))}
          </ul>
          <dl className="ml-auto grid w-full max-w-xs grid-cols-2 gap-y-1 text-sm">
            <dt className="text-muted-foreground">Subtotal</dt>
            <dd className="text-right tabular-nums">{formatCentsBRL(venda.subtotal_cents)}</dd>
            {venda.desconto_cents > 0 && (
              <>
                <dt className="text-muted-foreground">
                  Desconto ({percentualDoDesconto(venda.subtotal_cents, venda.desconto_cents).toFixed(2).replace(".", ",")}%)
                </dt>
                <dd className="text-right tabular-nums">− {formatCentsBRL(venda.desconto_cents)}</dd>
              </>
            )}
            <dt className="font-medium">Total</dt>
            <dd className="text-right font-semibold tabular-nums">{formatCentsBRL(venda.total_cents)}</dd>
          </dl>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Pagamento (registrado, nada foi cobrado)</CardTitle>
        </CardHeader>
        <CardContent>
          {venda.pagamentos.length === 0 ? (
            <p className="text-sm text-muted-foreground">Sem pagamento (venda de valor zero).</p>
          ) : (
            <ul className="space-y-3 text-sm">
              {venda.pagamentos.map((p) => (
                <li key={p.id} className="space-y-1">
                  <div className="flex justify-between gap-2">
                    <span className="font-medium">
                      {ROTULO_FORMA_PAGAMENTO[p.forma]}
                      {p.parcelas > 1 ? ` em ${p.parcelas}x` : ""}
                    </span>
                    <span className="tabular-nums">{formatCentsBRL(p.valor_cents)}</span>
                  </div>
                  {p.parcelas > 1 && (
                    <p className="text-muted-foreground">
                      {parcelasDoPagamento(p.valor_cents, p.parcelas, p.primeiro_vencimento)
                        .map((x) => `${x.numero}ª ${formatCentsBRL(x.valor_cents)}${x.vencimento ? ` (${data(x.vencimento)})` : ""}`)
                        .join(" · ")}
                    </p>
                  )}
                  {p.parcelas === 1 && p.primeiro_vencimento && (
                    <p className="text-muted-foreground">Vencimento {data(p.primeiro_vencimento)}</p>
                  )}
                  {p.observacao && <p className="text-muted-foreground">{p.observacao}</p>}
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>

      {(venda.observacoes || origemDe(venda)) && (
        <Card>
          <CardContent className="space-y-1 pt-6 text-sm">
            {origemDe(venda) && (
              <p>
                <span className="text-muted-foreground">Origem do cliente: </span>
                {origemDe(venda)}
              </p>
            )}
            {venda.observacoes && (
              <p>
                <span className="text-muted-foreground">Observações: </span>
                {venda.observacoes}
              </p>
            )}
          </CardContent>
        </Card>
      )}

      <DialogoMotivo venda={venda} acao={acao} aoFechar={() => setAcao(null)} />
    </div>
  );
}

function origemDe(venda: Venda): string | null {
  const o = venda.origem as { lead_source?: string; source_metadata?: { campaign?: string } };
  if (!o?.lead_source) return null;
  return o.source_metadata?.campaign ? `${o.lead_source} · ${o.source_metadata.campaign}` : o.lead_source;
}

function LinhaItem({ item }: { item: VendaItem }) {
  const sessoes = (item.snapshot as { itens?: Array<{ servico: string; quantidade: number }> }).itens ?? [];
  return (
    <li className="flex flex-wrap justify-between gap-2 py-2 text-sm">
      <div className="min-w-0">
        <p className="font-medium">
          {item.quantidade > 1 ? `${item.quantidade}× ` : ""}
          {item.descricao}
          <span className="ml-2 text-xs font-normal text-muted-foreground">
            {item.tipo === "pacote" ? "Pacote" : "Produto"}
          </span>
        </p>
        {sessoes.length > 0 && (
          <p className="text-muted-foreground">
            {sessoes.map((s) => `${s.quantidade * item.quantidade} sessões de ${s.servico}`).join(" · ")}
          </p>
        )}
      </div>
      <div className="text-right tabular-nums">
        <p>{formatCentsBRL(item.total_cents)}</p>
        {item.desconto_cents > 0 && (
          <p className="text-xs text-muted-foreground line-through">{formatCentsBRL(item.subtotal_cents)}</p>
        )}
      </div>
    </li>
  );
}

function AvisoDaSituacao({ venda }: { venda: Venda }) {
  if (venda.status === "aguardando_aprovacao") {
    return (
      <Card className="border-warning-fg/30 bg-warning-bg p-4 text-sm text-warning-fg">
        O desconto passou do limite de quem vendeu. Um gerente (até o limite dele) ou o dono precisa aprovar.
      </Card>
    );
  }
  if (venda.status === "aguardando_contrato") {
    return (
      <Card className="border-info-fg/30 bg-info-bg p-4 text-sm text-info-fg">
        Os pacotes só passam a valer depois que o cliente assinar o contrato. O envio do contrato chega na próxima
        etapa do módulo.
        {venda.desconto_aprovado_em && (
          <span className="mt-1 block">
            Desconto aprovado em {dataHora(venda.desconto_aprovado_em)}: “{venda.desconto_motivo}”.
          </span>
        )}
      </Card>
    );
  }
  if (venda.status === "cancelada") {
    return (
      <Card className="p-4 text-sm text-muted-foreground">
        Cancelada{venda.cancelada_em ? ` em ${dataHora(venda.cancelada_em)}` : ""}: “{venda.cancelamento_motivo}”.
      </Card>
    );
  }
  return null;
}

function DialogoMotivo({
  venda,
  acao,
  aoFechar,
}: {
  venda: Venda;
  acao: "aprovar" | "cancelar" | null;
  aoFechar: () => void;
}) {
  const aprovar = useAprovarDesconto();
  const cancelar = useCancelarVenda();
  const [motivo, setMotivo] = useState("");
  const [erro, setErro] = useState<string | null>(null);
  const mut = acao === "aprovar" ? aprovar : cancelar;

  function fechar() {
    setMotivo("");
    setErro(null);
    aoFechar();
  }

  function confirmar() {
    if (!acao) return;
    setErro(null);
    mut.mutate(
      { id: venda.id, motivo: motivo.trim() },
      {
        onSuccess: () => {
          toast.success(acao === "aprovar" ? "Desconto aprovado" : "Venda cancelada");
          fechar();
        },
        onError: (e) => setErro(e instanceof Error ? e.message : "Não foi possível concluir. Tente de novo."),
      },
    );
  }

  const titulo = acao === "aprovar" ? "Aprovar desconto" : "Cancelar venda";
  const descricao =
    acao === "aprovar"
      ? `Desconto de ${formatCentsBRL(venda.desconto_cents)} (${percentualDoDesconto(venda.subtotal_cents, venda.desconto_cents)
          .toFixed(2)
          .replace(".", ",")}%). Fica registrado quem aprovou e o motivo.`
      : "A venda deixa de valer. Fica registrado quem cancelou e o motivo.";

  return (
    <Dialog open={acao !== null} onOpenChange={(aberto) => !aberto && fechar()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{titulo}</DialogTitle>
          <DialogDescription>{descricao}</DialogDescription>
        </DialogHeader>
        <div className="space-y-2">
          <Label htmlFor="motivo-venda">Motivo</Label>
          <Textarea id="motivo-venda" value={motivo} maxLength={500} onChange={(e) => setMotivo(e.target.value)} />
          {erro && (
            <p role="alert" className="text-sm text-error-fg">
              {erro}
            </p>
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={fechar}>
            Voltar
          </Button>
          <Button
            variant={acao === "cancelar" ? "destructive" : "default"}
            disabled={motivo.trim().length < 5 || mut.isPending}
            onClick={confirmar}
          >
            {mut.isPending ? "Salvando…" : titulo}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
