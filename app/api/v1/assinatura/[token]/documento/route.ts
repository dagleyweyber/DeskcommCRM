/**
 * POST /api/v1/assinatura/[token]/documento — confere CPF e nascimento com o
 * cadastro. O CPF vira HMAC aqui e só o hash vai ao banco; 5 tentativas por link.
 */
import { conferirDocumentoSchema } from "@/lib/clinica/assinatura";
import { conferirDocumentoDoLink } from "@/lib/clinica/assinatura/server";
import { cpfCifragemDisponivel } from "@/lib/contacts/cpf";
import { createAdminClient } from "@/lib/supabase/admin";

import { erro, json, limitar } from "../../_publico";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function POST(req: Request, { params }: { params: Promise<{ token: string }> }): Promise<Response> {
  const { token } = await params;
  const bloqueio = await limitar(req, token, "documento", 6);
  if (bloqueio) return bloqueio;
  if (!cpfCifragemDisponivel()) return erro("unavailable", "Assinatura indisponível no momento.", 503);

  const corpo = conferirDocumentoSchema.safeParse(await req.json().catch(() => null));
  if (!corpo.success) return erro("validation_failed", "Confira o CPF e a data de nascimento.", 422);

  const r = await conferirDocumentoDoLink(createAdminClient(), token, corpo.data.cpf, corpo.data.nascimento);
  if (!r.ok) return erro("internal_error", "Não foi possível conferir agora. Tente de novo.", 500);
  return json({ data: r.data });
}
