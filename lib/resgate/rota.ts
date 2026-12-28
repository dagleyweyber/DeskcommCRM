/** A borda comum das rotas do Resgate: papel, chave da clínica, leitura do corpo e erro. */
import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { z } from "zod";

import { fail } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import type { AuditAction } from "@/lib/audit/actions";
import { requireRole } from "@/lib/auth/require-role";
import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";

import { RecusaDoResgate, chavesDoResgate, type ChavesDoResgate } from "./configuracao";

export interface ContextoDoResgate {
  admin: SupabaseClient;
  org: string;
  userId: string;
  role: string;
  requestId: string;
  chaves: ChavesDoResgate;
  registrar: (action: AuditAction, metadata?: Record<string, unknown>) => void;
}

export async function comResgate(
  papel: "manager" | "admin",
  acao: (ctx: ContextoDoResgate) => Promise<Response>,
): Promise<Response> {
  const requestId = randomUUID();
  const authz = await requireRole(papel, { requestId, resource: "resgate" });
  if (!authz.ok) return authz.response;
  const org = authz.org.orgId;
  try {
    const admin = createAdminClient();
    const { data, error } = await admin.from("organizations").select("settings").eq("id", org).maybeSingle();
    if (error) throw new Error(error.message);
    const chaves = chavesDoResgate(data?.settings);
    if (!chaves.habilitado) return fail("not_found", "O Resgate não está ligado nesta clínica.", 404, { requestId });
    return await acao({
      admin,
      org,
      userId: authz.user.id,
      role: authz.org.role,
      requestId,
      chaves,
      registrar: (action, metadata) =>
        void audit({
          action,
          actorUserId: authz.user.id,
          organizationId: org,
          resourceType: "resgate",
          resourceId: authz.org.orgId,
          requestId,
          metadata,
        }),
    });
  } catch (err) {
    if (err instanceof RecusaDoResgate) return fail("state_conflict", err.message, 409, { requestId });
    logger.error("[resgate] pedido falhou", { requestId, organization_id: org, error: (err as Error).message });
    return fail("internal_error", "Não foi possível concluir. Tente de novo.", 500, { requestId });
  }
}

/** Corpo validado, ou a primeira frase do problema já na resposta. */
export async function lerCorpo<S extends z.ZodType>(
  req: Request,
  schema: S,
  requestId: string,
): Promise<{ ok: true; corpo: z.infer<S> } | { ok: false; resposta: Response }> {
  const lido = schema.safeParse(await req.json().catch(() => null));
  if (lido.success) return { ok: true, corpo: lido.data };
  const frase = lido.error.issues.find((i) => i.code === "custom")?.message ?? "Confira os campos e tente de novo.";
  return { ok: false, resposta: fail("validation_failed", frase, 422, { requestId }) };
}
