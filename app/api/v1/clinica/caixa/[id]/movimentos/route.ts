/**
 * POST /api/v1/clinica/caixa/[id]/movimentos — entrada avulsa, saída ou sangria
 * no caixa aberto. Sangria leva quem retirou (o gestor) e o destino.
 */
import { randomUUID } from "node:crypto";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { movimentoCaixaSchema } from "@/lib/clinica/caixa";
import { MENSAGENS_CAIXA, lancarMovimento } from "@/lib/clinica/caixa/server";
import { createClient } from "@/lib/supabase/server";

import { exigirClinica, falhaDoBanco, lerCorpo } from "../../../_gate";

export const dynamic = "force-dynamic";

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const requestId = randomUUID();
  const { id } = await params;
  const gate = await exigirClinica({ acao: "caixa.operar", modulo: "clinica_pacotes", requestId, recurso: "clinica_caixas" });
  if (!gate.ok) return gate.response;
  if (!z.uuid().safeParse(id).success) return fail("not_found", "Caixa não encontrado.", 404, { requestId });

  const corpo = await lerCorpo(movimentoCaixaSchema, req, requestId);
  if (!corpo.ok) return corpo.response;

  const r = await lancarMovimento(await createClient(), gate.org.orgId, id, corpo.data);
  if (!r.ok) return falhaDoBanco(r.error, requestId, MENSAGENS_CAIXA);

  await audit({
    action: "clinica_caixa.movement_added",
    organizationId: gate.org.orgId,
    actorUserId: gate.user.id,
    resourceType: "clinica_caixas",
    resourceId: id,
    requestId,
    metadata: {
      movimento_id: r.data.id,
      tipo: corpo.data.tipo,
      valor_cents: corpo.data.valor_cents,
      destino: corpo.data.tipo === "sangria" ? corpo.data.destino : null,
    },
  });
  return ok(r.data, { requestId });
}
