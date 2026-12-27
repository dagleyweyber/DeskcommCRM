"use client";
import { format } from "date-fns";
import { ptBR } from "date-fns/locale";
import { ArrowLeft } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { toast } from "sonner";

import { BadgeSituacaoPacote, SaldosDoPacote, textoValidade } from "@/components/clinica/Pacote";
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
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { ListaDeSessoes } from "@/components/clinica/ListaDeSessoes";
import { RegistrarSessao } from "@/components/clinica/RegistrarSessao";
import { useAcaoPacote, usePacote, useSessoes } from "@/hooks/clinica/usePacotes";
import {
  MOTIVO_AVISO_PULADO,
  ROTULO_AVISO_PACOTE,
  ROTULO_EVENTO_PACOTE,
  ROTULO_MOVIMENTO,
  ROTULO_STATUS_AVISO,
  type PacoteDetalhe,
} from "@/lib/clinica/pacotes";
import { formatCentsBRL } from "@/lib/money";

const dataHora = (iso: string) => format(new Date(iso), "dd/MM/yyyy HH:mm", { locale: ptBR });

type Dialogo = "congelar" | "descongelar" | "prorrogar" | "ajustar" | null;

interface Props {
  id: string;
  pode: { congelar: boolean; prorrogar: boolean; ajustar: boolean; registrar: boolean; decidir: boolean };
}

export function PacoteDetalheClient({ id, pode }: Props) {
  const { data: p, isLoading, isError } = usePacote(id);
  const [dialogo, setDialogo] = useState<Dialogo>(null);
  const [registrando, setRegistrando] = useState(false);

  if (isLoading) return <Skeleton className="h-72 w-full max-w-4xl" />;
  if (isError || !p) return <Card className="max-w-4xl p-6 text-center text-sm text-error-fg">Pacote não encontrado.</Card>;

  const vivo = p.status !== "cancelado";
  return (
    <div className="flex max-w-4xl flex-col gap-4">
      <Link href="/app/clinica/pacotes" className="inline-flex w-fit items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft className="size-4" aria-hidden /> Pacotes
      </Link>

      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-2xl font-semibold tracking-tight">{p.nome}</h1>
            <BadgeSituacaoPacote situacao={p.situacao} />
          </div>
          <p className="text-sm text-muted-foreground">
            <Link href={`/app/contacts/${p.contact_id}`} className="underline underline-offset-2">
              {p.contato_nome}
            </Link>{" "}
            · ativado em {dataHora(p.ativado_em)} ·{" "}
            {p.origem === "migracao" ? (
              <>
                migrado do {p.origem_sistema === "uno" ? "Uno" : "Zandu"} ·{" "}
                <a
                  href={`/api/v1/clinica/pacotes/${p.id}/contrato-migrado`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="underline underline-offset-2"
                >
                  contrato de origem (PDF)
                </a>
                {p.originais_migracao?.assinado ? (
                  <>
                    {" · "}
                    <a
                      href={`/api/v1/clinica/pacotes/${p.id}/contrato-migrado?arquivo=assinado`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="underline underline-offset-2"
                    >
                      original assinado
                    </a>
                  </>
                ) : null}
                {p.originais_migracao?.relatorio ? (
                  <>
                    {" · "}
                    <a
                      href={`/api/v1/clinica/pacotes/${p.id}/contrato-migrado?arquivo=relatorio`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="underline underline-offset-2"
                    >
                      relatório da assinatura
                    </a>
                  </>
                ) : null}
              </>
            ) : (
              <Link href={`/app/clinica/vendas/${p.venda_id}`} className="underline underline-offset-2">
                venda
              </Link>
            )}
          </p>
          <p className="text-sm">{textoValidade(p)}</p>
          {p.congelavel && (
            <p className="text-xs text-muted-foreground">
              Congelamento: {p.dias_congelados} dia(s) usados{p.max_congelamento_dias ? ` de ${p.max_congelamento_dias}` : ""}.
            </p>
          )}
        </div>
        {vivo && (
          <div className="flex flex-wrap gap-2">
            {pode.congelar && p.congelavel && p.status === "ativo" && p.situacao !== "vencido" && (
              <Button variant="outline" onClick={() => setDialogo("congelar")}>
                Congelar
              </Button>
            )}
            {pode.congelar && p.status === "congelado" && <Button onClick={() => setDialogo("descongelar")}>Descongelar</Button>}
            {pode.prorrogar && (
              <Button variant="outline" onClick={() => setDialogo("prorrogar")}>
                Prorrogar validade
              </Button>
            )}
            {pode.ajustar && (
              <Button variant="outline" onClick={() => setDialogo("ajustar")}>
                Ajustar saldo
              </Button>
            )}
          </div>
        )}
      </header>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Saldo por serviço</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <SaldosDoPacote pacote={p} />
          <p className="text-xs text-muted-foreground">
            {p.origem === "migracao" && p.saldos.every((s) => s.valor_unitario_cents === 0)
              ? "Valor por sessão: não informado pelo sistema de origem."
              : `Valor por sessão (com o desconto da venda): ${p.saldos
                  .map((s) => `${s.servico_nome} ${formatCentsBRL(s.valor_unitario_cents)}`)
                  .join(" · ")}`}
          </p>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2 space-y-0">
          <CardTitle className="text-base">Sessões</CardTitle>
          {pode.registrar && (p.situacao === "ativo" || p.situacao === "vencendo") && (
            <Button size="sm" onClick={() => setRegistrando(true)}>
              Registrar sessão
            </Button>
          )}
        </CardHeader>
        <CardContent>
          <SessoesDoPacote pacoteId={p.id} podeDecidir={pode.decidir} />
        </CardContent>
      </Card>
      <RegistrarSessao contactId={p.contact_id} aberto={registrando} aoFechar={() => setRegistrando(false)} />

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Histórico</CardTitle>
        </CardHeader>
        <CardContent>
          <Historico pacote={p} />
        </CardContent>
      </Card>

      <DialogoAcao pacote={p} dialogo={dialogo} aoFechar={() => setDialogo(null)} />
    </div>
  );
}

function Historico({ pacote }: { pacote: PacoteDetalhe }) {
  const servico = new Map(pacote.saldos.map((s) => [s.saldo_id, s.servico_nome]));
  const linhas = [
    ...pacote.movimentos.map((m) => ({
      quando: m.created_at,
      texto: `${ROTULO_MOVIMENTO[m.tipo]}: ${m.quantidade > 0 ? "+" : ""}${m.quantidade} ${servico.get(m.saldo_id) ?? ""}`,
      motivo: m.motivo,
    })),
    ...pacote.eventos
      .filter((e) => e.tipo !== "ajustado")
      .map((e) => ({ quando: e.ocorrido_em, texto: ROTULO_EVENTO_PACOTE[e.tipo], motivo: e.motivo })),
    ...pacote.avisos.map((a) => ({
      quando: a.created_at,
      texto: `${ROTULO_AVISO_PACOTE[a.tipo]}: ${ROTULO_STATUS_AVISO[a.status].toLowerCase()}`,
      motivo: a.motivo ? (MOTIVO_AVISO_PULADO[a.motivo] ?? a.motivo) : null,
    })),
  ].sort((a, b) => b.quando.localeCompare(a.quando));

  if (linhas.length === 0) return <p className="text-sm text-muted-foreground">Sem movimentos.</p>;
  return (
    <ol className="space-y-2 text-sm">
      {linhas.map((l, i) => (
        <li key={i} className="flex flex-wrap justify-between gap-x-3">
          <span>
            {l.texto}
            {l.motivo && <span className="text-muted-foreground"> — {l.motivo}</span>}
          </span>
          <span className="text-xs text-muted-foreground">{dataHora(l.quando)}</span>
        </li>
      ))}
    </ol>
  );
}

const TITULO: Record<Exclude<Dialogo, null>, string> = {
  congelar: "Congelar pacote",
  descongelar: "Descongelar pacote",
  prorrogar: "Prorrogar validade",
  ajustar: "Ajustar saldo",
};

const DESCRICAO: Record<Exclude<Dialogo, null>, string> = {
  congelar: "Enquanto congelado, o pacote não pode ser usado. Ao descongelar, a validade avança pelos dias congelados (até o máximo do pacote).",
  descongelar: "O pacote volta a valer e a validade avança pelos dias em que ficou congelado.",
  prorrogar: "Estende a validade. Para pacote vencido, conta a partir de hoje.",
  ajustar: "Cria um movimento de ajuste no histórico. O saldo nunca é editado direto e não pode ficar negativo.",
};

function DialogoAcao({ pacote, dialogo, aoFechar }: { pacote: PacoteDetalhe; dialogo: Dialogo; aoFechar: () => void }) {
  const acao = useAcaoPacote();
  const [motivo, setMotivo] = useState("");
  const [dias, setDias] = useState("30");
  const [saldoId, setSaldoId] = useState<string>(pacote.saldos[0]?.saldo_id ?? "");
  const [quantidade, setQuantidade] = useState("1");
  const [erro, setErro] = useState<string | null>(null);

  function fechar() {
    setMotivo("");
    setErro(null);
    aoFechar();
  }

  function confirmar() {
    if (!dialogo) return;
    setErro(null);
    const m = motivo.trim();
    const pedido =
      dialogo === "ajustar"
        ? { tipo: "ajustar" as const, saldoId, quantidade: Number(quantidade), motivo: m }
        : dialogo === "prorrogar"
          ? { tipo: "prorrogar" as const, id: pacote.id, dias: Number(dias), motivo: m }
          : { tipo: dialogo, id: pacote.id, motivo: m };
    acao.mutate(pedido, {
      onSuccess: () => {
        toast.success("Feito");
        fechar();
      },
      onError: (e) => setErro(e instanceof Error ? e.message : "Não foi possível concluir."),
    });
  }

  const qtdValida = Number.isInteger(Number(quantidade)) && Number(quantidade) !== 0 && Math.abs(Number(quantidade)) <= 1000;
  const diasValidos = Number.isInteger(Number(dias)) && Number(dias) >= 1 && Number(dias) <= 3650;
  const valido =
    motivo.trim().length >= 5 && (dialogo !== "ajustar" || (qtdValida && !!saldoId)) && (dialogo !== "prorrogar" || diasValidos);

  return (
    <Dialog open={dialogo !== null} onOpenChange={(aberto) => !aberto && fechar()}>
      <DialogContent>
        {dialogo && (
          <>
            <DialogHeader>
              <DialogTitle>{TITULO[dialogo]}</DialogTitle>
              <DialogDescription>{DESCRICAO[dialogo]}</DialogDescription>
            </DialogHeader>
            <div className="space-y-3">
              {dialogo === "prorrogar" && (
                <div className="space-y-1">
                  <Label htmlFor="dias">Dias a mais</Label>
                  <Input id="dias" type="number" min={1} max={3650} value={dias} onChange={(e) => setDias(e.target.value)} />
                </div>
              )}
              {dialogo === "ajustar" && (
                <div className="flex flex-wrap gap-3">
                  <div className="space-y-1">
                    <Label htmlFor="servico">Serviço</Label>
                    <Select value={saldoId} onValueChange={setSaldoId}>
                      <SelectTrigger id="servico" className="w-56">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {pacote.saldos.map((s) => (
                          <SelectItem key={s.saldo_id} value={s.saldo_id}>
                            {s.servico_nome} (saldo {s.saldo})
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="quantidade">Quantidade (+ ou −)</Label>
                    <Input id="quantidade" type="number" className="w-28" value={quantidade} onChange={(e) => setQuantidade(e.target.value)} />
                  </div>
                </div>
              )}
              <div className="space-y-1">
                <Label htmlFor="motivo-pacote">Motivo</Label>
                <Textarea id="motivo-pacote" value={motivo} maxLength={500} onChange={(e) => setMotivo(e.target.value)} />
              </div>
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
              <Button onClick={confirmar} disabled={!valido || acao.isPending}>
                {acao.isPending ? "Salvando…" : TITULO[dialogo]}
              </Button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

function SessoesDoPacote({ pacoteId, podeDecidir }: { pacoteId: string; podeDecidir: boolean }) {
  const { data, isLoading } = useSessoes({ pacoteId });
  if (isLoading) return <Skeleton className="h-16 w-full" />;
  return <ListaDeSessoes sessoes={data ?? []} podeDecidir={podeDecidir} />;
}
