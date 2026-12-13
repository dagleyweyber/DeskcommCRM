"use client";

import { Trash } from "@phosphor-icons/react";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";

/**
 * Botão "Excluir etapa" com confirmação. A exclusão só mexe no rascunho: nada some do
 * fluxo publicado até o usuário salvar/publicar — mas as ligações da etapa vão junto, e
 * isso o texto diz antes de confirmar.
 */
export function ExcluirEtapaButton({ nomeDaEtapa, onConfirm }: { nomeDaEtapa: string; onConfirm: () => void }) {
  return (
    <AlertDialog>
      <AlertDialogTrigger asChild>
        <Button type="button" variant="outline" size="sm" data-testid="excluir-etapa">
          <Trash size={14} aria-hidden /> Excluir etapa
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Excluir a etapa “{nomeDaEtapa}”?</AlertDialogTitle>
          <AlertDialogDescription>
            As ligações que entram e saem dela também são removidas. A mudança fica no rascunho até você
            salvar.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancelar</AlertDialogCancel>
          <AlertDialogAction onClick={onConfirm} data-testid="excluir-etapa-confirmar">
            Excluir
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
