/**
 * GET /api/v1/clinica/pacotes/[id]/contrato-migrado — contrato de origem de
 * um pacote migrado (0266). Sem parâmetro: PDF gerado da cópia congelada (com
 * a faixa "migrado do … em …"). `?arquivo=assinado|relatorio`: o PDF ORIGINAL
 * do sistema de origem, copiado para o bucket na importação (hash conferido).
 * Atendente+ (`contrato.gerar`, igual ao PDF do contrato do CRM); auditado.
 */
import { randomUUID } from "node:crypto";
import { z } from "zod";

import { fail } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import {
  ROTULO_SISTEMA,
  saldoDoServico,
  type ArquivoGuardado,
  type ItemArquivoMigracao,
  type SistemaOrigem,
  type TipoArquivoOrigem,
} from "@/lib/clinica/migracao";
import {
  MENSAGENS_MIGRACAO,
  baixarArquivoDeOrigem,
  lerSnapshotMigrado,
  renderizarContratoMigradoPdf,
} from "@/lib/clinica/migracao/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";

import { exigirClinica, falhaDoBanco } from "../../../_gate";

export const dynamic = "force-dynamic";

const FUSO = "America/Sao_Paulo";
function data(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : d.toLocaleDateString("pt-BR", { timeZone: FUSO });
}
function dataHora(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  return Number.isNaN(d.getTime())
    ? null
    : d.toLocaleString("pt-BR", { timeZone: FUSO, dateStyle: "short", timeStyle: "short" });
}

type Snap = {
  sistema: SistemaOrigem;
  origem_ref: string;
  capturado_em: string;
  cliente: ItemArquivoMigracao["cliente"];
  pacote: ItemArquivoMigracao["pacote"];
  contrato: (NonNullable<ItemArquivoMigracao["contrato"]> & { arquivos?: Partial<Record<TipoArquivoOrigem, ArquivoGuardado>> }) | null;
};

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const requestId = randomUUID();
  const { id } = await params;
  const gate = await exigirClinica({ acao: "contrato.gerar", modulo: "clinica_pacotes", requestId, recurso: "clinica_pacote" });
  if (!gate.ok) return gate.response;
  if (!z.uuid().safeParse(id).success) return fail("not_found", "Pacote não encontrado.", 404, { requestId });

  const r = await lerSnapshotMigrado(await createClient(), gate.org.orgId, id);
  if (!r.ok) return falhaDoBanco(r.error, requestId, MENSAGENS_MIGRACAO);
  if (!r.data) return fail("not_found", "Pacote migrado não encontrado.", 404, { requestId });

  const snap = r.data.snapshot as unknown as Snap;
  const pacoteId = id;

  const pedido = new URL(req.url).searchParams.get("arquivo");
  if (pedido !== null) {
    if (pedido !== "assinado" && pedido !== "relatorio") return fail("not_found", "Arquivo não encontrado.", 404, { requestId });
    const guardado = snap.contrato?.arquivos?.[pedido];
    if (!guardado) return fail("not_found", "Este contrato não tem o PDF original.", 404, { requestId });
    const orig = await baixarArquivoDeOrigem(createAdminClient(), gate.org.orgId, guardado);
    if (!orig.ok) return falhaDoBanco(orig.error, requestId, MENSAGENS_MIGRACAO);
    await audit({
      action: "clinica_pacote.migrated_contract_downloaded",
      organizationId: gate.org.orgId,
      actorUserId: gate.user.id,
      resourceType: "clinica_pacote",
      resourceId: pacoteId,
      requestId,
      metadata: { sistema: snap.sistema, origem_ref: snap.origem_ref, arquivo: pedido, sha256: guardado.sha256 },
    });
    return new Response(new Uint8Array(orig.data), {
      status: 200,
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `inline; filename="contrato-${pedido}-${pacoteId.slice(0, 8)}.pdf"`,
        "Cache-Control": "no-store",
        "X-Request-Id": requestId,
      },
    });
  }

  const sistema = ROTULO_SISTEMA[snap.sistema] ?? snap.sistema;
  const pdf = await renderizarContratoMigradoPdf({
    sistema,
    migradoEm: data(r.data.created_at) ?? "",
    capturadoEm: dataHora(snap.capturado_em) ?? "",
    origemRef: snap.origem_ref,
    clienteNome: snap.cliente.nome,
    clienteTelefone: snap.cliente.telefone,
    pacoteNome: r.data.nome,
    compraEm: data(snap.pacote.compra_em),
    servicos: snap.pacote.servicos.map((x) => ({
      servico: x.servico,
      comprado: x.comprado + (x.ajustes ?? 0),
      consumido: x.consumido ?? 0,
      saldo: saldoDoServico(x),
    })),
    contrato: snap.contrato
      ? {
          titulo: snap.contrato.titulo,
          criadoEm: dataHora(snap.contrato.criado_em),
          texto: snap.contrato.texto,
          assinadoEm: dataHora(snap.contrato.assinatura?.assinado_em),
          visualizadoEm: dataHora(snap.contrato.assinatura?.visualizado_em),
          chave: snap.contrato.assinatura?.chave ?? null,
          originalSha256: snap.contrato.arquivos?.assinado?.sha256 ?? null,
        }
      : null,
  });

  await audit({
    action: "clinica_pacote.migrated_contract_downloaded",
    organizationId: gate.org.orgId,
    actorUserId: gate.user.id,
    resourceType: "clinica_pacote",
    resourceId: pacoteId,
    requestId,
    metadata: { sistema: snap.sistema, origem_ref: snap.origem_ref },
  });

  return new Response(new Uint8Array(pdf), {
    status: 200,
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `inline; filename="contrato-migrado-${pacoteId.slice(0, 8)}.pdf"`,
      "Cache-Control": "no-store",
      "X-Request-Id": requestId,
    },
  });
}
