/**
 * GET /api/v1/verificar?codigo=XXXXXXXXXXXX | ?sha256=<hex> — verificação
 * pública de contrato assinado. Mostra só o mínimo (clínica, código, data).
 * O PDF nunca sai do navegador: quem verifica por arquivo manda só o hash.
 */
import { checkRateLimit } from "@/lib/ai/dispatcher/rate-limit";
import { verificarDocumento } from "@/lib/clinica/assinatura/server";
import { createAdminClient } from "@/lib/supabase/admin";

import { CABECALHOS_PUBLICOS, erro, ipDe, json } from "../assinatura/_publico";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(req: Request): Promise<Response> {
  const lim = await checkRateLimit(`verificar:ip:${ipDe(req)}`, 20, 60);
  if (!lim.allowed) {
    return new Response(JSON.stringify({ error: { code: "rate_limited", message: "Muitas consultas. Aguarde um minuto." } }), {
      status: 429,
      headers: { ...CABECALHOS_PUBLICOS, "Content-Type": "application/json", "Retry-After": "60" },
    });
  }
  const q = new URL(req.url).searchParams;
  const codigo = q.get("codigo")?.trim().toUpperCase() ?? undefined;
  const sha256 = q.get("sha256")?.trim().toLowerCase() ?? undefined;
  if (!codigo && !sha256) return erro("validation_failed", "Informe o código ou o arquivo.", 422);
  return json({ data: await verificarDocumento(createAdminClient(), { codigo, sha256 }) });
}
