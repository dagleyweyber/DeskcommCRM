/**
 * GET/POST /api/v1/cron/financeiro-recorrencias — gera os lançamentos das
 * despesas/receitas recorrentes do mês corrente e do seguinte.
 *
 * Diária e idempotente (a chave é recorrência + ano-mês): rodar de novo não
 * duplica, e uma recorrência criada hoje entra sem esperar o dia 1. O mês
 * seguinte já gerado é o que faz o Fluxo de caixa mostrar a previsão.
 * A função do banco só gera para org com o módulo 'financeiro' ativo.
 *
 * Auth: Bearer INTERNAL_CRON_SECRET | INTERNAL_SECRET (fail-closed). Agendada no
 * `scheduler` (`docker/scheduler/entrypoint.sh`).
 */
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";

import { fail, ok } from "@/lib/api/wrappers";
import { env } from "@/lib/env";
import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

function anoMesBrasil(deslocamento: number): { ano: number; mes: number } {
  const [ano, mes] = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Sao_Paulo",
    year: "numeric",
    month: "2-digit",
  })
    .format(new Date())
    .split("-")
    .map(Number) as [number, number];
  const zeroBased = mes - 1 + deslocamento;
  return { ano: ano + Math.floor(zeroBased / 12), mes: (zeroBased % 12) + 1 };
}

async function handle(req: NextRequest): Promise<Response> {
  const requestId = randomUUID();

  const auth = req.headers.get("authorization") ?? "";
  const provided = auth.startsWith("Bearer ") ? auth.slice("Bearer ".length).trim() : "";
  const accepted = [env.INTERNAL_CRON_SECRET, env.INTERNAL_SECRET].filter(Boolean);
  if (accepted.length === 0 || !provided || !accepted.includes(provided)) {
    return fail("forbidden", "Cron secret missing or invalid.", 403, { requestId });
  }

  const admin = createAdminClient();
  const resultado: Array<{ ano: number; mes: number; gerados: number; duplicados: number }> = [];

  for (const deslocamento of [0, 1]) {
    const { ano, mes } = anoMesBrasil(deslocamento);
    const { data, error } = await admin.rpc("fn_fin_gerar_recorrencias_mes", { p_ano: ano, p_mes: mes });
    if (error) {
      logger.error("[cron/financeiro-recorrencias] falhou", { requestId, ano, mes, error: error.message });
      return fail("internal_error", "Failed to generate recurring entries.", 500, { requestId });
    }
    const r = data as { gerados: number; duplicados: number };
    resultado.push({ ano, mes, gerados: r.gerados, duplicados: r.duplicados });
  }

  return ok({ meses: resultado }, { requestId });
}

export const GET = handle;
export const POST = handle;
