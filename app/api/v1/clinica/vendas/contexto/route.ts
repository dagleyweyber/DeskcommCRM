/**
 * GET /api/v1/clinica/vendas/contexto?contact_id= — o que a tela "Nova venda"
 * precisa antes de vender: nome do contato, se já tem CPF e nascimento (nunca o
 * CPF em si), o negócio aberto e as regras de desconto da clínica.
 */
import { randomUUID } from "node:crypto";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { lerConfig } from "@/lib/clinica/catalogo/server";
import { contextoNovaVenda } from "@/lib/clinica/vendas/server";
import { createClient } from "@/lib/supabase/server";

import { exigirClinica, falhaDoBanco } from "../../_gate";

export const dynamic = "force-dynamic";

export async function GET(req: Request): Promise<Response> {
  const requestId = randomUUID();
  const gate = await exigirClinica({
    acao: "venda.criar",
    modulo: "clinica_pacotes",
    requestId,
    recurso: "clinica_vendas",
  });
  if (!gate.ok) return gate.response;

  const contactId = new URL(req.url).searchParams.get("contact_id");
  if (!z.uuid().safeParse(contactId).success) {
    return fail("validation_failed", "Contato inválido.", 422, { requestId });
  }

  const sb = await createClient();
  const [ctx, config] = await Promise.all([
    contextoNovaVenda(sb, gate.org.orgId, contactId as string, {
      perfilFinanceiro: gate.user.perfil_financeiro === true,
    }),
    lerConfig(sb, gate.org.orgId),
  ]);
  if (!ctx.ok) return falhaDoBanco(ctx.error, requestId);
  if (!config.ok) return falhaDoBanco(config.error, requestId);
  if (!ctx.data) return fail("not_found", "Contato não encontrado.", 404, { requestId });

  return ok({ ...ctx.data, config: config.data }, { requestId });
}
