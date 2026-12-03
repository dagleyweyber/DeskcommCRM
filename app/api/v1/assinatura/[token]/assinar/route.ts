/**
 * POST /api/v1/assinatura/[token]/assinar — o aceite. O banco confere as etapas,
 * a cláusula EXATA e o hash do PDF que a página mostrou; grava IP e navegador.
 * Depois o servidor monta o PDF final (original + relatório) e manda a cópia.
 */
import { assinarSchema } from "@/lib/clinica/assinatura";
import { assinarPeloLink } from "@/lib/clinica/assinatura/server";
import { createAdminClient } from "@/lib/supabase/admin";

import { erro, ipDe, json, limitar } from "../../_publico";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const MENSAGENS: Record<string, [number, string]> = {
  clinica_link_invalido: [410, "Este link não está mais válido. Peça um novo à clínica."],
  clinica_assinatura_etapa_pendente: [409, "Confirme seus dados e o WhatsApp antes de assinar."],
  clinica_assinatura_aceite_divergente: [409, "O texto do aceite mudou. Recarregue a página."],
  clinica_assinatura_documento_divergente: [409, "O contrato mudou desde que você abriu. Recarregue a página."],
};

export async function POST(req: Request, { params }: { params: Promise<{ token: string }> }): Promise<Response> {
  const { token } = await params;
  const bloqueio = await limitar(req, token, "assinar", 5);
  if (bloqueio) return bloqueio;

  const corpo = assinarSchema.safeParse(await req.json().catch(() => null));
  if (!corpo.success) return erro("validation_failed", "Marque que concorda com o aceite para assinar.", 422);

  const r = await assinarPeloLink(createAdminClient(), token, {
    aceite: corpo.data.aceite_texto,
    documentoSha256: corpo.data.documento_sha256,
    ip: ipDe(req),
    userAgent: req.headers.get("user-agent") ?? "",
  });
  if (!r.ok) {
    const [status, msg] = MENSAGENS[r.error.message?.trim() ?? ""] ?? [500, "Não foi possível assinar agora. Tente de novo."];
    return erro(status === 500 ? "internal_error" : "state_conflict", msg, status);
  }
  return json({ data: r.data });
}
