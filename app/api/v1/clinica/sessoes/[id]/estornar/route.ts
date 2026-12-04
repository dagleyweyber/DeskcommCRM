/** POST /api/v1/clinica/sessoes/[id]/estornar — estorna e devolve a sessão ao saldo (R-PAC-07). Gerente: `sessao.estornar`; motivo obrigatório; auditado. */
import { randomUUID } from "node:crypto";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { motivoPacoteSchema } from "@/lib/clinica/pacotes";
import { MENSAGENS_SESSAO, decidirSessao } from "@/lib/clinica/pacotes/server";
import { createClient } from "@/lib/supabase/server";

import { exigirClinica, falhaDoBanco, lerCorpo } from "../../../_gate";

export const dynamic = "force-dynamic";

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const requestId = randomUUID();
  const { id } = await params;
  const gate = await exigirClinica({ acao: "sessao.estornar", modulo: "clinica_pacotes", requestId, recurso: "clinica_sessao" });
  if (!gate.ok) return gate.response;
  if (!z.uuid().safeParse(id).success) return fail("not_found", "Sessão não encontrada.", 404, { requestId });
  const corpo = await lerCorpo(motivoPacoteSchema, req, requestId);
  if (!corpo.ok) return corpo.response;

  const r = await decidirSessao(await createClient(), gate.org.orgId, id, "estornar", corpo.data.motivo);
  if (!r.ok) return falhaDoBanco(r.error, requestId, MENSAGENS_SESSAO);

  const sessaoId = id;
  await audit({
    action: "clinica_sessao.reversed",
    organizationId: gate.org.orgId,
    actorUserId: gate.user.id,
    resourceType: "clinica_sessao",
    resourceId: sessaoId,
    requestId,
    metadata: { motivo: corpo.data.motivo },
  });
  return ok(r.data, { requestId });
}
