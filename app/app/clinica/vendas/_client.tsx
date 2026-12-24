"use client";
import { format } from "date-fns";
import { ptBR } from "date-fns/locale";
import { Plus } from "lucide-react";
import Link from "next/link";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { useVendas } from "@/hooks/clinica/useVendas";
import { ROTULO_STATUS_VENDA, STATUS_VENDA, type StatusVenda } from "@/lib/clinica/vendas";
import { formatCentsBRL } from "@/lib/money";

import { PainelVendasMes } from "./_painel";
import { BadgeStatusVenda } from "./_status";

export function VendasClient({ podeVender, podeDefinirMeta }: { podeVender: boolean; podeDefinirMeta: boolean }) {
  const [status, setStatus] = useState<StatusVenda | undefined>(undefined);
  const { data: vendas, isLoading, isError } = useVendas({ status });

  return (
    <div className="flex max-w-5xl flex-col gap-4">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <h1 className="text-2xl font-semibold tracking-tight">Vendas da clínica</h1>
          <p className="text-sm text-muted-foreground">
            Pacotes e produtos vendidos. Pacote só vale depois do contrato assinado.
          </p>
        </div>
        {podeVender && (
          <Button asChild>
            <Link href="/app/clinica/vendas/nova">
              <Plus className="size-4" aria-hidden />
              Nova venda
            </Link>
          </Button>
        )}
      </header>

      <PainelVendasMes podeDefinirMeta={podeDefinirMeta} onFiltrar={setStatus} />

      <div className="flex flex-wrap gap-2" role="group" aria-label="Filtrar por situação">
        <FiltroBotao ativo={status === undefined} onClick={() => setStatus(undefined)}>
          Todas
        </FiltroBotao>
        {STATUS_VENDA.map((s) => (
          <FiltroBotao key={s} ativo={status === s} onClick={() => setStatus(s)}>
            {ROTULO_STATUS_VENDA[s]}
          </FiltroBotao>
        ))}
      </div>

      {isLoading ? (
        <div className="space-y-2">
          <Skeleton className="h-14 w-full" />
          <Skeleton className="h-14 w-full" />
        </div>
      ) : isError ? (
        <Card className="p-6 text-center text-sm text-error-fg">Erro ao carregar as vendas.</Card>
      ) : !vendas || vendas.length === 0 ? (
        <Card className="p-8 text-center text-sm text-muted-foreground">
          {status ? "Nenhuma venda nesta situação." : "Nenhuma venda ainda. Para vender, abra a ficha do contato ou use Nova venda."}
        </Card>
      ) : (
        <ul className="divide-y rounded-md border">
          {vendas.map((v) => (
            <li key={v.id}>
              <Link
                href={`/app/clinica/vendas/${v.id}`}
                className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-3 hover:bg-muted focus-visible:bg-muted focus-visible:outline-none"
              >
                <span className="min-w-0 flex-1 truncate font-medium">{v.contato_nome}</span>
                <span className="text-sm text-muted-foreground">
                  {format(new Date(v.created_at), "dd/MM/yyyy HH:mm", { locale: ptBR })}
                </span>
                <span className="w-28 text-right font-medium tabular-nums">{formatCentsBRL(v.total_cents)}</span>
                <BadgeStatusVenda status={v.status} />
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function FiltroBotao({ ativo, onClick, children }: { ativo: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <Button size="sm" variant={ativo ? "default" : "outline"} aria-pressed={ativo} onClick={onClick}>
      {children}
    </Button>
  );
}
