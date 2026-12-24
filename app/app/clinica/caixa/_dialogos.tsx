"use client";
/**
 * Janelas do caixa: lançar movimento (entrada, saída, sangria), fechar com a
 * contagem e reabrir (gerente). Validação final é do banco; aqui a tela só
 * impede o envio óbvio e mostra a diferença enquanto a pessoa digita.
 */
import { AlertTriangle, CheckCircle2 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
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
import { Textarea } from "@/components/ui/textarea";
import { useFecharCaixa, useLancarMovimento, useReabrirCaixa } from "@/hooks/clinica/useCaixa";
import {
  LIMITE_GAVETA_CENTS,
  ROTULO_DESTINO_SANGRIA,
  compararContagem,
  precisaSangria,
  type DestinoSangria,
  type MovimentoCaixaInput,
  type TipoMovimentoCaixa,
} from "@/lib/clinica/caixa";
import { formatCentsBRL, parseReaisToCents } from "@/lib/money";
import { cn } from "@/lib/utils";

const erro = (e: unknown, padrao: string) => toast.error(e instanceof Error ? e.message : padrao);

const TEXTOS: Record<TipoMovimentoCaixa, { titulo: string; descricao: string }> = {
  sangria: {
    titulo: "Sangria",
    descricao: "O gestor retira dinheiro da gaveta. O valor sai da loja.",
  },
  saida: {
    titulo: "Saída de dinheiro",
    descricao: "Despesa paga com dinheiro da gaveta (ex.: café, material, motoboy).",
  },
  entrada: {
    titulo: "Entrada avulsa",
    descricao: "Dinheiro que entrou na gaveta sem ser venda (ex.: troco trazido).",
  },
};

export function DialogoMovimento({
  caixaId,
  tipo,
  aberto,
  onFechar,
}: {
  caixaId: string;
  tipo: TipoMovimentoCaixa;
  aberto: boolean;
  onFechar: () => void;
}) {
  const lancar = useLancarMovimento(caixaId);
  const [valor, setValor] = useState("");
  const [descricao, setDescricao] = useState("");
  const [responsavel, setResponsavel] = useState("");
  const [destino, setDestino] = useState<DestinoSangria>("deposito");
  const cents = parseReaisToCents(valor);

  const valido =
    cents !== null &&
    cents > 0 &&
    (tipo !== "saida" || descricao.trim().length >= 2) &&
    (tipo !== "sangria" || responsavel.trim().length >= 2);

  function salvar() {
    if (!valido || cents === null) return;
    const input: MovimentoCaixaInput =
      tipo === "sangria"
        ? { tipo, valor_cents: cents, responsavel: responsavel.trim(), destino, descricao: descricao.trim() || null }
        : tipo === "saida"
          ? { tipo, valor_cents: cents, descricao: descricao.trim() }
          : { tipo, valor_cents: cents, descricao: descricao.trim() || null };
    lancar.mutate(input, {
      onSuccess: () => {
        toast.success(`${TEXTOS[tipo].titulo} registrada.`);
        onFechar();
      },
      onError: (e) => erro(e, "Não foi possível registrar."),
    });
  }

  return (
    <Dialog open={aberto} onOpenChange={(o) => !o && onFechar()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{TEXTOS[tipo].titulo}</DialogTitle>
          <DialogDescription>{TEXTOS[tipo].descricao}</DialogDescription>
        </DialogHeader>
        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            salvar();
          }}
        >
          <div className="grid gap-1.5">
            <Label htmlFor="mov-valor">Valor (R$)</Label>
            <Input
              id="mov-valor"
              inputMode="decimal"
              placeholder="0,00"
              value={valor}
              onChange={(e) => setValor(e.target.value)}
              autoFocus
            />
          </div>

          {tipo === "sangria" && (
            <>
              <div className="grid gap-1.5">
                <Label htmlFor="mov-resp">Quem retirou</Label>
                <Input
                  id="mov-resp"
                  placeholder="Nome do gestor"
                  value={responsavel}
                  onChange={(e) => setResponsavel(e.target.value)}
                />
              </div>
              <fieldset className="grid gap-1.5">
                <legend className="mb-1 text-sm font-medium">Para onde foi o dinheiro</legend>
                <div className="grid grid-cols-2 gap-2">
                  {(["deposito", "gestor"] as const).map((d) => (
                    <button
                      key={d}
                      type="button"
                      onClick={() => setDestino(d)}
                      aria-pressed={destino === d}
                      className={cn(
                        "rounded-md border p-2 text-left text-sm transition-colors",
                        destino === d ? "border-accent bg-accent-soft" : "hover:bg-surface-elevated",
                      )}
                    >
                      {d === "deposito" ? "Depósito na conta" : "Ficou com o gestor"}
                      <span className="block text-xs text-muted-foreground">{ROTULO_DESTINO_SANGRIA[d]}</span>
                    </button>
                  ))}
                </div>
              </fieldset>
            </>
          )}

          <div className="grid gap-1.5">
            <Label htmlFor="mov-desc">
              {tipo === "saida" ? "Para que foi" : "Observação"}
              {tipo !== "saida" && <span className="font-normal text-muted-foreground"> — opcional</span>}
            </Label>
            <Input
              id="mov-desc"
              maxLength={200}
              placeholder={tipo === "saida" ? "Ex.: café da recepção" : ""}
              value={descricao}
              onChange={(e) => setDescricao(e.target.value)}
            />
          </div>

          <DialogFooter>
            <Button type="button" variant="outline" onClick={onFechar}>
              Cancelar
            </Button>
            <Button type="submit" disabled={!valido || lancar.isPending}>
              {lancar.isPending ? "Salvando..." : "Registrar"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function DialogoFechar({
  caixaId,
  esperadoCents,
  onFechar,
}: {
  caixaId: string;
  esperadoCents: number;
  onFechar: () => void;
}) {
  const fechar = useFecharCaixa(caixaId);
  const [contado, setContado] = useState("");
  const [justificativa, setJustificativa] = useState("");
  const contadoCents = parseReaisToCents(contado);
  const comp = contadoCents !== null ? compararContagem(esperadoCents, contadoCents) : null;
  const precisaMotivo = comp !== null && comp.situacao !== "confere";
  const valido = contadoCents !== null && (!precisaMotivo || justificativa.trim().length >= 5);

  function confirmar() {
    if (!valido || contadoCents === null) return;
    fechar.mutate(
      { contado_cents: contadoCents, justificativa: precisaMotivo ? justificativa.trim() : null },
      {
        onSuccess: () => {
          toast.success("Caixa fechado. A mensagem para o gestor está pronta.");
          onFechar();
        },
        onError: (e) => erro(e, "Não foi possível fechar o caixa."),
      },
    );
  }

  return (
    <Dialog open onOpenChange={(o) => !o && onFechar()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Fechar caixa</DialogTitle>
          <DialogDescription>
            Conte o dinheiro da gaveta e digite o total. O esperado é{" "}
            <strong className="text-foreground">{formatCentsBRL(esperadoCents)}</strong>.
          </DialogDescription>
        </DialogHeader>
        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            confirmar();
          }}
        >
          <div className="grid gap-1.5">
            <Label htmlFor="contado">Dinheiro contado na gaveta (R$)</Label>
            <Input
              id="contado"
              inputMode="decimal"
              placeholder="0,00"
              value={contado}
              onChange={(e) => setContado(e.target.value)}
              autoFocus
            />
          </div>

          {comp && (
            <p
              className={cn(
                "flex items-center gap-2 rounded-md p-3 text-sm",
                comp.situacao === "confere" ? "bg-success-bg text-success-fg" : "bg-warning-bg text-warning-fg",
              )}
            >
              {comp.situacao === "confere" ? (
                <>
                  <CheckCircle2 className="size-4" aria-hidden /> Confere com o esperado.
                </>
              ) : (
                <>
                  <AlertTriangle className="size-4" aria-hidden />
                  {comp.situacao === "falta" ? "Faltam" : "Sobram"} {formatCentsBRL(Math.abs(comp.diferencaCents))}
                </>
              )}
            </p>
          )}

          {precisaMotivo && (
            <div className="grid gap-1.5">
              <Label htmlFor="justificativa">Motivo da diferença</Label>
              <Textarea
                id="justificativa"
                rows={2}
                maxLength={500}
                placeholder="Ex.: troco dado a mais para cliente"
                value={justificativa}
                onChange={(e) => setJustificativa(e.target.value)}
              />
            </div>
          )}

          {contadoCents !== null && precisaSangria(contadoCents) && (
            <p className="text-xs text-warning-fg">
              Vai ficar mais de {formatCentsBRL(LIMITE_GAVETA_CENTS)} na loja. O ideal é fazer a sangria antes de fechar.
            </p>
          )}

          <DialogFooter>
            <Button type="button" variant="outline" onClick={onFechar}>
              Voltar
            </Button>
            <Button type="submit" disabled={!valido || fechar.isPending}>
              {fechar.isPending ? "Fechando..." : "Fechar caixa"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function DialogoReabrir({ caixaId, onFechar }: { caixaId: string; onFechar: () => void }) {
  const reabrir = useReabrirCaixa(caixaId);
  const [motivo, setMotivo] = useState("");
  const valido = motivo.trim().length >= 5;

  return (
    <Dialog open onOpenChange={(o) => !o && onFechar()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Reabrir caixa</DialogTitle>
          <DialogDescription>
            O fechamento é desfeito e a contagem terá de ser feita de novo. Fica registrado quem reabriu e por quê.
          </DialogDescription>
        </DialogHeader>
        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (!valido) return;
            reabrir.mutate(motivo.trim(), {
              onSuccess: () => {
                toast.success("Caixa reaberto.");
                onFechar();
              },
              onError: (e2) => erro(e2, "Não foi possível reabrir."),
            });
          }}
        >
          <div className="grid gap-1.5">
            <Label htmlFor="motivo">Motivo</Label>
            <Textarea id="motivo" rows={2} maxLength={500} value={motivo} onChange={(e) => setMotivo(e.target.value)} autoFocus />
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onFechar}>
              Cancelar
            </Button>
            <Button type="submit" disabled={!valido || reabrir.isPending}>
              {reabrir.isPending ? "Reabrindo..." : "Reabrir"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
