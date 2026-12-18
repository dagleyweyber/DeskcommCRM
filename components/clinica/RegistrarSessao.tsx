"use client";
import Link from "next/link";
import { useMemo, useState } from "react";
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
  // Uma chave por abertura: clique duplo ou rede instável não baixam duas vezes.
  const [chave] = useState(randomId);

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
  const sugerido =
    opcoes.find((o) => agendamento?.servicos?.some((s) => s.saldo_id && s.saldo_id === o.saldoId)) ??
    opcoes.find((o) => o.eventTypeId && idsDoAgendamento.includes(o.eventTypeId)) ??
    opcoes[0];

  const [saldoEscolhido, setSaldoEscolhido] = useState<string | null>(null);
  const [tipo, setTipo] = useState<TipoSessao>("realizada");
  const [modo, setModo] = useState<"whatsapp" | "presencial">("whatsapp");
  const [canalEscolhido, setCanalEscolhido] = useState<string | null>(null);
  const [png, setPng] = useState<string | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const canais = useCanaisSessao(modo === "whatsapp");

  const saldoId = saldoEscolhido ?? sugerido?.saldoId ?? null;
  const disponiveis = (canais.data ?? []).filter((c) => !c.bloqueio);
  const canalId = canalEscolhido ?? disponiveis[0]?.id ?? null;
  const servicoDiferente =
    idsDoAgendamento.length > 0 && !!saldoId && !idsDoAgendamento.includes(opcoes.find((o) => o.saldoId === saldoId)?.eventTypeId ?? "");
  const ocupado = registrar.isPending || presencial.isPending;
  const pronto = !!saldoId && !servicoDiferente && (modo === "whatsapp" ? !!canalId : !!png);

  async function salvar() {
    if (!saldoId) return;
    setErro(null);
    try {
      const r = await registrar.mutateAsync({
        idempotency_key: chave,
        saldo_id: saldoId,
        tipo,
        appointment_id: agendamento?.id ?? null,
        confirmacao: modo === "whatsapp" && canalId ? { modo: "whatsapp", canal_id: canalId } : { modo: "presencial" },
      });
      if (modo === "presencial" && png) {
        await presencial.mutateAsync({ id: r.id, png });
        toast.success("Sessão registrada e confirmada pelo cliente.");
      } else if (r.pedido && !r.pedido.enviado) {
        toast.warning(`Sessão registrada, mas o pedido de confirmação não saiu: ${r.pedido.erro ?? "erro desconhecido"}.`);
      } else {
        toast.success("Sessão registrada. O cliente recebeu o pedido de confirmação no WhatsApp.");
      }
      aoFechar();
    } catch (e) {
      setErro(e instanceof Error ? e.message : "Não foi possível registrar a sessão.");
    }
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle>Registrar sessão</DialogTitle>
        <DialogDescription>Desconta 1 sessão do pacote do cliente agora. Se ele não reconhecer, a sessão volta ao saldo.</DialogDescription>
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
          <div className="space-y-1">
            <Label htmlFor="sessao-saldo">Serviço do pacote</Label>
            <Select value={saldoId ?? undefined} onValueChange={setSaldoEscolhido}>
              <SelectTrigger id="sessao-saldo">
                <SelectValue placeholder="Escolha" />
              </SelectTrigger>
              <SelectContent>
                {opcoes.map((o) => (
                  <SelectItem key={o.saldoId} value={o.saldoId}>
                    {o.rotulo}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {servicoDiferente && <p className="text-xs text-error-fg">O serviço do agendamento é diferente deste. Escolha o serviço certo.</p>}
          </div>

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
          {ocupado ? "Registrando…" : "Registrar sessão"}
        </Button>
      </DialogFooter>
    </>
  );
}
