import { notFound, redirect } from "next/navigation";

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
  if (!org) redirect("/app");
  if (!temModulo(await modulosAtivosDaOrg(org.orgId), "financeiro")) notFound();

  const admin = user.is_platform_admin || org.role === "admin";
  return {
    lancar: admin || org.role === "manager" || org.role === "agent",
    gerenciar: admin || org.role === "manager",
    importar: admin,
  };
}
