/**
 * Gate das rotas /api/v1/financeiro/* — sessão + módulo 'financeiro' + papel mínimo.
 *
 * Reutiliza o mesmo padrão de exigirClinica, adaptado para o módulo financeiro.
 * fn_fin_exigir_acesso no banco faz a checagem final; aqui só garantimos que a
 * rota responda 404 (módulo não contratado) ou 403 (papel insuficiente) antes de
 * chegar ao banco.
 */
import { fail } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { requireRole } from "@/lib/auth/require-role";
import type { ActiveOrg, AuthUser } from "@/lib/auth/types";
import { requireModule } from "@/lib/clinica/modulos/server";

export type GateFinanceiro =
  | { ok: true; user: AuthUser; org: ActiveOrg }
  | { ok: false; response: Response };

export async function exigirFinanceiro(opts: {
  requestId: string;
  recurso: string;
}): Promise<GateFinanceiro> {
  const authz = await requireRole("viewer", { requestId: opts.requestId, resource: opts.recurso });
  if (!authz.ok) return authz;

  const mod = await requireModule(authz.org.orgId, "financeiro", { requestId: opts.requestId });
  if (!mod.ok) return mod;

  return { ok: true, user: authz.user, org: authz.org };
}

export { falhaDoBanco } from "@/app/api/v1/clinica/_gate";
