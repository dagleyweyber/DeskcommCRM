/**
 * PUT /api/v1/clinica/estoque/fichas/[servico] — substitui a ficha técnica do
 * serviço (lista vazia = sem insumos). Gerente+: `estoque.ficha_tecnica`; só
 * produtos marcados como insumo. Auditado. Vale para as sessões confirmadas
 * DAQUI EM DIANTE: consumo já baixado não muda.
 */
import { randomUUID } from "node:crypto";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { fichaTecnicaSchema } from "@/lib/clinica/estoque";
import { MENSAGENS_ESTOQUE, salvarFicha } from "@/lib/clinica/estoque/server";
import { createClient } from "@/lib/supabase/server";

import { exigirClinica, falhaDoBanco, lerCorpo } from "../../../_gate";

export const dynamic = "force-dynamic";

export async function PUT(req: Request, { params }: { params: Promise<{ servico: string }> }): Promise<Response> {
  const requestId = randomUUID();
  const { servico: servicoId } = await params;
  const gate = await exigirClinica({ acao: "estoque.ficha_tecnica", modulo: "clinica_estoque", requestId, recurso: "estoque_fichas_tecnicas" });
  if (!gate.ok) return gate.response;
  if (!z.uuid().safeParse(servicoId).success) return fail("not_found", "Serviço não encontrado.", 404, { requestId });

  const corpo = await lerCorpo(fichaTecnicaSchema, req, requestId);
  if (!corpo.ok) return corpo.response;

  const r = await salvarFicha(await createClient(), gate.org.orgId, servicoId, corpo.data);
  if (!r.ok) return falhaDoBanco(r.error, requestId, MENSAGENS_ESTOQUE);

  await audit({
    action: "estoque.recipe_saved",
    organizationId: gate.org.orgId,
    actorUserId: gate.user.id,
    resourceType: "estoque_ficha_tecnica",
    resourceId: servicoId,
    requestId,
    metadata: { itens: corpo.data.itens },
  });
  return ok({ event_type_id: servicoId, itens: r.data }, { requestId });
}
