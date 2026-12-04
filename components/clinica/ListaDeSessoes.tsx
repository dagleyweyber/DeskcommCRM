"use client";
import { format } from "date-fns";
import { ptBR } from "date-fns/locale";
import Link from "next/link";
import { useState } from "react";
import { toast } from "sonner";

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
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useDecidirSessao } from "@/hooks/clinica/usePacotes";
import {
  ROTULO_METODO_CONFIRMACAO,
  ROTULO_STATUS_SESSAO,
  precisaDaGerencia,
  type Sessao,
  type StatusSessao,
} from "@/lib/clinica/pacotes";

const VARIANTE: Record<StatusSessao, "warning" | "success" | "error" | "neutral"> = {
  pendente: "warning",
  confirmada: "success",
  contestada: "error",
  estornada: "neutral",
};

const dataHora = (iso: string) => format(new Date(iso), "dd/MM/yyyy HH:mm", { locale: ptBR });

export function ListaDeSessoes({
  sessoes,
  podeDecidir,
  mostrarCliente = false,
}: {
  sessoes: Sessao[];
  podeDecidir: boolean;
  mostrarCliente?: boolean;
}) {
  const [decisao, setDecisao] = useState<{ sessao: Sessao; acao: "confirmar" | "estornar" } | null>(null);

  if (sessoes.length === 0) return <p className="text-sm text-muted-foreground">Nenhuma sessão.</p>;
  return (
    <>
      <ul className="divide-y rounded-md border">
        {sessoes.map((s) => {
          const atrasada = precisaDaGerencia(s) && s.status === "pendente";
          return (
            <li key={s.id} className="flex flex-wrap items-start justify-between gap-3 p-3 text-sm">
              <div className="min-w-0 space-y-0.5">
                <p className="font-medium">
                  {s.tipo === "falta" ? "Falta — " : ""}
                  {s.servico_nome}
                  {mostrarCliente && (
                    <>
                      {" · "}
                      <Link href={`/app/contacts/${s.contact_id}`} className="underline underline-offset-2">
                        {s.contato_nome}
                      </Link>
                    </>
                  )}
                </p>
                <p className="text-xs text-muted-foreground">
                  {dataHora(s.realizada_em)}
                  {!s.consome && " · não descontou do saldo"}
                  {s.confirmacao_metodo && s.status === "confirmada" && ` · confirmada ${ROTULO_METODO_CONFIRMACAO[s.confirmacao_metodo]}`}
                  {s.status === "pendente" && (s.pedido_enviado_em ? " · pedido enviado no WhatsApp" : " · sem pedido de confirmação")}
                  {s.pedido_erro && ` · falha no envio: ${s.pedido_erro}`}
                  {s.estorno_motivo && ` · estorno: ${s.estorno_motivo}`}
                </p>
                {atrasada && <p className="text-xs text-warning-fg">Sem confirmação há mais de 24 h.</p>}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Badge variant={VARIANTE[s.status]} className="shrink-0 whitespace-nowrap">
                  {ROTULO_STATUS_SESSAO[s.status]}
                </Badge>
                {podeDecidir && (s.status === "pendente" || s.status === "contestada") && (
                  <Button size="sm" variant="outline" onClick={() => setDecisao({ sessao: s, acao: "confirmar" })}>
                    Confirmar
                  </Button>
                )}
                {podeDecidir && s.status !== "estornada" && (
                  <Button size="sm" variant="ghost" onClick={() => setDecisao({ sessao: s, acao: "estornar" })}>
                    Estornar
                  </Button>
                )}
              </div>
            </li>
          );
        })}
      </ul>
      <DialogoDecisao decisao={decisao} aoFechar={() => setDecisao(null)} />
    </>
  );
}

function DialogoDecisao({
  decisao,
  aoFechar,
}: {
  decisao: { sessao: Sessao; acao: "confirmar" | "estornar" } | null;
  aoFechar: () => void;
}) {
  const decidir = useDecidirSessao();
  const [motivo, setMotivo] = useState("");
  const [erro, setErro] = useState<string | null>(null);

  function fechar() {
    setMotivo("");
    setErro(null);
    aoFechar();
  }

  function confirmar() {
    if (!decisao) return;
    setErro(null);
    decidir.mutate(
      { id: decisao.sessao.id, acao: decisao.acao, motivo: motivo.trim() },
      {
        onSuccess: () => {
          toast.success(decisao.acao === "confirmar" ? "Sessão confirmada pela gerência" : "Sessão estornada e devolvida ao saldo");
          fechar();
        },
        onError: (e) => setErro(e instanceof Error ? e.message : "Não foi possível concluir."),
      },
    );
  }

  const confirmarContestada = decisao?.acao === "confirmar" && decisao.sessao.status === "contestada";
  return (
    <Dialog open={decisao !== null} onOpenChange={(v) => !v && fechar()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{decisao?.acao === "confirmar" ? "Confirmar sem o cliente" : "Estornar sessão"}</DialogTitle>
          <DialogDescription>
            {decisao?.acao === "estornar"
              ? "A sessão volta ao saldo do pacote. Fica registrado quem estornou e o motivo."
              : confirmarContestada
                ? "O cliente disse que não reconhece. Confirmar mesmo assim desconta a sessão de novo — explique o motivo (ex.: prontuário)."
                : "Use quando o cliente não respondeu. Fica registrado quem confirmou e o motivo."}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-1">
          <Label htmlFor="motivo-sessao">Motivo</Label>
          <Textarea id="motivo-sessao" value={motivo} maxLength={500} onChange={(e) => setMotivo(e.target.value)} />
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
            variant={decisao?.acao === "estornar" ? "destructive" : "default"}
            disabled={motivo.trim().length < 5 || decidir.isPending}
            onClick={confirmar}
          >
            {decidir.isPending ? "Salvando…" : decisao?.acao === "confirmar" ? "Confirmar" : "Estornar"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
