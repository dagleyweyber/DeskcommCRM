"use client";
import { format } from "date-fns";
import { ptBR } from "date-fns/locale";
import { Plus } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { useModelosContrato, useSalvarRascunhoContrato } from "@/hooks/clinica/useContratos";
import { CLAUSULA_ACEITE_EXEMPLO, CORPO_EXEMPLO, versoesDoModelo } from "@/lib/clinica/contratos";

export function ModelosContratoClient({ podeEditar }: { podeEditar: boolean }) {
  const router = useRouter();
  const [verArquivados, setVerArquivados] = useState(false);
  const { data: modelos, isLoading, isError } = useModelosContrato({ incluirArquivados: verArquivados });
  const criar = useSalvarRascunhoContrato();
  const [erro, setErro] = useState<string | null>(null);

  function novoModelo() {
    setErro(null);
    const existentes = new Set((modelos ?? []).map((m) => m.nome.toLowerCase()));
    let nome = "Contrato de pacote de sessões";
    for (let n = 2; existentes.has(nome.toLowerCase()); n++) nome = `Contrato de pacote de sessões ${n}`;
    criar.mutate(
      { id: null, nome, corpo: CORPO_EXEMPLO, clausula_aceite: CLAUSULA_ACEITE_EXEMPLO },
      {
        onSuccess: (r) => router.push(`/app/clinica/contratos/${r.modelo_id}`),
        onError: (e) => setErro(e instanceof Error ? e.message : "Não foi possível criar o modelo."),
      },
    );
  }

  return (
    <div className="flex max-w-4xl flex-col gap-4">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <h1 className="text-2xl font-semibold tracking-tight">Modelos de contrato</h1>
          <p className="text-sm text-muted-foreground">
            O texto que vira o contrato da venda. Versão publicada não muda: corrigir gera uma nova versão.
          </p>
        </div>
        {podeEditar && (
          <Button onClick={novoModelo} disabled={criar.isPending}>
            <Plus className="size-4" aria-hidden />
            {criar.isPending ? "Criando…" : "Novo modelo"}
          </Button>
        )}
      </header>

      {erro && (
        <p role="alert" className="rounded-md bg-error-bg p-2 text-sm text-error-fg">
          {erro}
        </p>
      )}

      <label className="flex w-fit items-center gap-2 text-sm text-muted-foreground">
        <Switch checked={verArquivados} onCheckedChange={setVerArquivados} />
        Mostrar arquivados
      </label>

      {isLoading ? (
        <Skeleton className="h-24 w-full" />
      ) : isError ? (
        <Card className="p-6 text-center text-sm text-error-fg">Erro ao carregar os modelos.</Card>
      ) : !modelos || modelos.length === 0 ? (
        <Card className="p-8 text-center text-sm text-muted-foreground">
          Nenhum modelo ainda.{" "}
          {podeEditar
            ? "Clique em Novo modelo: ele já vem com um texto de exemplo para você adaptar (revise com o advogado)."
            : "Peça a um gerente para criar o primeiro."}
        </Card>
      ) : (
        <ul className="divide-y rounded-md border">
          {modelos.map((m) => {
            const { publicada, rascunho } = versoesDoModelo(m);
            return (
              <li key={m.id}>
                <Link
                  href={`/app/clinica/contratos/${m.id}`}
                  className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-3 hover:bg-muted/50 focus-visible:bg-muted/50 focus-visible:outline-none"
                >
                  <span className="min-w-0 flex-1 truncate font-medium">{m.nome}</span>
                  {publicada ? (
                    <span className="text-sm text-muted-foreground">
                      versão {publicada.versao} publicada em{" "}
                      {format(new Date(publicada.publicada_em ?? publicada.updated_at), "dd/MM/yyyy", { locale: ptBR })}
                    </span>
                  ) : (
                    <Badge variant="warning" className="shrink-0 whitespace-nowrap">
                      Nunca publicado
                    </Badge>
                  )}
                  {rascunho && publicada && (
                    <Badge variant="info" className="shrink-0 whitespace-nowrap">
                      Rascunho da versão {rascunho.versao}
                    </Badge>
                  )}
                  {m.arquivado_em && (
                    <Badge variant="neutral" className="shrink-0 whitespace-nowrap">
                      Arquivado
                    </Badge>
                  )}
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
