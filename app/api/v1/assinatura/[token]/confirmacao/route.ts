/**
 * POST /api/v1/assinatura/[token]/confirmacao — gera (uma vez) o código que o
 *      CLIENTE manda do WhatsApp dele, e o link wa.me já preenchido.
 * GET  /api/v1/assinatura/[token]/confirmacao — a página pergunta se a mensagem
 *      chegou; quem procura é o banco (mensagem recebida, na conversa do pedido).
 */
import { checarConfirmacaoDoLink, pedirConfirmacaoDoLink } from "@/lib/clinica/assinatura/server";
import { createAdminClient } from "@/lib/supabase/admin";

import { erro, json, limitar } from "../../_publico";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type Ctx = { params: Promise<{ token: string }> };

export async function POST(req: Request, { params }: Ctx): Promise<Response> {
  const { token } = await params;
  const bloqueio = await limitar(req, token, "pedir", 10);
  if (bloqueio) return bloqueio;

  const r = await pedirConfirmacaoDoLink(createAdminClient(), token);
  if (!r.ok) return erro("internal_error", "Não foi possível gerar o código agora. Tente de novo.", 500);
  return json({ data: r.data });
}

export async function GET(req: Request, { params }: Ctx): Promise<Response> {
  const { token } = await params;
  // A página consulta a cada poucos segundos enquanto espera a mensagem.
  const bloqueio = await limitar(req, token, "checar", 40);
  if (bloqueio) return bloqueio;

  const r = await checarConfirmacaoDoLink(createAdminClient(), token);
  if (!r.ok) return erro("internal_error", "Não foi possível conferir agora.", 500);
  return json({ data: r.data });
}
