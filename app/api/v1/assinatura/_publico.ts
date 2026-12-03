/**
 * Utilitários das rotas PÚBLICAS da assinatura (sem sessão; ADR-0006).
 *
 * - IP do cliente: primeiro valor de `x-forwarded-for` (o Traefik da VPS o
 *   preenche); serve de evidência e de chave do limite.
 * - Limite por IP E por link (Upstash, com fallback em memória): segura força
 *   bruta e varredura de tokens. As tentativas de CPF ficam ainda limitadas no
 *   banco (5 por link).
 * - Toda resposta sai com `no-store` e `X-Robots-Tag: noindex`.
 */
import { NextResponse } from "next/server";

import { checkRateLimit } from "@/lib/ai/dispatcher/rate-limit";
import { sha256 } from "@/lib/clinica/assinatura/server";

export const CABECALHOS_PUBLICOS = {
  "Cache-Control": "no-store",
  "X-Robots-Tag": "noindex, nofollow",
  "Referrer-Policy": "no-referrer",
} as const;

export function ipDe(req: Request): string {
  const xff = req.headers.get("x-forwarded-for");
  const primeiro = xff?.split(",")[0]?.trim();
  return primeiro || req.headers.get("x-real-ip") || "desconhecido";
}

export function json(corpo: unknown, status = 200): NextResponse {
  return NextResponse.json(corpo, { status, headers: CABECALHOS_PUBLICOS });
}

export function erro(code: string, message: string, status: number): NextResponse {
  return json({ error: { code, message } }, status);
}

/**
 * `null` = pode seguir; senão a resposta 429. O token entra hasheado na chave
 * (nunca em claro no Redis).
 */
export async function limitar(req: Request, token: string, acao: string, porMinuto: number): Promise<NextResponse | null> {
  const ip = ipDe(req);
  const [porIp, porLink] = await Promise.all([
    checkRateLimit(`assinatura:ip:${ip}`, 60, 60),
    checkRateLimit(`assinatura:${acao}:${sha256(token).slice(0, 32)}`, porMinuto, 60),
  ]);
  if (porIp.allowed && porLink.allowed) return null;
  return NextResponse.json(
    { error: { code: "rate_limited", message: "Muitas tentativas. Aguarde um minuto e tente de novo." } },
    { status: 429, headers: { ...CABECALHOS_PUBLICOS, "Retry-After": "60" } },
  );
}

export function pdf(bytes: Buffer, nome: string, inline: boolean): Response {
  return new Response(new Uint8Array(bytes), {
    status: 200,
    headers: {
      ...CABECALHOS_PUBLICOS,
      "Content-Type": "application/pdf",
      "Content-Disposition": `${inline ? "inline" : "attachment"}; filename="${nome}"`,
    },
  });
}
