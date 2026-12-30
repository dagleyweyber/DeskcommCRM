/**
 * GET/POST /api/v1/cron/resgate-dispatch — manda o próximo lote do Resgate, a cada minuto
 * (docker/scheduler/entrypoint.sh). A regra vive em lib/resgate/despacho.ts; aqui é só a borda.
 * Sem caso ativo em nenhuma clínica, não faz nada.
 *
 * Auth: a mesma dos demais crons (Bearer INTERNAL_CRON_SECRET/INTERNAL_SECRET, fail-closed).
 */
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";

import { fail, ok } from "@/lib/api/wrappers";
import { dispatchResgateTick } from "@/lib/resgate/despacho";
import { env } from "@/lib/env";
import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

async function handle(req: NextRequest): Promise<Response> {
  const requestId = randomUUID();
  const provided = req.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ?? null;
  const accepted = [env.INTERNAL_CRON_SECRET, env.INTERNAL_SECRET].filter(Boolean);
  if (accepted.length === 0 || !provided || !accepted.includes(provided)) {
    return fail("forbidden", "Cron secret missing or invalid.", 403, { requestId });
  }

  try {
    const resumo = await dispatchResgateTick(createAdminClient());
    return ok(resumo, { requestId });
  } catch (err) {
    logger.error("[cron/resgate-dispatch] tick falhou", {
      detail: err instanceof Error ? err.message : String(err),
      requestId,
    });
    return fail("internal_error", err instanceof Error ? err.message : "dispatch_failed", 500, {
      requestId,
    });
  }
}

export async function GET(req: NextRequest): Promise<Response> {
  return handle(req);
}

export async function POST(req: NextRequest): Promise<Response> {
  return handle(req);
}
