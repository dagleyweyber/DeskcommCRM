/**
 * POST /api/v1/clinica/estoque/transferencias/[id]/[acao] — um passo do pedido.
 *
 *   aceitar    central  `estoque.atender_pedido`  ("Receber pedido": a loja vê que a central viu)
 *   separar    central  `estoque.atender_pedido`
 *   despachar  central  `estoque.atender_pedido`  { itens?, frete_cents?, previsao_entrega?, observacao? }
 *   receber    loja     `estoque.receber`         { linhas: [{ envio_id, quantidade_recebida, observacao? }] }
 *   cancelar   loja     `estoque.pedir_reposicao` { motivo }
 *   recusar    central  `estoque.recusar_pedido`  { motivo } (gerente+)
 *
 * Uma rota com a tabela de passos (em vez de seis arquivos iguais): o gate, o
 * módulo e o audit são os mesmos; muda o papel mínimo, o corpo e a função. O
 * banco confere de novo o lado (loja/central), o estado e o papel. Repetir um
 * passo já dado devolve `ja_estava` e não audita de novo.
 */
import { randomUUID } from "node:crypto";
import { z, type ZodType } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import type { AuditAction } from "@/lib/audit/actions";
import { despacharTransferenciaSchema, motivoTransferenciaSchema, receberTransferenciaSchema } from "@/lib/clinica/estoque";
import {
  MENSAGENS_ESTOQUE,
  MENSAGENS_TRANSFERENCIA,
  aceitarTransferencia,
  cancelarTransferencia,
  despacharTransferencia,
  mensagensComDetalhe,
  receberTransferencia,
  recusarTransferencia,
  separarTransferencia,
} from "@/lib/clinica/estoque/server";
import type { AcaoClinica } from "@/lib/clinica/permissoes";
import { createClient } from "@/lib/supabase/server";

import { exigirClinica, falhaDoBanco, lerCorpo } from "../../../../_gate";

export const dynamic = "force-dynamic";

type Sb = Awaited<ReturnType<typeof createClient>>;
type Resposta = { ok: true; data: { id: string; status: string; ja_estava: boolean } & Record<string, unknown> } | { ok: false; error: { code?: string; message?: string; details?: string } };

interface Passo<T> {
  permissao: AcaoClinica;
  corpo: ZodType<T> | null;
  executar: (sb: Sb, orgId: string, id: string, corpo: T) => Promise<Resposta>;
  auditoria: AuditAction;
  metadados?: (corpo: T, resultado: Record<string, unknown>) => Record<string, unknown>;
}

const PASSOS = {
  aceitar: {
    permissao: "estoque.atender_pedido",
    corpo: null,
    executar: (sb, org, id) => aceitarTransferencia(sb, org, id),
    auditoria: "estoque.transfer_accepted",
  } satisfies Passo<null>,
  separar: {
    permissao: "estoque.atender_pedido",
    corpo: null,
    executar: (sb, org, id) => separarTransferencia(sb, org, id),
    auditoria: "estoque.transfer_picking",
  } satisfies Passo<null>,
  despachar: {
    permissao: "estoque.atender_pedido",
    corpo: despacharTransferenciaSchema,
    executar: (sb, org, id, c) => despacharTransferencia(sb, org, id, c),
    auditoria: "estoque.transfer_dispatched",
    metadados: (c, r) => ({ frete_cents: c.frete_cents, previsao_entrega: c.previsao_entrega ?? null, linhas: r.linhas ?? null }),
  } satisfies Passo<z.infer<typeof despacharTransferenciaSchema>>,
  receber: {
    permissao: "estoque.receber",
    corpo: receberTransferenciaSchema,
    executar: (sb, org, id, c) => receberTransferencia(sb, org, id, c),
    auditoria: "estoque.transfer_received",
    metadados: (c, r) => ({ linhas: c.linhas.length, divergente: r.divergente ?? false, faltou: r.faltou ?? 0 }),
  } satisfies Passo<z.infer<typeof receberTransferenciaSchema>>,
  cancelar: {
    permissao: "estoque.pedir_reposicao",
    corpo: motivoTransferenciaSchema,
    executar: (sb, org, id, c) => cancelarTransferencia(sb, org, id, c.motivo),
    auditoria: "estoque.transfer_cancelled",
    metadados: (c) => ({ motivo: c.motivo }),
  } satisfies Passo<z.infer<typeof motivoTransferenciaSchema>>,
  recusar: {
    permissao: "estoque.recusar_pedido",
    corpo: motivoTransferenciaSchema,
    executar: (sb, org, id, c) => recusarTransferencia(sb, org, id, c.motivo),
    auditoria: "estoque.transfer_refused",
    metadados: (c) => ({ motivo: c.motivo }),
  } satisfies Passo<z.infer<typeof motivoTransferenciaSchema>>,
} as const;

type AcaoDaRota = keyof typeof PASSOS;

export async function POST(req: Request, { params }: { params: Promise<{ id: string; acao: string }> }): Promise<Response> {
  const requestId = randomUUID();
  const { id, acao } = await params;
  if (!Object.hasOwn(PASSOS, acao)) return fail("not_found", "Ação desconhecida.", 404, { requestId });
  const passo = PASSOS[acao as AcaoDaRota] as Passo<unknown>;

  const gate = await exigirClinica({ acao: passo.permissao, modulo: "clinica_estoque", requestId, recurso: "estoque_transferencias" });
  if (!gate.ok) return gate.response;
  if (!z.uuid().safeParse(id).success) return fail("not_found", "Pedido não encontrado.", 404, { requestId });

  let corpo: unknown = null;
  if (passo.corpo) {
    const lido = await lerCorpo(passo.corpo, req, requestId);
    if (!lido.ok) return lido.response;
    corpo = lido.data;
  }

  const r = await passo.executar(await createClient(), gate.org.orgId, id, corpo);
  if (!r.ok) {
    return falhaDoBanco(r.error, requestId, mensagensComDetalhe(r.error, { ...MENSAGENS_ESTOQUE, ...MENSAGENS_TRANSFERENCIA }));
  }
  if (!r.data.ja_estava) {
    await audit({
      action: passo.auditoria,
      organizationId: gate.org.orgId,
      actorUserId: gate.user.id,
      resourceType: "estoque_transferencia",
      resourceId: id,
      requestId,
      metadata: passo.metadados ? passo.metadados(corpo, r.data) : {},
    });
  }
  return ok(r.data, { requestId });
}
