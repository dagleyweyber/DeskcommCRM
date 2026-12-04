/**
 * Paths that bypass auth check in middleware.
 * Match precedence: array order. First match wins.
 */
export const PUBLIC_PATHS: RegExp[] = [
  /^\/$/,
  /^\/login(\/.*)?$/,
  /^\/signup$/,
  /^\/auth\/confirm$/,
  /^\/403$/,
  /^\/admin\/forbidden$/,
  /^\/404$/,
  /^\/500$/,
  /^\/503$/,
  /^\/api\/v1\/health$/,
  // Versão no ar (constante do build, sem I/O): a aba precisa saber que o CRM
  // mudou mesmo se a sessão dela tiver vencido. Ver app/api/v1/versao/route.ts.
  /^\/api\/v1\/versao$/,
  /^\/api\/v1\/webhooks\//,
  /^\/api\/v1\/cron\//,
  // Heartbeat do agente do host (bearer INTERNAL_SECRET/INTERNAL_CRON_SECRET,
  // checado dentro da própria rota) — sem cookie de sessão, igual /cron/.
  /^\/api\/v1\/system\/agent$/,
  /^\/api\/internal\//,
  /^\/api\/mcp(\/.*)?$/,
  /^\/_next\//,
  /^\/favicon\.ico$/,
  /^\/team\/accept-invite\/.+$/,
  // Botão de link da campanha (app/l/[codigo]): quem clica é o paciente, sem sessão.
  /^\/l\/[A-Za-z0-9]+$/,
  // Assinatura do contrato (Módulos Clínica, ADR-0006): quem assina é o cliente,
  // sem sessão. O token (43 chars base64url) é a credencial; as rotas conferem o
  // hash no banco e têm limite por IP. Formato exato — nada de sub-path livre.
  /^\/assinar\/[A-Za-z0-9_-]{43}$/,
  /^\/api\/v1\/assinatura\/[A-Za-z0-9_-]{43}(\/(pdf|pdf-assinado|documento|confirmacao|assinar))?$/,
  // Verificação pública de contrato assinado (código de 12 hex ou upload do PDF).
  /^\/verificar(\/[0-9A-F]{12})?$/,
  /^\/api\/v1\/verificar$/,
  /^\/account-suspended$/,
];

export function isPublicPath(pathname: string): boolean {
  return PUBLIC_PATHS.some((re) => re.test(pathname));
}
