/**
 * PUT /api/v1/clinica/vendas/meta — define (ou corrige) a meta do mês da unidade.
 *
 * Gerente+ (`venda.meta_definir`). Upsert no banco (`fn_clinica_meta_definir`,
 * migration 0259), que confere papel e org de novo. Audit: `clinica_meta.defined`.
 */
import { randomUUID } from "node:crypto";

import { ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { metaInputSchema } from "@/lib/clinica/vendas";
import { MENSAGENS_META, definirMeta } from "@/lib/clinica/vendas/server";
import { createClient } from "@/lib/supabase/server";

import { exigirClinica, falhaDoBanco, lerCorpo } from "../../_gate";

export const dynamic = "force-dynamic";

export async function PUT(req: Request): Promise<Response> {
  const requestId = randomUUID();
  const gate = await exigirClinica({
    acao: "venda.meta_definir",
    modulo: "clinica_pacotes",
    requestId,
    recurso: "clinica_metas_mensais",
  });
  if (!gate.ok) return gate.response;

  const corpo = await lerCorpo(metaInputSchema, req, requestId);
  if (!corpo.ok) return corpo.response;

  const r = await definirMeta(await createClient(), gate.org.orgId, corpo.data);
  if (!r.ok) return falhaDoBanco(r.error, requestId, MENSAGENS_META);

  await audit({
    action: "clinica_meta.defined",
    organizationId: gate.org.orgId,
    actorUserId: gate.user.id,
    resourceType: "clinica_metas_mensais",
    requestId,
    metadata: {
      mes: corpo.data.mes,
      meta_vendas_cents: corpo.data.meta_vendas_cents,
      meta_ticket_cents: corpo.data.meta_ticket_cents ?? null,
    },
  });

  return ok(r.data, { requestId });
}
