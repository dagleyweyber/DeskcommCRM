/**
 * GET/POST /api/v1/cron/email-marketing — Brevo → CRM, a cada minuto.
 *
 * Só trabalha para a conexão que precisa: aviso da Brevo pendente (`sync_pedido_em`),
 * nunca sincronizada, ou parada há mais de 10 minutos (rede de segurança para aviso
 * perdido e para conta sem webhook). Conexão com chave recusada (`invalid`) fica de
 * fora até alguém colar uma chave nova.
 *
 * Auth: Bearer INTERNAL_CRON_SECRET|INTERNAL_SECRET (fail-closed), igual aos demais crons.
 */
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";

import { fail, ok } from "@/lib/api/wrappers";
import { COLUNAS_CONEXAO, sincronizarConexao, type Conexao } from "@/lib/email-marketing/sincronizar";
import { env } from "@/lib/env";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const ORCAMENTO_MS = 45_000;
const INTERVALO_DE_SEGURANCA_MS = 10 * 60_000;
const LIMITE_DE_CONEXOES = 20;

async function handle(req: NextRequest): Promise<Response> {
  const requestId = randomUUID();
  const auth = req.headers.get("authorization") ?? "";
  const provided = auth.startsWith("Bearer ") ? auth.slice("Bearer ".length).trim() : "";
  const accepted = [env.INTERNAL_CRON_SECRET, env.INTERNAL_SECRET].filter(Boolean);
  if (accepted.length === 0 || !provided || !accepted.includes(provided)) {
    return fail("forbidden", "Cron secret missing or invalid.", 403, { requestId });
  }

  const admin = createAdminClient();
  const corte = new Date(Date.now() - INTERVALO_DE_SEGURANCA_MS).toISOString();
  const { data, error } = await admin
    .from("email_marketing_conexoes")
    .select(COLUNAS_CONEXAO)
    .neq("status", "invalid")
    .or(`sync_pedido_em.not.is.null,last_sync_at.is.null,last_sync_at.lt.${corte}`)
    .order("last_sync_at", { ascending: true, nullsFirst: true })
    .limit(LIMITE_DE_CONEXOES);
  if (error) return fail("internal_error", "Falha ao listar as conexões.", 500, { requestId });

  const inicio = Date.now();
  const rodadas: { organization_id: string; ok: boolean; leads_criados: number; terminou: boolean }[] = [];
  for (const conexao of (data ?? []) as unknown as Conexao[]) {
    const resta = ORCAMENTO_MS - (Date.now() - inicio);
    if (resta < 5_000) break;
    const r = await sincronizarConexao(admin, conexao, { orcamentoMs: Math.min(resta, 30_000), requestId });
    rodadas.push({ organization_id: conexao.organization_id, ok: r.ok, leads_criados: r.contagem.leads_criados, terminou: r.terminou });
  }

  return ok({ sincronizadas: rodadas.length, pendentes: (data?.length ?? 0) - rodadas.length, rodadas }, { requestId });
}

export const GET = handle;
export const POST = handle;
