/**
 * POST /api/v1/clinica/caixa/abrir — abre o caixa de HOJE. A abertura é o valor
 * contado no último fechamento; `abertura_cents` só vale no primeiro caixa da
 * unidade. Idempotente (dois cliques = o mesmo caixa).
 */
import { randomUUID } from "node:crypto";

import { ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { abrirCaixaSchema } from "@/lib/clinica/caixa";
import { MENSAGENS_CAIXA, abrirCaixa } from "@/lib/clinica/caixa/server";
import { createClient } from "@/lib/supabase/server";

import { exigirClinica, falhaDoBanco, lerCorpo } from "../../_gate";

export const dynamic = "force-dynamic";

export async function POST(req: Request): Promise<Response> {
  const requestId = randomUUID();
  const gate = await exigirClinica({ acao: "caixa.operar", modulo: "clinica_pacotes", requestId, recurso: "clinica_caixas" });
  if (!gate.ok) return gate.response;

  const corpo = await lerCorpo(abrirCaixaSchema, req, requestId);
  if (!corpo.ok) return corpo.response;

  const r = await abrirCaixa(await createClient(), gate.org.orgId, corpo.data);
  if (!r.ok) return falhaDoBanco(r.error, requestId, MENSAGENS_CAIXA);

  if (!r.data.ja_existia) {
    await audit({
      action: "clinica_caixa.opened",
      organizationId: gate.org.orgId,
      actorUserId: gate.user.id,
      resourceType: "clinica_caixas",
      resourceId: r.data.id,
      requestId,
      metadata: { data: r.data.data, abertura_cents: r.data.abertura_cents ?? null },
    });
  }
  return ok(r.data, { requestId });
}
