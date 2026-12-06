/**
 * GET/POST /api/v1/cron/clinica-pacotes — vencimento e avisos do pacote do
 * cliente (Módulos Clínica, Fase 3c; migration 0239).
 *
 * De hora em hora, para cada organização com o módulo `clinica_pacotes` ATIVO:
 * expira o que venceu (livro-razão, R-PAC-08) e, se a clínica ligou os avisos,
 * manda os de "vencendo" e "saldo parado" dentro do horário comercial dela.
 * Ver `lib/clinica/pacotes/avisos.ts`.
 *
 * Uma clínica que falha não derruba as outras: o erro vai para o log com a org
 * e a passada segue. Auth: mesmo contrato dos demais crons (Bearer
 * INTERNAL_CRON_SECRET | INTERNAL_SECRET, fail-closed). Agendada no `scheduler`
 * (`docker/scheduler/entrypoint.sh`) — `tests/unit/cron-routes-scheduled.test.ts`
 * reprova rota sem agendamento.
 */
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";

import { fail, ok } from "@/lib/api/wrappers";
import { passadaDeVencimento } from "@/lib/clinica/pacotes/server";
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
  // Quem contratou o módulo — a trava 4 do ADR-0003 (todo cron filtra orgs com
  // o módulo ativo). As funções do banco conferem de novo.
  const { data: mods, error } = await admin
    .from("organization_modules")
    .select("organization_id")
    .eq("module", "clinica_pacotes")
    .eq("status", "active");
  if (error) {
    logger.error("[cron/clinica-pacotes] não listou as clínicas", { requestId, error: error.message });
    return fail("internal_error", "Failed to list organizations.", 500, { requestId });
  }

  const orgs = ((mods ?? []) as Array<{ organization_id: string }>).map((m) => m.organization_id);
  let expirados = 0;
  let enviados = 0;
  let falharam = 0;
  let pulados = 0;
  const comErro: string[] = [];

  for (const orgId of orgs) {
    try {
      const r = await passadaDeVencimento(admin, orgId);
      expirados += r.expirados;
      enviados += r.avisos.enviados;
      falharam += r.avisos.falharam;
      pulados += r.avisos.pulados;
    } catch (e) {
      comErro.push(orgId);
      logger.error("[cron/clinica-pacotes] passada falhou", {
        requestId,
        organization_id: orgId,
        error: e instanceof Error ? e.message : String(e),
      });
    }
  }

  return ok(
    { clinicas: orgs.length, expirados, avisos: { enviados, falharam, pulados }, com_erro: comErro.length },
    { requestId },
  );
}

export const GET = handle;
export const POST = handle;
