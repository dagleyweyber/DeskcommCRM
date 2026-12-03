/** GET /api/v1/assinatura/[token]/pdf — o contrato para ler (hash conferido na leitura). */
import { pdfOriginalDoLink } from "@/lib/clinica/assinatura/server";
import { createAdminClient } from "@/lib/supabase/admin";

import { erro, limitar, pdf } from "../../_publico";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(req: Request, { params }: { params: Promise<{ token: string }> }): Promise<Response> {
  const { token } = await params;
  const bloqueio = await limitar(req, token, "pdf", 20);
  if (bloqueio) return bloqueio;

  const bytes = await pdfOriginalDoLink(createAdminClient(), token);
  if (!bytes) return erro("not_found", "Contrato indisponível neste link.", 404);
  return pdf(bytes, "contrato.pdf", true);
}
