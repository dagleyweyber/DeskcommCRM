"use client";
import Link from "next/link";
import { useMemo, useRef, useState } from "react";
import { toast } from "sonner";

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
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { useCanaisSessao, useConfirmarPresencial, usePacotes, useRegistrarSessao } from "@/hooks/clinica/usePacotes";
import type { TipoSessao } from "@/lib/clinica/pacotes";
import { randomId } from "@/lib/random-id";

import { AssinaturaNaTela } from "./AssinaturaNaTela";

export interface AgendamentoDaSessao {
  id: string;
  event_type_id: string | null;
  /** Serviços do agendamento (0256): o pacote já ligado a cada um vira a sugestão. */
  servicos?: { event_type_id: string | null; saldo_id: string | null }[];
}

interface Props {
  contactId: string;
  agendamento?: AgendamentoDaSessao;
  aberto: boolean;
  aoFechar: () => void;
}

/**
 * Registrar sessão (Fase 3b): escolhe o serviço do pacote (já sugerido pelo
 * agendamento), realizada ou falta, e como o cliente confirma — pelo WhatsApp
 * (ele responde SIM) ou assinando aqui na tela. O saldo é descontado ao registrar.
 */
export function RegistrarSessao({ contactId, agendamento, aberto, aoFechar }: Props) {
  return (
    <Dialog open={aberto} onOpenChange={(v) => !v && aoFechar()}>
      <DialogContent className="sm:max-w-lg">
        {aberto && <Formulario contactId={contactId} agendamento={agendamento} aoFechar={aoFechar} />}
      </DialogContent>
    </Dialog>
  );
}

function Formulario({ contactId, agendamento, aoFechar }: Omit<Props, "aberto">) {
  const pacotes = usePacotes({ contactId });
  const registrar = useRegistrarSessao();
  const presencial = useConfirmarPresencial();

  const opcoes = useMemo(
    () =>
      (pacotes.data ?? [])
        .filter((p) => p.situacao === "ativo" || p.situacao === "vencendo")
        .flatMap((p) =>
          p.saldos
            .filter((s) => s.saldo > 0)
            .map((s) => ({
              saldoId: s.saldo_id,
              eventTypeId: s.event_type_id,
              servico: s.servico_nome,
              rotulo: `${s.servico_nome} — ${p.nome} (restam ${s.saldo} de ${s.quantidade_contratada})`,
            })),
        ),
    [pacotes.data],
  );
  // Os serviços do agendamento: todos os itens (0256) ou, sem itens, o serviço principal.
  const idsDoAgendamento = (
    agendamento?.servicos && agendamento.servicos.length > 0
      ? agendamento.servicos.map((s) => s.event_type_id)
      : [agendamento?.event_type_id ?? null]
  ).filter((x): x is string => Boolean(x));
  const doAgendamento = (o: { saldoId: string; eventTypeId: string | null }) =>
    Boolean(
      agendamento?.servicos?.some((x) => x.saldo_id && x.saldo_id === o.saldoId) || (o.eventTypeId && idsDoAgendamento.includes(o.eventTypeId)),
    );
  // Com agendamento, só os serviços DELE podem ser baixados (o banco recusa os outros); sem agendamento, qualquer um do pacote.
  const candidatas = agendamento && idsDoAgendamento.length > 0 ? opcoes.filter(doAgendamento) : opcoes;

  // Marcados pela atendente; sem mexer, vêm marcados todos os serviços do agendamento (ou o primeiro do pacote).
  const [marcados, setMarcados] = useState<Set<string> | null>(null);
  const [tipo, setTipo] = useState<TipoSessao>("realizada");
  const [modo, setModo] = useState<"whatsapp" | "presencial">("whatsapp");
  const [canalEscolhido, setCanalEscolhido] = useState<string | null>(null);
  const [png, setPng] = useState<string | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const canais = useCanaisSessao(modo === "whatsapp");
  // Uma chave por serviço, estável: tentar de novo depois de uma falha no meio não baixa duas vezes.
  const chaves = useRef(new Map<string, string>());
  const chaveDoSaldo = (saldoId: string) => {
    let k = chaves.current.get(saldoId);
    if (!k) {
      k = randomId();
      chaves.current.set(saldoId, k);
    }
    return k;
  };

  const selecionados = marcados ?? new Set(agendamento && candidatas.length > 0 ? candidatas.map((o) => o.saldoId) : candidatas.slice(0, 1).map((o) => o.saldoId));
  const escolhidas = candidatas.filter((o) => selecionados.has(o.saldoId));
  const alternar = (saldoId: string) => {
    const novo = new Set(selecionados);
    if (novo.has(saldoId)) novo.delete(saldoId);
    else novo.add(saldoId);
    setMarcados(novo);
  };

  const disponiveis = (canais.data ?? []).filter((c) => !c.bloqueio);
  const canalId = canalEscolhido ?? disponiveis[0]?.id ?? null;
  const ocupado = registrar.isPending || presencial.isPending;
  const semServicoDoAgendamento = Boolean(agendamento) && idsDoAgendamento.length > 0 && candidatas.length === 0;
  const pronto = escolhidas.length > 0 && (modo === "whatsapp" ? !!canalId : !!png);

  async function salvar() {
    if (escolhidas.length === 0) return;
    setErro(null);
    const nomes = escolhidas.map((o) => o.servico);
    let primeira: string | null = null;
    let feitas = 0;
    let semPedido: string | null = null;
    try {
      for (const o of escolhidas) {
        const r = await registrar.mutateAsync({
          idempotency_key: chaveDoSaldo(o.saldoId),
          saldo_id: o.saldoId,
          tipo,
          appointment_id: agendamento?.id ?? null,
          confirmacao: modo === "whatsapp" && canalId ? { modo: "whatsapp", canal_id: canalId } : { modo: "presencial" },
          ...(escolhidas.length > 1 ? { lote: primeira ? { pedido_de: primeira } : { servicos: nomes } } : {}),
        });
        primeira ??= r.id;
        feitas += 1;
        if (modo === "presencial" && png) await presencial.mutateAsync({ id: r.id, png });
        else if (r.pedido && !r.pedido.enviado) semPedido = r.pedido.erro ?? "erro desconhecido";
      }
      const quantas = escolhidas.length > 1 ? `${escolhidas.length} sessões registradas` : "Sessão registrada";
      if (modo === "presencial" && png) toast.success(`${quantas} e confirmada${escolhidas.length > 1 ? "s" : ""} pelo cliente.`);
      else if (semPedido) toast.warning(`${quantas}, mas o pedido de confirmação não saiu: ${semPedido}.`);
      else toast.success(`${quantas}. O cliente recebeu o pedido de confirmação no WhatsApp.`);
      aoFechar();
    } catch (e) {
      const msg = e instanceof Error ? e.message : "Não foi possível registrar a sessão.";
      setErro(
        feitas > 0
          ? `${msg} (${feitas} de ${escolhidas.length} já foram registradas; ao tentar de novo, só as que faltam são baixadas.)`
          : msg,
      );
    }
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle>Registrar sessão</DialogTitle>
        <DialogDescription>Desconta 1 sessão de cada serviço marcado, agora. Se o cliente não reconhecer, a sessão volta ao saldo.</DialogDescription>
      </DialogHeader>

      {pacotes.isLoading ? (
        <Skeleton className="h-24 w-full" />
      ) : opcoes.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          Este cliente não tem pacote ativo com saldo.{" "}
          <Link href={`/app/contacts/${contactId}`} className="underline underline-offset-2">
            Ver a ficha
          </Link>
          .
        </p>
      ) : (
        <div className="space-y-4">
          <fieldset className="space-y-1.5">
            <legend className="text-sm font-medium">
              {candidatas.length > 1 ? "Serviços realizados (marque todos)" : "Serviço do pacote"}
            </legend>
            {semServicoDoAgendamento ? (
              <p className="text-xs text-error-fg">Nenhum serviço deste agendamento tem saldo no pacote do cliente.</p>
            ) : (
              <ul className="space-y-1" data-testid="servicos-da-sessao">
                {candidatas.map((o) => (
                  <li key={o.saldoId}>
                    <label className="flex cursor-pointer items-start gap-2 rounded-md border px-3 py-2 text-sm has-[:checked]:border-primary has-[:checked]:bg-accent-soft">
                      <input
                        type="checkbox"
                        className="mt-0.5 size-4 accent-primary"
                        checked={selecionados.has(o.saldoId)}
                        onChange={() => alternar(o.saldoId)}
                      />
                      <span>{o.rotulo}</span>
                    </label>
                  </li>
                ))}
              </ul>
            )}
          </fieldset>

          <fieldset className="space-y-1">
            <legend className="text-sm font-medium">O cliente</legend>
            <div className="flex gap-2">
              <Button type="button" size="sm" variant={tipo === "realizada" ? "default" : "outline"} aria-pressed={tipo === "realizada"} onClick={() => setTipo("realizada")}>
                Fez a sessão
              </Button>
              <Button type="button" size="sm" variant={tipo === "falta" ? "default" : "outline"} aria-pressed={tipo === "falta"} onClick={() => setTipo("falta")}>
                Faltou
              </Button>
            </div>
            {tipo === "falta" && (
              <p className="text-xs text-muted-foreground">A falta só desconta do saldo se a regra da clínica mandar (Catálogo → Regras de venda).</p>
            )}
          </fieldset>

          <fieldset className="space-y-2">
            <legend className="text-sm font-medium">Confirmação do cliente</legend>
            <div className="flex flex-wrap gap-2">
              <Button type="button" size="sm" variant={modo === "whatsapp" ? "default" : "outline"} aria-pressed={modo === "whatsapp"} onClick={() => setModo("whatsapp")}>
                Pelo WhatsApp
              </Button>
              <Button type="button" size="sm" variant={modo === "presencial" ? "default" : "outline"} aria-pressed={modo === "presencial"} onClick={() => setModo("presencial")}>
                Assinar aqui na tela
              </Button>
            </div>
            {modo === "whatsapp" ? (
              <div className="space-y-1">
                <Label htmlFor="sessao-canal">Enviar pelo número</Label>
                <Select value={canalId ?? undefined} onValueChange={setCanalEscolhido}>
                  <SelectTrigger id="sessao-canal">
                    <SelectValue placeholder={canais.isLoading ? "Carregando…" : "Escolha o número"} />
                  </SelectTrigger>
                  <SelectContent>
                    {(canais.data ?? []).map((c) => (
                      <SelectItem key={c.id} value={c.id} disabled={!!c.bloqueio}>
                        {c.nome}
                        {c.exige_modelo ? " · API oficial" : " · QR code"}
                        {c.bloqueio ? ` — ${c.bloqueio}` : ""}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <p className="text-xs text-muted-foreground">O cliente recebe o resumo e responde SIM (confirma) ou NÃO (a sessão volta ao saldo).</p>
              </div>
            ) : (
              <AssinaturaNaTela aoMudar={setPng} />
            )}
          </fieldset>

          {erro && (
            <p role="alert" className="text-sm text-error-fg">
              {erro}
            </p>
          )}
        </div>
      )}

      <DialogFooter>
        <Button variant="outline" onClick={aoFechar}>
          Voltar
        </Button>
        <Button onClick={salvar} disabled={!pronto || ocupado || opcoes.length === 0}>
          {ocupado ? "Registrando…" : escolhidas.length > 1 ? `Registrar ${escolhidas.length} sessões` : "Registrar sessão"}
        </Button>
      </DialogFooter>
    </>
  );
}
