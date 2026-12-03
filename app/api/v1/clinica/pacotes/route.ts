/**
 * GET /api/v1/clinica/pacotes — pacotes dos clientes, com saldo por serviço e a
 * situação calculada (`?contact_id=`, `?situacao=ativo|vencendo|vencido|congelado|concluido|cancelado`).
 * Pacote não se cria por aqui: nasce da venda confirmada (migration 0232).
 */
import { randomUUID } from "node:crypto";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { listarPacotes } from "@/lib/clinica/pacotes/server";
import { createClient } from "@/lib/supabase/server";

import { exigirClinica, falhaDoBanco } from "../_gate";

export const dynamic = "force-dynamic";

const filtroSchema = z.object({
  contact_id: z.uuid().optional(),
  situacao: z.enum(["ativo", "vencendo", "vencido", "congelado", "concluido", "cancelado"]).optional(),
});

export async function GET(req: Request): Promise<Response> {
  const requestId = randomUUID();
  const gate = await exigirClinica({ acao: "pacote.ver", modulo: "clinica_pacotes", requestId, recurso: "clinica_pacotes_cliente" });
  if (!gate.ok) return gate.response;

  const q = new URL(req.url).searchParams;
  const filtro = filtroSchema.safeParse({ contact_id: q.get("contact_id") ?? undefined, situacao: q.get("situacao") ?? undefined });
  if (!filtro.success) return fail("validation_failed", "Filtro inválido.", 422, { requestId });

  const r = await listarPacotes(await createClient(), gate.org.orgId, { contactId: filtro.data.contact_id, situacao: filtro.data.situacao });
  if (!r.ok) return falhaDoBanco(r.error, requestId);
  return ok(r.data, { requestId });
}
