/**
 * PUT /api/v1/clinica/estoque/niveis/[produto] — estoque mínimo (e máximo
 * opcional) do produto no depósito da clínica. Mínimo 0 desliga o alerta.
 * Gerente+: `estoque.niveis`. Auditado. O banco reconcilia os alertas da org na
 * mesma chamada: o aviso abre (ou fecha) na Central sem esperar o cron.
 */
import { randomUUID } from "node:crypto";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { nivelEstoqueSchema } from "@/lib/clinica/estoque";
import { MENSAGENS_ESTOQUE, salvarNivel } from "@/lib/clinica/estoque/server";
import { createClient } from "@/lib/supabase/server";

import { exigirClinica, falhaDoBanco, lerCorpo } from "../../../_gate";

export const dynamic = "force-dynamic";

export async function PUT(req: Request, { params }: { params: Promise<{ produto: string }> }): Promise<Response> {
  const requestId = randomUUID();
  const { produto: produtoId } = await params;
  const gate = await exigirClinica({ acao: "estoque.niveis", modulo: "clinica_estoque", requestId, recurso: "estoque_niveis" });
  if (!gate.ok) return gate.response;
  if (!z.uuid().safeParse(produtoId).success) return fail("not_found", "Produto não encontrado.", 404, { requestId });

  const corpo = await lerCorpo(nivelEstoqueSchema, req, requestId);
  if (!corpo.ok) return corpo.response;

  const r = await salvarNivel(await createClient(), gate.org.orgId, produtoId, corpo.data);
  if (!r.ok) return falhaDoBanco(r.error, requestId, MENSAGENS_ESTOQUE);

  await audit({
    action: "estoque.stock_level_saved",
    organizationId: gate.org.orgId,
    actorUserId: gate.user.id,
    resourceType: "estoque_nivel",
    resourceId: produtoId,
    requestId,
    metadata: { minimo: corpo.data.minimo, maximo: corpo.data.maximo },
  });
  return ok({ produto_id: produtoId, minimo: corpo.data.minimo, maximo: corpo.data.maximo }, { requestId });
}
