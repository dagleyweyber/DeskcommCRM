/**
 * POST /api/v1/conversations/[id]/responder-com-ia
 *
 * Pede ao agente que responda AGORA a última mensagem do cliente. A REGRA vive
 * em `lib/escalacao/responder-com-ia.ts` — esta rota só resolve autenticação,
 * org e a tradução do resultado para HTTP.
 *
 * Auth: cookie session, role >= agent. Audit: `ai.reply_requested_by_user`.
 */
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";

import { ok, fail } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import { pedirRespostaDaIA } from "@/lib/escalacao/responder-com-ia";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

interface RouteCtx {
  params: Promise<{ id: string }>;
}

/** Cada recusa em linguagem de quem atende — e o que fazer no lugar. */
const RECUSAS: Record<string, { status: number; code: string; mensagem: string }> = {
  conversation_not_found: { status: 404, code: "not_found", mensagem: "Conversa não encontrada." },
  conversa_encerrada: {
    status: 409,
    code: "state_conflict",
    mensagem: "A conversa está fechada. Reabra antes de pedir resposta da IA.",
  },
  conversa_de_grupo: {
    status: 409,
    code: "state_conflict",
    mensagem: "A IA não responde em grupos.",
  },
  contato_bloqueado: {
    status: 409,
    code: "state_conflict",
    mensagem: "Este contato pediu para não receber mensagens. A IA não vai escrever para ele.",
  },
  nada_para_responder: {
    status: 409,
    code: "state_conflict",
    mensagem: "A última mensagem já foi respondida — não há o que a IA responder agora.",
  },
  janela_fechada: {
    status: 409,
    code: "state_conflict",
    mensagem: "Passaram 24h desde a última mensagem do cliente. Nesse número só sai modelo aprovado.",
  },
  sem_agente_publicado: {
    status: 409,
    code: "state_conflict",
    mensagem: "Nenhum agente de IA está publicado para este número. Publique ou reative o agente.",
  },
  ja_em_andamento: {
    status: 409,
    code: "state_conflict",
    mensagem: "A IA já está preparando a resposta desta conversa.",
  },
  assignment_conflict: {
    status: 409,
    code: "state_conflict",
    mensagem: "Alguém assumiu esta conversa agora — recarregue e tente de novo.",
  },
};

export async function POST(_req: NextRequest, ctx: RouteCtx): Promise<Response> {
  const requestId = randomUUID();
  const { id } = await ctx.params;

  const authz = await requireRole("agent", { requestId, resource: "conversations" });
  if (!authz.ok) return authz.response;
  const { user: authUser, org: activeOrg } = authz;

  const resultado = await pedirRespostaDaIA(
    {
      supabase: await createClient(),
      admin: createAdminClient(),
      organizationId: activeOrg.orgId,
      actor: { type: "user", id: authUser.id, role: activeOrg.role },
      requestId,
    },
    { conversationId: id },
  );

  if (!resultado.ok) {
    const recusa = RECUSAS[resultado.motivo];
    if (recusa) {
      return fail(recusa.code, recusa.mensagem, recusa.status, {
        requestId,
        details: { motivo: resultado.motivo },
      });
    }
    return fail("internal_error", "Não foi possível acionar a IA agora — tente de novo.", 500, {
      requestId,
    });
  }

  return ok({ acionada: true, travas_soltas: resultado.travasSoltas }, { requestId });
}
