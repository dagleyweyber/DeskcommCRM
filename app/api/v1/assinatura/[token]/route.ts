/**
 * GET /api/v1/assinatura/[token] — o estado do link para a página pública.
 * Sem sessão; o token é a credencial (o banco só tem o hash). Sem CPF na resposta.
 */
import { visaoDoLink } from "@/lib/clinica/assinatura/server";
import { createAdminClient } from "@/lib/supabase/admin";

import { erro, json, limitar } from "../_publico";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(req: Request, { params }: { params: Promise<{ token: string }> }): Promise<Response> {
  const { token } = await params;
  const bloqueio = await limitar(req, token, "ver", 30);
  if (bloqueio) return bloqueio;

  const r = await visaoDoLink(createAdminClient(), token);
  if (!r.ok) return erro("internal_error", "Não foi possível abrir o contrato agora. Tente de novo.", 500);
  if (!r.data) return erro("not_found", "Este link não existe ou foi digitado errado.", 404);
  return json({ data: r.data });
}
