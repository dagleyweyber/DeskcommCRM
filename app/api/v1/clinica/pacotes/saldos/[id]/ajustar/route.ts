/** POST /api/v1/clinica/pacotes/saldos/[id]/ajustar — movimento 'ajuste' no livro-razão (R-PAC-09); [id] é o SALDO. Gerente: `pacote.ajustar_saldo`; motivo obrigatório; auditado. */
import { randomUUID } from "node:crypto";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { ajustarSaldoSchema } from "@/lib/clinica/pacotes";
import { MENSAGENS_PACOTE, ajustarSaldo } from "@/lib/clinica/pacotes/server";
import { createClient } from "@/lib/supabase/server";

import { exigirClinica, falhaDoBanco, lerCorpo } from "../../../../_gate";

export const dynamic = "force-dynamic";

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const requestId = randomUUID();
  const { id } = await params;
  const gate = await exigirClinica({ acao: "pacote.ajustar_saldo", modulo: "clinica_pacotes", requestId, recurso: "clinica_pacote" });
  if (!gate.ok) return gate.response;
  if (!z.uuid().safeParse(id).success) return fail("not_found", "Pacote não encontrado.", 404, { requestId });

  const corpo = await lerCorpo(ajustarSaldoSchema, req, requestId);
  if (!corpo.ok) return corpo.response;

  const r = await ajustarSaldo(await createClient(), gate.org.orgId, id, corpo.data.quantidade, corpo.data.motivo);
  if (!r.ok) return falhaDoBanco(r.error, requestId, MENSAGENS_PACOTE);

  const recursoId = id;
  await audit({
    action: "clinica_pacote.balance_adjusted",
    organizationId: gate.org.orgId,
    actorUserId: gate.user.id,
    resourceType: "clinica_pacote",
    resourceId: recursoId,
    requestId,
    metadata: { ...corpo.data, resultado: r.data },
  });
  return ok(r.data, { requestId });
}
