/**
 * POST /api/v1/clinica/contratos/previa — PDF do texto do editor com DADOS DE
 * EXEMPLO (marca d'água "PRÉVIA"). Nada é gravado; serve para o gerente ver o
 * resultado antes de salvar/publicar.
 */
import { randomUUID } from "node:crypto";

import { rascunhoContratoSchema } from "@/lib/clinica/contratos";
import { dadosDaClinica, previaDoContrato } from "@/lib/clinica/contratos/server";
import { createClient } from "@/lib/supabase/server";

import { exigirClinica, falhaDoBanco, lerCorpo } from "../../_gate";

export const dynamic = "force-dynamic";

export async function POST(req: Request): Promise<Response> {
  const requestId = randomUUID();
  const gate = await exigirClinica({
    acao: "contrato_modelo.editar",
    modulo: "clinica_pacotes",
    requestId,
    recurso: "clinica_contrato_modelos",
  });
  if (!gate.ok) return gate.response;

  const corpo = await lerCorpo(rascunhoContratoSchema, req, requestId);
  if (!corpo.ok) return corpo.response;

  const org = await dadosDaClinica(await createClient(), gate.org.orgId);
  if (!org.ok) return falhaDoBanco(org.error, requestId);

  const pdf = await previaDoContrato(org.data, corpo.data);
  return new Response(new Uint8Array(pdf), {
    status: 200,
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": 'inline; filename="previa-contrato.pdf"',
      "Cache-Control": "no-store",
      "X-Request-Id": requestId,
    },
  });
}
