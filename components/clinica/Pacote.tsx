"use client";
import { format } from "date-fns";
import { ptBR } from "date-fns/locale";
import Link from "next/link";

import { Badge } from "@/components/ui/badge";
import { ROTULO_SITUACAO, diasParaVencer, type PacoteDoCliente, type SituacaoPacote } from "@/lib/clinica/pacotes";

const VARIANTE: Record<SituacaoPacote, "success" | "warning" | "error" | "info" | "neutral"> = {
  ativo: "success",
  vencendo: "warning",
  vencido: "error",
  congelado: "info",
  concluido: "neutral",
  cancelado: "neutral",
};

export function BadgeSituacaoPacote({ situacao }: { situacao: SituacaoPacote }) {
  return (
    <Badge variant={VARIANTE[situacao]} className="shrink-0 whitespace-nowrap">
      {ROTULO_SITUACAO[situacao]}
    </Badge>
  );
}

export function textoValidade(p: Pick<PacoteDoCliente, "situacao" | "expira_em">): string {
  const data = format(new Date(p.expira_em), "dd/MM/yyyy", { locale: ptBR });
  if (p.situacao === "vencido") return `Venceu em ${data}`;
  if (p.situacao === "congelado") return `Congelado · vencia em ${data}`;
  const dias = diasParaVencer(p.expira_em);
  return dias <= 30 ? `Vence em ${dias} dia(s) (${data})` : `Válido até ${data}`;
}

/** Saldo de cada serviço: "7 de 10 sessões de Laser axila", com barra. */
export function SaldosDoPacote({ pacote }: { pacote: Pick<PacoteDoCliente, "saldos"> }) {
  return (
    <ul className="space-y-2">
      {pacote.saldos.map((s) => {
        const pct = s.quantidade_contratada > 0 ? Math.min(100, Math.round((s.saldo / s.quantidade_contratada) * 100)) : 0;
        return (
          <li key={s.saldo_id} className="space-y-1">
            <div className="flex justify-between gap-2 text-sm">
              <span>{s.servico_nome}</span>
              <span className="tabular-nums text-muted-foreground">
                <strong className="text-foreground">{s.saldo}</strong> de {s.quantidade_contratada} sessões
              </span>
            </div>
            <div
              className="h-1.5 w-full overflow-hidden rounded-full bg-muted"
              role="progressbar"
              aria-label={`Saldo de ${s.servico_nome}`}
              aria-valuemin={0}
              aria-valuemax={s.quantidade_contratada}
              aria-valuenow={s.saldo}
            >
              <div className="h-full bg-foreground/70" style={{ width: `${pct}%` }} />
            </div>
          </li>
        );
      })}
    </ul>
  );
}

export function CartaoPacote({ pacote, mostrarCliente = false }: { pacote: PacoteDoCliente; mostrarCliente?: boolean }) {
  return (
    <Link
      href={`/app/clinica/pacotes/${pacote.id}`}
      className="block space-y-3 rounded-md border p-4 hover:bg-muted/40 focus-visible:bg-muted/40 focus-visible:outline-none"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="truncate font-medium">{pacote.nome}</p>
          {mostrarCliente && <p className="truncate text-sm text-muted-foreground">{pacote.contato_nome}</p>}
          <p className="text-xs text-muted-foreground">{textoValidade(pacote)}</p>
        </div>
        <BadgeSituacaoPacote situacao={pacote.situacao} />
      </div>
      <SaldosDoPacote pacote={pacote} />
    </Link>
  );
}
