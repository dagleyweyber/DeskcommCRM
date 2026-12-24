/**
 * Peças comuns das rotas /api/v1/admin/redes/* (rede de franquia, migrations 0252/0254).
 */
import { fail } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { convidarResponsavel, type ConviteDoResponsavel } from "@/lib/auth/convite-responsavel";
import { requirePlatformAdmin, type PlatformAdminContext } from "@/lib/auth/requirePlatformAdmin";
import { MENSAGENS_REDE } from "@/lib/rede";
import { mensagemDaRede, type CentralCriada } from "@/lib/rede/server";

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
  if (error.code === "23514" || error.code === "22023") return fail("validation_failed", mensagem, 422, { requestId });
  return fail("internal_error", "Não foi possível gravar. Tente de novo.", 500, { requestId });
}

/**
 * Depois que a 0254 criou a empresa da central: audita a criação da empresa e o
 * módulo ligado (as mesmas ações de /admin/tenants e /admin/tenants/[id]/modules)
 * e, se veio o e-mail do responsável, manda o convite de administrador.
 */
export async function registrarCentralCriada(input: {
  ctx: PlatformAdminContext;
  central: CentralCriada;
  nome: string;
  responsavelEmail?: string;
  requestId: string;
}): Promise<ConviteDoResponsavel | null> {
  const { ctx, central, nome, requestId } = input;
  const convite = input.responsavelEmail
    ? await convidarResponsavel({
        organizationId: central.organization_id,
        orgName: nome,
        email: input.responsavelEmail,
        inviterName: ctx.user.email ?? "Ads Pro Company",
        kind: "network_central_owner_invite",
      })
    : null;

  void audit({
    action: "tenant.created_by_platform_admin",
    actorUserId: ctx.user.id,
    actingAsPlatformAdmin: true,
    bypassedRls: true,
    organizationId: central.organization_id,
    resourceType: "organization",
    resourceId: central.organization_id,
    requestId,
    metadata: {
      slug: central.slug,
      display_name: nome,
      central_da_rede: true,
      network_id: central.network_id,
      owner_invite_id: convite?.invite_id ?? null,
      owner_invite_email_dispatched: convite?.email_dispatched ?? null,
      owner_invite_email_error: convite?.email_error ?? null,
    },
  });
  void audit({
    action: "module.activated",
    actorUserId: ctx.user.id,
    actingAsPlatformAdmin: true,
    bypassedRls: true,
    organizationId: central.organization_id,
    resourceType: "organization_module",
    resourceId: central.organization_id,
    requestId,
    metadata: {
      tenant_slug: central.slug,
      module: "clinica_estoque",
      previous_status: "not_contracted",
      new_status: "active",
      reason: "Central da rede (criada em /admin/redes).",
    },
  });
  return convite;
}

/** O que a tela mostra do convite (o link sempre volta — ver convite-responsavel). */
export function resumoDoConvite(c: ConviteDoResponsavel | null) {
  return c ? { email: c.email, email_dispatched: c.email_dispatched, accept_url: c.accept_url, expires_at: c.expires_at } : null;
}
