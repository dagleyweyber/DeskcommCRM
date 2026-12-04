"use client";
import { ListaDeSessoes } from "@/components/clinica/ListaDeSessoes";
import { Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { useSessoes } from "@/hooks/clinica/usePacotes";
import { precisaDaGerencia } from "@/lib/clinica/pacotes";

/**
 * Fila da gerência: sessões contestadas pelo cliente e pendentes há mais de 24 h
 * (calculado — não há rotina que marque). As pendentes recentes aparecem abaixo,
 * só para acompanhar.
 */
export function FilaDeSessoesClient({ podeDecidir }: { podeDecidir: boolean }) {
  const { data, isLoading, isError } = useSessoes({ fila: true });
  const urgentes = (data ?? []).filter((s) => precisaDaGerencia(s));
  const recentes = (data ?? []).filter((s) => !precisaDaGerencia(s));

  return (
    <div className="flex max-w-4xl flex-col gap-4">
      <header className="space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight">Sessões a confirmar</h1>
        <p className="text-sm text-muted-foreground">
          Contestadas pelo cliente ou sem confirmação há mais de 24 h. O gerente confirma (com motivo) ou estorna a sessão para o saldo.
        </p>
      </header>
      {isLoading ? (
        <Skeleton className="h-32 w-full" />
      ) : isError ? (
        <Card className="p-6 text-center text-sm text-error-fg">Erro ao carregar as sessões.</Card>
      ) : (
        <>
          <section className="space-y-2">
            <h2 className="text-sm font-medium">Precisam da gerência ({urgentes.length})</h2>
            {urgentes.length === 0 ? (
              <Card className="p-6 text-center text-sm text-muted-foreground">Nada pendente. 🎉</Card>
            ) : (
              <ListaDeSessoes sessoes={urgentes} podeDecidir={podeDecidir} mostrarCliente />
            )}
          </section>
          {recentes.length > 0 && (
            <section className="space-y-2">
              <h2 className="text-sm font-medium text-muted-foreground">Aguardando o cliente responder ({recentes.length})</h2>
              <ListaDeSessoes sessoes={recentes} podeDecidir={podeDecidir} mostrarCliente />
            </section>
          )}
        </>
      )}
    </div>
  );
}
