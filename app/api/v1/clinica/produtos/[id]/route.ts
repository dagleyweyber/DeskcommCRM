/**
 * PATCH /api/v1/clinica/produtos/[id] — edita (`dados`) e/ou arquiva/restaura
 * (`arquivado`). Não existe DELETE: produto vendido ou movimentado no estoque
 * tem histórico, e apagar perderia a referência (anti-padrão "cascade fantasma").
 */
import { randomUUID } from "node:crypto";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { produtoPatchSchema } from "@/lib/clinica/catalogo";
import { atualizarProduto } from "@/lib/clinica/catalogo/server";
import { createClient } from "@/lib/supabase/server";

import { exigirClinica, falhaDoBanco, lerCorpo } from "../../_gate";

export const dynamic = "force-dynamic";

export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const requestId = randomUUID();
  const { id } = await params;
  const gate = await exigirClinica({
    acao: "catalogo.editar",
    modulo: ["clinica_pacotes", "clinica_estoque"],
    requestId,
    recurso: "clinica_produto",
  });
  if (!gate.ok) return gate.response;
  if (!z.string().uuid().safeParse(id).success) return fail("not_found", "Produto não encontrado.", 404, { requestId });

  const corpo = await lerCorpo(produtoPatchSchema, req, requestId);
  if (!corpo.ok) return corpo.response;

  const r = await atualizarProduto(await createClient(), gate.org.orgId, id, corpo.data);
  if (!r.ok) {
    return falhaDoBanco(r.error, requestId, { duplicado: "Já existe um produto ativo com este nome ou SKU." });
  }
  if (!r.data) return fail("not_found", "Produto não encontrado.", 404, { requestId });

  const acao =
    corpo.data.arquivado === true
      ? "clinica_produto.archived"
      : corpo.data.arquivado === false && !corpo.data.dados
        ? "clinica_produto.restored"
        : "clinica_produto.updated";
  await audit({
    action: acao,
    organizationId: gate.org.orgId,
    actorUserId: gate.user.id,
    resourceType: "clinica_produto",
    resourceId: id,
    requestId,
    metadata: { campos: corpo.data.dados ? Object.keys(corpo.data.dados) : [], arquivado: corpo.data.arquivado ?? null },
  });

  return ok(r.data, { requestId });
}
