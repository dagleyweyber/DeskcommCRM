/**
 * GET /api/v1/clinica/configuracoes — regras da clínica (quem usa o módulo lê:
 *     a tela de venda precisa saber o limite de desconto).
 * PUT /api/v1/clinica/configuracoes — grava as regras (dono: `clinica.configurar`).
 *
 * Sem linha no banco, o GET devolve os padrões (CONFIG_PADRAO) — a org não
 * precisa "configurar" nada para começar.
 */
import { randomUUID } from "node:crypto";

import { ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { configClinicaSchema } from "@/lib/clinica/catalogo";
import { lerConfig, salvarConfig } from "@/lib/clinica/catalogo/server";
import { createClient } from "@/lib/supabase/server";

import { exigirClinica, falhaDoBanco, lerCorpo } from "../_gate";

export const dynamic = "force-dynamic";

export async function GET(): Promise<Response> {
  const requestId = randomUUID();
  const gate = await exigirClinica({
    acao: "pacote.ver",
    modulo: "clinica_pacotes",
    requestId,
    recurso: "clinica_configuracoes",
  });
  if (!gate.ok) return gate.response;

  const r = await lerConfig(await createClient(), gate.org.orgId);
  if (!r.ok) return falhaDoBanco(r.error, requestId);
  return ok(r.data, { requestId });
}

export async function PUT(req: Request): Promise<Response> {
  const requestId = randomUUID();
  const gate = await exigirClinica({
    acao: "clinica.configurar",
    modulo: "clinica_pacotes",
    requestId,
    recurso: "clinica_configuracoes",
  });
  if (!gate.ok) return gate.response;

  const corpo = await lerCorpo(configClinicaSchema, req, requestId);
  if (!corpo.ok) return corpo.response;

  const sb = await createClient();
  const antes = await lerConfig(sb, gate.org.orgId);
  const r = await salvarConfig(sb, gate.org.orgId, corpo.data, gate.user.id);
  if (!r.ok) return falhaDoBanco(r.error, requestId);

  await audit({
    action: "clinica_config.updated",
    organizationId: gate.org.orgId,
    actorUserId: gate.user.id,
    resourceType: "clinica_configuracoes",
    resourceId: gate.org.orgId,
    requestId,
    metadata: { antes: antes.ok ? antes.data : null, depois: r.data },
  });

  return ok(r.data, { requestId });
}
