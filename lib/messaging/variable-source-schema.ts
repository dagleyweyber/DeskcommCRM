import { z } from "zod";

/**
 * De onde vem o valor de uma variável de modelo da Meta quando NÃO há agendamento
 * (follow-up). Fica em `lib/messaging/` — neutro — porque o grafo do follow-up valida a
 * configuração e o motor do agente valida o payload do job com o MESMO schema, e o motor
 * não pode importar de `lib/followup/`.
 *
 * Fora daqui de propósito: data/hora de consulta. Sem agendamento elas resolveriam para
 * texto vazio e a Meta recusa parâmetro vazio.
 */
export const followupVariableSourceSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("fixed"), value: z.string().max(1024) }),
  z.strictObject({ kind: z.literal("contact_name") }),
  z.strictObject({ kind: z.literal("contact_first_name") }),
]);

export type FollowupVariableMapping = Record<string, z.infer<typeof followupVariableSourceSchema>>;
