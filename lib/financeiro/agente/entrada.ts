/**
 * Entrada do número do FINANCEIRO (F6) — chamada pela rota do webhook ANTES de
 * qualquer gravação do atendimento.
 *
 * O número do financeiro é privado: nada dele vai para `webhook_events_log`,
 * `messages` ou `conversations` (o banco ainda recusa, por trava, se alguém
 * tentar — migration 0284). Aqui só se extrai o mínimo do evento e o banco
 * (`fn_fin_agente_receber`) decide: vincular o celular, enfileirar o turno do
 * agente ou descartar. A organização vem da linha do canal, nunca do payload.
 *
 * Eventos de estado da sessão seguem para o tratamento normal (saúde do
 * número); confirmação de leitura, edição e apagamento são ignorados.
 */
import type { createAdminClient } from "@/lib/supabase/admin";
import { logger } from "@/lib/logger";
import { dispatchWahaEvent, mediaMimeOf, mediaUrlOf, resolveMessageType, type WahaEnvelope } from "@/lib/waha/ingest";

type Admin = ReturnType<typeof createAdminClient>;

export interface SessaoDoFinanceiro {
  id: string;
  organization_id: string;
  waha_session_name: string | null;
  status: string | null;
  is_warmup_complete: boolean | null;
  warmup_started_at: string | null;
}

export type AcaoDaEntrada =
  | "vinculado"
  | "enfileirada"
  | "duplicada"
  | "desconhecido"
  | "sem_acesso"
  | "ignorada"
  | "canal_invalido"
  | "estado"
  | "erro";

const EVENTOS_DE_ESTADO = new Set(["session.status", "state.change"]);
const EVENTOS_DE_MENSAGEM = new Set(["message", "message.any"]);

/**
 * Mensagem mais velha que isto não é respondida: é reenvio de histórico (o WAHA
 * reentrega ao reconectar), e responder pergunta de horas atrás fora de
 * contexto confunde mais do que ajuda.
 */
export const IDADE_MAXIMA_MS = 30 * 60 * 1000;

/** Só o que o banco precisa — puro, testável. `null` = nada a fazer. */
export function extrairMensagem(envelope: WahaEnvelope, agoraMs: number = Date.now()): {
  chatId: string;
  externalId: string | null;
  texto: string | null;
  midiaTipo: string | null;
  midiaRef: string | null;
} | null {
  if (!EVENTOS_DE_MENSAGEM.has(envelope.event ?? "")) return null;
  const p = envelope.payload ?? {};
  if (p.fromMe) return null;
  if (typeof p.timestamp === "number" && agoraMs - p.timestamp * 1000 > IDADE_MAXIMA_MS) return null;
  const chatId = typeof p.from === "string" && p.from.length > 0 ? p.from : null;
  if (!chatId) return null;
  const texto = typeof p.body === "string" && p.body.trim().length > 0 ? p.body : null;
  const url = mediaUrlOf(p);
  const temMidia = Boolean(url || p.hasMedia);
  if (!texto && !temMidia) return null;
  return {
    chatId,
    externalId: typeof p.id === "string" && p.id.length > 0 ? p.id : null,
    texto,
    midiaTipo: temMidia ? (mediaMimeOf(p) ?? resolveMessageType(p)) : null,
    midiaRef: url,
  };
}

export async function receberNoCanalFinanceiro(
  admin: Admin,
  sessao: SessaoDoFinanceiro,
  envelope: WahaEnvelope,
  requestId: string,
): Promise<AcaoDaEntrada> {
  const evento = envelope.event ?? "";
  if (EVENTOS_DE_ESTADO.has(evento)) {
    await dispatchWahaEvent(admin, sessao, envelope, requestId);
    return "estado";
  }

  const msg = extrairMensagem(envelope);
  if (!msg) return "ignorada";

  const { data, error } = await admin.rpc("fn_fin_agente_receber", {
    p_canal: sessao.id,
    p_chat_id: msg.chatId,
    p_external_id: msg.externalId,
    p_texto: msg.texto,
    p_midia_tipo: msg.midiaTipo,
    p_midia_ref: msg.midiaRef,
  });
  if (error) {
    // Sem conteúdo no log: só o desfecho e ids.
    logger.error("financeiro.agente: entrada falhou", {
      organization_id: sessao.organization_id,
      channel_session_id: sessao.id,
      request_id: requestId,
      detail: error.message.slice(0, 160),
    });
    return "erro";
  }
  const acao = (data as { acao?: AcaoDaEntrada } | null)?.acao ?? "erro";
  logger.info("financeiro.agente: entrada", {
    organization_id: sessao.organization_id,
    channel_session_id: sessao.id,
    acao,
  });
  return acao;
}
