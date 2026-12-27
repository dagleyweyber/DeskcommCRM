/**
 * /api/v1/clinica/migracao/lotes — migração de pacotes de outro sistema (0266).
 *   GET   lista os lotes da clínica (gerente+).
 *   POST  sobe o arquivo `deskcomm.migracao.v1`: o banco cria o lote em
 *         conferência, casa contato/serviço e marca bloqueios/avisos. Nada vira
 *         pacote aqui — só no "gravar".
 */
import { randomUUID } from "node:crypto";

import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { arquivoMigracaoSchema } from "@/lib/clinica/migracao";
import { MENSAGENS_MIGRACAO, guardarArquivosDeOrigem, listarLotes, prepararLote } from "@/lib/clinica/migracao/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";

import { exigirClinica, falhaDoBanco, lerCorpo } from "../../_gate";

export const dynamic = "force-dynamic";

export async function GET(): Promise<Response> {
  const requestId = randomUUID();
  const gate = await exigirClinica({ acao: "migracao.importar", modulo: "clinica_pacotes", requestId, recurso: "clinica_migracao" });
  if (!gate.ok) return gate.response;
  const r = await listarLotes(await createClient(), gate.org.orgId);
  if (!r.ok) return falhaDoBanco(r.error, requestId, MENSAGENS_MIGRACAO);
  return ok(r.data, { requestId });
}

export async function POST(req: Request): Promise<Response> {
  const requestId = randomUUID();
  const gate = await exigirClinica({ acao: "migracao.importar", modulo: "clinica_pacotes", requestId, recurso: "clinica_migracao" });
  if (!gate.ok) return gate.response;

  const corpo = await lerCorpo(arquivoMigracaoSchema, req, requestId);
  if (!corpo.ok) return corpo.response;

  // Os PDFs originais (contrato assinado e relatório) vêm para o bucket do CRM
  // ANTES de criar o lote: o lote só guarda caminho + hash.
  const comArquivos = await guardarArquivosDeOrigem(createAdminClient(), gate.org.orgId, corpo.data);
  if (!comArquivos.ok) return falhaDoBanco(comArquivos.error, requestId, MENSAGENS_MIGRACAO);

  const r = await prepararLote(await createClient(), gate.org.orgId, comArquivos.data);
  if (!r.ok) return falhaDoBanco(r.error, requestId, MENSAGENS_MIGRACAO);
  if (!r.data) return fail("internal_error", "Erro ao preparar a migração.", 500, { requestId });

  const loteId = r.data;
  await audit({
    action: "clinica_migracao.prepared",
    organizationId: gate.org.orgId,
    actorUserId: gate.user.id,
    resourceType: "clinica_migracao",
    resourceId: loteId,
    requestId,
    metadata: {
      sistema: corpo.data.sistema,
      arquivo_nome: corpo.data.arquivo_nome ?? null,
      capturado_em: corpo.data.capturado_em,
      itens: corpo.data.itens.length,
    },
  });
  return ok({ id: loteId }, { status: 201, requestId });
}
