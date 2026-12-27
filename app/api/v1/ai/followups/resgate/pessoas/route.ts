/**
 * GET /api/v1/ai/followups/resgate/pessoas?grupo=&cursor= (gerente) — a lista de
 * pessoas de um grupo, 50 por vez. Só leitura; exige a chave da clínica ligada.
 */
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";

import { fail, ok } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import { logger } from "@/lib/logger";
import { lerCursor, lerPessoas, lerResgateHabilitado, pedidoDePessoasSchema } from "@/lib/resgate/selecao";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest): Promise<Response> {
  const requestId = randomUUID();
  const authz = await requireRole("manager", { requestId, resource: "resgate" });
  if (!authz.ok) return authz.response;

  const pedido = pedidoDePessoasSchema.safeParse(Object.fromEntries(new URL(req.url).searchParams));
  if (!pedido.success) return fail("validation_failed", "Pedido inválido.", 422, { requestId });
  const cursor = pedido.data.cursor ? lerCursor(pedido.data.cursor) : null;
  if (pedido.data.cursor && !cursor) return fail("validation_failed", "Página inválida.", 422, { requestId });

  try {
    const admin = createAdminClient();
    if (!(await lerResgateHabilitado(admin, authz.org.orgId))) {
      return fail("not_found", "O Resgate não está ligado nesta clínica.", 404, { requestId });
    }
    return ok(await lerPessoas(admin, authz.org.orgId, pedido.data.grupo, cursor), { requestId });
  } catch (err) {
    logger.error("[resgate] lista falhou", { requestId, error: (err as Error).message });
    return fail("internal_error", "Não foi possível ler a lista.", 500, { requestId });
  }
}
