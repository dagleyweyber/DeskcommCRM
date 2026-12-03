"use client";
import { Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { usePacotes } from "@/hooks/clinica/usePacotes";

import { CartaoPacote } from "./Pacote";

/** Aba "Pacotes" da ficha do contato (Módulos Clínica). */
export function PacotesDoContato({ contactId }: { contactId: string }) {
  const { data, isLoading, isError } = usePacotes({ contactId });
  if (isLoading) return <Skeleton className="h-36 w-full" />;
  if (isError) return <Card className="p-6 text-center text-sm text-error-fg">Erro ao carregar os pacotes.</Card>;
  if (!data || data.length === 0) {
    return (
      <Card className="p-6 text-center text-sm text-muted-foreground">
        Nenhum pacote. Ele aparece aqui quando o cliente assina o contrato de uma venda.
      </Card>
    );
  }
  return (
    <div className="grid gap-3 md:grid-cols-2">
      {data.map((p) => (
        <CartaoPacote key={p.id} pacote={p} />
      ))}
    </div>
  );
}
