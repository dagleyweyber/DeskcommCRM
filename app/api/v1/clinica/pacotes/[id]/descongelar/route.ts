/** POST /api/v1/clinica/pacotes/[id]/descongelar — a validade avança pelos dias congelados (até o máximo). Gerente: `pacote.congelar`; motivo obrigatório; auditado. */
import { randomUUID } from "node:crypto";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { motivoPacoteSchema } from "@/lib/clinica/pacotes";
import { MENSAGENS_PACOTE, descongelarPacote } from "@/lib/clinica/pacotes/server";
import { createClient } from "@/lib/supabase/server";

import { exigirClinica, falhaDoBanco, lerCorpo } from "../../../_gate";

export const dynamic = "force-dynamic";

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const requestId = randomUUID();
  const { id } = await params;
  const gate = await exigirClinica({ acao: "pacote.congelar", modulo: "clinica_pacotes", requestId, recurso: "clinica_pacote" });
  if (!gate.ok) return gate.response;
  if (!z.uuid().safeParse(id).success) return fail("not_found", "Pacote não encontrado.", 404, { requestId });

  const corpo = await lerCorpo(motivoPacoteSchema, req, requestId);
  if (!corpo.ok) return corpo.response;

  const r = await descongelarPacote(await createClient(), gate.org.orgId, id, corpo.data.motivo);
  if (!r.ok) return falhaDoBanco(r.error, requestId, MENSAGENS_PACOTE);

  const recursoId = id;
  await audit({
    action: "clinica_pacote.unfrozen",
    organizationId: gate.org.orgId,
    actorUserId: gate.user.id,
    resourceType: "clinica_pacote",
    resourceId: recursoId,
    requestId,
    metadata: { ...corpo.data, resultado: r.data },
  });
  return ok(r.data, { requestId });
}
