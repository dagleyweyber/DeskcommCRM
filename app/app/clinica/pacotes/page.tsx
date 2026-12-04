import { notFound, redirect } from "next/navigation";

import { requireAuth, resolveActiveOrg } from "@/lib/auth/server";
import { temModulo } from "@/lib/clinica/modulos";
import { modulosAtivosDaOrg } from "@/lib/clinica/modulos/server";

import { PacotesClient } from "./_client";

export const dynamic = "force-dynamic";

/** Pacotes dos clientes (Fase 3a — migration 0232). Org sem o módulo: 404 (ADR-0003). */
export default async function PacotesPage() {
  const user = await requireAuth();
  const org = await resolveActiveOrg(user);
  if (!org) redirect("/app");
  if (!temModulo(await modulosAtivosDaOrg(org.orgId), "clinica_pacotes")) notFound();
  return (
    <div className="flex h-full min-h-0 flex-col gap-4 p-4 md:p-6">
      <PacotesClient />
    </div>
  );
}
