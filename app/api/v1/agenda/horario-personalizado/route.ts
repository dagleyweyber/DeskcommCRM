/**
 * GET /api/v1/agenda/horario-personalizado — a recepção digitou a hora (14:20) em vez de escolher um
 * botão da grade: este endpoint diz se cabe, ANTES de confirmar. É o mesmo cálculo que o servidor
 * refaz ao marcar (`avaliarHorarioPersonalizadoDaOrg`), então a tela nunca promete o que o POST recusa.
 *
 * Query: `event_type_ids=a,b` (ou `event_type_id=a`), `duracoes=30,45` (opcional, mesma ordem),
 * `starts_at` (ISO com fuso), `room_id` (opcional), `ignorar_id` (compromisso em edição).
 *
 * Resposta: `{ situacao, horario, duracao_minutos }` — `situacao` ∈ livre | fora_do_expediente |
 * ocupado | bloqueado | passado | atravessa_o_dia. `horario` traz a sala escolhida quando serve.
 */
import { randomUUID } from "node:crypto";
import { type NextRequest } from "next/server";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import { SalaInvalida, TipoDeCompromissoInvalido, avaliarHorarioPersonalizadoDaOrg } from "@/lib/agenda/consulta";
import { lerItensDaQuery } from "@/lib/schemas/agenda";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

const querySchema = z.object({
  starts_at: z.string().datetime({ offset: true }),
  room_id: z.string().uuid().optional(),
  ignorar_id: z.string().uuid().optional(),
});

export async function GET(req: NextRequest): Promise<Response> {
  const requestId = randomUUID();
  const supabase = await createClient();

  const authz = await requireRole("agent", { requestId, resource: "calendar_appointments" });
  if (!authz.ok) return authz.response;

  const { searchParams } = new URL(req.url);
  const itens = lerItensDaQuery(searchParams);
  const parsed = querySchema.safeParse({
    starts_at: searchParams.get("starts_at"),
    room_id: searchParams.get("room_id") || undefined,
    ignorar_id: searchParams.get("ignorar_id") || undefined,
  });
  if (!itens.ok || !parsed.success) {
    return fail("unprocessable_entity", "Informe event_type_ids, starts_at (ISO com fuso) e, se quiser, duracoes.", 422, { requestId });
  }

  try {
    const avaliado = await avaliarHorarioPersonalizadoDaOrg(
      supabase,
      {
        organizationId: authz.org.orgId,
        eventTypeId: itens.itens[0]!.event_type_id,
        itens: itens.itens,
        roomId: parsed.data.room_id ?? null,
        ignorarCompromissoId: parsed.data.ignorar_id ?? null,
        agora: new Date(),
      },
      parsed.data.starts_at,
    );
    return ok(avaliado, { requestId });
  } catch (err) {
    if (err instanceof TipoDeCompromissoInvalido) {
      return fail("not_found", "Tipo de compromisso inválido ou inativo.", 404, { requestId });
    }
    if (err instanceof SalaInvalida) {
      return fail("unprocessable_entity", "Esta sala não está disponível para estes serviços.", 422, { requestId });
    }
    throw err;
  }
}
