/**
 * "Responder com IA" — a pessoa pede, numa conversa parada, que o agente
 * responda AGORA a última mensagem do cliente.
 *
 * ## O buraco que isto fecha
 *
 * O agente só acorda quando CHEGA mensagem: a ingestão emite
 * `ai_agent.dispatch_requested` e o drain (`lib/agent-engine/edge/crm/drain.ts`)
 * abre o turno. Se naquele instante não havia agente publicado para o número
 * (agente arquivado, pausado, ainda em configuração), o drain consome o evento
 * sem turno — de propósito, para não gastar — e a mensagem fica sem resposta
 * PARA SEMPRE: ligar o agente depois não olha para trás. Medido em 2026-12-24
 * (RevitaFio Mossoró): lead de anúncio às 10:38, agente religado às 10:46, e
 * nenhum caminho na tela para ele atender quem já estava esperando.
 *
 * "Devolver ao automático" (`retomada.ts`) não resolvia: ele solta as travas da
 * passagem para humano, mas também não abre turno — o agente seguia esperando a
 * PRÓXIMA mensagem do cliente.
 *
 * ## Como
 *
 * Reemite o MESMO evento da ingestão, para a última mensagem do cliente. Assim o
 * turno passa por exatamente o mesmo caminho de qualquer mensagem: o drain
 * confere agente publicado e grupo, espera transcrição de áudio, coalesce
 * rajada; o turno lê o histórico inteiro e os guards de envio (janela,
 * bloqueio, `force_human`) continuam valendo. Nenhuma regra nova de resposta —
 * só a porta que faltava.
 *
 * ## As travas (boas práticas, nesta ordem)
 *
 *   1. conversa encerrada ou de grupo           → não (grupo nunca tem agente);
 *   2. contato bloqueado (pediu para sair)       → não, nunca;
 *   3. última mensagem não é do cliente          → nada a responder (evita a IA
 *      falar por cima de quem já respondeu);
 *   4. janela de 24h fechada no número oficial   → texto livre seria recusado
 *      pela plataforma; o caminho é modelo aprovado;
 *   5. nenhum agente publicado para este número  → explicar, não fingir;
 *   6. turno já a caminho                        → não duplica (duplo clique).
 *
 * Só depois de tudo isso as travas da passagem para humano são soltas, pela
 * regra que já existe (`devolverAtendimentoAoAgente`) — nunca por uma cópia.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import type { Actor } from "@/lib/api/handlers/types";
import { audit } from "@/lib/audit";
import { estadoDaJanela } from "@/lib/channels/janela";

import { devolverAtendimentoAoAgente } from "./retomada";

export type MotivoRecusa =
  | "conversation_not_found"
  | "conversa_encerrada"
  | "conversa_de_grupo"
  | "contato_bloqueado"
  | "nada_para_responder"
  | "janela_fechada"
  | "sem_agente_publicado"
  | "ja_em_andamento";

/** O que a regra precisa saber — lido do banco por `pedirRespostaDaIA`. */
export interface EstadoParaResponder {
  status: string | null;
  isGroup: boolean;
  contatoBloqueado: boolean;
  /** Direção da mensagem mais recente da conversa (null = conversa vazia). */
  direcaoDaUltima: string | null;
  provider: string | null;
  lastInboundAt: string | null;
  temQuemAtenda: boolean;
  turnoEmAndamento: boolean;
}

/**
 * A decisão, pura. Separada do IO para que cada trava tenha teste próprio e a
 * ORDEM seja vigiada: bloqueio vem antes de tudo que poderia "deixar passar".
 */
export function avaliarPedidoDeResposta(
  e: EstadoParaResponder,
  agora: Date,
): { ok: true } | { ok: false; motivo: MotivoRecusa } {
  if (e.status === "closed" || e.status === "archived") {
    return { ok: false, motivo: "conversa_encerrada" };
  }
  if (e.isGroup) return { ok: false, motivo: "conversa_de_grupo" };
  if (e.contatoBloqueado) return { ok: false, motivo: "contato_bloqueado" };
  if (e.direcaoDaUltima !== "inbound") return { ok: false, motivo: "nada_para_responder" };
  if (estadoDaJanela(e.provider, e.lastInboundAt, agora).tipo === "fechada") {
    return { ok: false, motivo: "janela_fechada" };
  }
  if (!e.temQuemAtenda) return { ok: false, motivo: "sem_agente_publicado" };
  if (e.turnoEmAndamento) return { ok: false, motivo: "ja_em_andamento" };
  return { ok: true };
}

export interface PedidoDeRespostaDeps {
  /** Client do request (RLS): é ele que prova que a pessoa enxerga a conversa. */
  supabase: SupabaseClient;
  /** Admin: fila do motor e agentes publicados não são legíveis pelo usuário. */
  admin: SupabaseClient;
  organizationId: string;
  actor: Actor;
  requestId: string;
}

export type PedidoDeRespostaResultado =
  | { ok: true; inboundMessageId: string; travasSoltas: boolean }
  | { ok: false; motivo: MotivoRecusa | "assignment_conflict" | "falha_ao_acionar"; detalhe?: string };

interface ConversaRow {
  id: string;
  contact_id: string | null;
  channel_session_id: string | null;
  status: string | null;
  is_group: boolean | null;
  assigned_to_user_id: string | null;
  assignee_kind: string | null;
  bot_silenced_until: string | null;
  last_inbound_at: string | null;
}

export async function pedirRespostaDaIA(
  deps: PedidoDeRespostaDeps,
  input: { conversationId: string },
): Promise<PedidoDeRespostaResultado> {
  const { supabase, admin, organizationId } = deps;

  const { data: convData } = await supabase
    .from("conversations")
    .select(
      "id, contact_id, channel_session_id, status, is_group, assigned_to_user_id, assignee_kind, bot_silenced_until, last_inbound_at",
    )
    .eq("id", input.conversationId)
    .eq("organization_id", organizationId)
    .maybeSingle();
  const conv = (convData ?? null) as ConversaRow | null;
  if (!conv || !conv.contact_id || !conv.channel_session_id) {
    return { ok: false, motivo: "conversation_not_found" };
  }
  const contactId = conv.contact_id;
  const sessionId = conv.channel_session_id;

  const [contato, ultima, sessao, temQuemAtenda, turnoEmAndamento] = await Promise.all([
    admin
      .from("contacts")
      .select("is_blocked, force_human")
      .eq("id", contactId)
      .eq("organization_id", organizationId)
      .maybeSingle(),
    // Mesma régua de "última mensagem" do turno (inbound-turn.ts): sent_at, o
    // relógio do WhatsApp, não created_at.
    admin
      .from("messages")
      .select("id, direction")
      .eq("organization_id", organizationId)
      .eq("conversation_id", conv.id)
      .order("sent_at", { ascending: false })
      .order("id", { ascending: false })
      .limit(1)
      .maybeSingle(),
    admin
      .from("channel_sessions")
      .select("provider")
      .eq("id", sessionId)
      .eq("organization_id", organizationId)
      .maybeSingle(),
    existeQuemAtenda(admin, organizationId, sessionId),
    existeTurnoEmAndamento(admin, organizationId, contactId),
  ]);

  const contatoRow = (contato.data ?? null) as { is_blocked: boolean | null; force_human: boolean | null } | null;
  const ultimaRow = (ultima.data ?? null) as { id: string; direction: string } | null;

  const decisao = avaliarPedidoDeResposta(
    {
      status: conv.status,
      isGroup: conv.is_group === true,
      contatoBloqueado: contatoRow?.is_blocked === true,
      direcaoDaUltima: ultimaRow?.direction ?? null,
      provider: (sessao.data as { provider: string | null } | null)?.provider ?? null,
      lastInboundAt: conv.last_inbound_at,
      temQuemAtenda,
      turnoEmAndamento,
    },
    new Date(),
  );
  if (!decisao.ok) return { ok: false, motivo: decisao.motivo };
  // `avaliarPedidoDeResposta` só aprova com a última mensagem inbound.
  const inboundMessageId = (ultimaRow as { id: string }).id;

  // Soltar as travas da passagem para humano SÓ depois de saber que vai
  // responder: recusar e deixar a conversa destravada seria mudar o dono dela
  // sem a IA ter feito nada.
  const travada =
    conv.assigned_to_user_id !== null ||
    conv.bot_silenced_until !== null ||
    conv.assignee_kind === "user" ||
    contatoRow?.force_human === true;
  if (travada) {
    const volta = await devolverAtendimentoAoAgente(
      {
        supabase,
        organizationId,
        actor: deps.actor,
        requestId: deps.requestId,
      },
      { conversationId: conv.id },
    );
    if (!volta.ok) {
      return {
        ok: false,
        motivo: volta.erro === "assignment_conflict" ? "assignment_conflict" : "falha_ao_acionar",
        detalhe: volta.detalhe,
      };
    }
  }

  // O MESMO evento, campo a campo, que `lib/channels/pos-entrada.ts` emite —
  // o consumidor é um só e não pode precisar adivinhar de onde veio.
  const { error: emitErr } = await supabase.rpc("emit_event", {
    p_event_type: "ai_agent.dispatch_requested",
    p_entity_kind: "message",
    p_entity_id: inboundMessageId,
    p_payload: {
      organization_id: organizationId,
      conversation_id: conv.id,
      contact_id: contactId,
      channel_session_id: sessionId,
      inbound_message_id: inboundMessageId,
    },
    p_metadata: { source: "inbox.responder_com_ia", request_id: deps.requestId },
    p_organization_id: organizationId,
  });
  if (emitErr) return { ok: false, motivo: "falha_ao_acionar", detalhe: emitErr.message };

  await audit({
    action: "ai.reply_requested_by_user",
    actorUserId: deps.actor.type === "user" ? deps.actor.id : null,
    organizationId,
    resourceType: "conversation",
    resourceId: conv.id,
    requestId: deps.requestId,
    metadata: { inbound_message_id: inboundMessageId, travas_soltas: travada },
  });

  return { ok: true, inboundMessageId, travasSoltas: travada };
}

/**
 * A mesma pergunta que o drain faz antes de abrir turno: há agente publicado
 * para ESTE número, ou roteador com quem atenda? Perguntar aqui antes deixa a
 * tela dizer "não há agente ligado" em vez de aceitar e não acontecer nada.
 */
async function existeQuemAtenda(
  admin: SupabaseClient,
  organizationId: string,
  sessionId: string,
): Promise<boolean> {
  const { data: agentes } = await admin
    .from("ai_agents")
    .select("published_version_id")
    .eq("organization_id", organizationId)
    .is("archived_at", null)
    .not("published_version_id", "is", null);
  const versoes = ((agentes ?? []) as Array<{ published_version_id: string | null }>)
    .map((a) => a.published_version_id)
    .filter((v): v is string => v !== null);
  if (versoes.length > 0) {
    const { data: publicada } = await admin
      .from("ai_agent_versions")
      .select("id")
      .in("id", versoes)
      .eq("status", "published")
      .eq("channel_session_id", sessionId)
      .limit(1)
      .maybeSingle();
    if (publicada) return true;
  }

  const { data: roteadores } = await admin
    .from("ai_routers")
    .select("id, fallback_agent_id")
    .eq("organization_id", organizationId)
    .eq("is_active", true)
    .eq("channel_session_id", sessionId);
  const lista = (roteadores ?? []) as Array<{ id: string; fallback_agent_id: string | null }>;
  if (lista.some((r) => r.fallback_agent_id !== null)) return true;
  if (lista.length === 0) return false;
  const { data: membro } = await admin
    .from("ai_router_members")
    .select("router_id")
    .in(
      "router_id",
      lista.map((r) => r.id),
    )
    .limit(1)
    .maybeSingle();
  return membro !== null;
}

/**
 * Turno deste contato já na fila (ou rodando)? Os jobs estacionados em
 * `run_after = infinity` não contam — esses não vão rodar sozinhos.
 */
async function existeTurnoEmAndamento(
  admin: SupabaseClient,
  organizationId: string,
  contactId: string,
): Promise<boolean> {
  const { data } = await admin
    .from("job_queue")
    .select("id")
    .eq("organization_id", organizationId)
    .eq("contact_id", contactId)
    .eq("kind", "inbound_turn")
    .not("status", "in", "(done,dead)")
    .neq("run_after", "infinity")
    .limit(1)
    .maybeSingle();
  return data !== null;
}
