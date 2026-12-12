/**
 * GET  /api/v1/channels/templates — o espelho local + o CONTRATO derivado de cada um.
 * POST /api/v1/channels/templates — força um sync com a Graph API.
 *
 * O contrato vai derivado no payload, e não guardado no banco, de propósito: guardar
 * o derivado criaria a segunda fonte da verdade que esta fase inteira existe para
 * eliminar. A tela e o montador de envio chamam a MESMA `deriveTemplateContract`.
 *
 * Nenhum campo aqui é "quantidade de parâmetros". O número é consequência dos slots;
 * se algum dia aparecer um campo editável com esse nome, o desenho vazou.
 */
import { randomUUID } from "node:crypto";
import type { NextRequest, NextResponse } from "next/server";
import { z } from "zod";

import { audit } from "@/lib/audit";
import { fail, ok } from "@/lib/api/wrappers";
import { requireAuth, resolveActiveOrg } from "@/lib/auth/server";
import { ROLE_RANK } from "@/lib/auth/types";
import { getAdapter } from "@/lib/channels";
import { CHANNEL_PROVIDER_META } from "@/lib/channels/capabilities";
import { descreverUsos, usosDoModelo } from "@/lib/channels/meta/apagar-modelo";
import { resolveMetaCreds } from "@/lib/channels/meta/credentials";
import { metaSessionEscolhida } from "@/lib/channels/meta/session";
import { normalizeRejectedReason } from "@/lib/channels/meta/webhook";
import { deriveTemplateContract, describeAddress } from "@/lib/channels/meta/template-contract";
import { syncTemplates } from "@/lib/channels/meta/template-sync";
import { ehModeloJaExistente, ehRecusaDaPlataforma } from "@/lib/channels/template-error";
import { createAdminClient } from "@/lib/supabase/admin";
import { logger } from "@/lib/logger";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** Estados em que a Meta aceita editar o conteúdo (em revisão ela recusa). */
const STATUS_EDITAVEL = ["APPROVED", "REJECTED", "PAUSED"];

/** Um template pronto para a tela: o que a Meta diz + o contrato derivado. */
export interface TemplateView {
  name: string;
  language: string;
  status: string;
  category: string | null;
  rejectedReason: string | null;
  qualityScore: string | null;
  parameterFormat: string;
  contractHash: string;
  syncedAt: string;
  slots: Array<{
    key: string;
    expects: string;
    onde: string;
  }>;
  /**
   * Texto de cada componente que carrega parâmetro, INTEIRO e uma vez só.
   * Antes a tela mostrava o corpo repetido a cada slot, cada linha destacando o
   * seu e deixando o vizinho cru — correto e ilegível. A UI marca os `{{n}}`.
   */
  previews: Array<{ onde: string; text: string }>;
  /** A definição crua — de onde sai o texto que vai no corpo do envio. */
  components: unknown[];
}

/** Textos com placeholder, achatados (inclui os de dentro de card de carrossel). */
function textPreviews(components: unknown): Array<{ onde: string; text: string }> {
  const out: Array<{ onde: string; text: string }> = [];
  const visita = (lista: unknown, prefixo: string) => {
    if (!Array.isArray(lista)) return;
    for (const c of lista as Array<Record<string, unknown>>) {
      const tipo = String(c.type ?? "").toUpperCase();
      if (Array.isArray(c.cards)) {
        (c.cards as Array<Record<string, unknown>>).forEach((card, i) =>
          visita(card.components, `card ${i + 1} › `),
        );
        continue;
      }
      const texto = typeof c.text === "string" ? c.text : "";
      if (!texto.includes("{{")) continue;
      out.push({ onde: `${prefixo}${tipo === "HEADER" ? "cabeçalho" : "corpo"}`, text: texto });
    }
  };
  visita(components, "");
  return out;
}

type OrgGate =
  | { autorizado: true; orgId: string }
  | { autorizado: false; resposta: NextResponse };

async function orgOrFail(requestId: string): Promise<OrgGate> {
  const user = await requireAuth();
  const activeOrg = await resolveActiveOrg(user);
  if (!activeOrg || ROLE_RANK[activeOrg.role] < ROLE_RANK.admin) {
    return {
      autorizado: false,
      resposta: fail("forbidden", "admin_required", 403, { requestId }),
    };
  }
  return { autorizado: true, orgId: activeOrg.orgId };
}

export async function GET(req: NextRequest): Promise<NextResponse> {
  const requestId = randomUUID();
  const r = await orgOrFail(requestId);
  if (!r.autorizado) return r.resposta;

  const admin = createAdminClient();

  // `?channel_session_id=`: a lista é a de UM número. Com mais de um número oficial na
  // organização, sem isto os modelos de todos vinham misturados (e repetidos, já que o mesmo
  // nome existe em cada número) e a sessão devolvida era sempre a mais antiga. Sem o parâmetro
  // o comportamento é o de sempre (primeiro número) — as telas de Conexões dependem dele.
  const pedido = req.nextUrl.searchParams.get("channel_session_id");
  if (pedido !== null && !z.string().uuid().safeParse(pedido).success) {
    return fail("invalid_request", "channel_session_id_invalido", 422, { requestId });
  }
  const sessao = await metaSessionEscolhida(r.orgId, pedido);
  if (pedido !== null && !sessao) {
    return fail("not_found", "Número não encontrado nesta organização.", 404, { requestId });
  }

  let consulta = admin
    .from("meta_templates")
    .select(
      "name, language, status, category, rejected_reason, quality_score, parameter_format, contract_hash, components, synced_at",
    )
    .eq("organization_id", r.orgId);
  if (pedido !== null) consulta = consulta.eq("channel_session_id", pedido);
  const { data, error } = await consulta.order("status").order("name");

  if (error) return fail("internal_error", error.message, 500, { requestId });

  const templates: TemplateView[] = (data ?? []).map((row) => {
    const contrato = deriveTemplateContract({
      name: row.name,
      language: row.language,
      parameter_format: row.parameter_format,
      components: row.components as never,
    });
    return {
      name: row.name,
      language: row.language,
      status: row.status,
      category: row.category,
      // Normaliza na LEITURA também: o "NONE" da Meta pode ter sido gravado por
      // uma versão anterior ao conserto, e um clone atualizado ainda o carrega.
      rejectedReason: normalizeRejectedReason(row.rejected_reason),
      qualityScore: row.quality_score,
      parameterFormat: contrato.parameterFormat,
      contractHash: row.contract_hash,
      syncedAt: row.synced_at,
      slots: contrato.slots.map((s) => ({
        key: s.key,
        expects: s.expects,
        onde: describeAddress(s.address),
      })),
      previews: textPreviews(row.components),
      // A DEFINIÇÃO crua, como a rota do canal intermediado já devolve.
      //
      // `previews` não serve para isto: ele filtra por `{{` (só interessa
      // mostrar o que tem variável), então um modelo SEM variável sai com a
      // lista vazia — e são exatamente esses que o operador consegue disparar
      // sem preencher nada. O seletor da janela fechada monta o corpo da
      // mensagem a partir daqui; sem o campo, ele caía no NOME TÉCNICO do
      // modelo e era isso que o cliente recebia.
      components: (row.components as unknown[]) ?? [],
    };
  });

  return ok({
    // `null` aqui não é "erro": é o estado de quem não tem canal oficial ATIVO —
    // nunca conectou, ou conectou e excluiu —, e a tela precisa distingui-lo de
    // "conectado, porém sem template".
    waba: sessao?.wabaId ?? null,
    // A tela de campanhas precisa do id da SESSÃO (não só da WABA) pra gravar
    // em `whatsapp_campaigns.channel_session_id` — sem isto ela teria que
    // adivinhar qual sessão bate com esta WABA.
    channelSessionId: sessao?.id ?? null,
    templates,
  });
}

/**
 * Sincroniza com a Meta, ou CRIA uma definição nova antes de sincronizar.
 *
 * Achado ao vivo (RevitaFio Mossoró): esta rota lia `META_SYSTEM_USER_TOKEN`
 * do ambiente direto — o mesmo bug corrigido em `adapters/meta-cloud.ts`. Uma
 * instalação que conecta pela tela ("Conectar canal oficial") guarda a
 * credencial na SESSÃO, não no `.env`, e "Sincronizar com a Meta" falhava com
 * `missing_meta_token` para todo canal conectado assim — silenciosamente,
 * porque a tela não distinguia "sem canal" de "canal sem token no ambiente".
 */
export async function POST(req: NextRequest): Promise<NextResponse> {
  const requestId = randomUUID();
  const r = await orgOrFail(requestId);
  if (!r.autorizado) return r.resposta;

  const corpo = (await req.json().catch(() => ({}))) as {
    /** Qual número oficial. Sem ele, o primeiro da organização (quem tem um número só). */
    channel_session_id?: string;
    acao?: string;
    name?: string;
    language?: string;
    category?: string;
    components?: unknown[];
  };

  const escolha = corpo.channel_session_id ?? null;
  if (escolha !== null && !z.string().uuid().safeParse(escolha).success) {
    return fail("invalid_request", "channel_session_id_invalido", 422, { requestId });
  }
  const sessao = await metaSessionEscolhida(r.orgId, escolha);
  if (!sessao?.wabaId || !sessao.phoneNumberId) {
    return fail("invalid_request", "no_meta_channel", 400, { requestId });
  }

  const admin = createAdminClient();
  const creds = await resolveMetaCreds(admin, sessao.phoneNumberId);
  if (!creds) return fail("invalid_request", "missing_meta_token", 400, { requestId });

  try {
    if (corpo.acao === "criar") {
      if (!corpo.name || !corpo.language || !Array.isArray(corpo.components)) {
        return fail("invalid_request", "Faltam nome, idioma ou conteúdo.", 400, { requestId });
      }
      const adapter = getAdapter(CHANNEL_PROVIDER_META);
      if (!adapter.templates) {
        return fail("not_implemented", "Este canal não gerencia definições.", 501, { requestId });
      }
      // A plataforma valida formato do nome e conteúdo — a recusa dela chega
      // inteira ao operador. Não duplicamos a regra: regra copiada envelhece
      // separada da fonte.
      await adapter.templates.create({
        sessionRef: sessao.phoneNumberId,
        draft: {
          name: corpo.name,
          language: corpo.language,
          category: (corpo.category ?? "UTILITY") as "AUTHENTICATION" | "MARKETING" | "UTILITY",
          components: corpo.components,
        },
      });
      await audit({
        action: "template.created",
        organizationId: r.orgId,
        resourceType: "channel_session",
        resourceId: sessao.id,
        requestId,
        metadata: { name: corpo.name, language: corpo.language },
      });
    }

    if (corpo.acao === "editar") {
      if (!corpo.name || !corpo.language || !Array.isArray(corpo.components)) {
        return fail("invalid_request", "Faltam nome, idioma ou conteúdo.", 400, { requestId });
      }
      // A Meta só deixa editar modelo aprovado, recusado ou pausado. Em revisão
      // não: a recusa dela seria um erro genérico, e dizer o motivo aqui é mais útil.
      const { data: atual } = await admin
        .from("meta_templates")
        .select("status")
        .eq("organization_id", r.orgId)
        .eq("waba_id", sessao.wabaId)
        .eq("name", corpo.name)
        .eq("language", corpo.language)
        .maybeSingle();
      if (!atual) return fail("not_found", "Modelo não encontrado.", 404, { requestId });
      if (!STATUS_EDITAVEL.includes(String(atual.status))) {
        return fail(
          "state_conflict",
          "Este modelo está em revisão na Meta. Espere a decisão para editar.",
          409,
          { requestId },
        );
      }
      const adapter = getAdapter(CHANNEL_PROVIDER_META);
      if (!adapter.templates) {
        return fail("not_implemented", "Este canal não gerencia definições.", 501, { requestId });
      }
      // Só o CONTEÚDO muda: nome e idioma identificam o modelo, e a categoria de
      // um modelo aprovado a Meta não deixa trocar — por isso nem é enviada.
      await adapter.templates.update({
        sessionRef: sessao.phoneNumberId,
        name: corpo.name,
        language: corpo.language,
        patch: { components: corpo.components },
      });
      await audit({
        action: "template.updated",
        organizationId: r.orgId,
        resourceType: "channel_session",
        resourceId: sessao.id,
        requestId,
        metadata: { name: corpo.name, language: corpo.language, status_antes: atual.status },
      });
    }

    // Sincroniza sempre — inclusive depois de criar: a definição nasce em
    // revisão, e o operador precisa VER que ela existe e está pendente.
    const counts = await syncTemplates({
      organizationId: r.orgId,
      wabaId: sessao.wabaId,
      channelSessionId: sessao.id,
      token: creds.token,
      graphVersion: creds.graphVersion,
    });
    return ok(counts);
  } catch (err) {
    // A falha da Graph API vira mensagem legível na tela, não 500 mudo — o
    // operador precisa saber se é token vencido, WABA errada, nome inválido
    // ou rede. Loga também: achado ao vivo que esta rota devolvia o motivo
    // pro CLIENTE mas não escrevia nada no servidor — sem o navegador aberto
    // na hora, o motivo real não tinha como ser investigado depois.
    const mensagem = err instanceof Error ? err.message : "sync_failed";
    logger.error("channels/templates: criar/sincronizar falhou", {
      organization_id: r.orgId,
      acao: corpo.acao ?? "sync",
      request_id: requestId,
      error: mensagem,
    });
    // Achado ao vivo (RevitaFio Mossoró): esta rota devolvia 502 pra QUALQUER
    // falha — inclusive a Meta respondendo "nome inválido". O proxy da
    // hospedagem intercepta 502/503/504 (são o sinal de "o gateway não
    // alcançou o serviço") e troca o corpo pela PRÓPRIA página de erro,
    // engolindo o JSON com o motivo real — o operador via uma página HTML
    // genérica ("Not Found" / "Service is not reachable") em vez da frase
    // que `template-ops.ts` extraiu com tanto cuidado. A Meta RESPONDEU e
    // recusou o conteúdo — isso é 422 (cliente pode corrigir e reenviar),
    // não uma falha de gateway. 503 (`upstream_unavailable`, mesmo código já
    // usado em `admin/users/route.ts`) fica só pro caso em que a chamada à
    // Graph API nem voltou.
    // O modelo já existe nesse número (envio em dobro, ou criado antes): atualiza o espelho
    // para a lista mostrar o que a Meta tem e em que situação — sem isso, só quem clicasse
    // em "Sincronizar" veria — e diz o que fazer, em vez da frase crua em inglês.
    if (corpo.acao === "criar" && ehModeloJaExistente(mensagem)) {
      await syncTemplates({
        organizationId: r.orgId,
        wabaId: sessao.wabaId,
        channelSessionId: sessao.id,
        token: creds.token,
        graphVersion: creds.graphVersion,
      }).catch(() => undefined);
      return fail(
        "state_conflict",
        `Este número já tem o modelo "${corpo.name ?? ""}" nesse idioma — se você acabou de enviar, a Meta já recebeu. Veja a situação dele na lista; não precisa enviar de novo. Para mudar o conteúdo, edite o modelo ou use outro nome.`,
        409,
        { requestId },
      );
    }
    const recusadaPelaMeta = ehRecusaDaPlataforma(mensagem);
    return fail(
      recusadaPelaMeta ? "unprocessable_entity" : "upstream_unavailable",
      mensagem,
      recusadaPelaMeta ? 422 : 503,
      { requestId },
    );
  }
}

const apagarSchema = z.object({ name: z.string().trim().min(1).max(512) });

/**
 * DELETE /api/v1/channels/templates?name=... — apaga o modelo NA META e tira do
 * espelho. Barrado (409) enquanto alguma automação ou campanha aberta usa o
 * nome: ver `lib/channels/meta/apagar-modelo.ts`.
 *
 * A Meta apaga por nome, então todos os idiomas daquele nome saem juntos — a
 * tela avisa isso na confirmação.
 */
export async function DELETE(req: NextRequest): Promise<NextResponse> {
  const requestId = randomUUID();
  const r = await orgOrFail(requestId);
  if (!r.autorizado) return r.resposta;

  const parsed = apagarSchema.safeParse({ name: req.nextUrl.searchParams.get("name") ?? "" });
  if (!parsed.success) return fail("invalid_request", "Falta o nome do modelo.", 400, { requestId });
  const nome = parsed.data.name;

  const escolha = req.nextUrl.searchParams.get("channel_session_id");
  if (escolha !== null && !z.string().uuid().safeParse(escolha).success) {
    return fail("invalid_request", "channel_session_id_invalido", 422, { requestId });
  }
  const sessao = await metaSessionEscolhida(r.orgId, escolha);
  if (!sessao?.wabaId || !sessao.phoneNumberId) {
    return fail("invalid_request", "no_meta_channel", 400, { requestId });
  }

  const admin = createAdminClient();
  const { data: existe } = await admin
    .from("meta_templates")
    .select("language")
    .eq("organization_id", r.orgId)
    .eq("waba_id", sessao.wabaId)
    .eq("name", nome);
  const idiomas = ((existe ?? []) as { language: string }[]).map((l) => l.language);
  if (idiomas.length === 0) return fail("not_found", "Modelo não encontrado.", 404, { requestId });

  // Só o que sai por ESTE número segura o modelo dele (o mesmo nome pode existir no outro).
  const usos = await usosDoModelo(admin, r.orgId, nome, sessao.id);
  if (usos.length > 0) {
    return fail("state_conflict", descreverUsos(usos), 409, { requestId, details: { usos } });
  }

  const adapter = getAdapter(CHANNEL_PROVIDER_META);
  if (!adapter.templates) {
    return fail("not_implemented", "Este canal não gerencia definições.", 501, { requestId });
  }

  try {
    await adapter.templates.remove({ sessionRef: sessao.phoneNumberId, name: nome });
  } catch (err) {
    const mensagem = err instanceof Error ? err.message : "delete_failed";
    logger.error("channels/templates: apagar falhou", {
      organization_id: r.orgId,
      request_id: requestId,
      error: mensagem,
    });
    const recusadaPelaMeta = ehRecusaDaPlataforma(mensagem);
    return fail(
      recusadaPelaMeta ? "unprocessable_entity" : "upstream_unavailable",
      mensagem,
      recusadaPelaMeta ? 422 : 503,
      { requestId },
    );
  }

  // A Meta já apagou: o espelho acompanha. Mensagens antigas guardam o nome em
  // texto (`messages.template_name`), então o histórico não perde nada.
  const { error } = await admin
    .from("meta_templates")
    .delete()
    .eq("organization_id", r.orgId)
    .eq("waba_id", sessao.wabaId)
    .eq("name", nome);
  if (error) {
    logger.error("channels/templates: espelho não acompanhou o apagar", {
      organization_id: r.orgId,
      request_id: requestId,
      error: error.message,
    });
  }

  await audit({
    action: "template.deleted",
    organizationId: r.orgId,
    resourceType: "channel_session",
    resourceId: sessao.id,
    requestId,
    metadata: { name: nome, languages: idiomas },
  });

  return ok({ name: nome, languages: idiomas });
}
