/**
 * GET  /api/v1/clinica/pacotes/modelos — modelos de pacote com itens e total
 *      calculado (`?incluir_arquivados=true`).
 * POST /api/v1/clinica/pacotes/modelos — cria modelo + itens numa transação
 *      (gerente: `catalogo.editar`).
 */
import { randomUUID } from "node:crypto";

import { ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { pacoteModeloInputSchema } from "@/lib/clinica/catalogo";
import { lerModelo, listarModelos, salvarModelo } from "@/lib/clinica/catalogo/server";
import { createClient } from "@/lib/supabase/server";

import { exigirClinica, falhaDoBanco, lerCorpo } from "../../_gate";

export const dynamic = "force-dynamic";

const MSG = {
  duplicado: "Já existe um pacote ativo com este nome.",
  invalido: "Algum serviço do pacote não pertence a esta clínica ou foi removido.",
};

export async function GET(req: Request): Promise<Response> {
  const requestId = randomUUID();
  const gate = await exigirClinica({
    acao: "pacote.ver",
    modulo: "clinica_pacotes",
    requestId,
    recurso: "clinica_pacote_modelos",
  });
  if (!gate.ok) return gate.response;

  const incluirArquivados = new URL(req.url).searchParams.get("incluir_arquivados") === "true";
  const r = await listarModelos(await createClient(), gate.org.orgId, { incluirArquivados });
  if (!r.ok) return falhaDoBanco(r.error, requestId);
  return ok(r.data, { requestId });
}

export async function POST(req: Request): Promise<Response> {
  const requestId = randomUUID();
  const gate = await exigirClinica({
    acao: "catalogo.editar",
    modulo: "clinica_pacotes",
    requestId,
    recurso: "clinica_pacote_modelos",
  });
  if (!gate.ok) return gate.response;

  const corpo = await lerCorpo(pacoteModeloInputSchema, req, requestId);
  if (!corpo.ok) return corpo.response;

  const sb = await createClient();
  const salvo = await salvarModelo(sb, gate.org.orgId, null, corpo.data);
  if (!salvo.ok) return falhaDoBanco(salvo.error, requestId, MSG);

  const modeloId = salvo.data;

  const modelo = await lerModelo(sb, gate.org.orgId, modeloId);
  if (!modelo.ok || !modelo.data) return falhaDoBanco(modelo.ok ? {} : modelo.error, requestId);

  await audit({
    action: "clinica_pacote_modelo.created",
    organizationId: gate.org.orgId,
    actorUserId: gate.user.id,
    resourceType: "clinica_pacote_modelo",
    resourceId: modeloId,
    requestId,
    metadata: { nome: modelo.data.nome, total_cents: modelo.data.total_cents, itens: modelo.data.itens.length },
  });

  return ok(modelo.data, { status: 201, requestId });
}
