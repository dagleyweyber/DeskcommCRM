/**
 * /api/v1/integrations/email-marketing/brevo — conexão da unidade com a Brevo.
 *
 * GET    (manager+) a conexão (sem a chave), as listas e os números da última rodada.
 * POST   (admin) conecta ou troca a chave: confere na Brevo ANTES de gravar, lê as
 *        listas (entram desligadas) e cria o aviso em tempo real. Conexão nova só traz
 *        quem entrar DAQUI PARA FRENTE; "importar quem já está nas listas" é uma ação
 *        explícita (rota /sincronizar).
 * PUT    (admin) funil/etapa de entrada, atributos de nome e WhatsApp, listas ativas e tags.
 * DELETE (admin) desconecta: apaga o aviso na Brevo (melhor esforço) e a conexão. Os
 *        contatos e leads que já entraram ficam no CRM.
 */
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";

import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { requireRole } from "@/lib/auth/require-role";
import { ChaveBrevoInvalida, FalhaNaBrevo, criarClienteBrevo } from "@/lib/email-marketing/brevo/api";
import { criarAvisoNaBrevo, gravarListas, lerConexaoDaTela } from "@/lib/email-marketing/conexao-server";
import { configurarBrevoSchema, conectarBrevoSchema } from "@/lib/email-marketing/schemas";
import { clienteDaConexao } from "@/lib/email-marketing/sincronizar";
import { createAdminClient } from "@/lib/supabase/admin";
import { encryptWebhookSecret } from "@/lib/webhooks/secrets";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const RECURSO = "email_marketing_conexoes";

/** Endereço PÚBLICO do CRM (o que a Brevo alcança), pelo cabeçalho do proxy. */
function origemPublica(req: NextRequest): string {
  const host = req.headers.get("x-forwarded-host") ?? req.headers.get("host") ?? "localhost:3000";
  const proto = req.headers.get("x-forwarded-proto") ?? (host.startsWith("localhost") ? "http" : "https");
  return `${proto.split(",")[0]!.trim()}://${host.split(",")[0]!.trim()}`;
}

async function lerJson(req: NextRequest): Promise<unknown> {
  const t = await req.text();
  return t ? JSON.parse(t) : {};
}

export async function GET(): Promise<Response> {
  const requestId = randomUUID();
  const authz = await requireRole("manager", { requestId, resource: RECURSO });
  if (!authz.ok) return authz.response;
  try {
    return ok(await lerConexaoDaTela(createAdminClient(), authz.org.orgId), { requestId });
  } catch {
    return fail("internal_error", "Erro ao ler a conexão com a Brevo.", 500, { requestId });
  }
}

export async function POST(req: NextRequest): Promise<Response> {
  const requestId = randomUUID();
  const authz = await requireRole("admin", { requestId, resource: RECURSO });
  if (!authz.ok) return authz.response;
  const { user, org } = authz;

  let raw: unknown;
  try {
    raw = await lerJson(req);
  } catch {
    return fail("invalid_request", "Body JSON inválido.", 400, { requestId });
  }
  const parsed = conectarBrevoSchema.safeParse(raw);
  if (!parsed.success) {
    return fail("validation_failed", parsed.error.issues[0]?.message ?? "Dados inválidos.", 422, { requestId });
  }
  const { chave } = parsed.data;

  const cliente = criarClienteBrevo({ chave });
  let conta: Awaited<ReturnType<typeof cliente.conta>>;
  let listas: Awaited<ReturnType<typeof cliente.listas>>;
  try {
    conta = await cliente.conta();
    listas = await cliente.listas();
  } catch (err) {
    if (err instanceof ChaveBrevoInvalida) {
      return fail("validation_failed", "A Brevo recusou esta chave. Confira se copiou a chave de API inteira (Brevo → SMTP e API → Chaves de API).", 422, { requestId });
    }
    const motivo = err instanceof FalhaNaBrevo ? err.message : "erro inesperado";
    return fail("upstream_unavailable", `Não foi possível falar com a Brevo agora (${motivo}). Tente de novo em instantes.`, 502, { requestId });
  }

  const admin = createAdminClient();
  const cifrada = await encryptWebhookSecret(admin, chave);
  if (!cifrada) return fail("internal_error", "Não foi possível cifrar a chave (chave de criptografia do servidor ausente).", 500, { requestId });

  const { data: anterior } = await admin
    .from("email_marketing_conexoes")
    .select("id, webhook_id, credential_encrypted, cursor_em")
    .eq("organization_id", org.orgId)
    .eq("provider", "brevo")
    .maybeSingle();

  // Troca de chave: o aviso antigo (da chave/conta anterior) sai antes de criar o novo.
  if (anterior?.webhook_id) {
    const antigo = await clienteDaConexao(admin, anterior as { credential_encrypted: string });
    await antigo?.apagarWebhook(anterior.webhook_id as string).catch(() => undefined);
  }
  const aviso = await criarAvisoNaBrevo(cliente, origemPublica(req));

  const agora = new Date().toISOString();
  const { data: salvo, error } = await admin
    .from("email_marketing_conexoes")
    .upsert(
      {
        organization_id: org.orgId,
        provider: "brevo",
        credential_encrypted: cifrada,
        credential_last4: chave.slice(-4),
        conta_email: conta.email ?? null,
        conta_nome: conta.companyName ?? null,
        status: "healthy",
        last_error: null,
        falhas_seguidas: 0,
        // Conexão nova começa AGORA; troca de chave mantém de onde parou.
        cursor_em: (anterior?.cursor_em as string | null | undefined) ?? agora,
        ...(anterior ? {} : { cursor_offset: 0 }),
        webhook_id: aviso.webhook_id,
        webhook_path_token: aviso.webhook_path_token,
        webhook_token_hash: aviso.webhook_token_hash,
        created_by_user_id: user.id,
      },
      { onConflict: "organization_id,provider" },
    )
    .select("id")
    .single();
  if (error || !salvo) return fail("internal_error", "Erro ao salvar a conexão com a Brevo.", 500, { requestId });

  try {
    await gravarListas(admin, org.orgId, salvo.id as string, listas);
  } catch {
    return fail("internal_error", "Conectou, mas não foi possível gravar as listas. Clique em \"Atualizar listas\".", 500, { requestId });
  }
  await admin
    .from("agent_inbox_items")
    .update({ status: "resolved" })
    .eq("organization_id", org.orgId)
    .eq("ref_kind", "email_marketing")
    .eq("ref_id", salvo.id as string)
    .neq("status", "resolved");

  await audit({
    action: "email_marketing.connected",
    actorUserId: user.id,
    organizationId: org.orgId,
    resourceType: RECURSO,
    resourceId: salvo.id as string,
    requestId,
    metadata: { provider: "brevo", listas: listas.length, aviso_em_tempo_real: Boolean(aviso.webhook_id), motivo_sem_aviso: aviso.motivo },
  });

  return ok(
    { conexao: await lerConexaoDaTela(admin, org.orgId), motivo_sem_aviso: aviso.motivo },
    { status: 201, requestId },
  );
}

export async function PUT(req: NextRequest): Promise<Response> {
  const requestId = randomUUID();
  const authz = await requireRole("admin", { requestId, resource: RECURSO });
  if (!authz.ok) return authz.response;
  const { user, org } = authz;

  let raw: unknown;
  try {
    raw = await lerJson(req);
  } catch {
    return fail("invalid_request", "Body JSON inválido.", 400, { requestId });
  }
  const parsed = configurarBrevoSchema.safeParse(raw);
  if (!parsed.success) {
    return fail("validation_failed", parsed.error.issues[0]?.message ?? "Dados inválidos.", 422, { requestId });
  }
  const cfg = parsed.data;
  const admin = createAdminClient();

  const { data: conexao } = await admin
    .from("email_marketing_conexoes")
    .select("id")
    .eq("organization_id", org.orgId)
    .eq("provider", "brevo")
    .maybeSingle();
  if (!conexao) return fail("not_found", "Conecte a Brevo primeiro.", 404, { requestId });

  if (cfg.stage_id) {
    const { data: etapa } = await admin
      .from("crm_stages")
      .select("id, pipeline_id, organization_id")
      .eq("id", cfg.stage_id)
      .maybeSingle();
    if (!etapa || etapa.organization_id !== org.orgId || etapa.pipeline_id !== cfg.pipeline_id) {
      return fail("validation_failed", "A etapa escolhida não é deste funil.", 422, { requestId });
    }
  }
  if (cfg.listas.some((l) => l.ativa) && !cfg.stage_id) {
    return fail("validation_failed", "Escolha o funil e a etapa em que o lead entra antes de ligar uma lista.", 422, { requestId });
  }

  const { error } = await admin
    .from("email_marketing_conexoes")
    .update({ pipeline_id: cfg.pipeline_id, stage_id: cfg.stage_id, campo_nome: cfg.campo_nome, campo_telefone: cfg.campo_telefone })
    .eq("id", conexao.id as string);
  if (error) return fail("internal_error", "Erro ao salvar a configuração.", 500, { requestId });

  for (const l of cfg.listas) {
    const { error: e } = await admin
      .from("email_marketing_listas")
      .update({ ativa: l.ativa, tag: l.tag })
      .eq("conexao_id", conexao.id as string)
      .eq("lista_externa_id", l.lista_externa_id);
    if (e) return fail("internal_error", "Erro ao salvar as listas.", 500, { requestId });
  }

  await audit({
    action: "email_marketing.configured",
    actorUserId: user.id,
    organizationId: org.orgId,
    resourceType: RECURSO,
    resourceId: conexao.id as string,
    requestId,
    metadata: {
      pipeline_id: cfg.pipeline_id,
      stage_id: cfg.stage_id,
      listas_ativas: cfg.listas.filter((l) => l.ativa).map((l) => l.lista_externa_id),
    },
  });
  return ok(await lerConexaoDaTela(admin, org.orgId), { requestId });
}

export async function DELETE(): Promise<Response> {
  const requestId = randomUUID();
  const authz = await requireRole("admin", { requestId, resource: RECURSO });
  if (!authz.ok) return authz.response;
  const admin = createAdminClient();

  const { data: conexao } = await admin
    .from("email_marketing_conexoes")
    .select("id, webhook_id, credential_encrypted")
    .eq("organization_id", authz.org.orgId)
    .eq("provider", "brevo")
    .maybeSingle();
  if (!conexao) return ok({ disconnected: true }, { requestId });

  if (conexao.webhook_id) {
    const cliente = await clienteDaConexao(admin, conexao as { credential_encrypted: string });
    await cliente?.apagarWebhook(conexao.webhook_id as string).catch(() => undefined);
  }
  const { error } = await admin.from("email_marketing_conexoes").delete().eq("id", conexao.id as string);
  if (error) return fail("internal_error", "Erro ao desconectar a Brevo.", 500, { requestId });

  await audit({
    action: "email_marketing.disconnected",
    actorUserId: authz.user.id,
    organizationId: authz.org.orgId,
    resourceType: RECURSO,
    resourceId: conexao.id as string,
    requestId,
    metadata: { provider: "brevo" },
  });
  return ok({ disconnected: true }, { requestId });
}
