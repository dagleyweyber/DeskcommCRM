import { notFound, redirect } from "next/navigation";

import { papelNoDominio } from "@/lib/auth/perfil-financeiro";
import { requireAuth, resolveActiveOrg } from "@/lib/auth/server";
import { temModulo } from "@/lib/clinica/modulos";
import { modulosAtivosDaOrg } from "@/lib/clinica/modulos/server";

/** O que a tela mostra como botão. Quem decide de verdade é fn_fin_exigir_acesso. */
export interface PodeFinanceiro {
  lancar: boolean;
  gerenciar: boolean;
  importar: boolean;
}

/** Gate das páginas /app/financeiro/*: sessão, org ativa e módulo contratado. */
export async function exigirPaginaFinanceiro(): Promise<PodeFinanceiro> {
  const user = await requireAuth();
  const org = await resolveActiveOrg(user);
  // O perfil Financeiro sem empresa não volta para /app: o proxy o mandaria de
  // novo para cá (laço). Vai para a página de acesso negado.
  if (!org) redirect(user.perfil_financeiro ? "/403" : "/app");
  const modulos = await modulosAtivosDaOrg(org.orgId);
  if (!temModulo(modulos, "financeiro")) {
    // Unidade da rede sem o Financeiro contratado: o perfil cai na Clínica.
    if (user.perfil_financeiro && temModulo(modulos, "clinica_pacotes")) redirect("/app/clinica/vendas");
    notFound();
  }

  // Perfil Financeiro (0282) vale admin aqui — mesma tradução do banco.
  const papel = papelNoDominio(org.role, "financeiro");
  const admin = user.is_platform_admin || papel === "admin";
  return {
    lancar: admin || papel === "manager" || papel === "agent",
    gerenciar: admin || papel === "manager",
    importar: admin,
  };
}
