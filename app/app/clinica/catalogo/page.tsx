import { notFound, redirect } from "next/navigation";

import { requireAuth, resolveActiveOrg } from "@/lib/auth/server";
import { temModulo } from "@/lib/clinica/modulos";
import { modulosAtivosDaOrg } from "@/lib/clinica/modulos/server";
import { can } from "@/lib/clinica/permissoes";

import { CatalogoClient } from "./_client";

export const dynamic = "force-dynamic";

/**
 * Catálogo da clínica (Módulos Clínica, Fase 2a — migration 0228): pacotes,
 * produtos e regras. Org sem o módulo recebe 404 (ADR-0003: a tela não existe
 * para ela). As permissões da tela só escondem botões; quem decide é a API
 * (`exigirClinica`) e a RLS.
 */
export default async function CatalogoPage() {
  const user = await requireAuth();
  const org = await resolveActiveOrg(user);
  if (!org) redirect("/app");
  if (!temModulo(await modulosAtivosDaOrg(org.orgId), "clinica_pacotes")) notFound();

  const ator = { role: org.role };
  const admin = user.is_platform_admin;

  return (
    <div className="flex h-full min-h-0 flex-col gap-4 p-4 md:p-6">
      <header className="space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight">Catálogo da clínica</h1>
        <p className="text-sm text-muted-foreground">
          Pacotes de sessões, produtos e as regras de venda. Os serviços vêm da Agenda.
        </p>
      </header>
      <CatalogoClient
        podeEditar={admin || can(ator, "catalogo.editar")}
        podeConfigurar={admin || can(ator, "clinica.configurar")}
      />
    </div>
  );
}
