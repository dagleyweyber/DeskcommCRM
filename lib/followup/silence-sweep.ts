/**
 * Gatilho de SILÊNCIO (Task 8.1) — TIME-DRIVEN, não event-driven. Roda como
 * uma varredura periódica dentro do MESMO tick do cron
 * `app/api/v1/cron/followup-flow-worker/route.ts`, lado a lado com
 * `runFollowupTick` (lib/followup/engine.ts) — decisão de arquitetura já
 * tomada (ver HANDOFF): silêncio não tem um EVENTO que o dispare (é ausência
 * de evento por um período), então não pertence a `reactivity.ts` (que reage
 * a linhas de `event_log`).
 *
 * Fluxo por tick: acha pointers `status='active'` com `trigger_config.kind=
 * 'silence'` (de TODAS as orgs — mesmo design cross-org do
 * `fn_claim_due_followup_enrollments`) → GATEIA cada um via
 * `isPointerEnabledForAutomaticTrigger` (Task 7.2 — só enrolla se algum
 * agente PUBLICADO da org tem esse pointer habilitado) → acha contatos
 * silenciosos da org (sem inbound há >= threshold_minutes) → cria 1
 * enrollment por (pointer, contato) qualificado, nascendo no nó `trigger` do
 * grafo pinado com `next_eval_at=now`. Como `runSilenceSweep` roda DEPOIS de
 * `runFollowupTick` no MESMO tick do cron (route.ts), esse enrollment recém-
 * criado só é reclamado no PRÓXIMO tick (~1min depois), não neste.
 *
 * Idempotência + exclusividade: o índice único `idx_followup_enrollments_one_live`
 * é ORG-WIDE `(organization_id, contact_id)` (migration 0062, Task 8.6) — um
 * contato já vivo em QUALQUER fluxo da org barra novo enrollment (1 follow-up
 * vivo por lead), 23505 vira skip silencioso (`insertEnrollment` devolve
 * `inserted:false`), nunca erro. Um contato que COMPLETOU ou foi cancelado
 * pode ser re-enrollado na varredura seguinte se continuar silencioso —
 * aceitável no MVP, sem cooldown table.
 *
 * agent_id: cada pointer é gateado por `resolveAgentForAutomaticTrigger`, que
 * devolve o agente publicado que ARMA o pointer (menor uuid se >1) — esse
 * agent_id é PINADO no enrollment (persona + exibição na fila). `null` = gate-out.
 *
 * `segments`: única primitiva de segmentação já modelada no schema é
 * `contacts.tags` (GIN index `idx_contacts_tags_gin` já existe) — interpretado
 * como overlap entre `trigger_config.params.segments` e `contacts.tags`.
 * `segments` vazio/ausente = todos os contatos silenciosos da org.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { momentoLocal } from "@/lib/agenda/fuso";
import { horarioPadraoDaClinica } from "@/lib/agenda/consulta";

import { flowGraphSchema } from "./graph-schema";
import { triggerConfigSchema } from "./api-schemas";
import { resolveAgentForAutomaticTrigger, type FollowupGateDb } from "./agent-followup-gate";

export interface SilencePointer {
  id: string;
  organization_id: string;
  active_version_id: string;
  threshold_minutes: number;
  segments: string[];
  max_silence_minutes: number | null;
  awaiting_agent_reply: boolean;
  send_hours: { start: number; end: number } | null;
}

/** Contato silencioso + quando foi a ÚLTIMA fala dele (define o "episódio" de silêncio). */
export interface SilentContact {
  contactId: string;
  lastInboundAt: string;
}

export interface SilentContactsQuery {
  orgId: string;
  cutoffIso: string;
  /** Limite inferior (ISO) do silêncio; null = sem teto (comportamento antigo, varre a base toda). */
  floorIso: string | null;
  segments: string[];
  /** Quando definido, só conversas ativas desse agente em que a última mensagem foi nossa. */
  awaitingAgentId: string | null;
}

/** DB surface o sweep precisa — narrow por consumidor (mesma doutrina de `AdminClient`/`ReactivityAdminClient`/`FollowupGateDb`). */
export interface SilenceSweepDb {
  /** Pointers ativos com trigger_config.kind='silence', de TODAS as orgs. */
  loadActiveSilencePointers(): Promise<SilencePointer[]>;
  /** Contatos da org sem inbound desde `cutoffIso` (e, se houver, não antes de `floorIso`); `segments` vazio = todos. */
  loadSilentContacts(query: SilentContactsQuery): Promise<SilentContact[]>;
  /** Fuso da organização (agenda); usado só para `send_hours`. */
  loadOrgTimezone(orgId: string): Promise<string>;
  /** Último `started_at` de enrollment desse pointer por contato — define se o episódio de silêncio já foi atendido. */
  loadLastEnrollmentStart(pointerId: string, contactIds: string[]): Promise<Map<string, string>>;
  /** id do nó `trigger` do grafo pinado da version; `null` se version/nó não existir (defensivo — não deveria acontecer, validate-publish garante 1 trigger). */
  loadTriggerNodeId(orgId: string, versionId: string): Promise<string | null>;
  /** Insere o enrollment nascendo no nó trigger; `inserted:false` = 23505 (já vivo nesse pointer) → skip. */
  insertEnrollment(input: {
    organization_id: string;
    pointer_id: string;
    version_id: string;
    contact_id: string;
    current_node_id: string;
    next_eval_at: string;
    agent_id: string | null;
  }): Promise<{ inserted: boolean }>;
}

export interface SilenceSweepSummary {
  pointers_scanned: number;
  pointers_gated_out: number;
  enrolled: number;
  skipped_existing: number;
  /** Pointers que esperaram o horário de envio (fora de `send_hours`). */
  pointers_outside_send_hours: number;
  /** Contatos cujo episódio de silêncio já tinha sido atendido por este fluxo. */
  skipped_same_episode: number;
}

export interface SilenceSweepDeps {
  db: SilenceSweepDb;
  gateDb: FollowupGateDb;
  clock: () => Date;
}

export async function runSilenceSweep(deps: SilenceSweepDeps): Promise<SilenceSweepSummary> {
  const { db, gateDb, clock } = deps;
  const summary: SilenceSweepSummary = {
    pointers_scanned: 0,
    pointers_gated_out: 0,
    enrolled: 0,
    skipped_existing: 0,
    pointers_outside_send_hours: 0,
    skipped_same_episode: 0,
  };

  const pointers = await db.loadActiveSilencePointers();
  summary.pointers_scanned = pointers.length;

  // Memoiza a resolução do agente por pointer dentro desta varredura — nada
  // impede 2 pointers silence na mesma org, e a query do gate já é 1 por org
  // (não precisa repetir). `null` = gate-out (nenhum agente publicado arma o
  // pointer); qualquer agent_id = habilitado E já pinado (o mesmo id que vai
  // pro enrollment). Colapsa gate + pick numa chamada só (Task 8.6).
  const agentCache = new Map<string, Promise<string | null>>();
  const resolveAgent = (orgId: string, pointerId: string): Promise<string | null> => {
    const key = `${orgId}:${pointerId}`;
    let hit = agentCache.get(key);
    if (!hit) {
      hit = resolveAgentForAutomaticTrigger(gateDb, orgId, pointerId);
      agentCache.set(key, hit);
    }
    return hit;
  };

  for (const pointer of pointers) {
    const agentId = await resolveAgent(pointer.organization_id, pointer.id);
    if (agentId === null) {
      summary.pointers_gated_out++;
      continue;
    }

    const triggerNodeId = await db.loadTriggerNodeId(pointer.organization_id, pointer.active_version_id);
    if (!triggerNodeId) continue;

    if (pointer.send_hours) {
      const tz = await db.loadOrgTimezone(pointer.organization_id);
      const hora = Number(momentoLocal(clock(), tz).hhmm.slice(0, 2));
      if (hora < pointer.send_hours.start || hora >= pointer.send_hours.end) {
        summary.pointers_outside_send_hours++;
        continue;
      }
    }

    const now = clock().getTime();
    const cutoffIso = new Date(now - pointer.threshold_minutes * 60_000).toISOString();
    const floorIso =
      pointer.max_silence_minutes === null ? null : new Date(now - pointer.max_silence_minutes * 60_000).toISOString();
    const silent = await db.loadSilentContacts({
      orgId: pointer.organization_id,
      cutoffIso,
      floorIso,
      segments: pointer.segments,
      awaitingAgentId: pointer.awaiting_agent_reply ? agentId : null,
    });
    // Um follow-up por EPISÓDIO de silêncio: se este fluxo já inscreveu o contato depois da
    // última fala dele, não inscreve de novo (o fluxo terminar não reabre o silêncio). Se o lead
    // respondeu e sumiu outra vez, a última fala é mais nova e um novo episódio começa.
    const ultimos = await db.loadLastEnrollmentStart(
      pointer.id,
      silent.map((c) => c.contactId),
    );
    const nextEvalAt = clock().toISOString();

    for (const { contactId, lastInboundAt } of silent) {
      const ultimoInicio = ultimos.get(contactId);
      if (ultimoInicio !== undefined && new Date(ultimoInicio).getTime() >= new Date(lastInboundAt).getTime()) {
        summary.skipped_same_episode++;
        continue;
      }
      const { inserted } = await db.insertEnrollment({
        organization_id: pointer.organization_id,
        pointer_id: pointer.id,
        version_id: pointer.active_version_id,
        contact_id: contactId,
        current_node_id: triggerNodeId,
        next_eval_at: nextEvalAt,
        agent_id: agentId,
      });
      if (inserted) summary.enrolled++;
      else summary.skipped_existing++;
    }
  }

  return summary;
}

type ContactEmbed = { tags: string[] | null; is_blocked: boolean | null } | null;

/** Production adapter: `SilenceSweepDb` sobre o client service-role real. */
export function createSupabaseSilenceSweepDb(admin: SupabaseClient): SilenceSweepDb {
  return {
    async loadActiveSilencePointers() {
      const { data, error } = await admin
        .from("followup_flow_pointers")
        .select("id, organization_id, active_version_id, trigger_config")
        .eq("status", "active")
        .not("active_version_id", "is", null);
      if (error) throw new Error(error.message);

      const pointers: SilencePointer[] = [];
      for (const row of (data ?? []) as Array<{
        id: string;
        organization_id: string;
        active_version_id: string | null;
        trigger_config: unknown;
      }>) {
        if (!row.active_version_id) continue;
        const parsed = triggerConfigSchema.safeParse(row.trigger_config);
        if (!parsed.success || parsed.data.kind !== "silence") continue;
        pointers.push({
          id: row.id,
          organization_id: row.organization_id,
          active_version_id: row.active_version_id,
          threshold_minutes: parsed.data.params.threshold_minutes,
          segments: parsed.data.params.segments ?? [],
          max_silence_minutes: parsed.data.params.max_silence_minutes ?? null,
          awaiting_agent_reply: parsed.data.params.awaiting_agent_reply === true,
          send_hours: parsed.data.params.send_hours ?? null,
        });
      }
      return pointers;
    },

    async loadSilentContacts({ orgId, cutoffIso, floorIso, segments, awaitingAgentId }) {
      // 1) Candidatos: conversas cuja ÚLTIMA fala do lead caiu na faixa [floor, cutoff]. A faixa vai
      //    para o banco (índice em organization_id, last_inbound_at) — nada de varrer a base toda
      //    e filtrar na memória quando há teto.
      let q = admin
        .from("conversations")
        .select("contact_id, last_inbound_at, last_outbound_at, contacts:contact_id(tags, is_blocked)")
        .eq("organization_id", orgId)
        .not("last_inbound_at", "is", null)
        .lte("last_inbound_at", cutoffIso);
      if (floorIso) q = q.gte("last_inbound_at", floorIso);
      if (awaitingAgentId) q = q.eq("active_ai_agent_id", awaitingAgentId);
      const { data, error } = await q;
      if (error) throw new Error(error.message);

      type Row = {
        contact_id: string;
        last_inbound_at: string;
        last_outbound_at: string | null;
        contacts: ContactEmbed;
      };
      const candidatos = new Map<string, { at: number; iso: string }>();
      for (const row of (data ?? []) as unknown as Row[]) {
        if (row.contacts?.is_blocked) continue;
        const tags = row.contacts?.tags ?? [];
        if (segments.length > 0 && !segments.some((s) => tags.includes(s))) continue;
        // "Lead sumiu" = a última palavra foi NOSSA e ele não respondeu.
        if (awaitingAgentId && !(row.last_outbound_at && row.last_outbound_at > row.last_inbound_at)) continue;
        const at = new Date(row.last_inbound_at).getTime();
        const prev = candidatos.get(row.contact_id);
        if (!prev || at > prev.at) candidatos.set(row.contact_id, { at, iso: row.last_inbound_at });
      }
      if (candidatos.size === 0) return [];

      // 2) last_inbound_at é POR CONVERSA; o enrollment é POR CONTATO. Um contato com outra conversa
      //    que falou depois do corte NÃO está em silêncio — confere em lotes (limite de URL).
      const cutoff = new Date(cutoffIso).getTime();
      const ids = [...candidatos.keys()];
      for (let i = 0; i < ids.length; i += 100) {
        const lote = ids.slice(i, i + 100);
        const { data: todas, error: err2 } = await admin
          .from("conversations")
          .select("contact_id, last_inbound_at")
          .eq("organization_id", orgId)
          .in("contact_id", lote)
          .gt("last_inbound_at", cutoffIso);
        if (err2) throw new Error(err2.message);
        for (const r of (todas ?? []) as Array<{ contact_id: string; last_inbound_at: string }>) {
          if (new Date(r.last_inbound_at).getTime() > cutoff) candidatos.delete(r.contact_id);
        }
      }
      return [...candidatos.entries()].map(([contactId, v]) => ({ contactId, lastInboundAt: v.iso }));
    },

    async loadOrgTimezone(orgId) {
      const horario = await horarioPadraoDaClinica(admin, orgId);
      return horario.timezone || "America/Sao_Paulo";
    },

    async loadLastEnrollmentStart(pointerId, contactIds) {
      const out = new Map<string, string>();
      for (let i = 0; i < contactIds.length; i += 100) {
        const lote = contactIds.slice(i, i + 100);
        const { data, error } = await admin
          .from("followup_enrollments")
          .select("contact_id, started_at")
          .eq("pointer_id", pointerId)
          .in("contact_id", lote);
        if (error) throw new Error(error.message);
        for (const r of (data ?? []) as Array<{ contact_id: string; started_at: string }>) {
          const prev = out.get(r.contact_id);
          if (!prev || r.started_at > prev) out.set(r.contact_id, r.started_at);
        }
      }
      return out;
    },

    async loadTriggerNodeId(orgId, versionId) {
      const { data, error } = await admin
        .from("followup_flow_versions")
        .select("graph")
        .eq("organization_id", orgId)
        .eq("id", versionId)
        .maybeSingle();
      if (error) throw new Error(error.message);
      if (!data) return null;
      const graph = flowGraphSchema.parse(data.graph);
      return graph.nodes.find((n) => n.type === "trigger")?.id ?? null;
    },

    async insertEnrollment(input) {
      // 23505 aqui agora é o índice ORG-WIDE (organization_id, contact_id) —
      // um contato já vivo em QUALQUER fluxo da org barra este insert (Task
      // 8.6: 1 follow-up vivo por lead). Vira skip silencioso, nunca erro.
      const { error } = await admin.from("followup_enrollments").insert(input);
      if (error) {
        if (error.code === "23505") return { inserted: false };
        throw new Error(error.message);
      }
      return { inserted: true };
    },
  };
}
