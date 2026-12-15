import { notFound, redirect } from "next/navigation";

import { requireAuth, resolveActiveOrg } from "@/lib/auth/server";
import { temModulo } from "@/lib/clinica/modulos";
import { modulosAtivosDaOrg } from "@/lib/clinica/modulos/server";
import { can } from "@/lib/clinica/permissoes";

import { EstoqueClient } from "./_client";

export const dynamic = "force-dynamic";

/** Estoque da clínica (Fase 4a — migration 0240). Org sem o módulo: 404 (ADR-0003). */
export default async function EstoquePage() {
  const user = await requireAuth();
  const org = await resolveActiveOrg(user);
  if (!org) redirect("/app");
  const modulos = await modulosAtivosDaOrg(org.orgId);
  if (!temModulo(modulos, "clinica_estoque")) notFound();
  const ator = { role: org.role };
  const admin = user.is_platform_admin;
  return (
    <div className="flex h-full min-h-0 flex-col gap-4 p-4 md:p-6">
      <EstoqueClient
        pode={{
          receber: admin || can(ator, "estoque.receber"),
          ajustar: admin || can(ator, "estoque.ajustar"),
          ficha: admin || can(ator, "estoque.ficha_tecnica"),
          compra: admin || can(ator, "estoque.compra"),
          niveis: admin || can(ator, "estoque.niveis"),
          inventario: admin || can(ator, "estoque.inventario"),
          contar: admin || can(ator, "estoque.contar"),
          // O cadastro de produtos mora no Catálogo, que hoje é tela do módulo de pacotes.
          catalogo: temModulo(modulos, "clinica_pacotes") && (admin || can(ator, "catalogo.editar")),
        }}
      />
    </div>
  );
}
