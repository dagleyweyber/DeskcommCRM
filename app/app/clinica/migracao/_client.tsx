"use client";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { apiClient } from "@/lib/api/client";
import {
  ROTULO_SISTEMA,
  ROTULO_STATUS_LOTE,
  arquivoMigracaoSchema,
  type LoteMigracao,
} from "@/lib/clinica/migracao";

export const CHAVE_MIGRACAO = ["clinica", "migracao"] as const;

function dataHora(iso: string | null): string {
  if (!iso) return "—";
  return new Date(iso).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" });
}

export function MigracaoClient() {
  const router = useRouter();
  const qc = useQueryClient();
  const entrada = useRef<HTMLInputElement>(null);
  const [erro, setErro] = useState<string | null>(null);

  const { data, isLoading, isError } = useQuery({
    queryKey: [...CHAVE_MIGRACAO, "lotes"],
    queryFn: () => apiClient.get<{ data: LoteMigracao[] }>("/api/v1/clinica/migracao/lotes").then((r) => r.data),
  });

  const subir = useMutation({
    mutationFn: (corpo: unknown) => apiClient.post<{ data: { id: string } }>("/api/v1/clinica/migracao/lotes", corpo),
    onSuccess: (r) => {
      void qc.invalidateQueries({ queryKey: CHAVE_MIGRACAO });
      router.push(`/app/clinica/migracao/${r.data.id}`);
    },
    onError: (e) => setErro(e instanceof Error ? e.message : "Não foi possível ler o arquivo."),
  });

  async function escolher(arquivo: File | undefined) {
    setErro(null);
    if (!arquivo) return;
    if (arquivo.size > 20 * 1024 * 1024) {
      setErro("Arquivo grande demais (máximo 20 MB).");
      return;
    }
    let json: unknown;
    try {
      json = JSON.parse(await arquivo.text());
    } catch {
      setErro("O arquivo não é um JSON válido.");
      return;
    }
    const conferido = arquivoMigracaoSchema.safeParse(json);
    if (!conferido.success) {
      const p = conferido.error.issues[0];
      setErro(`Arquivo fora do formato esperado${p ? ` (${p.path.join(".")}: ${p.message})` : ""}.`);
      return;
    }
    subir.mutate({ ...conferido.data, arquivo_nome: conferido.data.arquivo_nome ?? arquivo.name });
    if (entrada.current) entrada.current.value = "";
  }

  return (
    <div className="flex max-w-5xl flex-col gap-4">
      <header className="space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight">Migração de pacotes</h1>
        <p className="text-sm text-muted-foreground">
          Traga os contratos ativos e o saldo de sessões de outro sistema (Zandu, Uno). O arquivo entra primeiro em
          conferência: nada vira pacote até você gravar, e uma migração gravada pode ser desfeita enquanto ninguém usar
          os pacotes.
        </p>
      </header>

      <Card className="flex flex-wrap items-center justify-between gap-3 p-4">
        <div className="text-sm">
          <div className="font-medium">Subir arquivo de migração</div>
          <div className="text-muted-foreground">Arquivo .json gerado pelo extrator (formato deskcomm.migracao.v1).</div>
        </div>
        <input
          ref={entrada}
          type="file"
          accept="application/json,.json"
          className="hidden"
          onChange={(e) => void escolher(e.target.files?.[0])}
        />
        <Button onClick={() => entrada.current?.click()} disabled={subir.isPending}>
          {subir.isPending ? "Conferindo…" : "Escolher arquivo"}
        </Button>
        {erro && <p className="w-full text-sm text-error-fg">{erro}</p>}
      </Card>

      {isLoading ? (
        <Skeleton className="h-32" />
      ) : isError ? (
        <Card className="p-6 text-center text-sm text-error-fg">Erro ao carregar as migrações.</Card>
      ) : !data || data.length === 0 ? (
        <Card className="p-8 text-center text-sm text-muted-foreground">Nenhuma migração ainda.</Card>
      ) : (
        <Card className="divide-y">
          {data.map((l) => (
            <Link
              key={l.id}
              href={`/app/clinica/migracao/${l.id}`}
              className="flex flex-wrap items-center justify-between gap-2 p-4 text-sm hover:bg-muted"
            >
              <div>
                <div className="font-medium">
                  {ROTULO_SISTEMA[l.sistema]} · {l.arquivo_nome}
                </div>
                <div className="text-muted-foreground">
                  Capturado em {dataHora(l.capturado_em)} · subido em {dataHora(l.created_at)}
                </div>
              </div>
              <div className="text-right">
                <div className="font-medium">{ROTULO_STATUS_LOTE[l.status]}</div>
                <div className="text-muted-foreground">
                  {l.itens_total} pacotes · {l.itens_gravados} gravados · {l.itens_bloqueados} com pendência
                </div>
              </div>
            </Link>
          ))}
        </Card>
      )}
    </div>
  );
}
