/**
 * GET /api/v1/clinica/configuracoes/canais — números da clínica para os avisos
 * automáticos do pacote (Fase 3c), com o que impede cada um de enviar.
 *
 * Um número da API oficial só envia aviso com o modelo aprovado na Meta, e são
 * DOIS modelos (vencendo, saldo parado): o bloqueio vem por modelo, para a tela
 * dizer exatamente o que falta aprovar.
 */
import { randomUUID } from "node:crypto";

import { ok } from "@/lib/api/wrappers";
import { canaisParaEnvio } from "@/lib/clinica/assinatura/server";
import { TEMPLATE_PACOTE_SALDO_PARADO, TEMPLATE_PACOTE_VENCENDO } from "@/lib/clinica/pacotes";
import { createClient } from "@/lib/supabase/server";

import { exigirClinica, falhaDoBanco } from "../../_gate";

export const dynamic = "force-dynamic";

export async function GET(): Promise<Response> {
  const requestId = randomUUID();
  const gate = await exigirClinica({
    acao: "clinica.configurar",
    modulo: "clinica_pacotes",
    requestId,
    recurso: "clinica_configuracoes",
  });
  if (!gate.ok) return gate.response;

  const sb = await createClient();
  const [vencendo, parado] = await Promise.all([
    canaisParaEnvio(sb, gate.org.orgId, TEMPLATE_PACOTE_VENCENDO),
    canaisParaEnvio(sb, gate.org.orgId, TEMPLATE_PACOTE_SALDO_PARADO),
  ]);
  if (!vencendo.ok) return falhaDoBanco(vencendo.error, requestId);
  if (!parado.ok) return falhaDoBanco(parado.error, requestId);

  const bloqueioParado = new Map(parado.data.map((c) => [c.id, c.bloqueio]));
  return ok(
    vencendo.data.map((c) => ({
      id: c.id,
      nome: c.nome,
      conectado: c.conectado,
      exige_modelo: c.exige_modelo,
      bloqueio_vencendo: c.bloqueio,
      bloqueio_saldo_parado: bloqueioParado.get(c.id) ?? null,
    })),
    { requestId },
  );
}
