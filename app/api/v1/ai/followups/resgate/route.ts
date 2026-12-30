/**
 * GET /api/v1/ai/followups/resgate (gerente) — quantas pessoas há em cada caso do
 * Resgate e quantas ficam de fora. Só leitura; exige a chave da clínica ligada.
 */
import { randomUUID } from "node:crypto";

import { fail, ok } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import { logger } from "@/lib/logger";
import { lerResgateHabilitado, lerResumo } from "@/lib/resgate/selecao";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

export async function GET(): Promise<Response> {
  const requestId = randomUUID();
  const authz = await requireRole("manager", { requestId, resource: "resgate" });
  if (!authz.ok) return authz.response;
  try {
    const admin = createAdminClient();
    if (!(await lerResgateHabilitado(admin, authz.org.orgId))) {
      return fail("not_found", "O Resgate não está ligado nesta clínica.", 404, { requestId });
    }
    return ok(await lerResumo(admin, authz.org.orgId), { requestId });
  } catch (err) {
    logger.error("[resgate] resumo falhou", { requestId, error: (err as Error).message });
    return fail("internal_error", "Não foi possível ler o Resgate.", 500, { requestId });
  }
}
