/**
 * POST /api/v1/clinica/sessoes/[id]/presencial — o cliente assina com o dedo na
 * tela da clínica. O PNG é conferido (formato e tamanho), vai para o bucket
 * privado `clinica-evidencias` com nome = SHA-256, e o banco confirma.
 */
import { randomUUID } from "node:crypto";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { presencialSchema } from "@/lib/clinica/pacotes";
import { MENSAGENS_SESSAO, confirmarPresencial } from "@/lib/clinica/pacotes/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";

import { exigirClinica, falhaDoBanco, lerCorpo } from "../../../_gate";

export const dynamic = "force-dynamic";

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const requestId = randomUUID();
  const { id } = await params;
  const gate = await exigirClinica({ acao: "sessao.registrar", modulo: "clinica_pacotes", requestId, recurso: "clinica_sessao" });
  if (!gate.ok) return gate.response;
  if (!z.uuid().safeParse(id).success) return fail("not_found", "Sessão não encontrada.", 404, { requestId });
  const corpo = await lerCorpo(presencialSchema, req, requestId);
  if (!corpo.ok) return corpo.response;

  const r = await confirmarPresencial(await createClient(), createAdminClient(), gate.org.orgId, id, corpo.data.assinatura_png);
  if (!r.ok) return falhaDoBanco(r.error, requestId, MENSAGENS_SESSAO);

  const sessaoId = id;
  await audit({
    action: "clinica_sessao.confirmed_in_person",
    organizationId: gate.org.orgId,
    actorUserId: gate.user.id,
    resourceType: "clinica_sessao",
    resourceId: sessaoId,
    requestId,
  });
  return ok(r.data, { requestId });
}
