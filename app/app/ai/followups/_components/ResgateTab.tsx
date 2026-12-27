"use client";
import { useState } from "react";
import Link from "next/link";
import { format } from "date-fns";
import { ptBR } from "date-fns/locale";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { usePessoasDoResgate, useResumoDoResgate } from "@/hooks/followup/useResgate";
import { FORA_DO_RESGATE, GRUPOS_LISTADOS, TEXTO_DO_GRUPO, type GrupoListado } from "@/lib/resgate/grupos";

const numero = (n: number) => n.toLocaleString("pt-BR");
const data = (iso: string | null) => (iso ? format(new Date(iso), "dd/MM/yyyy HH:mm", { locale: ptBR }) : "—");

function Tentar({ texto, onClick }: { texto: string; onClick: () => void }) {
  return (
    <div role="alert" className="flex flex-wrap items-center gap-3 rounded-md border border-border p-4 text-sm">
      <span>{texto}</span>
      <Button variant="outline" size="sm" onClick={onClick}>
        Tentar de novo
      </Button>
    </div>
  );
}

function ListaDePessoas({ grupo }: { grupo: GrupoListado }) {
  const { data: paginas, isLoading, isError, refetch, hasNextPage, isFetchingNextPage, fetchNextPage } =
    usePessoasDoResgate(grupo);
  const pessoas = paginas?.pages.flatMap((p) => p.pessoas) ?? [];
  const texto = TEXTO_DO_GRUPO[grupo];

  if (isError && pessoas.length === 0) {
    return <Tentar texto="Não foi possível carregar a lista." onClick={() => void refetch()} />;
  }
  if (isLoading) return <p className="p-4 text-sm text-text-muted">Carregando pessoas…</p>;
  if (pessoas.length === 0) return <p className="p-4 text-sm text-text-muted">Ninguém neste grupo agora.</p>;

  return (
    <div className="flex flex-col gap-3">
      <div className="overflow-x-auto rounded-md border border-border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Pessoa</TableHead>
              <TableHead>{texto.colunaData}</TableHead>
              <TableHead>Última mensagem da clínica</TableHead>
              <TableHead>Negócio</TableHead>
              <TableHead />
            </TableRow>
          </TableHeader>
          <TableBody>
            {pessoas.map((p) => (
              <TableRow key={p.id} data-testid="resgate-pessoa">
                <TableCell>
                  <div className="flex flex-col">
                    <span className="font-medium">{p.nome}</span>
                    {p.telefone && p.telefone !== p.nome && (
                      <span className="text-xs text-text-muted">{p.telefone}</span>
                    )}
                  </div>
                </TableCell>
                <TableCell>{data(p.referencia)}</TableCell>
                <TableCell>{data(p.ultimaDaClinica)}</TableCell>
                <TableCell>
                  {p.negocio === "aberto" ? (
                    "Aberto"
                  ) : (
                    <Badge variant="outline">{p.negocio === "fechado" ? "Perdido" : "Fora do funil"}</Badge>
                  )}
                </TableCell>
                <TableCell>
                  {p.conversaId && (
                    <Link href={`/app/inbox?id=${p.conversaId}`} className="text-sm underline underline-offset-2">
                      Abrir conversa
                    </Link>
                  )}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      {hasNextPage && (
        <div className="flex justify-center">
          <Button variant="outline" size="sm" onClick={() => void fetchNextPage()} disabled={isFetchingNextPage}>
            {isFetchingNextPage ? "Carregando…" : "Carregar mais"}
          </Button>
        </div>
      )}
    </div>
  );
}

/** Aba Resgate. Só visualização: não existe aqui nenhum botão que envie ou ative algo. */
export function ResgateTab() {
  const [grupo, setGrupo] = useState<GrupoListado>("avaliacao");
  const { data: resumo, isLoading, isError, refetch } = useResumoDoResgate();

  if (isError) return <Tentar texto="Não foi possível carregar o Resgate." onClick={() => void refetch()} />;
  if (isLoading || !resumo) return <p className="text-sm text-text-muted">Carregando…</p>;

  const texto = TEXTO_DO_GRUPO[grupo];
  const semNegocio = resumo.grupos[grupo]?.semNegocio ?? 0;

  return (
    <div className="flex flex-col gap-5">
      <p className="rounded-md border border-border bg-surface-elevated p-3 text-sm">
        <strong>Só visualização.</strong> Nenhuma mensagem é enviada por esta tela. Confira se as pessoas estão no
        grupo certo.
      </p>
      {!resumo.agendaIntegrada && (
        <p role="note" className="rounded-md border border-border p-3 text-sm">
          Esta clínica não tem agenda integrada. Clientes antigos podem aparecer nas listas: confira antes de usar.
        </p>
      )}

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
        {GRUPOS_LISTADOS.map((g) => (
          <button
            key={g}
            type="button"
            aria-pressed={g === grupo}
            onClick={() => setGrupo(g)}
            className={`flex flex-col gap-1 rounded-md border p-3 text-left ${
              g === grupo ? "border-primary" : "border-border"
            }`}
          >
            <span className="text-sm">{TEXTO_DO_GRUPO[g].titulo}</span>
            <span className="text-2xl font-semibold">{numero(resumo.grupos[g]?.pessoas ?? 0)}</span>
            <span className="text-xs text-text-muted">
              {numero(resumo.grupos[g]?.ultimos30Dias ?? 0)} nos últimos 30 dias
            </span>
          </button>
        ))}
      </div>

      <section aria-label={texto.titulo} className="flex flex-col gap-3">
        <div>
          <h2 className="font-medium">{texto.titulo}</h2>
          <p className="text-sm text-text-muted">
            {texto.explicacao}
            {semNegocio > 0 &&
              ` ${numero(semNegocio)} ${semNegocio === 1 ? "pessoa está" : "pessoas estão"} fora do funil: pode não ser lead.`}
          </p>
        </div>
        <ListaDePessoas key={grupo} grupo={grupo} />
      </section>

      <section aria-label="Quem ficou de fora" className="flex flex-col gap-2">
        <h2 className="font-medium">Quem ficou de fora</h2>
        <ul className="grid gap-x-6 gap-y-1 text-sm sm:grid-cols-2 lg:grid-cols-4">
          {FORA_DO_RESGATE.map((f) => (
            <li key={f.grupo} className="flex justify-between gap-3">
              <span className="text-text-muted">{f.rotulo}</span>
              <span>{numero(resumo.grupos[f.grupo]?.pessoas ?? 0)}</span>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
