/**
 * Adapter da WhatsApp Cloud API — o transporte do canal oficial.
 *
 * Burro de propósito, como o irmão não-oficial: traduz formato e nada mais. Se
 * aparecer aqui um `if` sobre janela de 24h, cap diário ou horário, o desenho vazou —
 * essas regras vivem na cadeia `before_send` (doutrina `restricao-de-canal.md`).
 *
 * ─── Três diferenças que mordem quem copia o adapter do outro canal ──────────
 *
 * 1. **Não existe "sessão".** O outro canal endereça por `sessionRef` (um nome de
 *    sessão); aqui o `sessionRef` é o `phone_number_id`, e ele entra na URL, não no
 *    corpo. Mandar no corpo devolve 400 sem explicar.
 *
 * 2. **Destinatário é E.164 em DÍGITOS, sem `+` e sem sufixo.** Nada de `@c.us`. Um
 *    `+` sobrevivente vira `(#131009) Parameter value is not valid`.
 *
 * 3. **Áudio vira nota de voz só com `voice: true`.** Medido na doc oficial: sem a
 *    flag, um `.ogg/opus` chega como anexo de música, com ícone de nota musical em vez
 *    da bolha de voz. E a Meta **não converte** — quem manda mp3 com `voice:true` erra;
 *    o outro canal converte por nós, este não.
 */
import { createAdminClient } from "@/lib/supabase/admin";
import { assertDestinoResolvidoSeguro } from "@/lib/automation/outbound-ip";
import { assertSafeOutboundUrl } from "@/lib/automation/outbound-url";
import type { FetchedMedia } from "@/lib/messaging/media/types";
import { resolveMetaCreds } from "../meta/credentials";
import { destinoNoCorpo, ehBsuid } from "../meta/endereco";
import { metaTemplateOps } from "../meta/template-ops";
import type { ChannelAdapter, ChannelHealth, OutboundEnvelope, RecipientInput } from "../types";

/** Só dígitos. `+55 (31) 99896-6398` → `5531998966398`. */
function toE164Digits(raw: string): string {
  return raw.replace(/\D/g, "");
}

/** `kind` do envelope → objeto de mídia da Cloud API. */
function mediaPayload(env: OutboundEnvelope): Record<string, unknown> | null {
  if (!env.media) return null;
  const link = env.media.url;
  const caption = env.media.caption ?? undefined;

  switch (env.kind) {
    case "image":
      return { type: "image", image: { link, ...(caption ? { caption } : {}) } };
    case "video":
      return { type: "video", video: { link, ...(caption ? { caption } : {}) } };
    case "audio":
      // `voice: true` é o que faz virar BOLHA DE VOZ. Sem ele, anexo de música.
      // Exige ogg/opus — a Meta não converte, diferente do outro canal.
      return { type: "audio", audio: { link, voice: true } };
    default:
      return {
        type: "document",
        document: {
          link,
          ...(env.media.filename ? { filename: env.media.filename } : {}),
          ...(caption ? { caption } : {}),
        },
      };
  }
}

/**
 * O limite de pessoas em 24 h. Vai em pedido SEPARADO da saúde: a Graph responde erro para um campo
 * que a versão em uso não conhece, e isso marcaria um número bom como caído. O campo atual é
 * `whatsapp_business_manager_messaging_limit`; `messaging_limit_tier` foi descontinuado pela Meta e
 * fica só como reserva. `null` = não deu para saber agora (quem grava mantém o valor anterior).
 */
async function lerLimiteDoNumero(version: string, phoneNumberId: string, token: string): Promise<string | null> {
  for (const campo of ["whatsapp_business_manager_messaging_limit", "messaging_limit_tier"]) {
    try {
      const res = await fetch(`https://graph.facebook.com/${version}/${phoneNumberId}?fields=${campo}`, {
        headers: { Authorization: `Bearer ${token}` },
        // Curto: é informação extra, e o vigia inteiro tem 25 s.
        signal: AbortSignal.timeout(3_000),
      });
      const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      const valor = body[campo];
      if (res.ok && !body.error && typeof valor === "string" && valor !== "") return valor;
    } catch {
      // Rede oscilou: a próxima rodada do vigia pergunta de novo.
    }
  }
  return null;
}

export const metaCloudAdapter: ChannelAdapter = {
  provider: "meta_cloud",

  // Síncrono por dentro: este canal endereça por E.164 em dígitos, sem
  // ambiguidade de nono dígito para resolver — `async` é só a forma do
  // contrato (`ChannelAdapter.resolveRecipient`), que o WAHA precisa de
  // verdade.
  async resolveRecipient(input: RecipientInput): Promise<string | null> {
    // Grupos: a API de grupos da Cloud é recente e não faz parte deste seam ainda.
    // Devolver null é honesto — o chamador grava `missing_phone_number` em vez de
    // montar um endereço que a Meta recusaria.
    if (input.isGroup) return null;
    if (input.phoneNumber) {
      const digits = toE164Digits(input.phoneNumber);
      if (digits.length > 0) return digits;
    }
    // Sem telefone (a Meta omite o de quem ativa o nome de usuário), o BSUID é o endereço:
    // o envio vai em `recipient`, não em `to` (ver `destinoNoCorpo`).
    if (ehBsuid(input.waBsuid)) return input.waBsuid;
    return null;
  },

  /**
   * SEMPRE `true` — a dívida que este comentário descrevia foi paga.
   *
   * Achado ao vivo (RevitaFio Mossoró, 2026-09-07): canal conectado pela tela
   * ("Conectar canal oficial"), `channel_sessions.status: WORKING`, webhook
   * recebendo mensagem — e toda mensagem digitada pelo atendente ficava
   * parada em `queued` com `queued_reason: meta_not_configured`, para sempre,
   * porque este método olhava só `META_PHONE_NUMBER_ID`/`META_SYSTEM_USER_TOKEN`
   * do ambiente (vazios nesta instalação) e é síncrono — não pode consultar o
   * banco, onde a credencial desta sessão realmente mora.
   *
   * O canal intermediado (`adapters/zernio.ts`) já resolveu o mesmo problema:
   * quem decide agora é `send()` (assíncrono, consulta a sessão), e ele LANÇA
   * quando não acha credencial — não devolve `{externalId: null}` em silêncio,
   * que faria o handler gravar `status:'sent'` sem id para algo que nunca saiu.
   */
  isConfigured(): boolean {
    return true;
  },

  /**
   * Pergunta à plataforma se o número ainda responde.
   *
   * Sem este método o cron de saúde PULAVA a sessão (`if (!adapter.checkHealth)
   * continue`), sem log e sem contador: token vencido, número suspenso ou
   * permissão removida viravam silêncio absoluto com a tela dizendo
   * "conectado". E este canal não tem sequer o empurrão que o intermediado tem
   * — `lib/channels/meta/webhook.ts` só trata `messages` e status de template,
   * não `account_update` nem `phone_number_quality_update`.
   *
   * Reusa a MESMA chamada da validação de credencial: `GET /{phone_number_id}`.
   * O `sessionRef` deste canal É o `phone_number_id` (ver `resolveSessionRef`),
   * então ele já é a chave da consulta.
   *
   * `error` no corpo com HTTP 200 é comportamento real da Graph API, por isso a
   * checagem olha os dois. Erro de rede devolve `reachable: false` sem status:
   * uma oscilação virando "canal caído" ensinaria o operador a ignorar o aviso.
   */
  async checkHealth(input: { sessionRef: string }): Promise<ChannelHealth> {
    const creds = await resolveMetaCreds(createAdminClient(), input.sessionRef);
    if (!creds) return { reachable: false, status: null, detail: "sem_credencial_para_a_sessao" };

    const version = process.env.META_GRAPH_VERSION ?? "v22.0";
    try {
      const res = await fetch(
        `https://graph.facebook.com/${version}/${input.sessionRef}?fields=display_phone_number,quality_rating`,
        {
          headers: { Authorization: `Bearer ${creds.token}` },
          // Teto de espera: um endpoint que pendura a conexão penduraria o cron
          // junto, e a varredura pararia para TODAS as sessões.
          signal: AbortSignal.timeout(15_000),
        },
      );
      const body = (await res.json().catch(() => ({}))) as {
        error?: { message?: string; code?: number };
        quality_rating?: string;
      };

      if (res.status === 401 || res.status === 403) {
        return { reachable: true, status: "FAILED", detail: null };
      }
      if (!res.ok || body.error) {
        // A Graph devolve 400 com `error.code` para token vencido — que é falha
        // de credencial, não indisponibilidade. Tratar como "não sei" deixaria
        // justamente a falha calada sem aviso.
        return { reachable: true, status: "FAILED", detail: (body.error?.message ?? "").slice(0, 200) || null };
      }
      // A nota e o limite vinham nesta mesma resposta e eram descartados: o painel de números e
      // o freio de "número com qualidade baixa" das campanhas leem daqui.
      return {
        reachable: true,
        status: "WORKING",
        detail: null,
        qualidade: { nota: body.quality_rating ?? null, limite: await lerLimiteDoNumero(version, input.sessionRef, creds.token) },
      };
    } catch (err) {
      const detail = err instanceof Error ? err.message : "erro_desconhecido";
      return { reachable: false, status: null, detail: detail.slice(0, 200) };
    }
  },

  codes: {
    notConfigured: "meta_not_configured",
    sendFailed: "meta_error",
    unknownError: "meta_unknown",
  },

  /**
   * Baixa a mídia de uma mensagem RECEBIDA — a metade que faltava desde que
   * o canal oficial existe.
   *
   * Achado ao vivo (RevitaFio Mossoró): áudio, imagem e documento chegavam e
   * viravam linha em `messages` (a mensagem existe, aparece na lista), mas
   * `media_persist-worker.ts` pula toda mensagem sem `media_url` — e a Meta
   * NUNCA manda uma URL de mídia no corpo do webhook, só um `id` (diferente
   * do canal intermediado, que já vem com link pronto). Sem este método, o
   * worker nem tenta: `423 persistências no canal por QR, ZERO no
   * intermediado` já documentava o outro buraco; este canal nunca apareceu
   * nessa conta porque nunca teve o método pra contar.
   *
   * A Cloud API baixa mídia em DOIS passos, não um: o `id` primeiro resolve
   * pra uma URL assinada e temporária (`GET /{media-id}`), só então essa URL
   * é buscada — e o MESMO Bearer token vai nas duas chamadas (a segunda
   * exige, mesmo sendo o CDN da Meta). Por isso `url` aqui carrega o
   * `media_id` que `ingest.ts` grava em `messages.media_url` — não é URL
   * nenhuma até o primeiro passo terminar. `fetchInboundMedia` é o contrato
   * genérico (ver o comentário do tipo: "cada canal sabe o que fazer com
   * ela"); este é o que este canal faz.
   */
  async fetchInboundMedia(input: {
    sessionRef: string;
    url: string;
    hintMime?: string | null;
  }): Promise<FetchedMedia> {
    const creds = await resolveMetaCreds(createAdminClient(), input.sessionRef);
    if (!creds) throw new Error("meta_not_configured: sem credencial para baixar a mídia.");

    const mediaId = input.url;
    const lookupRes = await fetch(`https://graph.facebook.com/${creds.graphVersion}/${mediaId}`, {
      headers: { Authorization: `Bearer ${creds.token}` },
    });
    const lookupBody = (await lookupRes.json().catch(() => ({}))) as {
      url?: string;
      mime_type?: string;
      error?: { message?: string };
    };
    if (!lookupRes.ok || !lookupBody.url) {
      // 400/404 aqui é normal pra mídia velha: a Meta descarta o `id` depois
      // de um tempo (não documentado, medido em horas). Falha permanente do
      // worker cobre esse caso — não tem retry que resolva mídia que sumiu.
      throw new Error(
        `meta_media_lookup_failed: ${lookupBody.error?.message ?? `http_${lookupRes.status}`}`,
      );
    }

    // A URL devolvida é da própria Meta (CDN assinado), não do payload do
    // webhook — bem mais confiável que o link cru do canal intermediado. Mas
    // o mesmo par de guardas roda aqui, pela mesma razão que já vale lá:
    // defesa em profundidade não deveria depender de qual provider está do
    // outro lado.
    assertSafeOutboundUrl(lookupBody.url);
    await assertDestinoResolvidoSeguro(new URL(lookupBody.url).hostname);

    const res = await fetch(lookupBody.url, { headers: { Authorization: `Bearer ${creds.token}` } });
    if (!res.ok) {
      throw new Error(`meta_media_download_failed: ${res.status} ${res.statusText}`.trim());
    }

    const buffer = Buffer.from(await res.arrayBuffer());
    const mime =
      res.headers.get("content-type")?.split(";")[0]?.trim() ||
      lookupBody.mime_type ||
      input.hintMime ||
      "application/octet-stream";
    return { buffer, mime };
  },

  /** Criar/editar/apagar definição direto na WABA — ver `../meta/template-ops.ts`. */
  templates: metaTemplateOps,

  async send(envelope: OutboundEnvelope): Promise<{ externalId: string | null }> {
    // Sessão primeiro, env como fallback. O `sessionRef` do canal oficial É o
    // `phone_number_id` (ver `resolveSessionRef`), então ele é a chave da busca.
    const creds = await resolveMetaCreds(createAdminClient(), envelope.sessionRef);
    // LANÇA, não devolve null: com `isConfigured` sempre true, quem desiste é
    // este ponto — e `{externalId: null}` faria o handler gravar `sent` sem id,
    // dizendo "enviado" para algo que nunca saiu.
    if (!creds) {
      throw new Error("meta_not_configured: nenhuma credencial para esta conta (nem na sessão, nem no ambiente).");
    }

    const corpo = mediaPayload(envelope) ?? { type: "text", text: { body: envelope.body ?? "" } };

    const res = await fetch(
      `https://graph.facebook.com/${creds.graphVersion}/${creds.phoneNumberId}/messages`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${creds.token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          messaging_product: "whatsapp",
          recipient_type: "individual",
          ...destinoNoCorpo(envelope.to),
          ...corpo,
        }),
      },
    );

    const body = (await res.json().catch(() => ({}))) as {
      messages?: { id?: string }[];
      error?: { code?: number; message?: string; error_data?: { details?: string } };
    };

    if (!res.ok || body.error) {
      // `details` é o campo que diz QUAL parâmetro divergiu; sem ele o operador lê
      // "Parameter format does not match" e não tem pista nenhuma.
      const detalhe = body.error?.error_data?.details ?? body.error?.message ?? `http_${res.status}`;
      throw new Error(`meta_${body.error?.code ?? res.status}: ${detalhe}`);
    }

    return { externalId: body.messages?.[0]?.id ?? null };
  },
};
