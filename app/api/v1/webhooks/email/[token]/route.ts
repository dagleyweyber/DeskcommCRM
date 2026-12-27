/**
 * POST /api/v1/webhooks/email/[token] — aviso de marketing da Brevo.
 *
 * O CRM cria este aviso na Brevo ao conectar (eventos listAddition, contactUpdated,
 * unsubscribed, hardBounce, spam), com `auth: bearer <token>`. Duas travas: o
 * caminho acha a conexão e o token (guardado só como hash) prova que é a Brevo.
 *
 * Responde 200 rápido sempre que a origem é válida: entrada em lista só marca
 * `sync_pedido_em` (o cron lê o contato inteiro); descadastro/bounce/spam revogam o
 * consentimento de e-mail na hora. Ver `lib/email-marketing/aviso.ts`.
 */
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";

import { fail, ok } from "@/lib/api/wrappers";
import { checkRateLimit } from "@/lib/ai/dispatcher/rate-limit";
import { marcarSemPermissao, tokenConfere } from "@/lib/email-marketing/aviso";
import { classificarEvento } from "@/lib/email-marketing/traduzir";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

interface RouteCtx {
  params: Promise<{ token: string }>;
}

const LIMITE_POR_MINUTO = 600;

export async function POST(req: NextRequest, ctx: RouteCtx): Promise<Response> {
  const requestId = randomUUID();
  const { token } = await ctx.params;
  if (!token || token.length < 16) return fail("not_found", "unknown webhook token", 404, { requestId });

  const admin = createAdminClient();
  const { data: conexao, error } = await admin
    .from("email_marketing_conexoes")
    .select("id, organization_id, webhook_token_hash, sync_pedido_em")
    .eq("webhook_path_token", token)
    .maybeSingle();
  if (error) return fail("internal_error", "erro ao ler a conexão", 500, { requestId });
  if (!conexao) return fail("not_found", "unknown webhook token", 404, { requestId });
  if (!tokenConfere(req.headers.get("authorization"), conexao.webhook_token_hash as string | null)) {
    return fail("unauthenticated", "invalid_token", 401, { requestId });
  }

  let corpo: unknown;
  try {
    corpo = JSON.parse((await req.text()) || "null");
  } catch {
    return fail("invalid_request", "invalid_json", 400, { requestId });
  }
  const eventos = (Array.isArray(corpo) ? corpo : [corpo]).filter(
    (e): e is Record<string, unknown> => Boolean(e) && typeof e === "object",
  );

  // Importação em massa na Brevo dispara um aviso por contato. Passou do limite: a
  // consulta periódica cobre; responde 200 para a Brevo não reenviar à toa.
  const rl = await checkRateLimit(`webhook_email:${conexao.id}`, LIMITE_POR_MINUTO, 60);
  const orgId = conexao.organization_id as string;

  let pedir = false;
  let revogados = 0;
  for (const e of eventos) {
    const tipo = classificarEvento(e.event);
    if (tipo === "pedir_sincronizacao") pedir = true;
    else if (tipo === "sem_permissao" && rl.allowed && typeof e.email === "string") {
      revogados += await marcarSemPermissao(admin, orgId, e.email, String(e.event));
    }
  }

  if (pedir && !conexao.sync_pedido_em) {
    await admin
      .from("email_marketing_conexoes")
      .update({ sync_pedido_em: new Date().toISOString() })
      .eq("id", conexao.id as string)
      .is("sync_pedido_em", null);
  }

  return ok({ recebidos: eventos.length, sincronizacao_pedida: pedir, sem_permissao: revogados }, { requestId });
}
