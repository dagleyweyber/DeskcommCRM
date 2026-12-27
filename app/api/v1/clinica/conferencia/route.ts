/**
 * Conferência financeira das vendas (migration 0261).
 *   GET  ?de=AAAA-MM-DD&ate=AAAA-MM-DD — o extrato, uma linha por pagamento.
 *   POST { acao, ... } — conferir (em lote), divergir, responder, desfazer.
 *
 * O gate da rota só exige sessão + módulo (o financeiro costuma ser "leitor"):
 * quem pode o quê é decidido no banco (`fn_clinica_financeiro_acesso`). Toda
 * ação vai para o audit; a trilha detalhada fica em `clinica_conferencia_eventos`.
 */
import { randomUUID } from "node:crypto";

import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import type { AuditAction } from "@/lib/audit/actions";
import { acaoConferenciaSchema, periodoSchema } from "@/lib/clinica/conferencia";
import { MENSAGENS_CONFERENCIA, executarAcao, lerExtrato } from "@/lib/clinica/conferencia/server";
import { createClient } from "@/lib/supabase/server";

import { exigirClinica, falhaDoBanco, lerCorpo } from "../_gate";

export const dynamic = "force-dynamic";

const AUDIT: Record<string, AuditAction> = {
  conferir: "clinica_conferencia.checked",
  divergir: "clinica_conferencia.divergence_raised",
  responder: "clinica_conferencia.divergence_answered",
  desfazer: "clinica_conferencia.unchecked",
};

export async function GET(req: Request): Promise<Response> {
  const requestId = randomUUID();
  const gate = await exigirClinica({ acao: "pacote.ver", modulo: "clinica_pacotes", requestId, recurso: "clinica_conferencias" });
  if (!gate.ok) return gate.response;

  const url = new URL(req.url);
  const p = periodoSchema.safeParse({ de: url.searchParams.get("de"), ate: url.searchParams.get("ate") });
  if (!p.success) {
    return fail("validation_failed", p.error.issues[0]?.message ?? "Período inválido.", 422, { requestId });
  }

  const r = await lerExtrato(await createClient(), gate.org.orgId, p.data.de, p.data.ate);
  if (!r.ok) return falhaDoBanco(r.error, requestId, MENSAGENS_CONFERENCIA);
  return ok(r.data, { requestId });
}

export async function POST(req: Request): Promise<Response> {
  const requestId = randomUUID();
  const gate = await exigirClinica({ acao: "pacote.ver", modulo: "clinica_pacotes", requestId, recurso: "clinica_conferencias" });
  if (!gate.ok) return gate.response;

  const corpo = await lerCorpo(acaoConferenciaSchema, req, requestId);
  if (!corpo.ok) return corpo.response;
  const input = corpo.data;

  const r = await executarAcao(await createClient(), gate.org.orgId, input);
  if (!r.ok) return falhaDoBanco(r.error, requestId, MENSAGENS_CONFERENCIA);

  // Lote (conferir) não tem uma linha só: os ids vão no metadata.
  const pagamentoId = input.acao === "conferir" ? undefined : input.pagamento;
  await audit({
    action: AUDIT[input.acao]!,
    organizationId: gate.org.orgId,
    actorUserId: gate.user.id,
    resourceType: "clinica_conferencias",
    resourceId: pagamentoId,
    requestId,
    metadata:
      input.acao === "conferir"
        ? { pagamentos: input.pagamentos, conferidos: r.data.linhas, referencia: input.referencia ?? null }
        : { texto: input.texto },
  });
  return ok(r.data, { requestId });
}
