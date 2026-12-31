"use client";
/**
 * Agente Financeiro no WhatsApp (F6a): escolher o número privado do
 * financeiro (admin), vincular o próprio WhatsApp com um código de uso único e
 * ver quem está vinculado (admin). Mensagens nunca aparecem aqui: a conversa é
 * privada de cada gestor.
 */
import { useEffect, useState } from "react";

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
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import {
  useDefinirCanalDoAgente,
  useDesvincularDoAgente,
  useGerarCodigoDoAgente,
  usePainelDoAgente,
} from "@/hooks/financeiro/useFinanceiro";
import { linkDoCodigo, type PainelDoAgente } from "@/lib/financeiro/agente/tipos";
import { Copy, Lock, WhatsappLogo } from "@/lib/ui/icons";

import { dataFmt } from "../_comum";

const nomeDoCanal = (c: { nome: string | null; telefone: string | null }) => c.nome ?? c.telefone ?? "Número sem nome";

export function AgenteFinanceiroClient() {
  const { data, isLoading, error } = usePainelDoAgente();
  const painel = data?.data ?? null;

  return (
    <>
      <div>
        <h1 className="text-xl font-semibold">Agente no WhatsApp</h1>
        <p className="max-w-3xl text-sm text-muted-foreground">
          Os gestores perguntam pelo WhatsApp — saldo das contas, o que vence, contas atrasadas, resultado do mês — e o
          agente responde com os números do sistema, sempre com as permissões de quem pergunta.
        </p>
      </div>

      <div className="flex max-w-3xl items-start gap-2 rounded-lg border bg-card p-3 text-sm">
        <Lock size={18} className="mt-0.5 shrink-0 text-muted-foreground" aria-hidden />
        <p className="text-muted-foreground">
          <span className="font-medium text-foreground">Conversa privada.</span> O número do financeiro não aparece na Caixa
          de entrada, não entra em campanhas nem automações, e cada gestor só vê a própria conversa. Mensagem de número não
          vinculado é descartada sem ser guardada. Guarde o celular desse número com quem cuida do financeiro: quem tem o
          aparelho em mãos vê as conversas nele.
        </p>
      </div>

      {error ? (
        <p className="text-sm text-destructive">Não foi possível carregar: {(error as Error).message}</p>
      ) : isLoading || !painel ? (
        <Skeleton className="h-64 w-full max-w-3xl" />
      ) : (
        <div className="flex max-w-3xl flex-col gap-4">
          <SecaoNumero painel={painel} />
          {painel.canal && <SecaoMeuWhatsapp painel={painel} />}
          {painel.papel === "admin" && painel.canal && <SecaoVinculos painel={painel} />}
        </div>
      )}
    </>
  );
}

function SecaoNumero({ painel }: { painel: PainelDoAgente }) {
  const definir = useDefinirCanalDoAgente();
  const [escolhido, setEscolhido] = useState<string>("");
  const [confirmarRemocao, setConfirmarRemocao] = useState(false);
  const livres = painel.opcoes.filter((o) => !o.em_uso);
  const admin = painel.papel === "admin";

  return (
    <section className="rounded-lg border bg-card p-4">
      <h2 className="text-sm font-semibold">1. Número do financeiro</h2>
      {painel.canal ? (
        <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-sm">
            <WhatsappLogo size={18} aria-hidden />
            <span className="font-medium">{nomeDoCanal(painel.canal)}</span>
            {painel.canal.telefone && painel.canal.nome && (
              <span className="text-muted-foreground">{painel.canal.telefone}</span>
            )}
            <Badge variant={painel.canal.status === "WORKING" ? "outline" : "destructive"}>
              {painel.canal.status === "WORKING" ? "conectado" : "desconectado"}
            </Badge>
          </div>
          {admin && (
            <Button variant="outline" size="sm" onClick={() => setConfirmarRemocao(true)} disabled={definir.isPending}>
              Deixar de usar este número
            </Button>
          )}
        </div>
      ) : admin ? (
        <div className="mt-2 space-y-3 text-sm">
          <p className="text-muted-foreground">
            Use um número só para o financeiro: conecte um WhatsApp novo por QR Code em Configurações → Canais e escolha-o
            aqui. Números que já atendem pacientes não aparecem como opção.
          </p>
          {livres.length === 0 ? (
            <p className="rounded-md border border-dashed p-3 text-muted-foreground">
              Nenhum número livre. Conecte um WhatsApp novo por QR Code e volte aqui.
            </p>
          ) : (
            <div className="flex flex-wrap items-center gap-2">
              <Select value={escolhido} onValueChange={setEscolhido}>
                <SelectTrigger className="w-72" aria-label="Número do financeiro">
                  <SelectValue placeholder="Escolha o número" />
                </SelectTrigger>
                <SelectContent>
                  {livres.map((o) => (
                    <SelectItem key={o.id} value={o.id}>
                      {nomeDoCanal(o)}
                      {o.telefone && o.nome ? ` · ${o.telefone}` : ""}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Button disabled={!escolhido || definir.isPending} onClick={() => definir.mutate(escolhido)}>
                Usar como número do financeiro
              </Button>
            </div>
          )}
        </div>
      ) : (
        <p className="mt-2 text-sm text-muted-foreground">
          O administrador da empresa ainda não escolheu o número do financeiro.
        </p>
      )}

      <AlertDialog open={confirmarRemocao} onOpenChange={setConfirmarRemocao}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Deixar de usar este número?</AlertDialogTitle>
            <AlertDialogDescription>
              O agente para de responder e todos os WhatsApps vinculados são desvinculados. O número volta a ser um canal
              comum da empresa.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancelar</AlertDialogCancel>
            <AlertDialogAction onClick={() => definir.mutate(null)}>Deixar de usar</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}

function SecaoMeuWhatsapp({ painel }: { painel: PainelDoAgente }) {
  const gerar = useGerarCodigoDoAgente();
  const desvincular = useDesvincularDoAgente();
  const [codigo, setCodigo] = useState<{ codigo: string; expira_em: string } | null>(null);
  const [agora, setAgora] = useState(() => Date.now());
  const meu = painel.meu_vinculo;
  const vinculado = Boolean(meu?.verificado_em);

  // Some com o código quando ele expira ou quando o vínculo se confirma.
  useEffect(() => {
    if (!codigo) return;
    const t = setInterval(() => setAgora(Date.now()), 5_000);
    return () => clearInterval(t);
  }, [codigo]);
  const expirado = codigo ? new Date(codigo.expira_em).getTime() <= agora : false;
  const recemVinculado = codigo && meu?.verificado_em && new Date(meu.verificado_em).getTime() > agora - 15 * 60_000;
  const mostrarCodigo = codigo && !expirado && !recemVinculado;
  const link = codigo ? linkDoCodigo(painel.canal?.telefone ?? null, codigo.codigo) : null;

  return (
    <section className="rounded-lg border bg-card p-4">
      <h2 className="text-sm font-semibold">2. Meu WhatsApp</h2>
      <div className="mt-2 space-y-3 text-sm">
        {vinculado ? (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p>
              <Badge variant="outline" className="mr-2 border-emerald-600/40 text-emerald-700 dark:text-emerald-400">
                ✓ vinculado
              </Badge>
              desde {dataFmt(meu!.verificado_em)}. Mande sua pergunta para o número do financeiro.
            </p>
            <div className="flex gap-2">
              <Button variant="outline" size="sm" onClick={() => gerar.mutate(undefined, { onSuccess: (r) => setCodigo(r.data) })}>
                Trocar de celular
              </Button>
              <Button variant="ghost" size="sm" onClick={() => desvincular.mutate(meu!.id)} disabled={desvincular.isPending}>
                Desvincular
              </Button>
            </div>
          </div>
        ) : (
          <p className="text-muted-foreground">
            Gere um código e envie-o do seu WhatsApp para o número do financeiro. O código vale por 15 minutos e só pode ser
            usado uma vez.
          </p>
        )}

        {mostrarCodigo ? (
          <div className="space-y-2 rounded-md border bg-muted/30 p-3">
            <p className="text-xs text-muted-foreground">Envie exatamente esta mensagem:</p>
            <div className="flex flex-wrap items-center gap-2">
              <code className="rounded bg-background px-3 py-1.5 font-mono text-lg tracking-wider">{codigo.codigo}</code>
              <Button variant="outline" size="sm" onClick={() => void navigator.clipboard?.writeText(codigo.codigo)}>
                <Copy size={14} aria-hidden /> Copiar
              </Button>
              {link && (
                <Button asChild size="sm">
                  <a href={link} target="_blank" rel="noreferrer">
                    <WhatsappLogo size={14} aria-hidden /> Abrir no WhatsApp
                  </a>
                </Button>
              )}
            </div>
            <p className="text-xs text-muted-foreground">
              Para {painel.canal?.telefone ?? "o número do financeiro"}. Depois de enviar, você recebe a confirmação lá
              mesmo. Não compartilhe este código.
            </p>
          </div>
        ) : (
          !vinculado && (
            <Button onClick={() => gerar.mutate(undefined, { onSuccess: (r) => setCodigo(r.data) })} disabled={gerar.isPending}>
              Gerar código de vínculo
            </Button>
          )
        )}
        {codigo && expirado && !recemVinculado && (
          <p className="text-xs text-destructive">O código expirou. Gere outro.</p>
        )}
      </div>
    </section>
  );
}

function SecaoVinculos({ painel }: { painel: PainelDoAgente }) {
  const desvincular = useDesvincularDoAgente();
  const [alvo, setAlvo] = useState<{ id: string; nome: string } | null>(null);
  const lista = painel.vinculos;

  return (
    <section className="rounded-lg border bg-card p-4">
      <h2 className="text-sm font-semibold">3. Quem está vinculado</h2>
      <p className="mt-1 text-xs text-muted-foreground">
        Só gestores (administrador, gerente ou perfil Financeiro) conseguem se vincular. Aqui aparecem os nomes — nunca as
        conversas.
      </p>
      {lista.length === 0 ? (
        <p className="mt-3 text-sm text-muted-foreground">Ninguém vinculado ainda.</p>
      ) : (
        <ul className="mt-3 divide-y text-sm">
          {lista.map((v) => (
            <li key={v.id} className="flex items-center justify-between gap-2 py-2">
              <span>
                {v.nome}
                {v.verificado_em ? (
                  <span className="ml-2 text-xs text-muted-foreground">desde {dataFmt(v.verificado_em)}</span>
                ) : (
                  <Badge variant="outline" className="ml-2">
                    aguardando código
                  </Badge>
                )}
              </span>
              <Button variant="ghost" size="sm" onClick={() => setAlvo({ id: v.id, nome: v.nome })}>
                Desvincular
              </Button>
            </li>
          ))}
        </ul>
      )}

      <AlertDialog open={alvo !== null} onOpenChange={(o) => !o && setAlvo(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Desvincular {alvo?.nome}?</AlertDialogTitle>
            <AlertDialogDescription>
              O agente deixa de responder a este WhatsApp na hora. A pessoa pode se vincular de novo se ainda for gestora.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancelar</AlertDialogCancel>
            <AlertDialogAction onClick={() => alvo && desvincular.mutate(alvo.id)}>Desvincular</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}
