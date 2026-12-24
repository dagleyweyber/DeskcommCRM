/**
 * Equipe financeira da unidade (migration 0261) — só o dono.
 *   GET — membros da unidade e quem é do financeiro.
 *   PUT { user_id, financeiro } — põe/tira alguém da equipe.
 */
import { randomUUID } from "node:crypto";

import { ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { membroEquipeSchema } from "@/lib/clinica/conferencia";
import { MENSAGENS_CONFERENCIA, definirMembroEquipe, lerEquipe } from "@/lib/clinica/conferencia/server";
import { createClient } from "@/lib/supabase/server";

import { exigirClinica, falhaDoBanco, lerCorpo } from "../../_gate";

export const dynamic = "force-dynamic";

export async function GET(): Promise<Response> {
  const requestId = randomUUID();
  const gate = await exigirClinica({ acao: "pacote.ver", modulo: "clinica_pacotes", requestId, recurso: "clinica_financeiro_membros" });
  if (!gate.ok) return gate.response;
  const r = await lerEquipe(await createClient(), gate.org.orgId);
  if (!r.ok) return falhaDoBanco(r.error, requestId, MENSAGENS_CONFERENCIA);
  return ok(r.data, { requestId });
}

export async function PUT(req: Request): Promise<Response> {
  const requestId = randomUUID();
  const gate = await exigirClinica({ acao: "pacote.ver", modulo: "clinica_pacotes", requestId, recurso: "clinica_financeiro_membros" });
  if (!gate.ok) return gate.response;

  const corpo = await lerCorpo(membroEquipeSchema, req, requestId);
  if (!corpo.ok) return corpo.response;

  const r = await definirMembroEquipe(await createClient(), gate.org.orgId, corpo.data.user_id, corpo.data.financeiro);
  if (!r.ok) return falhaDoBanco(r.error, requestId, MENSAGENS_CONFERENCIA);

  await audit({
    action: "clinica_financeiro.member_set",
    organizationId: gate.org.orgId,
    actorUserId: gate.user.id,
    resourceType: "clinica_financeiro_membros",
    resourceId: corpo.data.user_id,
    requestId,
    metadata: { financeiro: corpo.data.financeiro },
  });
  return ok({ user_id: corpo.data.user_id, financeiro: corpo.data.financeiro }, { requestId });
}
