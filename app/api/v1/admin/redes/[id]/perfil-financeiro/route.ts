/**
 * Perfil Financeiro da rede (migration 0282) — conta EXCLUSIVA de quem cuida do
 * financeiro: gestão do Financeiro e da Clínica em todas as unidades da rede,
 * mais o consolidado; o resto do CRM fechado para ela.
 *
 * GET    /api/v1/admin/redes/[id]/perfil-financeiro — quem tem o perfil.
 * POST   /api/v1/admin/redes/[id]/perfil-financeiro { email, nome? } — dá o
 *        perfil. Sem conta, cria (confirmada, sem senha conhecida): a pessoa
 *        define a senha em "Esqueci minha senha" e cadastra a verificação em
 *        duas etapas no primeiro acesso (obrigatória para o perfil).
 * DELETE /api/v1/admin/redes/[id]/perfil-financeiro?user=<id> — tira.
 *
 * Só admin da plataforma (MFA). Auditado. Conta que já tem outro papel em
 * qualquer empresa é recusada: o perfil exige conta exclusiva.
 */
import { type NextRequest } from "next/server";
import { randomUUID } from "node:crypto";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import {
  atribuirPerfilFinanceiro,
  pessoasComPerfil,
  revogarPerfilFinanceiro,
  type ErroPerfil,
} from "@/lib/auth/perfil-financeiro-admin";
import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";

import { exigirAdminDaPlataforma } from "../../../_rede-comum";

export const dynamic = "force-dynamic";

const corpoSchema = z.object({
  email: z.email().max(254),
  nome: z.string().trim().max(120).optional(),
});

function falha(erro: ErroPerfil, requestId: string, detalhe?: string): Response {
  switch (erro) {
    case "conta_em_uso":
      return fail(
        "state_conflict",
        "Este e-mail já é usado por alguém com outro papel no CRM. O perfil Financeiro precisa de uma conta exclusiva — use outro e-mail.",
        409,
        { requestId },
      );
    case "admin_plataforma":
      return fail("state_conflict", "Administrador da plataforma não recebe o perfil Financeiro.", 409, { requestId });
    case "rede_nao_encontrada":
      return fail("not_found", "Rede não encontrada.", 404, { requestId });
    default:
      logger.error("[perfil-financeiro] falha", { erro, detalhe, requestId });
      return fail("internal_error", "Não foi possível gravar. Tente de novo.", 500, { requestId });
  }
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

  const r = await pessoasComPerfil(createAdminClient(), rede.id);
  if (!r.ok) return falha("falha_banco", requestId, r.detalhe);
  return ok(r.data, { requestId });
}

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const requestId = randomUUID();
  const auth = await exigirAdminDaPlataforma(requestId);
  if (!auth.ok) return auth.response;
  const rede = await idDaRede(params, requestId);
  if (!rede.ok) return rede.response;
  const corpo = corpoSchema.safeParse(await req.json().catch(() => null));
  if (!corpo.success) return fail("validation_failed", "Informe um e-mail válido.", 400, { requestId });

  const r = await atribuirPerfilFinanceiro(createAdminClient(), {
    networkId: rede.id,
    email: corpo.data.email,
    nome: corpo.data.nome,
    atorId: auth.ctx.user.id,
  });
  if (!r.ok) return falha(r.erro, requestId, r.detalhe);

  if (!r.jaTinha) {
    void audit({
      action: "network.finance_profile_granted",
      actorUserId: auth.ctx.user.id,
      actingAsPlatformAdmin: true,
      bypassedRls: true,
      resourceType: "org_network",
      resourceId: rede.id,
      requestId,
      metadata: { user_id: r.userId, conta_criada: r.contaCriada, unidades: r.unidades },
    });
  }
  return ok(
    { user_id: r.userId, conta_criada: r.contaCriada, ja_tinha: r.jaTinha, unidades: r.unidades },
    { requestId, status: r.jaTinha ? 200 : 201 },
  );
}

export async function DELETE(req: NextRequest, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const requestId = randomUUID();
  const auth = await exigirAdminDaPlataforma(requestId);
  if (!auth.ok) return auth.response;
  const rede = await idDaRede(params, requestId);
  if (!rede.ok) return rede.response;
  const user = req.nextUrl.searchParams.get("user") ?? "";
  if (!z.uuid().safeParse(user).success) return fail("not_found", "Pessoa não encontrada.", 404, { requestId });

  const r = await revogarPerfilFinanceiro(createAdminClient(), {
    networkId: rede.id,
    userId: user,
    atorId: auth.ctx.user.id,
  });
  if (!r.ok) return falha(r.erro, requestId, r.detalhe);
  if (r.revogado) {
    void audit({
      action: "network.finance_profile_revoked",
      actorUserId: auth.ctx.user.id,
      actingAsPlatformAdmin: true,
      bypassedRls: true,
      resourceType: "org_network",
      resourceId: rede.id,
      requestId,
      metadata: { user_id: user, restantes: r.restantes, conta_desmarcada: r.contaDesmarcada },
    });
  }
  return ok(
    { revogado: r.revogado, restantes: r.restantes, conta_desmarcada: r.contaDesmarcada },
    { requestId },
  );
}
