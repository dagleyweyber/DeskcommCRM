/**
 * GET /api/v1/agenda/horarios-livres — a MESMA função que a ferramenta MCP
 * do agente de IA chama (`lib/agenda/consulta.ts`'s `horariosLivresDaOrg`) —
 * garante que a tela e a IA nunca discordem sobre o que está livre.
 *
 * `data` (YYYY-MM-DD): a tela escolhe o dia no calendário e pede só ele —
 * sem isso a lista cortava nos primeiros horários e não passava de ~3 dias.
 * `room_id` ausente = qualquer sala permitida para o serviço.
 *
 * Vários serviços no mesmo agendamento (0256): `event_type_ids=a,b` (e `duracoes=30,45`, opcional, na
 * mesma ordem) — a duração é a soma e só aparecem as salas que atendem a todos. `event_type_id=a`
 * continua valendo para um serviço só.
 */
import { randomUUID } from "node:crypto";
import { type NextRequest } from "next/server";

import { fail, ok } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import { SalaInvalida, TipoDeCompromissoInvalido, horariosLivresDaOrg } from "@/lib/agenda/consulta";
import { horariosLivresQuerySchema, lerItensDaQuery } from "@/lib/schemas/agenda";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest): Promise<Response> {
  const requestId = randomUUID();
  const supabase = await createClient();

  const authz = await requireRole("agent", { requestId, resource: "calendar_appointments" });
  if (!authz.ok) return authz.response;

  const { searchParams } = new URL(req.url);
  const itens = lerItensDaQuery(searchParams);
  if (!itens.ok) {
    return fail("unprocessable_entity", "Informe event_type_ids (uuids separados por vírgula) e, se quiser, duracoes.", 422, { requestId });
  }
  const parsed = horariosLivresQuerySchema.omit({ event_type_id: true }).safeParse({
    room_id: searchParams.get("room_id") || undefined,
    data: searchParams.get("data") || undefined,
    ignorar_id: searchParams.get("ignorar_id") || undefined,
  });
  if (!parsed.success) {
    return fail("unprocessable_entity", "Informe event_type_id (uuid).", 422, {
      requestId,
      details: parsed.error.flatten(),
    });
  }

  try {
    const { horarios } = await horariosLivresDaOrg(supabase, {
      organizationId: authz.org.orgId,
      eventTypeId: itens.itens[0]!.event_type_id,
      itens: itens.itens,
      roomId: parsed.data.room_id ?? null,
      data: parsed.data.data ?? null,
      ignorarCompromissoId: parsed.data.ignorar_id ?? null,
      agora: new Date(),
      origem: "equipe",
    });
    return ok(horarios, { requestId });
  } catch (err) {
    if (err instanceof TipoDeCompromissoInvalido) {
      return fail("not_found", "Tipo de compromisso inválido ou inativo.", 404, { requestId });
    }
    if (err instanceof SalaInvalida) {
      return fail("unprocessable_entity", "Esta sala não está disponível para este serviço.", 422, { requestId });
    }
    throw err;
  }
}
