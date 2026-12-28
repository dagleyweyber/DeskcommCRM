/**
 * Webhook da Meta (Cloud API) — verificação e parse. **Puro e síncrono**: nada
 * aqui toca banco nem rede, para que cada regra seja testável sem ambiente.
 *
 * Duas diferenças em relação ao webhook do WAHA (`lib/waha/ingest.ts`), e as duas
 * já morderam quem tentou reaproveitar o outro:
 *
 *   1. **HMAC SHA-256, não SHA-512**, e o header vem prefixado: `X-Hub-Signature-256:
 *      sha256=<hex>`. Comparar sem tirar o prefixo reprova sempre.
 *   2. **A chave é o App Secret**, não um segredo por sessão. Um App Secret vale para
 *      todas as WABAs do app — por isso a rota ainda usa token no path, para amarrar
 *      o payload a UMA organização antes de confiar nele.
 *
 * `hub.challenge` (GET) faz parte do protocolo: a Meta só passa a entregar eventos
 * depois que o endpoint devolve o desafio **em texto puro** — não JSON, não
 * `{data:...}`. Envelopar quebra a verificação com uma mensagem inútil no dashboard.
 */
import { createHmac, timingSafeEqual } from "node:crypto";

import {
  parseCoexistenceChange,
  parseHistoryDeclinedTopLevel,
  type CoexistenceEvent,
} from "./coexistence-webhook";

/** Assinatura da Meta: `sha256=<hex>` no header `X-Hub-Signature-256`. */
export function verifyMetaSignature(
  rawBody: string,
  signatureHeader: string | null,
  appSecret: string,
): boolean {
  if (!signatureHeader || !appSecret) return false;
  const [algo, received] = signatureHeader.split("=");
  if (algo !== "sha256" || !received) return false;

  const expected = createHmac("sha256", appSecret).update(rawBody, "utf8").digest("hex");
  // timingSafeEqual estoura se os tamanhos diferem — comparar antes evita
  // transformar assinatura malformada em exceção 500.
  if (received.length !== expected.length) return false;
  return timingSafeEqual(Buffer.from(received, "hex"), Buffer.from(expected, "hex"));
}

/** Resposta do handshake de verificação (GET). `null` = recusar com 403. */
export function verificationChallenge(
  params: URLSearchParams,
  expectedVerifyToken: string,
): string | null {
  if (params.get("hub.mode") !== "subscribe") return null;
  if (!expectedVerifyToken) return null;
  if (params.get("hub.verify_token") !== expectedVerifyToken) return null;
  return params.get("hub.challenge");
}

/** Um template mudou de estado na Meta — o evento que a Fase 3a persegue. */
export interface TemplateStatusEvent {
  kind: "template_status";
  wabaId: string;
  templateName: string;
  templateLanguage: string;
  event: string;
  reason: string | null;
  /**
   * `message_template_category` — a categoria com que a Meta DECIDIU. Achado ao
   * vivo (B'Laser, 2026-11-02): modelo criado como UTILITY foi aprovado como
   * MARKETING, e o espelho seguiu dizendo UTILITY porque só o status era lido.
   * Categoria muda preço e regra de envio; a tela não pode mentir sobre ela.
   */
  category: string | null;
}

/**
 * A Meta trocou a categoria de um template JÁ existente (`template_category_update`).
 * Só o aviso de mudança CONCLUÍDA vira evento — o de mudança agendada (vem com
 * `correct_category` e sem `previous_category`) traz em `new_category` a categoria
 * ATUAL, e gravá-la não mudaria nada; a troca de verdade chega em outro aviso.
 */
export interface TemplateCategoryEvent {
  kind: "template_category";
  wabaId: string;
  templateName: string;
  templateLanguage: string;
  previousCategory: string;
  newCategory: string;
}

/**
 * Mensagem ENVIADA PELO CONTATO. A metade que faltava do canal: sem ela o oficial
 * é um megafone — o cliente responde e nada chega, nenhum lead se move, o agente não
 * acorda, e a janela de 24h (que deriva de `last_inbound_at`) nunca abre.
 */
/**
 * O clique em anúncio que originou esta mensagem — a Meta manda isto no
 * `referral` da PRIMEIRA mensagem de uma conversa aberta por um anúncio
 * "Clique para o WhatsApp". `clickId` (`ctwa_clid`) é o identificador que a
 * própria Meta usa para casar uma conversão (Conversions API) com o anúncio
 * exato que originou o clique — é o dado que faltava pra saber QUAL anúncio
 * vendeu, não só QUE fonte é "meta_ads".
 */
export interface AdReferral {
  clickId: string | null;
  sourceId: string | null;
  sourceType: string | null;
  headline: string | null;
  sourceUrl: string | null;
}

export interface InboundMessageEvent {
  kind: "inbound_message";
  wabaId: string;
  /** Qual número NOSSO recebeu — é o que amarra a mensagem à sessão certa. */
  phoneNumberId: string;
  /** `wamid` — a chave de idempotência. A Meta re-entrega o que não recebe 2xx. */
  externalId: string;
  /**
   * `wa_id` do contato. **Pode vir sem o nono dígito** em celular brasileiro
   * (medido: 553198966398 para quem recebemos como 5531998966398) — quem resolve o
   * contato TEM de usar `phoneLookupVariants`, senão duplica a pessoa.
   *
   * `null` quando a Meta OMITE o telefone (pessoa com nome de usuário, sem contato nos
   * últimos 30 dias): nesse caso `userId` é o único identificador, e a mensagem NÃO
   * pode ser descartada.
   */
  from: string | null;
  /** BSUID da pessoa (`from_user_id`/`contacts[].user_id`). Sempre presente nos webhooks novos. */
  userId: string | null;
  profileName: string | null;
  sentAt: Date;
  /** `text` | `audio` | `image` | `video` | `document` | `sticker` | … */
  type: string;
  text: string | null;
  media: {
    id: string;
    /** A Meta manda URL pronta, com `ext=` de expiração — baixe na hora, não guarde. */
    url: string | null;
    mime: string | null;
    /** Nota de voz de verdade (não anexo de áudio). */
    voice: boolean;
  } | null;
  /** `null` quando a mensagem não veio de clique em anúncio (a maioria). */
  adReferral: AdReferral | null;
  /**
   * `context.id` — o wamid da NOSSA mensagem que o cliente respondeu (clique em
   * botão de modelo, ou "responder" no app). É o que liga a resposta ao envio
   * da automação de confirmação (migration 0201). `null` sem contexto.
   */
  replyToExternalId: string | null;
  /** `button.payload` do clique em botão de resposta rápida de modelo. */
  buttonPayload: string | null;
}

/** Status de entrega de uma mensagem que ENVIAMOS (sent/delivered/read/failed). */
export interface MessageStatusEvent {
  kind: "message_status";
  wabaId: string;
  externalId: string;
  status: string;
  recipient: string | null;
  errorCode: number | null;
  errorTitle: string | null;
  /**
   * `error.message` — geralmente um rótulo genérico ("Message failed to
   * send"), mesmo padrão de `template-ops.ts`'s `call()`: sozinho não diz o
   * motivo. Capturado mesmo assim porque às vezes é o único campo presente.
   */
  errorMessage: string | null;
  /** `error.error_data.details` — o campo que costuma ter o motivo ESPECÍFICO. */
  errorDetails: string | null;
  /** Quando a Meta registrou este status (`timestamp`, epoch em segundos); `null` sem o campo. */
  timestamp: Date | null;
}

/**
 * A nota de QUALIDADE de um modelo mudou (`message_template_quality_update`): GREEN, YELLOW,
 * RED ou UNKNOWN. É o aviso antecipado de que a Meta vai pausar o modelo — e o gatilho da
 * parada automática da campanha que o usa.
 */
export interface TemplateQualityEvent {
  kind: "template_quality";
  wabaId: string;
  templateName: string;
  templateLanguage: string;
  newScore: string;
  previousScore: string | null;
}

/**
 * A qualidade ou o limite de um NÚMERO mudou (`phone_number_quality_update`). `event` é o que
 * aconteceu (FLAGGED, UNFLAGGED, DOWNGRADE, UPGRADE…); `currentLimit`, o limite de contatos
 * por 24 h (TIER_250, TIER_1K…). O número vem como telefone, não como id.
 */
export interface PhoneQualityEvent {
  kind: "phone_quality";
  wabaId: string;
  displayPhoneNumber: string;
  event: string;
  currentLimit: string | null;
}

/** Alerta da Meta na conta (`account_alerts`): severidade, tipo e o texto que a Meta escreveu. */
export interface AccountAlertEvent {
  kind: "account_alert";
  wabaId: string;
  entityType: string | null;
  entityId: string | null;
  severity: string;
  status: string | null;
  alertType: string | null;
  description: string | null;
}

export type MetaWebhookEvent =
  | TemplateStatusEvent
  | TemplateCategoryEvent
  | TemplateQualityEvent
  | PhoneQualityEvent
  | AccountAlertEvent
  | MessageStatusEvent
  | InboundMessageEvent
  | CoexistenceEvent;

interface MetaChange {
  field?: string;
  value?: Record<string, unknown>;
}
interface MetaEntry {
  id?: string;
  changes?: MetaChange[];
}
export interface MetaWebhookEnvelope {
  object?: string;
  entry?: MetaEntry[];
}

/**
 * A Meta manda `rejected_reason: "NONE"` em template APROVADO (medido contra a WABA
 * real). Guardar o literal faz a tela anunciar um motivo de recusa que não existe.
 *
 * Mora aqui, no módulo puro, porque tem DOIS escritores da mesma coluna — o sync e
 * este webhook. Na prova ao vivo o webhook gravou `"NONE"` enquanto o sync gravava
 * `null`: a mesma linha ficava com convenções diferentes dependendo de quem a
 * tocou por último. Regra duplicada é regra que diverge.
 */
export function normalizeRejectedReason(v: unknown): string | null {
  const s = typeof v === "string" && v.length > 0 ? v : null;
  return s === null || s.toUpperCase() === "NONE" ? null : s;
}

function str(v: unknown): string | null {
  return typeof v === "string" && v.length > 0 ? v : null;
}

/** MARKETING | UTILITY | AUTHENTICATION, na grafia do sync (que grava o que a Graph devolve). */
function categoria(v: unknown): string | null {
  const s = str(v);
  return s ? s.toUpperCase() : null;
}

/** `raw.referral`, quando a mensagem veio de um clique em anúncio. */
function parseAdReferral(raw: Record<string, unknown>): AdReferral | null {
  const r = raw.referral as Record<string, unknown> | undefined;
  if (!r) return null;
  const clickId = str(r.ctwa_clid);
  const sourceId = str(r.source_id);
  // Sem NENHUM identificador útil, não vale gravar um objeto vazio — a
  // ausência (null) é o sinal de "não veio de anúncio", não um objeto com
  // tudo nulo por dentro.
  if (!clickId && !sourceId) return null;
  return {
    clickId,
    sourceId,
    sourceType: str(r.source_type),
    headline: str(r.headline),
    sourceUrl: str(r.source_url),
  };
}

/**
 * Extrai os eventos que nos interessam. **Evento desconhecido é IGNORADO, não erro** —
 * a Meta re-entrega tudo que não recebe 2xx, então devolver falha para um evento que
 * não nos interessa vira auto-DDoS: ela re-tenta o mesmo payload em backoff por horas.
 */
export function parseMetaWebhook(envelope: MetaWebhookEnvelope): MetaWebhookEvent[] {
  const out: MetaWebhookEvent[] = [];
  // A recusa de histórico (erro 2593109) chega sem envelope — ver `coexistence-webhook.ts`.
  if (envelope && (envelope as { object?: unknown }).object === undefined) {
    return parseHistoryDeclinedTopLevel(envelope);
  }
  if (envelope?.object !== "whatsapp_business_account") return out;

  for (const entry of envelope.entry ?? []) {
    const wabaId = str(entry.id) ?? "";
    for (const change of entry.changes ?? []) {
      const v = change.value ?? {};

      // Coexistência: ecos do celular, histórico e agenda. Parsers em módulo próprio.
      const coex = parseCoexistenceChange(change.field, wabaId, v);
      if (coex.length > 0) {
        out.push(...coex);
        continue;
      }

      if (change.field === "message_template_status_update") {
        const name = str(v.message_template_name);
        const language = str(v.message_template_language);
        if (!name || !language) continue; // payload capenga não vira linha meia-boca
        out.push({
          kind: "template_status",
          wabaId,
          templateName: name,
          templateLanguage: language,
          event: str(v.event) ?? "UNKNOWN",
          reason: normalizeRejectedReason(v.reason),
          category: categoria(v.message_template_category),
        });
        continue;
      }

      if (change.field === "message_template_quality_update") {
        const name = str(v.message_template_name);
        const language = str(v.message_template_language);
        const nova = str(v.new_quality_score);
        if (!name || !language || !nova) continue;
        out.push({
          kind: "template_quality",
          wabaId,
          templateName: name,
          templateLanguage: language,
          newScore: nova.toUpperCase(),
          previousScore: str(v.previous_quality_score)?.toUpperCase() ?? null,
        });
        continue;
      }

      if (change.field === "phone_number_quality_update") {
        const telefone = str(v.display_phone_number);
        const evento = str(v.event);
        if (!telefone || !evento) continue;
        out.push({
          kind: "phone_quality",
          wabaId,
          displayPhoneNumber: telefone,
          event: evento.toUpperCase(),
          // O nome do campo mudou entre versões da Graph API; os dois significam o mesmo limite.
          currentLimit:
            str(v.whatsapp_business_manager_messaging_limit) ?? str(v.current_limit) ?? str(v.messaging_limit_tier),
        });
        continue;
      }

      if (change.field === "account_alerts") {
        const info = (v.alert_info ?? {}) as Record<string, unknown>;
        const severidade = str(info.alert_severity);
        if (!severidade) continue;
        out.push({
          kind: "account_alert",
          wabaId,
          entityType: str(v.entity_type),
          entityId: str(v.entity_id),
          severity: severidade.toUpperCase(),
          status: str(info.alert_status),
          alertType: str(info.alert_type),
          description: str(info.alert_description),
        });
        continue;
      }

      if (change.field === "template_category_update") {
        const name = str(v.message_template_name);
        const language = str(v.message_template_language);
        const anterior = categoria(v.previous_category);
        const nova = categoria(v.new_category);
        // Sem `previous_category` é o aviso de mudança AGENDADA — ver TemplateCategoryEvent.
        if (!name || !language || !anterior || !nova) continue;
        out.push({
          kind: "template_category",
          wabaId,
          templateName: name,
          templateLanguage: language,
          previousCategory: anterior,
          newCategory: nova,
        });
        continue;
      }

      // Mensagens RECEBIDAS. Vem no mesmo `field: "messages"` das entregas — o que
      // separa é `messages[]` (do contato) vs `statuses[]` (das nossas). Tratar os
      // dois no mesmo `if` faria um mascarar o outro quando ambos vêm juntos.
      if (change.field === "messages" && Array.isArray(v.messages)) {
        const meta = (v.metadata ?? {}) as Record<string, unknown>;
        const contatos = Array.isArray(v.contacts) ? (v.contacts as Record<string, unknown>[]) : [];
        for (const raw of v.messages as Record<string, unknown>[]) {
          const id = str(raw.id);
          const from = str(raw.from);
          const fromUserId = str(raw.from_user_id);
          // Precisa de ALGUM identificador: telefone ou BSUID. Sem os dois, é payload
          // capenga e não vira linha meia-boca; com só o BSUID, é uma pessoa de verdade.
          if (!id || (!from && !fromUserId)) continue;

          const perfil = contatos.find(
            (c) => (from && str(c.wa_id) === from) || (fromUserId && str(c.user_id) === fromUserId),
          );
          const tipo = str(raw.type) ?? "unknown";
          const corpoMidia = raw[tipo] as Record<string, unknown> | undefined;

          out.push({
            kind: "inbound_message",
            wabaId,
            phoneNumberId: str(meta.phone_number_id) ?? "",
            externalId: id,
            from,
            userId: fromUserId ?? str(perfil?.user_id),
            profileName: str((perfil?.profile as Record<string, unknown> | undefined)?.name),
            // A Meta manda epoch em SEGUNDOS, string. Passar direto ao Date daria 1970.
            sentAt: new Date(Number(str(raw.timestamp) ?? "0") * 1000),
            type: tipo,
            // `button`: clique num botão de resposta rápida de template
            // ("Confirmo presença"/"Preciso remarcar") — o texto visível do
            // botão É a resposta do cliente, mesmo papel do corpo de um
            // texto livre. Sem isto a mensagem entraria com `text: null` e
            // apareceria em branco no inbox mesmo depois do tipo liberado
            // no CHECK (migration 0170).
            text:
              tipo === "text"
                ? str((raw.text as Record<string, unknown>)?.body)
                : tipo === "button"
                  ? str((raw.button as Record<string, unknown> | undefined)?.text)
                  : null,
            media:
              corpoMidia && str(corpoMidia.id)
                ? {
                    id: str(corpoMidia.id)!,
                    url: str(corpoMidia.url),
                    mime: str(corpoMidia.mime_type),
                    voice: corpoMidia.voice === true,
                  }
                : null,
            adReferral: parseAdReferral(raw),
            replyToExternalId: str((raw.context as Record<string, unknown> | undefined)?.id),
            buttonPayload:
              tipo === "button" ? str((raw.button as Record<string, unknown> | undefined)?.payload) : null,
          });
        }
        continue;
      }

      if (change.field === "messages" && Array.isArray(v.statuses)) {
        for (const raw of v.statuses as Record<string, unknown>[]) {
          const id = str(raw.id);
          if (!id) continue;
          const errors = Array.isArray(raw.errors)
            ? (raw.errors as Record<string, unknown>[])
            : [];
          const first = errors[0] ?? {};
          const errorData = first.error_data as Record<string, unknown> | undefined;
          out.push({
            kind: "message_status",
            wabaId,
            externalId: id,
            status: str(raw.status) ?? "unknown",
            recipient: str(raw.recipient_id),
            errorCode: typeof first.code === "number" ? first.code : null,
            errorTitle: str(first.title),
            errorMessage: str(first.message),
            errorDetails: str(errorData?.details),
            timestamp: str(raw.timestamp) ? new Date(Number(str(raw.timestamp)) * 1000) : null,
          });
        }
      }
      // Qualquer outro `field` cai fora de propósito — ver o comentário acima.
    }
  }
  return out;
}
