/**
 * GET /api/v1/clinica/conferencia/[pagamentoId]/historico — a trilha de
 * auditoria de uma linha: quem conferiu, quem apontou divergência, o que o
 * gerente respondeu, com data e hora (migration 0261; só-insere no banco).
 */
import { randomUUID } from "node:crypto";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { MENSAGENS_CONFERENCIA, lerHistorico } from "@/lib/clinica/conferencia/server";
import { createClient } from "@/lib/supabase/server";

import { exigirClinica, falhaDoBanco } from "../../../_gate";

export const dynamic = "force-dynamic";

export async function GET(_req: Request, { params }: { params: Promise<{ pagamentoId: string }> }): Promise<Response> {
  const requestId = randomUUID();
  const { pagamentoId } = await params;
  const gate = await exigirClinica({ acao: "pacote.ver", modulo: "clinica_pacotes", requestId, recurso: "clinica_conferencias" });
  if (!gate.ok) return gate.response;
  if (!z.uuid().safeParse(pagamentoId).success) return fail("not_found", "Linha não encontrada.", 404, { requestId });

  const r = await lerHistorico(await createClient(), gate.org.orgId, pagamentoId);
  if (!r.ok) return falhaDoBanco(r.error, requestId, MENSAGENS_CONFERENCIA);
  return ok(r.data, { requestId });
}
