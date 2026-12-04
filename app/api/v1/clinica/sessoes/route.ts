/**
 * GET  /api/v1/clinica/sessoes — sessões (`?pacote_id=`, `?contact_id=`, `?fila=1` = pendentes e contestadas).
 * POST /api/v1/clinica/sessoes — registra a sessão (atendente+: `sessao.registrar`):
 *      debita o saldo na hora e, se pedido, manda a confirmação pelo WhatsApp.
 *      Idempotente pelo `idempotency_key`; o mesmo agendamento não baixa duas vezes.
 */
import { randomUUID } from "node:crypto";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { registrarSessaoSchema } from "@/lib/clinica/pacotes";
import { MENSAGENS_SESSAO, listarSessoes, registrarSessao } from "@/lib/clinica/pacotes/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";

import { exigirClinica, falhaDoBanco, lerCorpo } from "../_gate";

export const dynamic = "force-dynamic";

const filtroSchema = z.object({
  pacote_id: z.uuid().optional(),
  contact_id: z.uuid().optional(),
  fila: z.enum(["1"]).optional(),
});

export async function GET(req: Request): Promise<Response> {
  const requestId = randomUUID();
  const gate = await exigirClinica({ acao: "pacote.ver", modulo: "clinica_pacotes", requestId, recurso: "clinica_sessoes" });
  if (!gate.ok) return gate.response;
  const q = new URL(req.url).searchParams;
  const f = filtroSchema.safeParse({
    pacote_id: q.get("pacote_id") ?? undefined,
    contact_id: q.get("contact_id") ?? undefined,
    fila: q.get("fila") ?? undefined,
  });
  if (!f.success) return fail("validation_failed", "Filtro inválido.", 422, { requestId });
  const r = await listarSessoes(await createClient(), gate.org.orgId, {
    pacoteId: f.data.pacote_id,
    contactId: f.data.contact_id,
    fila: f.data.fila === "1",
  });
  if (!r.ok) return falhaDoBanco(r.error, requestId);
  return ok(r.data, { requestId });
}

export async function POST(req: Request): Promise<Response> {
  const requestId = randomUUID();
  const gate = await exigirClinica({ acao: "sessao.registrar", modulo: "clinica_pacotes", requestId, recurso: "clinica_sessoes" });
  if (!gate.ok) return gate.response;
  const corpo = await lerCorpo(registrarSessaoSchema, req, requestId);
  if (!corpo.ok) return corpo.response;

  const r = await registrarSessao(
    await createClient(),
    createAdminClient(),
    { orgId: gate.org.orgId, userId: gate.user.id, requestId },
    corpo.data,
  );
  if (!r.ok) return falhaDoBanco(r.error, requestId, MENSAGENS_SESSAO);

  const sessaoId = r.data.id;
  if (!r.data.ja_existia) {
    await audit({
      action: "clinica_sessao.registered",
      organizationId: gate.org.orgId,
      actorUserId: gate.user.id,
      resourceType: "clinica_sessao",
      resourceId: sessaoId,
      requestId,
      metadata: {
        saldo_id: corpo.data.saldo_id,
        tipo: corpo.data.tipo,
        appointment_id: corpo.data.appointment_id ?? null,
        confirmacao: corpo.data.confirmacao.modo,
        pedido: r.data.pedido,
      },
    });
  }
  return ok(r.data, { status: r.data.ja_existia ? 200 : 201, requestId });
}
