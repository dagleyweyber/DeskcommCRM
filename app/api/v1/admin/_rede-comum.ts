/**
 * Peças comuns das rotas /api/v1/admin/redes/* (rede de franquia, migration 0252).
 */
import { fail } from "@/lib/api/wrappers";
import { requirePlatformAdmin, type PlatformAdminContext } from "@/lib/auth/requirePlatformAdmin";
import { MENSAGENS_REDE } from "@/lib/rede";
import { mensagemDaRede } from "@/lib/rede/server";

export async function exigirAdminDaPlataforma(
  requestId: string,
): Promise<{ ok: true; ctx: PlatformAdminContext } | { ok: false; response: Response }> {
  try {
    return { ok: true, ctx: await requirePlatformAdmin() };
  } catch {
    return { ok: false, response: fail("forbidden", "Platform admin required", 403, { requestId }) };
  }
}

/** Erro do banco → resposta com a mensagem pt-BR da regra que barrou. */
export function falhaDaRede(error: { code?: string; message?: string; details?: string }, requestId: string): Response {
  const mensagem = mensagemDaRede(error, MENSAGENS_REDE);
  if (error.code === "23505" || error.code === "55000") return fail("state_conflict", mensagem, 409, { requestId });
  if (error.code === "P0002") return fail("not_found", mensagem, 404, { requestId });
  if (error.code === "23514") return fail("validation_failed", mensagem, 422, { requestId });
  return fail("internal_error", "Não foi possível gravar. Tente de novo.", 500, { requestId });
}
