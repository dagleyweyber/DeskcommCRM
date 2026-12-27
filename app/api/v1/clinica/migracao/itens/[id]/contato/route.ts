/**
 * POST /api/v1/clinica/migracao/itens/[id]/contato — escolhe à mão o contato
 * do item (celular diferente, duplicado). Criar contato novo usa a rota de
 * contatos de sempre; depois esta liga o id. O banco reconfere o item.
 */
import { randomUUID } from "node:crypto";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { definirContatoSchema } from "@/lib/clinica/migracao";
import { MENSAGENS_MIGRACAO, definirContato } from "@/lib/clinica/migracao/server";
import { createClient } from "@/lib/supabase/server";

import { exigirClinica, falhaDoBanco, lerCorpo } from "../../../../_gate";

export const dynamic = "force-dynamic";

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const requestId = randomUUID();
  const { id } = await params;
  const gate = await exigirClinica({ acao: "migracao.importar", modulo: "clinica_pacotes", requestId, recurso: "clinica_migracao" });
  if (!gate.ok) return gate.response;
  if (!z.uuid().safeParse(id).success) return fail("not_found", "Item não encontrado.", 404, { requestId });

  const corpo = await lerCorpo(definirContatoSchema, req, requestId);
  if (!corpo.ok) return corpo.response;

  const r = await definirContato(await createClient(), gate.org.orgId, id, corpo.data.contact_id);
  if (!r.ok) return falhaDoBanco(r.error, requestId, MENSAGENS_MIGRACAO);

  const itemId = id;
  await audit({
    action: "clinica_migracao.contact_set",
    organizationId: gate.org.orgId,
    actorUserId: gate.user.id,
    resourceType: "clinica_migracao_item",
    resourceId: itemId,
    requestId,
    metadata: { contact_id: corpo.data.contact_id },
  });
  return ok({ ok: true }, { requestId });
}
