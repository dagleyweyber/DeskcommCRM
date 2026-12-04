/** GET /api/v1/clinica/sessoes/canais — números para pedir a confirmação da sessão (com o motivo quando um não serve). */
import { randomUUID } from "node:crypto";

import { ok } from "@/lib/api/wrappers";
import { canaisParaConfirmacao } from "@/lib/clinica/pacotes/server";
import { createClient } from "@/lib/supabase/server";

import { exigirClinica, falhaDoBanco } from "../../_gate";

export const dynamic = "force-dynamic";

export async function GET(): Promise<Response> {
  const requestId = randomUUID();
  const gate = await exigirClinica({ acao: "sessao.registrar", modulo: "clinica_pacotes", requestId, recurso: "clinica_sessoes" });
  if (!gate.ok) return gate.response;
  const r = await canaisParaConfirmacao(await createClient(), gate.org.orgId);
  if (!r.ok) return falhaDoBanco(r.error, requestId);
  return ok(r.data, { requestId });
}
