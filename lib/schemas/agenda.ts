/**
 * Validação de entrada da Agenda (núcleo da 0182 + agenda por sala da 0200).
 * Vocabulário espelhado no CHECK de `calendar_appointments`/
 * `calendar_event_types` (migrations 0182/0200) e em `lib/agenda/tipos.ts` —
 * cobrado por `tests/invariants/vocabulario-banco-x-typescript.test.ts`.
 */
import { z } from "zod";

import {
  DURACAO_MAXIMA_DO_ITEM,
  DURACAO_MINIMA_DO_ITEM,
  MAX_SERVICOS_POR_AGENDAMENTO,
  type ItemPedido,
} from "@/lib/agenda/servicos-combinados";
import { TIPO_DE_LOCAL } from "@/lib/agenda/tipos";
import { availabilityScheduleSchema } from "@/lib/schemas/routing";

const DATA_CIVIL = /^\d{4}-\d{2}-\d{2}$/;

export const createEventTypeSchema = z.object({
  name: z.string().min(2).max(120),
  slug: z
    .string()
    .min(2)
    .max(80)
    .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, "slug deve ser kebab-case"),
  duration_minutes: z.number().int().min(5).max(480).default(30),
  buffer_before_minutes: z.number().int().min(0).max(240).default(0),
  buffer_after_minutes: z.number().int().min(0).max(240).default(0),
  minimum_notice_minutes: z.number().int().min(0).max(43_200).default(60),
  booking_window_days: z.number().int().min(1).max(365).default(30),
  slot_interval_minutes: z.number().int().min(5).max(480).nullable().optional(),
  location_kind: z.enum(TIPO_DE_LOCAL).default("in_person"),
  location_detail: z.string().max(500).nullable().optional(),
  default_owner_user_id: z.string().uuid().nullable().optional(),
  /** Salas onde o serviço pode ser feito — vazio/ausente = qualquer sala. */
  room_ids: z.array(z.string().uuid()).max(100).optional(),
});
// `z.input`, não `z.infer` (que é `z.output`): os campos com `.default()`
// devem continuar OPCIONAIS pra quem monta o objeto antes do parse — é o
// servidor quem preenche o default, não quem chama.
export type CreateEventTypeInput = z.input<typeof createEventTypeSchema>;

export const updateEventTypeSchema = createEventTypeSchema
  .omit({ slug: true })
  .partial()
  .extend({
    is_active: z.boolean().optional(),
  });
export type UpdateEventTypeInput = z.infer<typeof updateEventTypeSchema>;

// ---------------------------------------------------------------------------
// Salas e horário da clínica (migration 0200)
// ---------------------------------------------------------------------------

export const createSalaSchema = z.object({
  name: z.string().trim().min(1).max(60),
  color: z.string().max(20).nullable().optional(),
  /** Nulo/ausente = herda o horário padrão da clínica. */
  schedule: availabilityScheduleSchema.nullable().optional(),
});
export type CreateSalaInput = z.input<typeof createSalaSchema>;

export const updateSalaSchema = createSalaSchema.partial().extend({
  position: z.number().finite().optional(),
  is_active: z.boolean().optional(),
});
export type UpdateSalaInput = z.input<typeof updateSalaSchema>;

export const configuracaoDaAgendaSchema = z.object({
  default_schedule: availabilityScheduleSchema,
});
export type ConfiguracaoDaAgendaInput = z.input<typeof configuracaoDaAgendaSchema>;

export const createBloqueioSchema = z
  .object({
    /** Nulo = vale para a clínica inteira (feriado). */
    room_id: z.string().uuid().nullable(),
    date: z.string().regex(DATA_CIVIL),
    start_time: z.string().regex(/^\d{2}:\d{2}$/).nullable().optional(),
    end_time: z.string().regex(/^\d{2}:\d{2}$/).nullable().optional(),
    reason: z.string().max(200).nullable().optional(),
  })
  .refine((b) => (b.start_time ? Boolean(b.end_time) && b.end_time! > b.start_time : !b.end_time), {
    message: "Informe início e fim (fim depois do início), ou nenhum dos dois para o dia inteiro.",
  });
export type CreateBloqueioInput = z.input<typeof createBloqueioSchema>;

// ---------------------------------------------------------------------------
// Compromissos
// ---------------------------------------------------------------------------

/**
 * Um serviço do agendamento (0256). `duration_minutes` ajusta a duração SÓ deste item (ausente = a do
 * cadastro do serviço); `saldo_id` liga o item a um pacote do cliente.
 */
export const itemDoAgendamentoSchema = z.object({
  event_type_id: z.string().uuid(),
  duration_minutes: z.number().int().min(DURACAO_MINIMA_DO_ITEM).max(DURACAO_MAXIMA_DO_ITEM).nullable().optional(),
  saldo_id: z.string().uuid().nullable().optional(),
});
export type ItemDoAgendamentoInput = z.infer<typeof itemDoAgendamentoSchema>;

const itensDoAgendamentoSchema = z.array(itemDoAgendamentoSchema).min(1).max(MAX_SERVICOS_POR_AGENDAMENTO);

export const marcarAgendamentoSchema = z
  .object({
    /** Um serviço só (IA, Kanban, integrações). Equivale a `itens: [{ event_type_id }]`. */
    event_type_id: z.string().uuid().optional(),
    /** Vários serviços no mesmo agendamento, em ordem — o primeiro é o principal. */
    itens: itensDoAgendamentoSchema.optional(),
    /**
     * A equipe digitou a hora (fora da grade de intervalos). Só vale para pessoas: o servidor confere
     * conflito de sala e bloqueio do mesmo jeito. A IA nunca usa — sempre escolhe da grade.
     */
    horario_personalizado: z.boolean().optional(),
    /** A pessoa confirmou o encaixe FORA do expediente (só relevante com `horario_personalizado`). */
    fora_do_expediente_ok: z.boolean().optional(),
    contact_id: z.string().uuid(),
    /** Sala fixa; nulo/ausente = a primeira sala livre permitida para o serviço. */
    room_id: z.string().uuid().nullable().optional(),
    /** Profissional — opcional e informativo (não trava horário desde a 0200). */
    owner_user_id: z.string().uuid().nullable().optional(),
    starts_at: z.string().datetime({ offset: true }),
    title: z.string().min(2).max(200).optional(),
    description: z.string().max(2000).nullable().optional(),
    notes: z.string().max(2000).nullable().optional(),
    conversation_id: z.string().uuid().nullable().optional(),
    location_detail: z.string().max(500).nullable().optional(),
  })
  .refine((v) => Boolean(v.event_type_id) || (v.itens?.length ?? 0) > 0, { message: "Informe ao menos um serviço." });
export type MarcarAgendamentoInput = z.infer<typeof marcarAgendamentoSchema>;

/** Status que uma pessoa (ou a IA) pode gravar à mão — `cancelled` tem rota própria (DELETE, com motivo). */
export const STATUS_EDITAVEIS = ["pending", "confirmed", "declined", "completed", "no_show"] as const;

export const alterarAgendamentoSchema = z.object({
  revision: z.number().int().min(1),
  /** Muda dia/hora = REMARCA (novo compromisso, o antigo fica no histórico). */
  starts_at: z.string().datetime({ offset: true }).optional(),
  /** Muda o serviço = também remarca (muda a duração). */
  event_type_id: z.string().uuid().optional(),
  /** Troca a LISTA de serviços (0256) = também remarca (muda a duração). Substitui os atuais, em ordem. */
  itens: itensDoAgendamentoSchema.optional(),
  /** A equipe digitou a hora (ver `marcarAgendamentoSchema`). */
  horario_personalizado: z.boolean().optional(),
  fora_do_expediente_ok: z.boolean().optional(),
  room_id: z.string().uuid().nullable().optional(),
  owner_user_id: z.string().uuid().nullable().optional(),
  status: z.enum(STATUS_EDITAVEIS).optional(),
  notes: z.string().max(2000).nullable().optional(),
});
export type AlterarAgendamentoInput = z.infer<typeof alterarAgendamentoSchema>;

export const cancelarAgendamentoSchema = z.object({
  revision: z.number().int().min(1),
  reason: z.string().min(2).max(500),
});
export type CancelarAgendamentoInput = z.infer<typeof cancelarAgendamentoSchema>;

/**
 * Os serviços de uma consulta de horários (query string): `event_type_ids=a,b` (vários) ou
 * `event_type_id=a` (um), e `duracoes=30,45` opcional — mesma ordem e mesmo tamanho.
 */
export function lerItensDaQuery(sp: URLSearchParams): { ok: true; itens: ItemPedido[] } | { ok: false } {
  const csv = sp.get("event_type_ids") ?? sp.get("event_type_id") ?? "";
  const ids = csv.split(",").map((x) => x.trim()).filter(Boolean);
  const idsValidos = z.array(z.string().uuid()).min(1).max(MAX_SERVICOS_POR_AGENDAMENTO).safeParse(ids);
  if (!idsValidos.success) return { ok: false };

  const duracoesCsv = sp.get("duracoes");
  let duracoes: (number | null)[] = ids.map(() => null);
  if (duracoesCsv) {
    const partes = duracoesCsv.split(",").map((x) => x.trim());
    const nums = z
      .array(z.coerce.number().int().min(DURACAO_MINIMA_DO_ITEM).max(DURACAO_MAXIMA_DO_ITEM))
      .length(ids.length)
      .safeParse(partes);
    if (!nums.success) return { ok: false };
    duracoes = nums.data;
  }
  return { ok: true, itens: ids.map((id, i) => ({ event_type_id: id, duration_minutes: duracoes[i] ?? null })) };
}

export const horariosLivresQuerySchema = z.object({
  event_type_id: z.string().uuid(),
  room_id: z.string().uuid().optional(),
  data: z.string().regex(DATA_CIVIL).optional(),
  /** Compromisso sendo editado — não conta como ocupado contra ele mesmo. */
  ignorar_id: z.string().uuid().optional(),
});
export type HorariosLivresQuery = z.infer<typeof horariosLivresQuerySchema>;
