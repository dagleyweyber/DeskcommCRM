/**
 * GET /api/v1/tags (gerente) — todas as tags em uso na empresa, com quantos
 * contatos/negócios/conversas têm cada uma, as parecidas e onde aparecem em
 * configurações. Tela: /app/settings/tags (migration 0264).
 */
import { randomUUID } from "node:crypto";

import { fail, ok } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";
import { lerTagsDaTela } from "@/lib/tags/gestao-server";

export const dynamic = "force-dynamic";

export async function GET(): Promise<Response> {
  const requestId = randomUUID();
  const authz = await requireRole("manager", { requestId, resource: "tags" });
  if (!authz.ok) return authz.response;
  try {
    return ok({ tags: await lerTagsDaTela(createAdminClient(), authz.org.orgId) }, { requestId });
  } catch (err) {
    logger.error("[tags] leitura falhou", { requestId, error: (err as Error).message });
    return fail("internal_error", "Não foi possível ler as tags.", 500, { requestId });
  }
}
