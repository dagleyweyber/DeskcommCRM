import { notFound, redirect } from "next/navigation";

import { requireAuth, resolveActiveOrg } from "@/lib/auth/server";
import { temModulo } from "@/lib/clinica/modulos";
import { modulosAtivosDaOrg } from "@/lib/clinica/modulos/server";
import { can } from "@/lib/clinica/permissoes";

import { VendaDetalheClient } from "./_client";

export const dynamic = "force-dynamic";

export default async function VendaDetalhePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const user = await requireAuth();
  const org = await resolveActiveOrg(user);
  if (!org) redirect("/app");
  if (!temModulo(await modulosAtivosDaOrg(org.orgId), "clinica_pacotes")) notFound();

  const ator = { role: org.role };
  const admin = user.is_platform_admin;
  return (
    <div className="flex h-full min-h-0 flex-col gap-4 p-4 md:p-6">
      <VendaDetalheClient
        id={id}
        podeAprovar={admin || can(ator, "desconto.acima_limite")}
        podeCancelar={admin || can(ator, "venda.cancelar")}
        podeGerarContrato={admin || can(ator, "contrato.gerar")}
      />
    </div>
  );
}
