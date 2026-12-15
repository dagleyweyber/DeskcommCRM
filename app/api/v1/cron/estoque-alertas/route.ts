/**
 * GET/POST /api/v1/cron/estoque-alertas — alertas de estoque da clínica
 * (Módulos Clínica, Fase 4d; migration 0245).
 *
 * De 10 em 10 minutos, para cada organização com o módulo `clinica_estoque`
 * ATIVO: abre na Central o aviso de produto abaixo do mínimo (R-EST-10, uma vez
 * por cruzamento) e de lote vencendo/vencido (R-EST-05), e fecha os que deixaram
 * de valer. Ver `lib/clinica/estoque/alertas.ts`.
 *
 * Uma clínica que falha não derruba as outras: o erro vai para o log com a org
 * e a passada segue. Auth: mesmo contrato dos demais crons (Bearer
 * INTERNAL_CRON_SECRET | INTERNAL_SECRET, fail-closed). Agendada no `scheduler`
 * (`docker/scheduler/entrypoint.sh`).
 */
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";

import { fail, ok } from "@/lib/api/wrappers";
import { passadaDeAlertas } from "@/lib/clinica/estoque/server";
import { env } from "@/lib/env";
import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

async function handle(req: NextRequest): Promise<Response> {
  const requestId = randomUUID();

  const auth = req.headers.get("authorization") ?? "";
  const provided = auth.startsWith("Bearer ") ? auth.slice("Bearer ".length).trim() : "";
  const accepted = [env.INTERNAL_CRON_SECRET, env.INTERNAL_SECRET].filter(Boolean);
  if (accepted.length === 0 || !provided || !accepted.includes(provided)) {
    return fail("forbidden", "Cron secret missing or invalid.", 403, { requestId });
  }

  const admin = createAdminClient();
  // Trava 4 do ADR-0003: o cron só olha quem contratou o módulo. A função do
  // banco confere de novo.
  const { data: mods, error } = await admin
    .from("organization_modules")
    .select("organization_id")
    .eq("module", "clinica_estoque")
    .eq("status", "active");
  if (error) {
    logger.error("[cron/estoque-alertas] não listou as clínicas", { requestId, error: error.message });
    return fail("internal_error", "Failed to list organizations.", 500, { requestId });
  }

  const orgs = ((mods ?? []) as Array<{ organization_id: string }>).map((m) => m.organization_id);
  let abertos = 0;
  let resolvidos = 0;
  const comErro: string[] = [];

  for (const orgId of orgs) {
    try {
      const r = await passadaDeAlertas(admin, orgId);
      abertos += r.abertos;
      resolvidos += r.resolvidos;
    } catch (e) {
      comErro.push(orgId);
      logger.error("[cron/estoque-alertas] passada falhou", {
        requestId,
        organization_id: orgId,
        error: e instanceof Error ? e.message : String(e),
      });
    }
  }

  return ok({ clinicas: orgs.length, abertos, resolvidos, com_erro: comErro.length }, { requestId });
}

export const GET = handle;
export const POST = handle;
