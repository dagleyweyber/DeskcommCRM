"use client";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { useAuth } from "@/hooks/auth/AuthProvider";
import { usePacotes } from "@/hooks/clinica/usePacotes";
import { can } from "@/lib/clinica/permissoes";

import { CartaoPacote } from "./Pacote";
import { RegistrarSessao } from "./RegistrarSessao";

/** Aba "Pacotes" da ficha do contato (Módulos Clínica). */
export function PacotesDoContato({ contactId }: { contactId: string }) {
  const { data, isLoading, isError } = usePacotes({ contactId });
  const { user, activeOrg } = useAuth();
  const [registrando, setRegistrando] = useState(false);
  const podeRegistrar = user.is_platform_admin || (!!activeOrg && can({ role: activeOrg.role }, "sessao.registrar"));

  if (isLoading) return <Skeleton className="h-36 w-full" />;
  if (isError) return <Card className="p-6 text-center text-sm text-error-fg">Erro ao carregar os pacotes.</Card>;
  if (!data || data.length === 0) {
    return (
      <Card className="p-6 text-center text-sm text-muted-foreground">
        Nenhum pacote. Ele aparece aqui quando o cliente assina o contrato de uma venda.
      </Card>
    );
  }
  const temSaldo = data.some((p) => (p.situacao === "ativo" || p.situacao === "vencendo") && p.saldo_total > 0);
  return (
    <div className="space-y-3">
      {podeRegistrar && temSaldo && (
        <div className="flex justify-end">
          <Button size="sm" onClick={() => setRegistrando(true)}>
            Registrar sessão
          </Button>
        </div>
      )}
      <div className="grid gap-3 md:grid-cols-2">
        {data.map((p) => (
          <CartaoPacote key={p.id} pacote={p} />
        ))}
      </div>
      <RegistrarSessao contactId={contactId} aberto={registrando} aoFechar={() => setRegistrando(false)} />
    </div>
  );
}
