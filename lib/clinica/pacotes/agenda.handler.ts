/**
 * `clinica_sessao.registrada` → o agendamento da Agenda vira "Compareceu"
 * (sessão feita) ou "Faltou" (falta registrada).
 *
 * O módulo não escreve em `calendar_appointments` (ADR-0002): a sessão emite o
 * evento (trigger da migration 0234) e este consumidor muda o status pelo MESMO
 * caminho do botão "Marcar como" da Agenda (`alterarAgendamentoHandler`), que já
 * confere a revisão, grava o audit e fecha o laço na timeline do negócio
 * (`meeting_outcome`). Reimplementar aqui faria a baixa do pacote e a Agenda
 * divergirem sobre o que "compareceu" significa.
 *
 * - Importado (Belle/Uno/Zandu): lá é a fonte da verdade → `skipped`.
 * - Já Compareceu/Faltou/cancelado: a recepção já decidiu → `skipped`.
 * - Conflito de revisão (alguém mexeu no meio) ou erro de banco → `error`
 *   (o dreno tenta de novo, relendo a revisão atual).
 * - Org que suspendeu o módulo: não é tocada (trava 4 do ADR-0003).
 */
import { alterarAgendamentoHandler } from "@/app/api/v1/agenda/agendamentos/_handler";
import { ApiError } from "@/lib/api/types";
import type { EventHandler, EventRow, HandlerResult } from "@/lib/event-log/dispatcher";
import { createAdminClient } from "@/lib/supabase/admin";

export const CLINICA_SESSAO_AGENDA_KEY = "clinica-sessao-agenda";

type Admin = ReturnType<typeof createAdminClient>;

/** Status que ainda esperam o desfecho do dia. Os demais já foram decididos por alguém. */
const STATUS_ABERTOS = new Set(["pending", "confirmed", "declined"]);

async function moduloAtivo(admin: Admin, orgId: string): Promise<boolean | null> {
  const { data, error } = await admin
    .from("organization_modules")
    .select("status")
    .eq("organization_id", orgId)
    .eq("module", "clinica_pacotes")
    .maybeSingle();
  if (error) return null;
  return (data as { status?: string } | null)?.status === "active";
}

export async function atualizarAgendaDaSessao(row: EventRow, admin: Admin): Promise<HandlerResult> {
  const r = (status: HandlerResult["status"], detail?: string): HandlerResult => ({
    consumer_key: CLINICA_SESSAO_AGENDA_KEY,
    status,
    detail,
  });

  const p = row.payload as { sessao_id?: string; appointment_id?: string | null; tipo?: string; registrado_por?: string | null };
  if (!p.appointment_id) return r("skipped", "sessao_sem_agendamento");
  if (!p.registrado_por) return r("skipped", "sessao_sem_autor");

  const ativo = await moduloAtivo(admin, row.organization_id);
  if (ativo === null) return r("error", "falha_ao_ler_modulo");
  if (!ativo) return r("skipped", "modulo_inativo");

  // Sessão estornada antes do dreno: não marca presença de algo desfeito.
  const { data: sessao, error: errSessao } = await admin
    .from("clinica_sessoes")
    .select("status")
    .eq("organization_id", row.organization_id)
    .eq("id", p.sessao_id ?? "")
    .maybeSingle();
  if (errSessao) return r("error", errSessao.message);
  if (!sessao) return r("skipped", "sessao_nao_encontrada");
  if ((sessao as { status: string }).status === "estornada") return r("skipped", "sessao_estornada");

  const { data: ag, error: errAg } = await admin
    .from("calendar_appointments")
    .select("status, revision, external_provider")
    .eq("organization_id", row.organization_id)
    .eq("id", p.appointment_id)
    .maybeSingle();
  if (errAg) return r("error", errAg.message);
  if (!ag) return r("skipped", "agendamento_nao_encontrado");
  const atual = ag as { status: string; revision: number; external_provider: string | null };
  if (atual.external_provider) return r("skipped", "agendamento_importado");
  if (!STATUS_ABERTOS.has(atual.status)) return r("skipped", `agendamento_${atual.status}`);

  try {
    await alterarAgendamentoHandler(
      admin,
      { organization_id: row.organization_id, actor: { type: "user", id: p.registrado_por }, requestId: row.id },
      p.appointment_id,
      { revision: atual.revision, status: p.tipo === "falta" ? "no_show" : "completed" },
    );
    return r("ok");
  } catch (err) {
    // 409 = alguém alterou entre a leitura e a escrita: tenta de novo com a revisão nova.
    if (err instanceof ApiError && err.status < 500 && err.status !== 409) return r("skipped", err.code);
    return r("error", err instanceof Error ? err.message : String(err));
  }
}

export const clinicaSessaoAgendaHandler: EventHandler = {
  key: CLINICA_SESSAO_AGENDA_KEY,
  events: ["clinica_sessao.registrada"],
  async handle(row) {
    return atualizarAgendaDaSessao(row, createAdminClient());
  },
};
