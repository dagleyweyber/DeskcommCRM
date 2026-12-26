/**
 * POST /api/v1/integrations/email-marketing/brevo/sincronizar (admin)
 *
 *   { acao: "agora" }            roda uma rodada já (sem esperar o cron).
 *   { acao: "desde_o_inicio" }   volta o cursor ao começo: traz quem JÁ estava nas
 *                                listas ativas. Roda aos poucos, rodada a rodada.
 *   { acao: "atualizar_listas" } relê as listas da conta (lista criada depois na Brevo).
 */
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";

import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { requireRole } from "@/lib/auth/require-role";
import { ChaveBrevoInvalida, FalhaNaBrevo } from "@/lib/email-marketing/brevo/api";
import { gravarListas, lerConexaoDaTela } from "@/lib/email-marketing/conexao-server";
import { sincronizarBrevoSchema } from "@/lib/email-marketing/schemas";
import { COLUNAS_CONEXAO, clienteDaConexao, sincronizarConexao, type Conexao } from "@/lib/email-marketing/sincronizar";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function POST(req: NextRequest): Promise<Response> {
  const requestId = randomUUID();
  const authz = await requireRole("admin", { requestId, resource: "email_marketing_conexoes" });
  if (!authz.ok) return authz.response;

  let raw: unknown = {};
  try {
    const t = await req.text();
    raw = t ? JSON.parse(t) : {};
  } catch {
    return fail("invalid_request", "Body JSON inválido.", 400, { requestId });
  }
  const parsed = sincronizarBrevoSchema.safeParse(raw);
  if (!parsed.success) return fail("validation_failed", "Ação inválida.", 422, { requestId });
  const { acao } = parsed.data;

  const admin = createAdminClient();
  const { data } = await admin
    .from("email_marketing_conexoes")
    .select(COLUNAS_CONEXAO)
    .eq("organization_id", authz.org.orgId)
    .eq("provider", "brevo")
    .maybeSingle();
  if (!data) return fail("not_found", "Conecte a Brevo primeiro.", 404, { requestId });
  let conexao = data as unknown as Conexao;

  if (acao === "atualizar_listas") {
    const cliente = await clienteDaConexao(admin, conexao);
    if (!cliente) return fail("internal_error", "Não foi possível abrir a chave guardada.", 500, { requestId });
    try {
      await gravarListas(admin, authz.org.orgId, conexao.id, await cliente.listas());
    } catch (err) {
      if (err instanceof ChaveBrevoInvalida) return fail("validation_failed", "A Brevo recusou a chave guardada. Conecte de novo com uma chave nova.", 422, { requestId });
      const motivo = err instanceof FalhaNaBrevo ? err.message : "erro inesperado";
      return fail("upstream_unavailable", `Não foi possível ler as listas (${motivo}).`, 502, { requestId });
    }
    return ok({ conexao: await lerConexaoDaTela(admin, authz.org.orgId) }, { requestId });
  }

  if (acao === "desde_o_inicio") {
    await admin.from("email_marketing_conexoes").update({ cursor_em: null, cursor_offset: 0 }).eq("id", conexao.id);
    conexao = { ...conexao, cursor_em: null, cursor_offset: 0 };
  }

  await audit({
    action: "email_marketing.sync_requested",
    actorUserId: authz.user.id,
    organizationId: authz.org.orgId,
    resourceType: "email_marketing_conexoes",
    resourceId: conexao.id,
    requestId,
    metadata: { acao },
  });

  const r = await sincronizarConexao(admin, conexao, { orcamentoMs: 40_000, requestId });
  // Não terminou (importação grande): o cron continua a cada minuto.
  if (!r.terminou && r.ok) {
    await admin.from("email_marketing_conexoes").update({ sync_pedido_em: new Date().toISOString() }).eq("id", conexao.id);
  }
  return ok({ rodada: r, conexao: await lerConexaoDaTela(admin, authz.org.orgId) }, { requestId });
}
