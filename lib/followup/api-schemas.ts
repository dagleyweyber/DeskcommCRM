/**
 * Zod "shape" schemas for the follow-up flows REST API (Task 3.1).
 * Structural graph validation (min nodes, node/edge shape) lives in
 * `graph-schema.ts`; publish-time semantic checks (reachability, coverage)
 * live in `validate-publish.ts`. This file only covers request bodies.
 */
import { z } from "zod";
import { flowGraphSchema } from "./graph-schema";

export const createFollowupFlowSchema = z.strictObject({
  name: z.string().trim().min(1).max(80),
});

// `cancel_on_reply` (Task 5.2 — reatividade): se true, um enrollment `waiting_reply`
// desse fluxo cancela (outcome='replied') na 1ª resposta do contato em vez de
// acordar o classify. Sibling de `kind` (não dentro de `params`) porque é uma
// política de REAÇÃO À RESPOSTA, ortogonal a como o fluxo foi disparado — vale
// pros 4 `kind`s igualmente. Default false quando ausente (fluxos existentes
// continuam acordando o classify, comportamento inalterado).
const CANCEL_ON_REPLY = { cancel_on_reply: z.boolean().optional() };

export const triggerConfigSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("manual"), ...CANCEL_ON_REPLY }),
  z.strictObject({
    kind: z.literal("stage_change"),
    params: z.strictObject({ stage_id: z.string().uuid() }),
    ...CANCEL_ON_REPLY,
  }),
  z.strictObject({
    kind: z.literal("silence"),
    params: z
      .strictObject({
        threshold_minutes: z.number().int().min(5).max(10_080),
        segments: z.array(z.string()).optional(),
        /**
         * Teto do silêncio: só entra quem ficou calado ENTRE threshold e este valor.
         * Sem ele o gatilho pega todo contato antigo da base (meses de silêncio) — e,
         * com texto livre, o WhatsApp só entrega até 24h depois da última fala do lead.
         */
        max_silence_minutes: z.number().int().min(10).max(43_200).optional(),
        /** Só conversas atendidas pelo agente que arma o fluxo, cuja última mensagem foi NOSSA (lead não respondeu). */
        awaiting_agent_reply: z.boolean().optional(),
        /** Horas locais (fuso da clínica) em que o fluxo pode COMEÇAR: [start, end). Ex.: 8 e 20. */
        send_hours: z
          .strictObject({ start: z.number().int().min(0).max(23), end: z.number().int().min(1).max(24) })
          .refine((h) => h.start < h.end, { message: "start deve ser menor que end" })
          .optional(),
      })
      .refine((p) => p.max_silence_minutes === undefined || p.max_silence_minutes > p.threshold_minutes, {
        message: "max_silence_minutes deve ser maior que threshold_minutes",
        path: ["max_silence_minutes"],
      }),
    ...CANCEL_ON_REPLY,
  }),
  z.strictObject({
    kind: z.literal("case_opened"),
    // ⚠️ `optional`, e não ausente. Um cliente que mande `params: {}` — o
    // formato dos outros kinds — tem de PARSEAR: `strictObject` sem a chave
    // reprovaria esse jsonb, o pointer ficaria `active` sem armar nada, e a
    // falha seria muda. Sem params porque não há o que casar: todo caso aberto
    // da organização dispara todo fluxo armado por caso.
    params: z.strictObject({}).optional(),
    ...CANCEL_ON_REPLY,
  }),
  z.strictObject({
    kind: z.literal("conversation_end"),
    params: z.strictObject({}),
    ...CANCEL_ON_REPLY,
  }),
]);
export type TriggerConfig = z.infer<typeof triggerConfigSchema>;

export const patchFollowupFlowSchema = z.strictObject({
  name: z.string().trim().min(1).max(80).optional(),
  draft_graph: flowGraphSchema.optional(),
  handoff_policy: z.enum(["pause", "cancel", "allow"]).optional(),
  trigger_config: triggerConfigSchema.optional(),
});

export const rollbackFollowupFlowSchema = z.strictObject({
  version_id: z.string().uuid(),
});

export const createFollowupEnrollmentSchema = z.strictObject({
  pointer_id: z.string().uuid(),
  contact_id: z.string().uuid(),
  // Task 8.6: agente a fixar no enrollment (persona + fila). Opcional — se
  // ausente, resolve-se do próprio pointer (agentes que o armam). Validado
  // contra a org antes de gravar.
  agent_id: z.string().uuid().optional(),
});
