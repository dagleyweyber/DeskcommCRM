/**
 * GET /api/v1/clinica/configuracoes — regras da clínica (quem usa o módulo lê:
 *     a tela de venda precisa saber o limite de desconto).
 * PUT /api/v1/clinica/configuracoes — grava as regras (dono: `clinica.configurar`).
 *
 * Sem linha no banco, o GET devolve os padrões (CONFIG_PADRAO) — a org não
 * precisa "configurar" nada para começar.
 */
import { randomUUID } from "node:crypto";

import { fail, ok } from "@/lib/api/wrappers";
import { listSelectableChannels } from "@/lib/channels/selectable";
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

  // O número dos avisos tem de ser um número DESTA clínica, selecionável. A
  // coluna aceita qualquer id de canal (FK simples); sem esta conferência, um
  // id de outra org ficaria gravado — e o cron, que filtra por org, só não o
  // usaria por acaso.
  if (corpo.data.avisos_canal_id) {
    const canais = await listSelectableChannels(sb, gate.org.orgId).catch(() => null);
    if (!canais) return falhaDoBanco({ message: "canais indisponíveis" }, requestId);
    if (!canais.some((c) => c.id === corpo.data.avisos_canal_id)) {
      return fail("validation_failed", "Escolha um número desta clínica para os avisos.", 422, { requestId });
    }
  }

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
