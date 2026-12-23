/**
 * Filtro de ENTRADA dos webhooks do WAHA — decide, com o mínimo de custo, se um aviso
 * precisa mesmo percorrer a ingestão (autenticar, gravar no log, resolver contato e
 * conversa, inserir a mensagem).
 *
 * Por que existe (2026-12-23): ao reiniciar uma sessão, o WAHA reenvia o HISTÓRICO do
 * número — ~600 avisos por minuto, por 10+ minutos, quase todos de mensagens que o CRM
 * já tinha. Cada aviso custava ~6 idas ao banco no mesmo processo que atende as telas;
 * o servidor (2 núcleos) saturou e o Inbox de TODAS as clínicas ficou lento.
 *
 * Duas regras, ambas sem perder mensagem:
 *
 * 1. `message` é ignorado. O NOWEB manda `message` E `message.any` para a mesma mensagem
 *    (ver `lib/waha/ingest.ts`); `message.any` cobre as recebidas e as enviadas pelo
 *    celular, então processar os dois só dobra o trabalho. Medido na produção (3 h):
 *    3.142 mensagens vieram pelos dois, 2.734 só por `message.any`, e as 9 que vieram só
 *    por `message` eram histórico de 8–9 dias (grupos/status/contatos já existentes).
 *
 * 2. `message.any` ANTIGA (mais de 5 min) só passa se ainda NÃO existir no banco. Uma
 *    mensagem que chegou atrasada de verdade (número ficou fora do ar) continua entrando;
 *    a que já está gravada — o caso do reenvio de histórico — sai com UMA consulta
 *    indexada, em vez de passar por todo o pipeline.
 *
 * Função pura: o relógio entra por parâmetro.
 */
import { bareWaMessageId } from "@/lib/waha/message-id";

/** Mais velha que isto, a mensagem é candidata a reenvio de histórico e é conferida antes. */
export const IDADE_DE_HISTORICO_MS = 5 * 60 * 1000;

export type DecisaoDeEntrada =
  | { acao: "processar" }
  | { acao: "ignorar"; motivo: "message_coberto_por_message_any" }
  | { acao: "conferir_duplicata"; externalIds: string[] };

export function decidirEntrada(
  envelope: { event?: string; payload?: { id?: string; timestamp?: number } | null },
  agoraMs: number,
): DecisaoDeEntrada {
  if (envelope.event === "message") return { acao: "ignorar", motivo: "message_coberto_por_message_any" };

  if (envelope.event === "message.any") {
    const id = envelope.payload?.id;
    const ts = envelope.payload?.timestamp;
    if (typeof id === "string" && id && typeof ts === "number" && Number.isFinite(ts) && agoraMs - ts * 1000 > IDADE_DE_HISTORICO_MS) {
      // O id é gravado em duas formas: completo (recebidas: `false_<chat>_3EB0…`) e só a
      // cauda (enviadas pelo CRM: `3EB0…`). Confere as duas.
      const bare = bareWaMessageId(id);
      return { acao: "conferir_duplicata", externalIds: bare === id ? [id] : [id, bare] };
    }
  }
  return { acao: "processar" };
}
