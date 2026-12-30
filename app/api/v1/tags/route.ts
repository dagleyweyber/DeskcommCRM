/**
 * GET /api/v1/tags (gerente) — todas as tags em uso na empresa, com quantos
 * contatos/negócios/conversas têm cada uma, as parecidas e onde aparecem em
 * configurações. Tela: /app/settings/tags (migration 0264).
 */
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";

import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { requireRole } from "@/lib/auth/require-role";
import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";
import { validarNovaTag } from "@/lib/tags/gestao";
import { criarTagSchema, lerTagsDaTela, mudarSugeridas } from "@/lib/tags/gestao-server";

export const dynamic = "force-dynamic";

export async function GET(): Promise<Response> {
  const requestId = randomUUID();
  const authz = await requireRole("manager", { requestId, resource: "tags" });
  if (!authz.ok) return authz.response;
  try {
    return ok({ tags: await lerTagsDaTela(createAdminClient(), authz.org.orgId) }, { requestId });
  } catch (err) {
    logger.error("[tags] leitura falhou", { requestId, error: (err as Error).message });
    return fail("internal_error", "Não foi possível ler as tags.", 500, { requestId });
  }
}

/**
 * POST /api/v1/tags (admin) — cria uma tag: `{ nome: "cliente vip" }`.
 *
 * Tag é `text[]` nos registros, então "criar" não grava em contato nenhum: o nome
 * entra no vocabulário oficial da empresa, que o Inbox oferece como sugestão de
 * um clique (e a tela lista mesmo com zero uso). Daí em diante o time aplica a
 * mesma grafia em vez de inventar variações.
 */
export async function POST(req: NextRequest): Promise<Response> {
  const requestId = randomUUID();
  const authz = await requireRole("admin", { requestId, resource: "tags" });
  if (!authz.ok) return authz.response;
  const organizationId = authz.org.orgId;

  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    return fail("invalid_request", "Body JSON inválido.", 400, { requestId });
  }
  const parsed = criarTagSchema.safeParse(raw);
  if (!parsed.success) return fail("validation_failed", "Pedido inválido.", 422, { requestId });

  const admin = createAdminClient();
  let nome = "";
  // `as`: a validação roda dentro do callback; sem ele o TS acha que segue null.
  let erro = null as string | null;
  try {
    await mudarSugeridas(admin, organizationId, (atuais) => {
      const r = validarNovaTag(parsed.data.nome, new Set(atuais));
      if (!r.ok) {
        erro = r.erro;
        return atuais;
      }
      nome = r.nome;
      return [...atuais, r.nome];
    });
  } catch (err) {
    logger.error("[tags] criar falhou", { requestId, error: (err as Error).message });
    return fail("internal_error", "Não foi possível criar a tag. Tente de novo.", 500, { requestId });
  }
  if (erro) return fail("validation_failed", erro, 422, { requestId });

  await audit({
    action: "tags.created",
    actorUserId: authz.user.id,
    organizationId,
    resourceType: "tags",
    resourceId: organizationId,
    requestId,
    metadata: { nome },
  });

  return ok({ nome }, { requestId, status: 201 });
}
