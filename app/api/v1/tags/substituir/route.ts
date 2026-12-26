/**
 * POST /api/v1/tags/substituir (admin) — renomear, juntar ou apagar uma tag em
 * todos os contatos, negócios e conversas da empresa (migration 0264).
 *
 *   { de: "AGENDA CLARA", para: "agenda clara" }  renomeia (ou junta, se já existe)
 *   { de: "teste", para: null }                    tira a tag de todo mundo
 *
 * Trabalha em lotes por até ~45 s. Se não terminar (`terminou: false`), a tela
 * chama de novo com o mesmo corpo e continua de onde parou.
 *
 * Não emite `*.tag_added`: arrumação não dispara automação nem follow-up.
 */
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";

import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { requireRole } from "@/lib/auth/require-role";
import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";
import { grupoDaTag, sugeridasDepoisDaTroca, validarDestino } from "@/lib/tags/gestao";
import { lerSugeridas, mudarSugeridas, substituirTag, substituirTagSchema, tagsEmUso } from "@/lib/tags/gestao-server";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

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
  const parsed = substituirTagSchema.safeParse(raw);
  if (!parsed.success) return fail("validation_failed", "Pedido inválido.", 422, { requestId });
  const { de } = parsed.data;

  const grupo = grupoDaTag(de);
  if (grupo) {
    return fail("validation_failed", `Tag automática (${grupo}) é mantida pelo sistema e não pode ser mudada aqui.`, 422, { requestId });
  }

  const admin = createAdminClient();
  let para: string | null = null;
  let juntar = false;
  if (parsed.data.para !== null) {
    let existentes: Set<string>;
    try {
      // Tag criada sem uso ainda também conta: renomear para ela é juntar.
      const [emUso, sugeridas] = await Promise.all([tagsEmUso(admin, organizationId), lerSugeridas(admin, organizationId)]);
      existentes = new Set([...emUso.map((t) => t.tag), ...sugeridas]);
    } catch (err) {
      logger.error("[tags] leitura falhou", { requestId, error: (err as Error).message });
      return fail("internal_error", "Não foi possível ler as tags.", 500, { requestId });
    }
    const destino = validarDestino(de, parsed.data.para, existentes);
    if (!destino.ok) return fail("validation_failed", destino.erro, 422, { requestId });
    para = destino.nome;
    juntar = destino.juntar;
  }

  let resultado;
  try {
    resultado = await substituirTag(admin, organizationId, de, para, { orcamentoMs: 45_000 });
    // A sugestão do Inbox acompanha: senão a tag apagada voltaria pelo clique.
    if (resultado.terminou) {
      await mudarSugeridas(admin, organizationId, (atuais) => sugeridasDepoisDaTroca(atuais, de, para));
    }
  } catch (err) {
    logger.error("[tags] troca falhou", { requestId, de, para, error: (err as Error).message });
    return fail("internal_error", "Não foi possível mudar a tag. Nada se perde: tente de novo.", 500, { requestId });
  }

  await audit({
    action: para === null ? "tags.deleted" : juntar ? "tags.merged" : "tags.renamed",
    actorUserId: authz.user.id,
    organizationId,
    resourceType: "tags",
    resourceId: organizationId,
    requestId,
    metadata: { de, para, ...resultado.totais, terminou: resultado.terminou },
  });

  return ok({ ...resultado, para, juntar }, { requestId });
}
