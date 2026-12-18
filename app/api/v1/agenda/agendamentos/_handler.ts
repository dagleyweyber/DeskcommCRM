/**
 * Lógica de marcar/alterar/cancelar compromisso — compartilhada entre a rota
 * REST (`route.ts`/`[id]/route.ts`) e a ferramenta MCP do agente de IA
 * (`lib/mcp/tools/agendamento.ts`), mesmo padrão de `app/api/v1/messages/
 * _handler.ts`: UI e IA nunca podem divergir sobre a regra de negócio.
 * `organization_id` sempre chega via `ctx`, nunca é resolvido aqui — quem
 * chama já validou (cookie de sessão ou contexto do agente).
 *
 * Concorrência otimista: `revision` incrementa a cada UPDATE bem-sucedido,
 * conferida em TypeScript (`update().eq("revision", ...)`), não stored
 * procedure — mesmo padrão de trava já usado por `lib/leads/stage-operations.ts`.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { ApiError } from "@/lib/api/types";
import type { HandlerCtx } from "@/lib/api/handlers/types";
import { audit } from "@/lib/audit";
import {
  SalaInvalida,
  TipoDeCompromissoInvalido,
  avaliarHorarioPersonalizadoDaOrg,
  horarioEstaLivre,
  resolverItensDoFiltro,
  type OrigemDaConsulta,
} from "@/lib/agenda/consulta";
import {
  duracaoTotal,
  itensGravadosComoPedidos,
  type ItemPedido,
  type ItemResolvido,
} from "@/lib/agenda/servicos-combinados";
import type { Compromisso, HorarioLivre, ServicoDoCompromisso } from "@/lib/agenda/tipos";
import { logger } from "@/lib/logger";
import { resolveActiveLeadForContact, type LeadCandidate } from "@/lib/leads/active-lead";
import { emitLeadActivity, stageChangeReason } from "@/lib/leads/activity-emitter";
import { registraFalhaDeAtividade } from "@/lib/leads/activity-write-failure";
import type {
  AlterarAgendamentoInput,
  CancelarAgendamentoInput,
  MarcarAgendamentoInput,
} from "@/lib/schemas/agenda";

const COLUNAS = "id, organization_id, event_type_id, room_id, title, description, starts_at, ends_at, time_zone, status, owner_user_id, contact_id, conversation_id, location_kind, location_detail, notes, cancelled_at, cancellation_reason, rescheduled_from_id, revision, external_provider";

/**
 * Compromisso importado de um sistema externo (Belle) é somente leitura aqui:
 * o sistema de origem é a fonte da verdade e a próxima sincronização
 * desfaria a edição. 422 com instrução, não 409 — tentar de novo não resolve.
 */
function recusaSeImportado(ctx: HandlerCtx, compromisso: Compromisso): void {
  if (compromisso.external_provider) {
    throw new ApiError(
      422,
      "unprocessable_entity",
      undefined,
      ctx.requestId,
      "Este agendamento vem do Belle. Remarque, cancele ou mude o status por lá — a Agenda atualiza sozinha em alguns minutos.",
    );
  }
}

/**
 * Resolve o negócio ABERTO deste contato (mesma função que o resto do CRM
 * usa) e fecha o laço: emite `meeting_scheduled`/`meeting_outcome` na
 * timeline do negócio — o MESMO vocabulário que `leads/[id]/meetings/
 * schedule|outcome` já usa, que o Dashboard de Vendas (funil de agendamento,
 * migrations 0158/0166) já lê. Reusar em vez de inventar um sinal novo: a
 * grade da Agenda e o funil do dashboard nunca podem contar números
 * diferentes para a mesma marcação.
 *
 * Fire-and-forget deliberado (não falha a marcação se isto falhar) — mesmo
 * raciocínio de `moverLeadParaEtapaDeAgendamento` no upstream: a timeline é
 * enriquecimento, a marcação em si já está segura em `calendar_appointments`.
 */
export async function fecharOLacoDoCompromisso(
  admin: SupabaseClient,
  ctx: HandlerCtx,
  compromisso: Compromisso,
  evento: { tipo: "meeting_scheduled" } | { tipo: "meeting_outcome"; outcome: "attended" | "no_show" },
): Promise<void> {
  const { data: candidatos, error } = await admin
    .from("crm_leads")
    .select("id, organization_id, pipeline_id, status, last_activity_at, created_at")
    .eq("organization_id", ctx.organization_id)
    .eq("contact_id", compromisso.contact_id);
  if (error) {
    // Ainda não há leadId resolvido (a própria busca falhou) — sem alvo pra
    // registrar a falha como atividade de negócio; loga e segue (a marcação
    // em si já está segura, isto é só enriquecimento da timeline).
    logger.error("[agenda.fecharOLaco] busca de leads falhou", {
      organization_id: ctx.organization_id,
      appointment_id: compromisso.id,
      erro: error.message,
    });
    return;
  }

  const resolucao = resolveActiveLeadForContact((candidatos ?? []) as LeadCandidate[]);
  if (!resolucao.routed) return; // sem negócio aberto: marcação continua válida, só não ganha timeline.

  const payload =
    evento.tipo === "meeting_scheduled"
      ? { scheduled_at: compromisso.starts_at }
      : { outcome: evento.outcome, scheduled_at: compromisso.starts_at };
  const reason =
    evento.tipo === "meeting_scheduled"
      ? // Fuso explícito: o servidor roda em UTC, e sem isto a timeline dizia 13:00 para uma visita às 10:00.
        `Compromisso agendado pela Agenda para ${new Date(compromisso.starts_at).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short", timeZone: compromisso.time_zone || "America/Sao_Paulo" })}`
      : evento.outcome === "attended"
        ? "Compareceu (registrado pela Agenda)"
        : "Não compareceu (registrado pela Agenda)";

  const emitido = await emitLeadActivity(admin, {
    organizationId: ctx.organization_id,
    leadId: resolucao.leadId,
    contactId: compromisso.contact_id,
    type: evento.tipo,
    sourceModule: "agenda.agendamentos",
    sourceId: compromisso.id,
    actor: ctx.actor,
    reason,
    payload,
  });
  if (!emitido.ok) {
    await registraFalhaDeAtividade(admin, {
      organizationId: ctx.organization_id,
      leadId: resolucao.leadId,
      tipo: evento.tipo,
      origem: "agenda._handler.fecharOLaco",
      erro: emitido.error,
      requestId: ctx.requestId,
    });
  }

  if (evento.tipo === "meeting_scheduled") {
    await moverParaEtapaDeAgendamento(admin, ctx, resolucao.leadId);
  }
}

/** "Avaliação Agendada", "Visita agendada", "Agendado"… — sem acento e sem caixa. */
function ehEtapaDeAgendamento(nome: string): boolean {
  return /agendad/.test(
    nome
      .normalize("NFD")
      .replace(/[̀-ͯ]/g, "")
      .toLowerCase(),
  );
}

/**
 * Agendou → o card anda para a etapa de agendamento do funil (pedido do dono
 * do produto: Agenda e Kanban contam a mesma história). A etapa é achada pelo
 * NOME ("agendad"), no MESMO funil do negócio — o funil padrão novo já tem
 * "Avaliação Agendada" (migration 0190), e cada clínica renomeia como quiser.
 *
 * Só para FRENTE: negócio já em "Negociação", ganho ou perdido não volta. Sem
 * etapa com esse nome, nada acontece. Fire-and-forget como o resto de
 * `fecharOLaco` — a marcação já está segura; isto é o reflexo no funil.
 */
async function moverParaEtapaDeAgendamento(admin: SupabaseClient, ctx: HandlerCtx, leadId: string): Promise<void> {
  try {
    const { data: lead } = await admin
      .from("crm_leads")
      .select("id, organization_id, pipeline_id, stage_id, contact_id, status")
      .eq("organization_id", ctx.organization_id)
      .eq("id", leadId)
      .maybeSingle();
    const l = lead as { pipeline_id: string; stage_id: string; contact_id: string | null; status: string } | null;
    if (!l || l.status !== "open") return;

    const { data: etapas } = await admin
      .from("crm_stages")
      .select("id, name, position, is_won, is_lost, is_archived")
      .eq("organization_id", ctx.organization_id)
      .eq("pipeline_id", l.pipeline_id);
    const lista = (etapas ?? []) as {
      id: string;
      name: string;
      position: number;
      is_won: boolean;
      is_lost: boolean;
      is_archived: boolean;
    }[];
    const atual = lista.find((e) => e.id === l.stage_id);
    const alvo = lista
      .filter((e) => !e.is_archived && !e.is_won && !e.is_lost && ehEtapaDeAgendamento(e.name))
      .sort((a, b) => Number(a.position) - Number(b.position))[0];
    if (!atual || !alvo || alvo.id === atual.id) return;
    if (Number(atual.position) >= Number(alvo.position)) return; // só para frente

    // Entra no FIM da coluna (fractional indexing: maior posição + 1000).
    const { data: ultimo } = await admin
      .from("crm_leads")
      .select("position_in_stage")
      .eq("organization_id", ctx.organization_id)
      .eq("stage_id", alvo.id)
      .order("position_in_stage", { ascending: false })
      .limit(1)
      .maybeSingle();
    const posicao = Number((ultimo as { position_in_stage?: number } | null)?.position_in_stage ?? 0) + 1000;

    const { data: movido, error } = await admin
      .from("crm_leads")
      .update({ stage_id: alvo.id, position_in_stage: posicao, updated_at: new Date().toISOString() })
      .eq("organization_id", ctx.organization_id)
      .eq("id", leadId)
      .eq("stage_id", atual.id) // trava otimista: alguém moveu no meio → não sobrescreve
      .select("id")
      .maybeSingle();
    if (error || !movido) return;

    const atividade = await emitLeadActivity(admin, {
      organizationId: ctx.organization_id,
      leadId,
      contactId: l.contact_id,
      type: "stage_changed",
      sourceModule: "agenda.agendamentos",
      sourceId: leadId,
      actor: ctx.actor,
      reason: stageChangeReason(atual.name, alvo.name),
      payload: { from_stage_id: atual.id, to_stage_id: alvo.id, pipeline_id: l.pipeline_id },
    });
    if (!atividade.ok) {
      await registraFalhaDeAtividade(admin, {
        organizationId: ctx.organization_id,
        leadId,
        tipo: "stage_changed",
        origem: "agenda._handler.moverParaEtapaDeAgendamento",
        erro: atividade.error,
        requestId: ctx.requestId,
      });
    }
  } catch (err) {
    logger.error("[agenda.moverParaEtapaDeAgendamento] falhou", {
      organization_id: ctx.organization_id,
      lead_id: leadId,
      erro: err instanceof Error ? err.message : String(err),
    });
  }
}

/** Origem da régua de disponibilidade: a IA respeita a janela do serviço; a equipe, não (ver consulta.ts). */
function origemDo(ctx: HandlerCtx): OrigemDaConsulta {
  return ctx.actor.type === "ai_agent" ? "ia" : "equipe";
}

/**
 * INSERT/UPDATE protegido: entre a checagem de horário livre e a escrita,
 * outra marcação pode ter ocupado a sala — a constraint de exclusão
 * `calendar_appointments_sala_sem_sobreposicao` (migration 0200) recusa com
 * 23P01, e isso é conflito de horário (409), não erro interno.
 */
function erroDeEscrita(ctx: HandlerCtx, err: { code?: string; message?: string } | null): ApiError {
  if (err?.code === "23P01") {
    return new ApiError(409, "conflict", undefined, ctx.requestId, "Este horário acabou de ser ocupado nesta sala. Escolha outro.");
  }
  return new ApiError(500, "internal_error", undefined, ctx.requestId, err?.message ?? "write_failed");
}

interface ParamsConfere {
  /** Os serviços, em ordem, com o ajuste de duração de cada um (0256). */
  pedidos: ItemPedido[];
  roomId: string | null;
  startsAt: string;
  ignorarCompromissoId?: string;
  /** Hora digitada pela equipe (fora da grade). Só vale para pessoas — a IA sempre escolhe da grade. */
  personalizado?: { foraDoExpedienteOk: boolean } | null;
}

function recusaDaConsulta(ctx: HandlerCtx, err: unknown): never {
  if (err instanceof TipoDeCompromissoInvalido) {
    throw new ApiError(422, "unprocessable_entity", undefined, ctx.requestId, "Tipo de compromisso inválido ou inativo.");
  }
  if (err instanceof SalaInvalida) {
    throw new ApiError(422, "unprocessable_entity", undefined, ctx.requestId, "Sala inválida, inativa ou não permitida para este serviço.");
  }
  throw err;
}

async function confereHorario(admin: SupabaseClient, ctx: HandlerCtx, params: ParamsConfere): Promise<HorarioLivre> {
  const filtro = {
    organizationId: ctx.organization_id,
    eventTypeId: params.pedidos[0]!.event_type_id,
    itens: params.pedidos,
    roomId: params.roomId,
    agora: new Date(),
    origem: origemDo(ctx),
    ignorarCompromissoId: params.ignorarCompromissoId ?? null,
  };

  if (params.personalizado && ctx.actor.type !== "ai_agent") {
    let avaliado;
    try {
      avaliado = await avaliarHorarioPersonalizadoDaOrg(admin, filtro, params.startsAt);
    } catch (err) {
      return recusaDaConsulta(ctx, err);
    }
    const ruim = (status: 409 | 422, code: "conflict" | "unprocessable_entity", msg: string): never => {
      throw new ApiError(status, code, undefined, ctx.requestId, msg);
    };
    switch (avaliado.situacao) {
      case "passado":
        return ruim(422, "unprocessable_entity", "Este horário já passou.");
      case "atravessa_o_dia":
        return ruim(422, "unprocessable_entity", "O atendimento passaria da meia-noite. Reduza a duração ou escolha um horário mais cedo.");
      case "bloqueado":
        return ruim(422, "unprocessable_entity", "Este horário está bloqueado na agenda (feriado ou bloqueio).");
      case "ocupado":
        return ruim(409, "conflict", "Este horário está ocupado. Escolha outro horário ou outra sala.");
      case "fora_do_expediente":
        if (!params.personalizado.foraDoExpedienteOk) {
          return ruim(422, "unprocessable_entity", "Este horário é fora do expediente. Confirme o encaixe para agendar.");
        }
        break;
      case "livre":
        break;
    }
    return avaliado.horario!;
  }

  let livre: HorarioLivre | null;
  try {
    livre = await horarioEstaLivre(admin, filtro, params.startsAt);
  } catch (err) {
    return recusaDaConsulta(ctx, err);
  }
  if (!livre) {
    throw new ApiError(409, "conflict", undefined, ctx.requestId, "Este horário não está mais disponível.");
  }
  return livre;
}

/** Os pedidos de serviço de uma marcação: a lista nova, ou o serviço único (IA, Kanban, integrações). */
function pedidosDoInput(input: { event_type_id?: string; itens?: ItemPedido[] }): ItemPedido[] {
  if (input.itens && input.itens.length > 0) return input.itens;
  return [{ event_type_id: input.event_type_id! }];
}

async function resolverOuFalhar(admin: SupabaseClient, ctx: HandlerCtx, pedidos: ItemPedido[]): Promise<ItemResolvido[]> {
  try {
    return await resolverItensDoFiltro(admin, ctx.organization_id, { eventTypeId: pedidos[0]!.event_type_id, itens: pedidos });
  } catch (err) {
    return recusaDaConsulta(ctx, err);
  }
}

const COLUNAS_DO_ITEM = "id, event_type_id, position, duration_minutes, service_name, saldo_id";

/** Os serviços gravados do agendamento, em ordem ([] para os importados, que não têm itens). */
export async function lerServicosDoCompromisso(
  admin: SupabaseClient,
  organizationId: string,
  appointmentId: string,
): Promise<ServicoDoCompromisso[]> {
  const { data, error } = await admin
    .from("calendar_appointment_items")
    .select(COLUNAS_DO_ITEM)
    .eq("organization_id", organizationId)
    .eq("appointment_id", appointmentId)
    .order("position", { ascending: true });
  if (error) throw new Error(`calendar_appointment_items_query_failed: ${error.message}`);
  return (data ?? []) as ServicoDoCompromisso[];
}

function linhasDosItens(organizationId: string, appointmentId: string, itens: ItemResolvido[]) {
  return itens.map((i, position) => ({
    organization_id: organizationId,
    appointment_id: appointmentId,
    event_type_id: i.tipo.id,
    position,
    duration_minutes: i.duration_minutes,
    service_name: i.tipo.name.slice(0, 200),
    saldo_id: i.saldo_id,
  }));
}

async function gravarItens(
  admin: SupabaseClient,
  ctx: HandlerCtx,
  appointmentId: string,
  itens: ItemResolvido[],
): Promise<ServicoDoCompromisso[]> {
  const { data, error } = await admin
    .from("calendar_appointment_items")
    .insert(linhasDosItens(ctx.organization_id, appointmentId, itens))
    .select(COLUNAS_DO_ITEM)
    .order("position", { ascending: true });
  if (error) throw new ApiError(500, "internal_error", undefined, ctx.requestId, error.message);
  return (data ?? []) as ServicoDoCompromisso[];
}

/** Troca TODOS os itens do agendamento (usado ao mudar só o pacote ligado, sem remarcar). */
async function substituirItens(
  admin: SupabaseClient,
  ctx: HandlerCtx,
  appointmentId: string,
  itens: ItemResolvido[],
): Promise<ServicoDoCompromisso[]> {
  const { error } = await admin
    .from("calendar_appointment_items")
    .delete()
    .eq("organization_id", ctx.organization_id)
    .eq("appointment_id", appointmentId);
  if (error) throw new ApiError(500, "internal_error", undefined, ctx.requestId, error.message);
  return gravarItens(admin, ctx, appointmentId, itens);
}

/**
 * O pacote ligado a um serviço tem de ser do MESMO cliente, estar ativo e (quando o saldo é de um
 * serviço específico) ser daquele serviço. Só liga — o saldo é consumido no atendimento, como antes.
 */
async function validarSaldos(admin: SupabaseClient, ctx: HandlerCtx, contactId: string, itens: ItemResolvido[]): Promise<void> {
  const ids = [...new Set(itens.map((i) => i.saldo_id).filter((x): x is string => Boolean(x)))];
  if (ids.length === 0) return;
  const invalido = () =>
    new ApiError(422, "unprocessable_entity", undefined, ctx.requestId, "O pacote escolhido não é válido para este cliente ou serviço.");

  const { data: saldos, error } = await admin
    .from("clinica_pacote_saldos")
    .select("id, pacote_id, event_type_id")
    .eq("organization_id", ctx.organization_id)
    .in("id", ids);
  if (error) throw new ApiError(500, "internal_error", undefined, ctx.requestId, error.message);
  const porSaldo = new Map(((saldos ?? []) as { id: string; pacote_id: string; event_type_id: string | null }[]).map((x) => [x.id, x]));
  if (porSaldo.size !== ids.length) throw invalido();

  const { data: pacotes, error: errPac } = await admin
    .from("clinica_pacotes_cliente")
    .select("id, contact_id, status")
    .eq("organization_id", ctx.organization_id)
    .in("id", [...new Set([...porSaldo.values()].map((x) => x.pacote_id))]);
  if (errPac) throw new ApiError(500, "internal_error", undefined, ctx.requestId, errPac.message);
  const porPacote = new Map(((pacotes ?? []) as { id: string; contact_id: string; status: string }[]).map((x) => [x.id, x]));

  for (const item of itens) {
    if (!item.saldo_id) continue;
    const saldo = porSaldo.get(item.saldo_id)!;
    const pacote = porPacote.get(saldo.pacote_id);
    if (!pacote || pacote.contact_id !== contactId || pacote.status !== "ativo") throw invalido();
    if (saldo.event_type_id && saldo.event_type_id !== item.tipo.id) throw invalido();
  }
}

export async function marcarAgendamentoHandler(
  admin: SupabaseClient,
  ctx: HandlerCtx,
  input: MarcarAgendamentoInput,
): Promise<Compromisso> {
  const pedidos = pedidosDoInput(input);
  const itens = await resolverOuFalhar(admin, ctx, pedidos);
  const principal = itens[0]!.tipo;
  const duracao = duracaoTotal(itens);

  // Confere contra o MESMO motor que publicou o horário — nunca confia cegamente
  // no que o cliente mandou de volta (a grade pode estar desatualizada numa aba parada).
  // Sem sala informada, o motor escolhe a primeira sala livre que atende a TODOS os serviços.
  const livre = await confereHorario(admin, ctx, {
    pedidos,
    roomId: input.room_id ?? null,
    startsAt: input.starts_at,
    personalizado: input.horario_personalizado ? { foraDoExpedienteOk: Boolean(input.fora_do_expediente_ok) } : null,
  });

  // Profissional é OPCIONAL desde a 0200 (a sala trava o horário): o informado,
  // senão o padrão do serviço principal, senão nenhum.
  const ownerUserId = input.owner_user_id ?? (principal.default_owner_user_id || null);

  const startsAt = new Date(livre.starts_at);
  const endsAt = new Date(startsAt.getTime() + duracao * 60_000);

  const { data: contato, error: contatoErr } = await admin
    .from("contacts")
    .select("id, display_name")
    .eq("organization_id", ctx.organization_id)
    .eq("id", input.contact_id)
    .maybeSingle();
  if (contatoErr) throw new ApiError(500, "internal_error", undefined, ctx.requestId, contatoErr.message);
  if (!contato) throw new ApiError(404, "not_found", undefined, ctx.requestId, "Contato não encontrado.");

  await validarSaldos(admin, ctx, input.contact_id, itens);

  const { data: criado, error: insErr } = await admin
    .from("calendar_appointments")
    .insert({
      organization_id: ctx.organization_id,
      // O serviço PRINCIPAL (item 0) segue espelhado aqui: IA, relatórios e funil leem esta coluna.
      event_type_id: principal.id,
      room_id: livre.room_id,
      title: input.title ?? `Compromisso com ${(contato as { display_name: string | null }).display_name ?? "contato"}`,
      description: input.description ?? null,
      starts_at: startsAt.toISOString(),
      ends_at: endsAt.toISOString(),
      // "Agendado" — `confirmed` é reservado para quando o CLIENTE confirma.
      status: "pending",
      owner_user_id: ownerUserId,
      contact_id: input.contact_id,
      conversation_id: input.conversation_id ?? null,
      location_kind: principal.location_kind,
      location_detail: input.location_detail ?? null,
      notes: input.notes ?? null,
      created_by_kind: ctx.actor.type === "ai_agent" ? "ai_agent" : "user",
      created_by_user_id: ctx.actor.type === "user" ? ctx.actor.id : null,
      created_by_agent_id: ctx.actor.type === "ai_agent" ? ctx.actor.id : null,
      source: ctx.actor.type === "ai_agent" ? "ai_agent" : "manual",
    })
    .select(COLUNAS)
    .single();
  if (insErr || !criado) throw erroDeEscrita(ctx, insErr);
  const compromisso = criado as unknown as Compromisso;

  // Os itens vêm logo depois. Se falharem, o agendamento recém-criado é desfeito: sem isso ele
  // ficaria na grade sem a lista de serviços (e com a duração só no horário final).
  try {
    compromisso.servicos = await gravarItens(admin, ctx, compromisso.id, itens);
  } catch (err) {
    await admin.from("calendar_appointments").delete().eq("id", compromisso.id).eq("organization_id", ctx.organization_id);
    throw err;
  }

  await audit({
    action: "calendar_appointment.created",
    organizationId: ctx.organization_id,
    actorUserId: ctx.actor.type === "user" ? ctx.actor.id : null,
    resourceType: "calendar_appointment",
    resourceId: compromisso.id,
    metadata: { servicos: itens.length, horario_personalizado: Boolean(input.horario_personalizado) },
    requestId: ctx.requestId,
  });

  await fecharOLacoDoCompromisso(admin, ctx, compromisso, { tipo: "meeting_scheduled" });

  return compromisso;
}

/** Mesma lista de serviços (ids na mesma ordem e, quando informada, a mesma duração)? */
function mesmosServicos(novos: ItemPedido[], atuais: ItemPedido[]): boolean {
  if (novos.length !== atuais.length) return false;
  return novos.every((n, i) => {
    const a = atuais[i]!;
    return n.event_type_id === a.event_type_id && (n.duration_minutes == null || a.duration_minutes == null || n.duration_minutes === a.duration_minutes);
  });
}

/**
 * Edita um compromisso.
 *
 * - Mudou o DIA/HORA ou o SERVIÇO → REMARCA: cancela o antigo (motivo
 *   "Remarcado") e cria um novo com `rescheduled_from_id` — histórico de
 *   reagendamentos sem sobrescrever (mesmo raciocínio de `meeting_scheduled`
 *   na 0158: cada remarcação é um evento novo). O novo nasce "Agendado": a
 *   confirmação do horário antigo não vale para o novo.
 * - Mudou só sala/profissional/status/observação → edita no lugar. Trocar de
 *   sala confere se a sala nova está livre no mesmo horário.
 */
export async function alterarAgendamentoHandler(
  admin: SupabaseClient,
  ctx: HandlerCtx,
  id: string,
  input: AlterarAgendamentoInput,
): Promise<Compromisso> {
  const { data: atual, error: buscaErr } = await admin
    .from("calendar_appointments")
    .select(COLUNAS)
    .eq("organization_id", ctx.organization_id)
    .eq("id", id)
    .maybeSingle();
  if (buscaErr) throw new ApiError(500, "internal_error", undefined, ctx.requestId, buscaErr.message);
  if (!atual) throw new ApiError(404, "not_found", undefined, ctx.requestId, "Compromisso não encontrado.");
  const compromissoAtual = atual as unknown as Compromisso;
  recusaSeImportado(ctx, compromissoAtual);

  if (compromissoAtual.status === "cancelled") {
    throw new ApiError(422, "unprocessable_entity", undefined, ctx.requestId, "Compromisso já cancelado.");
  }
  if (compromissoAtual.revision !== input.revision) {
    throw new ApiError(409, "conflict", undefined, ctx.requestId, "Compromisso foi alterado por outra pessoa — recarregue.");
  }

  // Serviços de hoje. Agendamento sem itens (criado antes da 0256 e fora do backfill) vale como um
  // item só: o `event_type_id` dele.
  const servicosAtuais = await lerServicosDoCompromisso(admin, ctx.organization_id, id);
  const pedidosAtuais: ItemPedido[] =
    servicosAtuais.length > 0
      ? itensGravadosComoPedidos(servicosAtuais)
      : compromissoAtual.event_type_id
        ? [{ event_type_id: compromissoAtual.event_type_id }]
        : [];
  const pedidosNovos: ItemPedido[] | null =
    input.itens && input.itens.length > 0 ? input.itens : input.event_type_id ? [{ event_type_id: input.event_type_id }] : null;

  const mudouHorario =
    input.starts_at !== undefined && new Date(input.starts_at).getTime() !== new Date(compromissoAtual.starts_at).getTime();
  const mudouServico = pedidosNovos !== null && !mesmosServicos(pedidosNovos, pedidosAtuais);
  // Só o PACOTE ligado mudou: edita no lugar, sem remarcar.
  const mudouSoPacote =
    !mudouServico &&
    input.itens !== undefined &&
    pedidosNovos !== null &&
    pedidosNovos.some((n, i) => (n.saldo_id ?? null) !== (servicosAtuais[i]?.saldo_id ?? null));
  const salaPedida = input.room_id !== undefined ? input.room_id : compromissoAtual.room_id;
  const profissional = input.owner_user_id !== undefined ? input.owner_user_id : compromissoAtual.owner_user_id;
  // O horário digitado pela equipe — ou o horário que NÃO mudou (um encaixe antigo que continua onde
  // está não precisa estar na grade de intervalos, nem dentro do expediente, para ganhar um serviço).
  const personalizado = input.horario_personalizado
    ? { foraDoExpedienteOk: Boolean(input.fora_do_expediente_ok) }
    : !mudouHorario
      ? { foraDoExpedienteOk: true }
      : null;

  if (mudouHorario || mudouServico) {
    const pedidos = mudouServico ? pedidosNovos! : pedidosAtuais;
    if (pedidos.length === 0) {
      throw new ApiError(422, "unprocessable_entity", undefined, ctx.requestId, "Escolha o serviço para remarcar.");
    }
    const itens = await resolverOuFalhar(admin, ctx, pedidos);
    if (pedidosNovos) await validarSaldos(admin, ctx, compromissoAtual.contact_id, itens);
    const duracaoMs = duracaoTotal(itens) * 60_000;

    const livre = await confereHorario(admin, ctx, {
      pedidos,
      roomId: salaPedida,
      startsAt: input.starts_at ?? compromissoAtual.starts_at,
      ignorarCompromissoId: id,
      personalizado,
    });

    const { data: cancelado, error: cancelErr } = await admin
      .from("calendar_appointments")
      .update({ status: "cancelled", cancelled_at: new Date().toISOString(), cancellation_reason: "Remarcado", revision: compromissoAtual.revision + 1 })
      .eq("id", id)
      .eq("organization_id", ctx.organization_id)
      .eq("revision", input.revision)
      .select(COLUNAS)
      .maybeSingle();
    if (cancelErr) throw new ApiError(500, "internal_error", undefined, ctx.requestId, cancelErr.message);
    if (!cancelado) throw new ApiError(409, "conflict", undefined, ctx.requestId, "Compromisso foi alterado por outra pessoa — recarregue.");
    const remarcadoDe = cancelado as unknown as Compromisso;

    const reverteOAntigo = () =>
      admin
        .from("calendar_appointments")
        .update({ status: compromissoAtual.status, cancelled_at: null, cancellation_reason: null, revision: compromissoAtual.revision + 2 })
        .eq("id", id)
        .eq("organization_id", ctx.organization_id);

    const novoInicio = new Date(livre.starts_at);
    const { data: criado, error: insErr } = await admin
      .from("calendar_appointments")
      .insert({
        organization_id: ctx.organization_id,
        event_type_id: itens[0]!.tipo.id,
        room_id: livre.room_id,
        title: compromissoAtual.title,
        description: compromissoAtual.description,
        starts_at: novoInicio.toISOString(),
        ends_at: new Date(novoInicio.getTime() + duracaoMs).toISOString(),
        status: "pending",
        owner_user_id: profissional,
        contact_id: compromissoAtual.contact_id,
        conversation_id: compromissoAtual.conversation_id,
        location_kind: compromissoAtual.location_kind,
        location_detail: compromissoAtual.location_detail,
        notes: input.notes !== undefined ? input.notes : compromissoAtual.notes,
        rescheduled_from_id: remarcadoDe.id,
        created_by_kind: ctx.actor.type === "ai_agent" ? "ai_agent" : "user",
        created_by_user_id: ctx.actor.type === "user" ? ctx.actor.id : null,
        created_by_agent_id: ctx.actor.type === "ai_agent" ? ctx.actor.id : null,
        source: ctx.actor.type === "ai_agent" ? "ai_agent" : "manual",
      })
      .select(COLUNAS)
      .single();
    if (insErr || !criado) {
      // O antigo já foi cancelado: devolve-o ao estado anterior para a falha
      // não sumir com o compromisso da grade (melhor esforço — o erro segue).
      await reverteOAntigo();
      throw erroDeEscrita(ctx, insErr);
    }
    const novoCompromisso = criado as unknown as Compromisso;

    try {
      novoCompromisso.servicos = await gravarItens(admin, ctx, novoCompromisso.id, itens);
    } catch (err) {
      await admin.from("calendar_appointments").delete().eq("id", novoCompromisso.id).eq("organization_id", ctx.organization_id);
      await reverteOAntigo();
      throw err;
    }

    await audit({
      action: "calendar_appointment.rescheduled",
      organizationId: ctx.organization_id,
      actorUserId: ctx.actor.type === "user" ? ctx.actor.id : null,
      resourceType: "calendar_appointment",
      resourceId: novoCompromisso.id,
      metadata: { from_id: remarcadoDe.id, servicos: itens.length },
      requestId: ctx.requestId,
    });

    await fecharOLacoDoCompromisso(admin, ctx, novoCompromisso, { tipo: "meeting_scheduled" });
    return novoCompromisso;
  }

  const patch: Record<string, unknown> = { revision: compromissoAtual.revision + 1 };
  if (input.notes !== undefined) patch.notes = input.notes;
  if (input.owner_user_id !== undefined) patch.owner_user_id = input.owner_user_id;
  if (input.status && input.status !== compromissoAtual.status) {
    patch.status = input.status;
    // A equipe mudou o status: deixa de ser "respondido pelo cliente" (0201).
    patch.client_responded_at = null;
  }

  if (input.room_id !== undefined && input.room_id !== compromissoAtual.room_id) {
    if (!input.room_id) {
      throw new ApiError(422, "unprocessable_entity", undefined, ctx.requestId, "Escolha uma sala.");
    }
    if (pedidosAtuais.length === 0) {
      throw new ApiError(422, "unprocessable_entity", undefined, ctx.requestId, "Compromisso sem serviço — remarque escolhendo o serviço.");
    }
    const livre = await confereHorario(admin, ctx, {
      pedidos: pedidosAtuais,
      roomId: input.room_id,
      startsAt: compromissoAtual.starts_at,
      ignorarCompromissoId: id,
      // A hora não muda — só a sala: o encaixe segue onde está.
      personalizado: { foraDoExpedienteOk: true },
    });
    patch.room_id = livre.room_id;
  }

  // Troca do pacote ligado: valida ANTES de gravar qualquer coisa.
  let itensDoPacote: ItemResolvido[] | null = null;
  if (mudouSoPacote) {
    itensDoPacote = await resolverOuFalhar(admin, ctx, pedidosNovos!);
    await validarSaldos(admin, ctx, compromissoAtual.contact_id, itensDoPacote);
  }

  const { data: atualizado, error: updErr } = await admin
    .from("calendar_appointments")
    .update(patch)
    .eq("id", id)
    .eq("organization_id", ctx.organization_id)
    .eq("revision", input.revision)
    .select(COLUNAS)
    .maybeSingle();
  if (updErr) throw erroDeEscrita(ctx, updErr);
  if (!atualizado) throw new ApiError(409, "conflict", undefined, ctx.requestId, "Compromisso foi alterado por outra pessoa — recarregue.");
  const compromisso = atualizado as unknown as Compromisso;
  compromisso.servicos = itensDoPacote ? await substituirItens(admin, ctx, id, itensDoPacote) : servicosAtuais;

  await audit({
    action: "calendar_appointment.updated",
    organizationId: ctx.organization_id,
    actorUserId: ctx.actor.type === "user" ? ctx.actor.id : null,
    resourceType: "calendar_appointment",
    resourceId: compromisso.id,
    metadata: { campos: [...Object.keys(patch).filter((k) => k !== "revision"), ...(mudouSoPacote ? ["pacote"] : [])] },
    requestId: ctx.requestId,
  });

  if (input.status && input.status !== compromissoAtual.status && (input.status === "completed" || input.status === "no_show")) {
    await fecharOLacoDoCompromisso(admin, ctx, compromisso, { tipo: "meeting_outcome", outcome: input.status === "completed" ? "attended" : "no_show" });
  }

  return compromisso;
}

export async function cancelarAgendamentoHandler(
  admin: SupabaseClient,
  ctx: HandlerCtx,
  id: string,
  input: CancelarAgendamentoInput,
): Promise<Compromisso> {
  const { data: atual, error: buscaErr } = await admin
    .from("calendar_appointments")
    .select(COLUNAS)
    .eq("organization_id", ctx.organization_id)
    .eq("id", id)
    .maybeSingle();
  if (buscaErr) throw new ApiError(500, "internal_error", undefined, ctx.requestId, buscaErr.message);
  if (!atual) throw new ApiError(404, "not_found", undefined, ctx.requestId, "Compromisso não encontrado.");
  const compromissoAtual = atual as unknown as Compromisso;
  recusaSeImportado(ctx, compromissoAtual);

  // Idempotente: cancelar um já-cancelado devolve sucesso, não erro — mesmo
  // padrão do cancelamento de follow-up e de campanha neste repo.
  if (compromissoAtual.status === "cancelled") return compromissoAtual;

  const { data: cancelado, error: updErr } = await admin
    .from("calendar_appointments")
    .update({
      status: "cancelled",
      cancelled_at: new Date().toISOString(),
      cancellation_reason: input.reason,
      revision: compromissoAtual.revision + 1,
    })
    .eq("id", id)
    .eq("organization_id", ctx.organization_id)
    .eq("revision", input.revision)
    .select(COLUNAS)
    .maybeSingle();
  if (updErr) throw new ApiError(500, "internal_error", undefined, ctx.requestId, updErr.message);
  if (!cancelado) throw new ApiError(409, "conflict", undefined, ctx.requestId, "Compromisso foi alterado por outra pessoa — recarregue.");

  await audit({
    action: "calendar_appointment.cancelled",
    organizationId: ctx.organization_id,
    actorUserId: ctx.actor.type === "user" ? ctx.actor.id : null,
    resourceType: "calendar_appointment",
    resourceId: id,
    metadata: { reason: input.reason },
    requestId: ctx.requestId,
  });

  return cancelado as unknown as Compromisso;
}
