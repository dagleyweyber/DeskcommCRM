/**
 * GET  /api/v1/clinica/produtos — produtos da clínica (`?incluir_arquivados=true`).
 * POST /api/v1/clinica/produtos — cadastra produto (gerente: `catalogo.editar`).
 *
 * Produtos servem aos dois módulos (venda no Pacotes, saldo no Estoque): basta
 * um deles estar contratado.
 */
import { randomUUID } from "node:crypto";

import { ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { produtoInputSchema } from "@/lib/clinica/catalogo";
import { criarProduto, listarProdutos } from "@/lib/clinica/catalogo/server";
import { createClient } from "@/lib/supabase/server";

import { exigirClinica, falhaDoBanco, lerCorpo } from "../_gate";

export const dynamic = "force-dynamic";

const MODULOS = ["clinica_pacotes", "clinica_estoque"] as const;

export async function GET(req: Request): Promise<Response> {
  const requestId = randomUUID();
  const gate = await exigirClinica({ acao: "pacote.ver", modulo: MODULOS, requestId, recurso: "clinica_produtos" });
  if (!gate.ok) return gate.response;

  const incluirArquivados = new URL(req.url).searchParams.get("incluir_arquivados") === "true";
  const r = await listarProdutos(await createClient(), gate.org.orgId, { incluirArquivados });
  if (!r.ok) return falhaDoBanco(r.error, requestId);
  return ok(r.data, { requestId });
}

export async function POST(req: Request): Promise<Response> {
  const requestId = randomUUID();
  const gate = await exigirClinica({ acao: "catalogo.editar", modulo: MODULOS, requestId, recurso: "clinica_produtos" });
  if (!gate.ok) return gate.response;

  const corpo = await lerCorpo(produtoInputSchema, req, requestId);
  if (!corpo.ok) return corpo.response;

  const r = await criarProduto(await createClient(), gate.org.orgId, corpo.data, gate.user.id);
  if (!r.ok) {
    return falhaDoBanco(r.error, requestId, { duplicado: "Já existe um produto ativo com este nome ou SKU." });
  }

  await audit({
    action: "clinica_produto.created",
    organizationId: gate.org.orgId,
    actorUserId: gate.user.id,
    resourceType: "clinica_produto",
    resourceId: r.data.id,
    requestId,
    metadata: { nome: r.data.nome, revenda: r.data.revenda, insumo: r.data.insumo },
  });

  return ok(r.data, { status: 201, requestId });
}
