import { notFound, redirect } from "next/navigation";

import { requireAuth, resolveActiveOrg } from "@/lib/auth/server";
import { temModulo } from "@/lib/clinica/modulos";
import { modulosAtivosDaOrg } from "@/lib/clinica/modulos/server";
import { can } from "@/lib/clinica/permissoes";

import { LoteClient } from "./_client";

export const dynamic = "force-dynamic";

/** Conferência de um lote de migração (0266): bloqueios, avisos, gravar e desfazer. */
export default async function LoteMigracaoPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const user = await requireAuth();
  const org = await resolveActiveOrg(user);
  if (!org) redirect("/app");
  if (!temModulo(await modulosAtivosDaOrg(org.orgId), "clinica_pacotes")) notFound();
  if (!user.is_platform_admin && !can({ role: org.role }, "migracao.importar")) notFound();
  return (
    <div className="flex h-full min-h-0 flex-col gap-4 overflow-y-auto p-4 md:p-6">
      <LoteClient id={id} />
    </div>
  );
}
