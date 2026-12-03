import { notFound, redirect } from "next/navigation";

import { requireAuth, resolveActiveOrg } from "@/lib/auth/server";
import { temModulo } from "@/lib/clinica/modulos";
import { modulosAtivosDaOrg } from "@/lib/clinica/modulos/server";
import { can } from "@/lib/clinica/permissoes";

import { EditorModeloClient } from "./_client";

export const dynamic = "force-dynamic";

export default async function EditorModeloPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const user = await requireAuth();
  const org = await resolveActiveOrg(user);
  if (!org) redirect("/app");
  if (!temModulo(await modulosAtivosDaOrg(org.orgId), "clinica_pacotes")) notFound();

  const ator = { role: org.role };
  const admin = user.is_platform_admin;
  return (
    <div className="flex h-full min-h-0 flex-col gap-4 p-4 md:p-6">
      <EditorModeloClient
        id={id}
        podeEditar={admin || can(ator, "contrato_modelo.editar")}
        podePublicar={admin || can(ator, "contrato_modelo.publicar")}
      />
    </div>
  );
}
