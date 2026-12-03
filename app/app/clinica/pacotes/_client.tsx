"use client";
import { useState } from "react";

import { CartaoPacote } from "@/components/clinica/Pacote";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { usePacotes } from "@/hooks/clinica/usePacotes";
import { ROTULO_SITUACAO, type SituacaoPacote } from "@/lib/clinica/pacotes";

const FILTROS: SituacaoPacote[] = ["ativo", "vencendo", "vencido", "congelado", "concluido"];

export function PacotesClient() {
  const [situacao, setSituacao] = useState<SituacaoPacote | undefined>(undefined);
  const { data, isLoading, isError } = usePacotes({ situacao });

  return (
    <div className="flex max-w-5xl flex-col gap-4">
      <header className="space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight">Pacotes dos clientes</h1>
        <p className="text-sm text-muted-foreground">
          Pacotes ativados pela assinatura do contrato. O saldo é a soma das sessões compradas, usadas e ajustadas.
        </p>
      </header>

      <div className="flex flex-wrap gap-2" role="group" aria-label="Filtrar por situação">
        <Button size="sm" variant={situacao === undefined ? "default" : "outline"} aria-pressed={situacao === undefined} onClick={() => setSituacao(undefined)}>
          Todos
        </Button>
        {FILTROS.map((s) => (
          <Button key={s} size="sm" variant={situacao === s ? "default" : "outline"} aria-pressed={situacao === s} onClick={() => setSituacao(s)}>
            {ROTULO_SITUACAO[s]}
          </Button>
        ))}
      </div>

      {isLoading ? (
        <div className="grid gap-3 md:grid-cols-2">
          <Skeleton className="h-36" />
          <Skeleton className="h-36" />
        </div>
      ) : isError ? (
        <Card className="p-6 text-center text-sm text-error-fg">Erro ao carregar os pacotes.</Card>
      ) : !data || data.length === 0 ? (
        <Card className="p-8 text-center text-sm text-muted-foreground">
          {situacao ? "Nenhum pacote nesta situação." : "Nenhum pacote ainda. Eles aparecem aqui quando o cliente assina o contrato da venda."}
        </Card>
      ) : (
        <div className="grid gap-3 md:grid-cols-2">
          {data.map((p) => (
            <CartaoPacote key={p.id} pacote={p} mostrarCliente />
          ))}
        </div>
      )}
    </div>
  );
}
