import { notFound, redirect } from "next/navigation";

import { requireAuth, resolveActiveOrg } from "@/lib/auth/server";
import { temModulo } from "@/lib/clinica/modulos";
import { modulosAtivosDaOrg } from "@/lib/clinica/modulos/server";
import { can } from "@/lib/clinica/permissoes";

import { FilaDeSessoesClient } from "./_client";

export const dynamic = "force-dynamic";

/** Sessões a confirmar (Fase 3b): pendentes e contestadas. Org sem o módulo: 404. */
export default async function SessoesPage() {
  const user = await requireAuth();
  const org = await resolveActiveOrg(user);
  if (!org) redirect("/app");
  if (!temModulo(await modulosAtivosDaOrg(org.orgId), "clinica_pacotes")) notFound();
  return (
    <div className="flex h-full min-h-0 flex-col gap-4 p-4 md:p-6">
      <FilaDeSessoesClient podeDecidir={user.is_platform_admin || can({ role: org.role }, "sessao.estornar")} />
    </div>
  );
}
