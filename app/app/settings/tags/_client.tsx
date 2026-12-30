"use client";
/**
 * Tela de Tags: lista, busca, renomear/juntar e apagar. A troca roda em lotes no
 * servidor; se uma chamada não termina (tag em muitos milhares de registros), a
 * tela chama de novo até acabar e mostra o andamento.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useMemo, useState } from "react";
import { toast } from "sonner";

import { showApiError } from "@/components/feedback/ApiErrorToast";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { apiClient } from "@/lib/api/client";
import { MagnifyingGlass, PencilSimple, Plus, Trash, Warning } from "@/lib/ui/icons";
import {
  chaveDeSemelhanca,
  LIMITE_DA_SUGESTAO,
  validarDestino,
  validarNovaTag,
  type LinhaDeTag,
  type TotaisDaTroca,
  type UsoEmConfiguracao,
} from "@/lib/tags/gestao";

const ROTA = "/api/v1/tags";
const CHAVE = ["tags"] as const;

const TIPO_DO_USO: Record<UsoEmConfiguracao["tipo"], string> = {
  automacao: "Automação",
  follow_up: "Follow-up",
  campanha: "Campanha",
  brevo: "Brevo",
};

const numero = (n: number) => n.toLocaleString("pt-BR");

function resumo(t: TotaisDaTroca): string {
  const partes = [
    t.contatos && `${numero(t.contatos)} contato${t.contatos === 1 ? "" : "s"}`,
    t.negocios && `${numero(t.negocios)} negócio${t.negocios === 1 ? "" : "s"}`,
    t.conversas && `${numero(t.conversas)} conversa${t.conversas === 1 ? "" : "s"}`,
  ].filter(Boolean);
  return partes.length ? partes.join(", ") : "nenhum registro";
}

interface RespostaDaTroca {
  totais: TotaisDaTroca;
  terminou: boolean;
  para: string | null;
  juntar: boolean;
}

/** Chama a troca até terminar, somando o andamento. */
function useTrocar(aoAndar: (t: TotaisDaTroca) => void) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ de, para }: { de: string; para: string | null }) => {
      let soma: TotaisDaTroca = { contatos: 0, negocios: 0, conversas: 0 };
      for (let i = 0; i < 40; i++) {
        const r = (await apiClient.post<{ data: RespostaDaTroca }>(`${ROTA}/substituir`, { de, para })).data;
        soma = {
          contatos: soma.contatos + r.totais.contatos,
          negocios: soma.negocios + r.totais.negocios,
          conversas: soma.conversas + r.totais.conversas,
        };
        aoAndar(soma);
        if (r.terminou) return { ...r, totais: soma };
      }
      throw new Error("A troca ainda não terminou. Clique de novo para continuar de onde parou.");
    },
    onSettled: () => qc.invalidateQueries({ queryKey: CHAVE }),
    onError: showApiError,
  });
}

function AvisoDeUsos({ usos }: { usos: UsoEmConfiguracao[] }) {
  if (!usos.length) return null;
  return (
    <div className="rounded-md border border-amber-300/60 bg-amber-50 p-3 text-sm dark:border-amber-500/30 dark:bg-amber-950/20">
      <p className="flex items-center gap-1.5 font-medium">
        <Warning size={14} aria-hidden /> Esta tag aparece em configurações
      </p>
      <p className="mt-1 text-muted-foreground">
        Elas procuram a tag pelo nome e não mudam sozinhas. Depois de mudar aqui, ajuste cada uma:
      </p>
      <ul className="mt-1.5 space-y-0.5">
        {usos.map((u) => (
          <li key={`${u.tipo}-${u.id}`}>
            {TIPO_DO_USO[u.tipo]}:{" "}
            <Link href={u.href} className="underline underline-offset-2">
              {u.nome}
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}

function Renomear({
  linha,
  sugestao,
  existentes,
  onFechar,
}: {
  linha: LinhaDeTag;
  sugestao: string;
  existentes: ReadonlySet<string>;
  onFechar: () => void;
}) {
  const [texto, setTexto] = useState(sugestao);
  const [andamento, setAndamento] = useState<TotaisDaTroca | null>(null);
  const trocar = useTrocar(setAndamento);
  const destino = validarDestino(linha.tag, texto, existentes);
  const mostrarErro = texto.trim().length > 0 && !destino.ok;

  return (
    <Dialog open onOpenChange={(aberto) => !aberto && !trocar.isPending && onFechar()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Renomear &ldquo;{linha.tag}&rdquo;</DialogTitle>
          <DialogDescription>Muda em {resumo(linha)}. Não dispara automação nem follow-up.</DialogDescription>
        </DialogHeader>
        <form
          id="renomear-tag"
          className="space-y-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (!destino.ok) return;
            trocar.mutate(
              { de: linha.tag, para: destino.nome },
              {
                onSuccess: (r) => {
                  toast.success(
                    r.juntar
                      ? `Juntada com "${r.para}" em ${resumo(r.totais)}.`
                      : `Renomeada para "${r.para}" em ${resumo(r.totais)}.`,
                  );
                  onFechar();
                },
              },
            );
          }}
        >
          <Label htmlFor="nome-novo">Novo nome</Label>
          <Input
            id="nome-novo"
            list="tags-existentes"
            autoFocus
            value={texto}
            disabled={trocar.isPending}
            onChange={(e) => setTexto(e.target.value)}
          />
          <datalist id="tags-existentes">
            {[...existentes]
              .filter((t) => t !== linha.tag)
              .map((t) => (
                <option key={t} value={t} />
              ))}
          </datalist>
          {mostrarErro && !destino.ok && <p className="text-sm text-destructive">{destino.erro}</p>}
          {destino.ok && destino.juntar && (
            <p className="text-sm text-muted-foreground">
              &ldquo;{destino.nome}&rdquo; já existe: as duas viram <strong>uma tag só</strong>. Quem tinha as duas fica com uma.
            </p>
          )}
        </form>
        <AvisoDeUsos usos={linha.usos} />
        {trocar.isPending && andamento && <p className="text-sm text-muted-foreground">Mudando… {resumo(andamento)} até agora.</p>}
        <DialogFooter>
          <Button variant="ghost" disabled={trocar.isPending} onClick={onFechar}>
            Cancelar
          </Button>
          <Button type="submit" form="renomear-tag" disabled={!destino.ok || trocar.isPending}>
            {trocar.isPending ? "Mudando…" : destino.ok && destino.juntar ? "Juntar" : "Renomear"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function Apagar({ linha, onFechar }: { linha: LinhaDeTag; onFechar: () => void }) {
  const [andamento, setAndamento] = useState<TotaisDaTroca | null>(null);
  const trocar = useTrocar(setAndamento);
  return (
    <AlertDialog open onOpenChange={(aberto) => !aberto && !trocar.isPending && onFechar()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Apagar a tag &ldquo;{linha.tag}&rdquo;?</AlertDialogTitle>
          <AlertDialogDescription>
            Ela sai de {resumo(linha)}
            {linha.sugerida ? " e deixa de ser sugerida no atendimento" : ""}. Os contatos e negócios continuam; só a tag some. Não
            dá para desfazer.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AvisoDeUsos usos={linha.usos} />
        {trocar.isPending && andamento && <p className="text-sm text-muted-foreground">Apagando… {resumo(andamento)} até agora.</p>}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={trocar.isPending}>Cancelar</AlertDialogCancel>
          <AlertDialogAction
            disabled={trocar.isPending}
            onClick={(e) => {
              e.preventDefault();
              trocar.mutate(
                { de: linha.tag, para: null },
                {
                  onSuccess: (r) => {
                    toast.success(`Tag apagada de ${resumo(r.totais)}.`);
                    onFechar();
                  },
                },
              );
            }}
          >
            {trocar.isPending ? "Apagando…" : "Apagar"}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

function CriarTag({ sugeridas, onFechar }: { sugeridas: ReadonlySet<string>; onFechar: () => void }) {
  const qc = useQueryClient();
  const [texto, setTexto] = useState("");
  const nova = validarNovaTag(texto, sugeridas);
  const mostrarErro = texto.trim().length > 0 && !nova.ok;
  const criar = useMutation({
    mutationFn: async (nome: string) => (await apiClient.post<{ data: { nome: string } }>(ROTA, { nome })).data,
    onSuccess: (r) => {
      toast.success(`Tag "${r.nome}" criada. Ela já aparece como sugestão no atendimento.`);
      void qc.invalidateQueries({ queryKey: CHAVE });
      void qc.invalidateQueries({ queryKey: ["conversation-tag-vocabulary"] });
      onFechar();
    },
    onError: showApiError,
  });

  return (
    <Dialog open onOpenChange={(aberto) => !aberto && !criar.isPending && onFechar()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Nova tag</DialogTitle>
          <DialogDescription>
            A tag fica pronta para o time usar: aparece como sugestão de um clique nas tags do atendimento (Inbox), e todos usam a
            mesma grafia. Ela passa a contar aqui quando for colocada num contato, negócio ou conversa.
          </DialogDescription>
        </DialogHeader>
        <form
          id="criar-tag"
          className="space-y-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (nova.ok) criar.mutate(nova.nome);
          }}
        >
          <Label htmlFor="nome-da-tag">Nome</Label>
          <Input
            id="nome-da-tag"
            autoFocus
            placeholder="ex.: cliente vip"
            maxLength={LIMITE_DA_SUGESTAO + 10}
            value={texto}
            disabled={criar.isPending}
            onChange={(e) => setTexto(e.target.value)}
          />
          {mostrarErro && !nova.ok && <p className="text-sm text-destructive">{nova.erro}</p>}
          {nova.ok && nova.nome !== texto.trim() && (
            <p className="text-sm text-muted-foreground">Será salva como &ldquo;{nova.nome}&rdquo; (o atendimento grava tags em minúsculas).</p>
          )}
        </form>
        <DialogFooter>
          <Button variant="ghost" disabled={criar.isPending} onClick={onFechar}>
            Cancelar
          </Button>
          <Button type="submit" form="criar-tag" disabled={!nova.ok || criar.isPending}>
            {criar.isPending ? "Criando…" : "Criar tag"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function Contagens({ l }: { l: LinhaDeTag }) {
  return (
    <>
      <TableCell className="text-right tabular-nums">{l.contatos ? numero(l.contatos) : "—"}</TableCell>
      <TableCell className="text-right tabular-nums">{l.negocios ? numero(l.negocios) : "—"}</TableCell>
      <TableCell className="text-right tabular-nums">{l.conversas ? numero(l.conversas) : "—"}</TableCell>
    </>
  );
}

function Cabecalho({ comAcoes }: { comAcoes: boolean }) {
  return (
    <TableHeader>
      <TableRow>
        <TableHead>Tag</TableHead>
        <TableHead className="w-24 text-right">Contatos</TableHead>
        <TableHead className="w-24 text-right">Negócios</TableHead>
        <TableHead className="w-24 text-right">Conversas</TableHead>
        {comAcoes && <TableHead className="w-52 text-right">Ações</TableHead>}
      </TableRow>
    </TableHeader>
  );
}

type Acao =
  | { tipo: "criar" }
  | { tipo: "renomear"; linha: LinhaDeTag; sugestao: string }
  | { tipo: "apagar"; linha: LinhaDeTag };

export function TagsClient({ inicial, podeMudar }: { inicial: LinhaDeTag[] | null; podeMudar: boolean }) {
  const { data, isError } = useQuery({
    queryKey: CHAVE,
    queryFn: async () => (await apiClient.get<{ data: { tags: LinhaDeTag[] } }>(ROTA)).data.tags,
    initialData: inicial ?? undefined,
  });
  const [busca, setBusca] = useState("");
  const [acao, setAcao] = useState<Acao | null>(null);

  const linhas = useMemo(() => data ?? [], [data]);
  const existentes = useMemo(() => new Set(linhas.map((l) => l.tag)), [linhas]);
  const sugeridas = useMemo(() => new Set(linhas.filter((l) => l.sugerida).map((l) => l.tag)), [linhas]);
  const filtro = chaveDeSemelhanca(busca);
  const visiveis = linhas.filter((l) => !filtro || chaveDeSemelhanca(l.tag).includes(filtro));
  const comuns = visiveis.filter((l) => !l.grupo);
  const automaticas = visiveis.filter((l) => l.grupo);
  const repetidas = linhas.filter((l) => !l.grupo && l.parecidas.length > 0).length;

  if (!data && isError) return <p className="text-sm text-destructive">Não foi possível carregar as tags. Recarregue a página.</p>;
  if (!data) return <p className="text-sm text-muted-foreground">Carregando…</p>;

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-3">
        <div className="relative w-full max-w-xs">
          <MagnifyingGlass size={14} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground" aria-hidden />
          <Input
            aria-label="Buscar tag"
            placeholder="Buscar tag"
            className="pl-8"
            value={busca}
            onChange={(e) => setBusca(e.target.value)}
          />
        </div>
        {repetidas > 0 && (
          <Badge variant="warning">
            {repetidas} tag{repetidas === 1 ? "" : "s"} parecida{repetidas === 1 ? "" : "s"} com outra — vale juntar
          </Badge>
        )}
        {!podeMudar && <p className="text-sm text-muted-foreground">Só o dono ou um admin cria, renomeia e apaga tags.</p>}
        {podeMudar && (
          <Button className="ml-auto" onClick={() => setAcao({ tipo: "criar" })}>
            <Plus size={14} aria-hidden /> Nova tag
          </Button>
        )}
      </div>

      <Card className="overflow-hidden p-0">
        <Table>
          <Cabecalho comAcoes={podeMudar} />
          <TableBody>
            {comuns.length === 0 && (
              <TableRow>
                <TableCell colSpan={podeMudar ? 5 : 4} className="py-8 text-center text-sm text-muted-foreground">
                  {busca
                    ? "Nenhuma tag com esse nome."
                    : podeMudar
                      ? "Nenhuma tag ainda. Clique em “Nova tag” para criar a primeira."
                      : "Nenhuma tag ainda."}
                </TableCell>
              </TableRow>
            )}
            {comuns.map((l) => (
              <TableRow key={l.tag}>
                <TableCell className="align-top">
                  <span className="font-medium">{l.tag}</span>
                  {l.sugerida && (
                    <Badge variant="info" className="ml-2" title="Aparece como sugestão de um clique nas tags do atendimento">
                      Sugerida no Inbox
                    </Badge>
                  )}
                  {l.parecidas.length > 0 && (
                    <p className="mt-0.5 text-xs text-amber-700 dark:text-amber-400">
                      Parecida com {l.parecidas.map((p) => `"${p}"`).join(", ")}
                    </p>
                  )}
                  {l.usos.length > 0 && (
                    <p className="mt-0.5 text-xs text-muted-foreground">
                      Usada em: {l.usos.map((u) => `${TIPO_DO_USO[u.tipo]} ${u.nome}`).join(" · ")}
                    </p>
                  )}
                </TableCell>
                <Contagens l={l} />
                {podeMudar && (
                  <TableCell className="text-right align-top">
                    <div className="flex flex-wrap justify-end gap-1">
                      {l.parecidas[0] && (
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => setAcao({ tipo: "renomear", linha: l, sugestao: l.parecidas[0]! })}
                        >
                          Juntar
                        </Button>
                      )}
                      <Button
                        size="sm"
                        variant="ghost"
                        aria-label={`Renomear ${l.tag}`}
                        onClick={() => setAcao({ tipo: "renomear", linha: l, sugestao: l.tag })}
                      >
                        <PencilSimple size={14} aria-hidden /> Renomear
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        className="text-destructive"
                        aria-label={`Apagar ${l.tag}`}
                        onClick={() => setAcao({ tipo: "apagar", linha: l })}
                      >
                        <Trash size={14} aria-hidden />
                      </Button>
                    </div>
                  </TableCell>
                )}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </Card>

      {automaticas.length > 0 && (
        <details className="rounded-md border">
          <summary className="cursor-pointer px-4 py-3 text-sm font-medium">
            Tags automáticas ({automaticas.length}) — origem, campanha, anúncio e temperatura
          </summary>
          <p className="px-4 pb-2 text-sm text-muted-foreground">
            O CRM coloca estas sozinho, a partir do anúncio que trouxe o lead. Não dá para mudar aqui: seriam recriadas no
            próximo lead e os relatórios de campanha deixariam de bater.
          </p>
          <Table>
            <Cabecalho comAcoes={false} />
            <TableBody>
              {automaticas.map((l) => (
                <TableRow key={l.tag}>
                  <TableCell>
                    <Badge variant="neutral" className="mr-2">
                      {l.grupo}
                    </Badge>
                    {l.tag.slice(l.tag.indexOf(":") + 1)}
                  </TableCell>
                  <Contagens l={l} />
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </details>
      )}

      {acao?.tipo === "criar" && <CriarTag sugeridas={sugeridas} onFechar={() => setAcao(null)} />}
      {acao?.tipo === "renomear" && (
        <Renomear linha={acao.linha} sugestao={acao.sugestao} existentes={existentes} onFechar={() => setAcao(null)} />
      )}
      {acao?.tipo === "apagar" && <Apagar linha={acao.linha} onFechar={() => setAcao(null)} />}
    </div>
  );
}
