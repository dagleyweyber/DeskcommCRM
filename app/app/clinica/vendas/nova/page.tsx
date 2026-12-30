import { notFound, redirect } from "next/navigation";

import { papelNoDominio } from "@/lib/auth/perfil-financeiro";
import { requireAuth, resolveActiveOrg } from "@/lib/auth/server";
import { temModulo } from "@/lib/clinica/modulos";
import { modulosAtivosDaOrg } from "@/lib/clinica/modulos/server";
import { can } from "@/lib/clinica/permissoes";

import { NovaVendaClient, type PapelVenda } from "./_client";

export const dynamic = "force-dynamic";

/**
 * Nova venda (Fase 2b). Porta: botão "Nova venda" na ficha do contato
 * (`?contato=<id>`) ou na lista de Vendas (aí a tela pede o cliente).
 */
export default async function NovaVendaPage({ searchParams }: { searchParams: Promise<{ contato?: string }> }) {
  const { contato } = await searchParams;
  const user = await requireAuth();
  const org = await resolveActiveOrg(user);
  if (!org) redirect("/app");
  const modulos = await modulosAtivosDaOrg(org.orgId);
  if (!temModulo(modulos, "clinica_pacotes")) notFound();
  if (!user.is_platform_admin && !can({ role: org.role }, "venda.criar")) redirect("/app/clinica/vendas");

  // Mesmo papel efetivo do banco (fn_clinica_exigir_acesso): admin da plataforma conta como dono.
  // Perfil Financeiro (0282) entra como gerente — mesma tradução de fn_clinica_exigir_acesso.
  const papelOrg = papelNoDominio(org.role, "clinica");
  const papel: PapelVenda = user.is_platform_admin || papelOrg === "admin" ? "admin" : papelOrg === "manager" ? "manager" : "agent";
  const contatoInicial = contato && /^[0-9a-f-]{36}$/i.test(contato) ? contato : null;

  return (
    <div className="flex h-full min-h-0 flex-col gap-4 p-4 md:p-6">
      <NovaVendaClient papel={papel} contatoInicial={contatoInicial} temEstoque={temModulo(modulos, "clinica_estoque")} />
    </div>
  );
}
