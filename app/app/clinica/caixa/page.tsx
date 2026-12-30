import { notFound, redirect } from "next/navigation";

import { requireAuth, resolveActiveOrg } from "@/lib/auth/server";
import { temModulo } from "@/lib/clinica/modulos";
import { modulosAtivosDaOrg } from "@/lib/clinica/modulos/server";
import { can } from "@/lib/clinica/permissoes";

import { CaixaClient } from "./_client";

export const dynamic = "force-dynamic";

/**
 * Caixa do dia (Financeiro, migration 0260). Org sem o módulo: 404 (ADR-0003).
 * Quem não opera caixa (leitor) volta para Vendas. Permissões aqui só escondem
 * botões; quem decide é a API e o banco.
 */
export default async function CaixaPage() {
  const user = await requireAuth();
  const org = await resolveActiveOrg(user);
  if (!org) redirect("/app");
  if (!temModulo(await modulosAtivosDaOrg(org.orgId), "clinica_pacotes")) notFound();

  const ator = { role: org.role };
  if (!user.is_platform_admin && !can(ator, "caixa.operar")) redirect("/app/clinica/vendas");

  return (
    <div className="flex h-full min-h-0 flex-col gap-4 overflow-y-auto p-4 md:p-6">
      <CaixaClient
        unidade={org.name}
        usuarioId={user.id}
        usuarioNome={user.full_name}
        podeReabrir={user.is_platform_admin || can(ator, "caixa.reabrir")}
      />
    </div>
  );
}
