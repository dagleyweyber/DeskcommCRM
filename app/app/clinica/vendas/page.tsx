import { notFound, redirect } from "next/navigation";

import { requireAuth, resolveActiveOrg } from "@/lib/auth/server";
import { temModulo } from "@/lib/clinica/modulos";
import { modulosAtivosDaOrg } from "@/lib/clinica/modulos/server";
import { can } from "@/lib/clinica/permissoes";

import { VendasClient } from "./_client";

export const dynamic = "force-dynamic";

/**
 * Vendas da clínica (Fase 2b — migration 0229). Org sem o módulo: 404
 * (ADR-0003). Permissões aqui só escondem botões; quem decide é a API e o banco.
 */
export default async function VendasPage() {
  const user = await requireAuth();
  const org = await resolveActiveOrg(user);
  if (!org) redirect("/app");
  if (!temModulo(await modulosAtivosDaOrg(org.orgId), "clinica_pacotes")) notFound();

  const ator = { role: org.role };
  return (
    <div className="flex h-full min-h-0 flex-col gap-4 p-4 md:p-6">
      <VendasClient
        podeVender={user.is_platform_admin || can(ator, "venda.criar")}
        podeDefinirMeta={user.is_platform_admin || can(ator, "venda.meta_definir")}
      />
    </div>
  );
}
