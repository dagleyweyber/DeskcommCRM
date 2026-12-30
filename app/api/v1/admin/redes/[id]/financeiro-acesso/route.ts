/**
 * Quem vê o financeiro CONSOLIDADO da rede (F5, migration 0281).
 *
 * GET    /api/v1/admin/redes/[id]/financeiro-acesso — quem tem acesso e quem
 *        pode receber (usuários ativos das empresas da rede).
 * POST   /api/v1/admin/redes/[id]/financeiro-acesso { user_id } — dá acesso.
 * DELETE /api/v1/admin/redes/[id]/financeiro-acesso?user=<id> — tira.
 *
 * Negado por padrão: estar na rede não dá acesso aos números das outras lojas.
 * Só admin da plataforma (MFA). Auditado. O acesso de quem deixar de ser
 * usuário de toda empresa da rede deixa de valer sozinho (checado no banco).
 */
import { type NextRequest } from "next/server";
import { randomUUID } from "node:crypto";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { createAdminClient } from "@/lib/supabase/admin";

import { exigirAdminDaPlataforma } from "../../../_rede-comum";

export const dynamic = "force-dynamic";

const MENSAGENS: Record<string, string> = {
  fin_rede_nao_encontrada: "Rede não encontrada.",
  fin_usuario_fora_da_rede: "Esta pessoa não é usuária ativa de nenhuma empresa da rede.",
};

function falha(error: { code?: string; message?: string }, requestId: string): Response {
  const mensagem = (error.message && MENSAGENS[error.message.trim()]) || "Não foi possível gravar. Tente de novo.";
  if (error.code === "P0002") return fail("not_found", mensagem, 404, { requestId });
  if (error.code === "22023") return fail("validation_failed", mensagem, 422, { requestId });
  return fail("internal_error", mensagem, 500, { requestId });
}

async function idDaRede(params: Promise<{ id: string }>, requestId: string) {
  const { id } = await params;
  return z.uuid().safeParse(id).success
    ? ({ ok: true, id } as const)
    : ({ ok: false, response: fail("not_found", "Rede não encontrada.", 404, { requestId }) } as const);
}

export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const requestId = randomUUID();
  const auth = await exigirAdminDaPlataforma(requestId);
  if (!auth.ok) return auth.response;
  const rede = await idDaRede(params, requestId);
  if (!rede.ok) return rede.response;

  const { data, error } = await createAdminClient().rpc("fn_fin_rede_acessos", { p_network: rede.id });
  if (error) return falha(error, requestId);
  return ok(data, { requestId });
}

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const requestId = randomUUID();
  const auth = await exigirAdminDaPlataforma(requestId);
  if (!auth.ok) return auth.response;
  const rede = await idDaRede(params, requestId);
  if (!rede.ok) return rede.response;
  const corpo = z.object({ user_id: z.uuid() }).safeParse(await req.json().catch(() => null));
  if (!corpo.success) return fail("validation_failed", "Escolha a pessoa.", 400, { requestId });

  const { data, error } = await createAdminClient().rpc("fn_fin_rede_conceder", {
    p_network: rede.id,
    p_user: corpo.data.user_id,
    p_ator: auth.ctx.user.id,
  });
  if (error) return falha(error, requestId);
  const r = data as { ja_tinha: boolean };
  if (!r.ja_tinha) {
    void audit({
      action: "network.finance_access_granted",
      actorUserId: auth.ctx.user.id,
      actingAsPlatformAdmin: true,
      bypassedRls: true,
      resourceType: "org_network",
      resourceId: rede.id,
      requestId,
      metadata: { user_id: corpo.data.user_id, acesso: "consolidado" },
    });
  }
  return ok(r, { requestId, status: r.ja_tinha ? 200 : 201 });
}

export async function DELETE(req: NextRequest, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const requestId = randomUUID();
  const auth = await exigirAdminDaPlataforma(requestId);
  if (!auth.ok) return auth.response;
  const rede = await idDaRede(params, requestId);
  if (!rede.ok) return rede.response;
  const user = req.nextUrl.searchParams.get("user") ?? "";
  if (!z.uuid().safeParse(user).success) return fail("not_found", "Pessoa não encontrada.", 404, { requestId });

  const { data, error } = await createAdminClient().rpc("fn_fin_rede_revogar", { p_network: rede.id, p_user: user });
  if (error) return falha(error, requestId);
  const r = data as { revogado: boolean };
  if (r.revogado) {
    void audit({
      action: "network.finance_access_revoked",
      actorUserId: auth.ctx.user.id,
      actingAsPlatformAdmin: true,
      bypassedRls: true,
      resourceType: "org_network",
      resourceId: rede.id,
      requestId,
      metadata: { user_id: user, acesso: "consolidado" },
    });
  }
  return ok(r, { requestId });
}
