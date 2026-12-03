"use client";
import { format } from "date-fns";
import { ptBR } from "date-fns/locale";
import { ArrowLeft } from "lucide-react";
import Link from "next/link";
import { useRef, useState } from "react";
import { toast } from "sonner";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import {
  abrirPreviaContrato,
  useArquivarModeloContrato,
  useModeloContrato,
  usePublicarModeloContrato,
  useSalvarRascunhoContrato,
} from "@/hooks/clinica/useContratos";
import {
  VARIAVEIS_CONTRATO,
  variaveisDesconhecidas,
  versoesDoModelo,
  type ModeloContrato,
  type VersaoContrato,
} from "@/lib/clinica/contratos";

interface Props {
  id: string;
  podeEditar: boolean;
  podePublicar: boolean;
}

const dataHora = (iso: string) => format(new Date(iso), "dd/MM/yyyy 'às' HH:mm", { locale: ptBR });

export function EditorModeloClient({ id, podeEditar, podePublicar }: Props) {
  const { data: modelo, isLoading, isError } = useModeloContrato(id);

  if (isLoading) return <Skeleton className="h-96 w-full max-w-5xl" />;
  if (isError || !modelo) {
    return <Card className="max-w-4xl p-6 text-center text-sm text-error-fg">Modelo não encontrado.</Card>;
  }
  const { rascunho, publicada } = versoesDoModelo(modelo);
  // `key`: quando o servidor devolve outra versão (salvou/publicou), o formulário recomeça dela.
  return (
    <Formulario
      key={`${rascunho?.id ?? "-"}:${rascunho?.updated_at ?? ""}:${publicada?.id ?? "-"}`}
      modelo={modelo}
      podeEditar={podeEditar && !modelo.arquivado_em}
      podePublicar={podePublicar && !modelo.arquivado_em}
      podeArquivar={podeEditar}
    />
  );
}

function Formulario({
  modelo,
  podeEditar,
  podePublicar,
  podeArquivar,
}: {
  modelo: ModeloContrato;
  podeEditar: boolean;
  podePublicar: boolean;
  podeArquivar: boolean;
}) {
  const { rascunho, publicada } = versoesDoModelo(modelo);
  const base = rascunho ?? publicada;
  const [nome, setNome] = useState(modelo.nome);
  const [corpo, setCorpo] = useState(base?.corpo ?? "");
  const [clausula, setClausula] = useState(base?.clausula_aceite ?? "");
  const [erro, setErro] = useState<string | null>(null);
  const [confirmarPublicacao, setConfirmarPublicacao] = useState(false);
  const [verVersao, setVerVersao] = useState<VersaoContrato | null>(null);
  const [gerandoPrevia, setGerandoPrevia] = useState(false);
  const corpoRef = useRef<HTMLTextAreaElement>(null);

  const salvar = useSalvarRascunhoContrato();
  const publicar = usePublicarModeloContrato();
  const arquivar = useArquivarModeloContrato();

  const alterado = nome !== modelo.nome || corpo !== (base?.corpo ?? "") || clausula !== (base?.clausula_aceite ?? "");
  const desconhecidas = variaveisDesconhecidas(`${corpo}\n${clausula}`);
  const valido = nome.trim().length > 0 && corpo.trim().length > 0 && clausula.trim().length >= 10 && desconhecidas.length === 0;
  const proximaVersao = rascunho?.versao ?? (publicada ? publicada.versao + 1 : 1);
  const publicadas = modelo.versoes.filter((v) => v.status === "publicada");

  function inserirVariavel(chave: string) {
    const el = corpoRef.current;
    const marca = `{{${chave}}}`;
    if (!el) {
      setCorpo((c) => c + marca);
      return;
    }
    const ini = el.selectionStart;
    const fim = el.selectionEnd;
    const novo = corpo.slice(0, ini) + marca + corpo.slice(fim);
    setCorpo(novo);
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(ini + marca.length, ini + marca.length);
    });
  }

  function onSalvar() {
    setErro(null);
    salvar.mutate(
      { id: modelo.id, nome: nome.trim(), corpo, clausula_aceite: clausula.trim() },
      {
        onSuccess: (r) => toast.success(`Rascunho da versão ${r.versao} salvo`),
        onError: (e) => setErro(e instanceof Error ? e.message : "Não foi possível salvar."),
      },
    );
  }

  function onPublicar() {
    setErro(null);
    publicar.mutate(modelo.id, {
      onSuccess: (r) => {
        toast.success(`Versão ${r.versao} publicada`);
        setConfirmarPublicacao(false);
      },
      onError: (e) => {
        setConfirmarPublicacao(false);
        setErro(e instanceof Error ? e.message : "Não foi possível publicar.");
      },
    });
  }

  async function onPrevia() {
    setErro(null);
    setGerandoPrevia(true);
    try {
      await abrirPreviaContrato({ nome: nome.trim() || "Prévia", corpo, clausula_aceite: clausula.trim() });
    } catch (e) {
      setErro(e instanceof Error ? e.message : "Não foi possível gerar a prévia.");
    } finally {
      setGerandoPrevia(false);
    }
  }

  return (
    <div className="flex max-w-6xl flex-col gap-4">
      <Link
        href="/app/clinica/contratos"
        className="inline-flex w-fit items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft className="size-4" aria-hidden /> Modelos de contrato
      </Link>

      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-2xl font-semibold tracking-tight">{modelo.nome}</h1>
            {modelo.arquivado_em && <Badge variant="neutral">Arquivado</Badge>}
          </div>
          <p className="text-sm text-muted-foreground">
            {rascunho
              ? `Editando o rascunho da versão ${rascunho.versao}${publicada ? ` (a versão ${publicada.versao} é a que vale hoje)` : " — ainda não publicado"}.`
              : publicada
                ? `Versão ${publicada.versao} publicada. Ao salvar uma mudança, abre o rascunho da versão ${publicada.versao + 1}.`
                : "Sem texto ainda."}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" onClick={onPrevia} disabled={!valido || gerandoPrevia}>
            {gerandoPrevia ? "Gerando…" : "Prévia em PDF"}
          </Button>
          {podeEditar && (
            <Button variant="outline" onClick={onSalvar} disabled={!alterado || !valido || salvar.isPending}>
              {salvar.isPending ? "Salvando…" : "Salvar rascunho"}
            </Button>
          )}
          {podePublicar && (
            <Button onClick={() => setConfirmarPublicacao(true)} disabled={!rascunho || alterado || publicar.isPending}>
              Publicar versão {proximaVersao}
            </Button>
          )}
        </div>
      </header>

      {podePublicar && rascunho && alterado && (
        <p className="text-sm text-muted-foreground">Salve o rascunho antes de publicar.</p>
      )}
      {!podePublicar && rascunho && (
        <p className="text-sm text-muted-foreground">Só o dono da clínica publica. O rascunho fica guardado até lá.</p>
      )}
      {erro && (
        <p role="alert" className="rounded-md bg-error-bg p-2 text-sm text-error-fg">
          {erro}
        </p>
      )}

      <div className="grid gap-4 lg:grid-cols-[1fr_18rem]">
        <div className="flex min-w-0 flex-col gap-4">
          <div className="space-y-1">
            <Label htmlFor="modelo-nome">Nome do modelo</Label>
            <Input id="modelo-nome" value={nome} maxLength={120} disabled={!podeEditar} onChange={(e) => setNome(e.target.value)} />
          </div>
          <div className="space-y-1">
            <Label htmlFor="modelo-corpo">Texto do contrato</Label>
            <Textarea
              id="modelo-corpo"
              ref={corpoRef}
              value={corpo}
              disabled={!podeEditar}
              onChange={(e) => setCorpo(e.target.value)}
              className="min-h-[28rem] font-mono text-sm"
              spellCheck
            />
            {desconhecidas.length > 0 && (
              <p role="alert" className="text-sm text-error-fg">
                Variável desconhecida: {desconhecidas.join(", ")}. Use só as da lista ao lado.
              </p>
            )}
          </div>
          <div className="space-y-1">
            <Label htmlFor="modelo-clausula">Cláusula de aceite da assinatura eletrônica</Label>
            <Textarea
              id="modelo-clausula"
              value={clausula}
              disabled={!podeEditar}
              onChange={(e) => setClausula(e.target.value)}
              className="min-h-28 text-sm"
            />
            <p className="text-xs text-muted-foreground">
              Aparece em destaque no fim do contrato e, na assinatura, o cliente marca que concorda com este texto exato.
            </p>
          </div>
        </div>

        <aside className="flex flex-col gap-4">
          <Card>
            <CardHeader>
              <CardTitle className="text-sm">Variáveis</CardTitle>
              <CardDescription>Clique para inserir onde está o cursor.</CardDescription>
            </CardHeader>
            <CardContent className="space-y-1">
              {VARIAVEIS_CONTRATO.map((v) => (
                <button
                  key={v.chave}
                  type="button"
                  disabled={!podeEditar}
                  onClick={() => inserirVariavel(v.chave)}
                  className="block w-full rounded px-2 py-1 text-left hover:bg-muted/60 focus-visible:bg-muted/60 focus-visible:outline-none disabled:cursor-default disabled:hover:bg-transparent"
                >
                  <code className="text-xs">{`{{${v.chave}}}`}</code>
                  <span className="block text-xs text-muted-foreground">{v.descricao}</span>
                </button>
              ))}
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle className="text-sm">Formatação</CardTitle>
            </CardHeader>
            <CardContent className="space-y-1 text-xs text-muted-foreground">
              <p>
                <code># Título</code> e <code>## Subtítulo</code>
              </p>
              <p>
                <code>**negrito**</code> no meio da frase
              </p>
              <p>
                <code>- item</code> para listas
              </p>
              <p>Linha em branco separa parágrafos.</p>
              <p>
                <code>{"{{venda.itens}}"}</code> e <code>{"{{venda.pagamento}}"}</code> sozinhas na linha viram tabela e lista.
              </p>
            </CardContent>
          </Card>
          {publicadas.length > 0 && (
            <Card>
              <CardHeader>
                <CardTitle className="text-sm">Versões publicadas</CardTitle>
              </CardHeader>
              <CardContent className="space-y-1">
                {publicadas.map((v) => (
                  <button
                    key={v.id}
                    type="button"
                    onClick={() => setVerVersao(v)}
                    className="block w-full rounded px-2 py-1 text-left text-sm hover:bg-muted/60 focus-visible:bg-muted/60 focus-visible:outline-none"
                  >
                    Versão {v.versao}
                    <span className="block text-xs text-muted-foreground">{dataHora(v.publicada_em ?? v.updated_at)}</span>
                  </button>
                ))}
              </CardContent>
            </Card>
          )}
          {podeArquivar && (
            <Button
              variant="ghost"
              className="self-start text-muted-foreground"
              disabled={arquivar.isPending}
              onClick={() =>
                arquivar.mutate(
                  { id: modelo.id, arquivado: !modelo.arquivado_em },
                  {
                    onSuccess: () => toast.success(modelo.arquivado_em ? "Modelo restaurado" : "Modelo arquivado"),
                    onError: (e) => setErro(e instanceof Error ? e.message : "Não foi possível arquivar."),
                  },
                )
              }
            >
              {modelo.arquivado_em ? "Restaurar modelo" : "Arquivar modelo"}
            </Button>
          )}
        </aside>
      </div>

      <Dialog open={confirmarPublicacao} onOpenChange={setConfirmarPublicacao}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Publicar a versão {proximaVersao}?</DialogTitle>
            <DialogDescription>
              Depois de publicada, esta versão não pode mais ser alterada: os próximos contratos usarão este texto, e os
              contratos já gerados continuam com a versão que usaram. Confira a prévia em PDF e, antes da primeira clínica
              real, revise o texto com o advogado.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setConfirmarPublicacao(false)}>
              Voltar
            </Button>
            <Button onClick={onPublicar} disabled={publicar.isPending}>
              {publicar.isPending ? "Publicando…" : "Publicar"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={verVersao !== null} onOpenChange={(aberto) => !aberto && setVerVersao(null)}>
        <DialogContent className="max-w-3xl">
          <DialogHeader>
            <DialogTitle>Versão {verVersao?.versao}</DialogTitle>
            <DialogDescription>
              Publicada em {verVersao ? dataHora(verVersao.publicada_em ?? verVersao.updated_at) : ""}. Somente leitura.
            </DialogDescription>
          </DialogHeader>
          <pre className="max-h-[60vh] overflow-auto whitespace-pre-wrap rounded-md bg-muted p-3 font-mono text-xs">
            {verVersao?.corpo}
            {"\n\n— Cláusula de aceite —\n"}
            {verVersao?.clausula_aceite}
          </pre>
        </DialogContent>
      </Dialog>
    </div>
  );
}
