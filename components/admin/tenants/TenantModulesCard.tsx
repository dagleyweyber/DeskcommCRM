"use client";
import { useState } from "react";

import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import {
  useChangeTenantModule,
  useTenantModules,
  type ModuloDoTenant,
  type StatusModuloTenant,
} from "@/hooks/useTenantModules";
import { MODULO_INFO } from "@/lib/clinica/modulos";

/**
 * Módulos contratados do tenant (ADR-0003). Único lugar onde se liga ou suspende
 * um módulo. Motivo obrigatório nas duas direções — vai para o audit.
 */

const ROTULO_STATUS: Record<StatusModuloTenant, string> = {
  active: "Ativo",
  suspended: "Suspenso",
  not_contracted: "Não contratado",
};

const VARIANTE_STATUS: Record<StatusModuloTenant, "success" | "warning" | "neutral"> = {
  active: "success",
  suspended: "warning",
  not_contracted: "neutral",
};

interface Props {
  organizationId: string;
  disabled?: boolean;
}

export function TenantModulesCard({ organizationId, disabled = false }: Props) {
  const { data, isLoading, isError } = useTenantModules(organizationId);
  const [alvo, setAlvo] = useState<{ modulo: ModuloDoTenant; para: "active" | "suspended" } | null>(
    null,
  );

  return (
    <div className="rounded-lg border bg-card p-5 space-y-4">
      <h2 className="text-sm font-semibold text-muted-foreground uppercase tracking-wider">
        Módulos
      </h2>

      {isLoading && <Skeleton className="h-24 w-full rounded-md" />}

      {isError && (
        <p className="text-sm text-destructive">Não foi possível carregar os módulos.</p>
      )}

      {data?.data && (
        <ul className="space-y-4">
          {data.data.modules.map((m) => {
            const info = MODULO_INFO[m.module];
            const ativo = m.status === "active";
            return (
              <li key={m.module} className="space-y-2">
                {/* O selo não encolhe: com nome longo ("Contratos e Pacotes")
                    ele quebrava em duas linhas. Quem cede espaço é o nome. */}
                <div className="flex items-center justify-between gap-2">
                  <span className="min-w-0 text-sm font-medium">{info.nome}</span>
                  <Badge
                    variant={VARIANTE_STATUS[m.status]}
                    className="shrink-0 whitespace-nowrap"
                  >
                    {ROTULO_STATUS[m.status]}
                  </Badge>
                </div>
                <p className="text-xs text-muted-foreground">{info.descricao}</p>
                {!disabled && (
                  <Button
                    size="sm"
                    variant={ativo ? "outline" : "default"}
                    className="w-full"
                    onClick={() => setAlvo({ modulo: m, para: ativo ? "suspended" : "active" })}
                    aria-label={`${ativo ? "Suspender" : "Ligar"} ${info.nome}`}
                  >
                    {ativo ? "Suspender" : m.status === "suspended" ? "Reativar" : "Ligar"}
                  </Button>
                )}
              </li>
            );
          })}
        </ul>
      )}

      {alvo && (
        <ConfirmarModuloDialog
          organizationId={organizationId}
          modulo={alvo.modulo}
          para={alvo.para}
          onClose={() => setAlvo(null)}
        />
      )}
    </div>
  );
}

function ConfirmarModuloDialog({
  organizationId,
  modulo,
  para,
  onClose,
}: {
  organizationId: string;
  modulo: ModuloDoTenant;
  para: "active" | "suspended";
  onClose: () => void;
}) {
  const [motivo, setMotivo] = useState("");
  const mudar = useChangeTenantModule();
  const nome = MODULO_INFO[modulo.module].nome;
  const motivoOk = motivo.trim().length >= 5;

  return (
    <AlertDialog open onOpenChange={(aberto) => !aberto && onClose()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>
            {para === "active" ? `Ligar ${nome}` : `Suspender ${nome}`}
          </AlertDialogTitle>
          <AlertDialogDescription>
            {para === "active"
              ? "A organização passa a ver e usar o módulo imediatamente. As outras organizações não são afetadas."
              : "A organização perde o acesso ao módulo imediatamente. Nenhum dado é apagado: ao reativar, tudo volta como estava."}
          </AlertDialogDescription>
        </AlertDialogHeader>

        <div className="space-y-2 py-2">
          <Label htmlFor="motivo-modulo">Motivo (fica registrado na auditoria)</Label>
          <Textarea
            id="motivo-modulo"
            value={motivo}
            onChange={(e) => setMotivo(e.target.value)}
            placeholder={para === "active" ? "Ex.: contratou em 02/12 — piloto" : "Ex.: inadimplência"}
            maxLength={500}
          />
        </div>

        <AlertDialogFooter>
          <AlertDialogCancel onClick={onClose}>Cancelar</AlertDialogCancel>
          <Button
            variant={para === "active" ? "default" : "destructive"}
            disabled={!motivoOk || mudar.isPending}
            onClick={() =>
              mudar.mutate(
                { id: organizationId, module: modulo.module, status: para, reason: motivo.trim() },
                { onSuccess: onClose },
              )
            }
          >
            {mudar.isPending ? "Salvando..." : para === "active" ? "Ligar módulo" : "Suspender módulo"}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
