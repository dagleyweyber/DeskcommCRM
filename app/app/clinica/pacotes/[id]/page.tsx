import { notFound, redirect } from "next/navigation";

import { requireAuth, resolveActiveOrg } from "@/lib/auth/server";
import { temModulo } from "@/lib/clinica/modulos";
import { modulosAtivosDaOrg } from "@/lib/clinica/modulos/server";
import { can } from "@/lib/clinica/permissoes";

import { PacoteDetalheClient } from "./_client";

export const dynamic = "force-dynamic";

export default async function PacoteDetalhePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const user = await requireAuth();
  const org = await resolveActiveOrg(user);
  if (!org) redirect("/app");
  if (!temModulo(await modulosAtivosDaOrg(org.orgId), "clinica_pacotes")) notFound();
  const ator = { role: org.role };
  const admin = user.is_platform_admin;
  return (
    <div className="flex h-full min-h-0 flex-col gap-4 p-4 md:p-6">
      <PacoteDetalheClient
        id={id}
        pode={{
          congelar: admin || can(ator, "pacote.congelar"),
          prorrogar: admin || can(ator, "pacote.prorrogar"),
          ajustar: admin || can(ator, "pacote.ajustar_saldo"),
          registrar: admin || can(ator, "sessao.registrar"),
          decidir: admin || can(ator, "sessao.estornar"),
        }}
      />
    </div>
  );
}
