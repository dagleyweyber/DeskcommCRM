/**
 * GET /api/v1/pipelines/[id]/board
 *
 * Returns the full board snapshot for the Kanban: pipeline metadata + active
 * stages (ordered by position) + open leads (excluding archived). All RLS-
 * filtered to the caller's org via cookie session.
 *
 * Why this exists: previously useBoard hit supabase-js directly from the
 * browser. The auth cookie is httpOnly, which the browser Supabase client
 * cannot read — auth.uid() came back null and RLS dropped the pipeline row,
 * surfacing as PostgREST "Cannot coerce result to a single JSON object"
 * (PGRST116). Routing through the API ensures the server-side cookie reader
 * runs, same as every other authed query.
 */
import { randomUUID } from "node:crypto";
import { type NextRequest } from "next/server";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { logger } from "@/lib/logger";
import {
  roteiaProximasAcoes,
  type EstadoDoContato,
  type PropostaAmbigua,
} from "@/lib/leads/next-action";
import type { LeadCandidate } from "@/lib/leads/active-lead";
import { proximoCompromissoPorContato, type CompromissoDoContato } from "@/lib/leads/next-meeting";
import { consultaEmLotes } from "@/lib/supabase/in-em-lotes";
import { createClient } from "@/lib/supabase/server";
import { MAX_LEADS_NO_DELTA } from "@/lib/kanban/aplicar-delta";
import type { BoardData, BoardDelta, Pipeline, Stage } from "@/lib/kanban/types";
import type { Lead } from "@/lib/types/leads";

export const dynamic = "force-dynamic";

interface RouteCtx {
  params: Promise<{ id: string }>;
}

/**
 * Anexa a identidade do agente dono (nome + versão publicada) aos leads que têm
 * `owner_kind='ai'`.
 *
 * **Sem filtro de `is_active`/`archived_at` de propósito.** Quem é o dono é
 * pergunta de EXIBIÇÃO e vale para qualquer agente: desativar um bot não pode
 * transformar os negócios dele em cards anônimos. A lista de agentes que PODEM
 * receber um lead (o picker, `/api/v1/ai/agents/assignable`) é outra pergunta e
 * lá os filtros estão certos.
 *
 * `organization_id` é filtrado explicitamente — vem do pipeline já validado pela
 * RLS do caller, nunca do body.
 */
async function withOwnerAgents(
  supabase: Awaited<ReturnType<typeof createClient>>,
  organizationId: string,
  leads: Lead[],
): Promise<{ leads: Lead[]; error: string | null }> {
  const agentIds = [
    ...new Set(
      leads
        .filter((l) => l.owner_kind === "ai" && l.owner_agent_id)
        .map((l) => l.owner_agent_id as string),
    ),
  ];
  if (agentIds.length === 0) return { leads, error: null };

  const { data: agents, error: agentsErr } = await supabase
    .from("ai_agents")
    .select("id, name, published_version_id")
    .eq("organization_id", organizationId)
    .in("id", agentIds);
  if (agentsErr) return { leads, error: agentsErr.message };

  const agentRows = (agents ?? []) as Array<{
    id: string;
    name: string;
    published_version_id: string | null;
  }>;

  const publishedIds = agentRows
    .map((a) => a.published_version_id)
    .filter((v): v is string => !!v);
  const versionById = new Map<string, number>();
  if (publishedIds.length > 0) {
    const { data: versions, error: versionsErr } = await supabase
      .from("ai_agent_versions")
      .select("id, version_number")
      .eq("organization_id", organizationId)
      .in("id", publishedIds);
    if (versionsErr) return { leads, error: versionsErr.message };
    for (const v of (versions ?? []) as Array<{ id: string; version_number: number }>) {
      versionById.set(v.id, v.version_number);
    }
  }

  const byId = new Map(agentRows.map((a) => [a.id, a]));
  return {
    leads: leads.map((lead) => {
      if (lead.owner_kind !== "ai" || !lead.owner_agent_id) return lead;
      const agent = byId.get(lead.owner_agent_id);
      if (!agent) return lead;
      return {
        ...lead,
        owner_agent: {
          id: agent.id,
          name: agent.name,
          version_number: agent.published_version_id
            ? (versionById.get(agent.published_version_id) ?? null)
            : null,
        },
      };
    }),
    error: null,
  };
}

/**
 * Anexa a próxima ação proposta pelo agente aos leads que a receberam.
 *
 * Os candidatos são buscados por CONTATO na org inteira, e não só neste
 * pipeline: `resolveActiveLeadForContact` precisa enxergar todos os negócios
 * abertos da pessoa para poder chamar de ambíguo o que é ambíguo. Recortando a
 * lista por pipeline, dois negócios ambíguos em boards diferentes apareceriam
 * como um único negócio em cada board, e os dois exibiriam a mesma proposta.
 */
/**
 * Abre um item de caixa por proposta sem dono — no máximo um por contato.
 *
 * Deduplicado por (kind, ref_id, status='open') porque o board é lido a cada
 * refresh: sem isto, um contato ambíguo produziria um item por render até a
 * caixa virar ruído e ninguém mais olhar.
 *
 * Falha aqui NÃO derruba o board: o aviso é importante, mas menos que a tela
 * abrir. O erro sobe para o Sentry pelo caminho normal de exceção não tratada
 * do handler — o que não pode é o usuário perder o board por causa do aviso.
 */
async function avisaAmbiguas(
  supabase: Awaited<ReturnType<typeof createClient>>,
  organizationId: string,
  ambiguas: PropostaAmbigua[],
): Promise<void> {
  if (ambiguas.length === 0) return;

  const { data: jaAbertos } = await supabase
    .from("agent_inbox_items")
    .select("ref_id")
    .eq("organization_id", organizationId)
    .eq("kind", "next_action_ambiguous")
    .eq("status", "open")
    .in(
      "ref_id",
      ambiguas.map((a) => a.contact_id),
    );
  const abertos = new Set(
    ((jaAbertos ?? []) as Array<{ ref_id: string }>).map((r) => r.ref_id),
  );

  const novos = ambiguas
    .filter((a) => !abertos.has(a.contact_id))
    .map((a) => ({
      organization_id: organizationId,
      kind: "next_action_ambiguous",
      severity: "warn",
      title: `A IA propôs uma próxima ação, mas o contato tem ${a.candidateIds.length} negócios abertos`,
      body: `Proposta: "${a.texto}". Escolha a qual negócio ela pertence — o sistema não adivinha para não executar no negócio errado.`,
      ref_kind: "contact",
      ref_id: a.contact_id,
      status: "open",
    }));
  if (novos.length === 0) return;

  await supabase.from("agent_inbox_items").insert(novos);
}

/**
 * Anexa o score aos leads que o têm — LEFT JOIN, nunca INNER.
 *
 * Score ausente é estado legítimo (sinal insuficiente, cenário 17). Um INNER
 * apagaria do quadro justamente os leads sem sinal, que são os que mais
 * precisam de atenção humana — o oposto do que o produto existe para fazer.
 *
 * A faixa vem PERSISTIDA e é entregue como está: recalculá-la aqui (ou na UI)
 * ignoraria a histerese e devolveria o card piscando na fronteira, no único
 * lugar onde o CHECK de coerência não alcança.
 */
async function withScores(
  supabase: Awaited<ReturnType<typeof createClient>>,
  organizationId: string,
  leads: Lead[],
): Promise<{ leads: Lead[]; error: string | null }> {
  if (leads.length === 0) return { leads, error: null };

  // Em lotes: a lista de ids cresce com o funil e, inteira na URL, passa de ~15 KB com
  // ~400 leads (ver lib/supabase/in-em-lotes.ts).
  const { data, error } = await consultaEmLotes(
    leads.map((l) => l.id),
    (lote) =>
      supabase
        .from("crm_lead_scores")
        .select(
          "lead_id, ai_probability, ai_probability_reason, ai_probability_band, ai_probability_evidence, ai_probability_at",
        )
        .eq("organization_id", organizationId)
        .in("lead_id", lote),
  );
  if (error) return { leads, error: error.message };

  const porLead = new Map<string, NonNullable<Lead["score"]>>();
  for (const row of (data ?? []) as Array<{
    lead_id: string;
    ai_probability: number | string | null;
    ai_probability_reason: string | null;
    ai_probability_band: string | null;
    ai_probability_evidence: { factors?: unknown } | null;
    ai_probability_at: string | null;
  }>) {
    // `numeric` chega como string no supabase-js; `null` continua null — e a
    // diferença entre null e 0 é justamente o que não pode se perder aqui.
    if (row.ai_probability === null || row.ai_probability_band === null) continue;
    const factors = Array.isArray(row.ai_probability_evidence?.factors)
      ? (row.ai_probability_evidence.factors as NonNullable<Lead["score"]>["factors"])
      : [];
    porLead.set(row.lead_id, {
      probability: Number(row.ai_probability),
      reason: row.ai_probability_reason ?? "",
      band: row.ai_probability_band as NonNullable<Lead["score"]>["band"],
      factors,
      at: row.ai_probability_at,
    });
  }

  return {
    leads: leads.map((lead) => {
      const score = porLead.get(lead.id);
      return score ? { ...lead, score } : lead;
    }),
    error: null,
  };
}

/**
 * Anexa a conversa mais recente do contato — o atalho do quadro para o inbox.
 *
 * LEFT, como o score: lead sem contato (criado à mão, vindo de webhook) e
 * contato sem conversa são estados normais, e sumir com esses cards do quadro
 * seria esconder justamente os que ninguém atendeu ainda.
 *
 * A MAIS RECENTE por contato, não todas: o card mostra uma linha, e escolher na
 * UI exigiria trazer o histórico inteiro de cada lead para descartar quase tudo.
 *
 * Ordena por `last_message_at` e fica com a primeira de cada contato — as
 * conversas já vêm ordenadas, então o primeiro visto é o mais recente.
 */
async function withConversas(
  supabase: Awaited<ReturnType<typeof createClient>>,
  organizationId: string,
  leads: Lead[],
): Promise<{ leads: Lead[]; error: string | null }> {
  const contactIds = [...new Set(leads.map((l) => l.contact_id).filter((c): c is string => !!c))];
  if (contactIds.length === 0) return { leads, error: null };

  const { data, error } = await consultaEmLotes(contactIds, (lote) =>
    supabase
      .from("conversations")
      .select("id, contact_id, last_message_preview, last_message_at, unread_count_for_assignee")
      .eq("organization_id", organizationId)
      .in("contact_id", lote)
      .order("last_message_at", { ascending: false, nullsFirst: false }),
  );
  if (error) return { leads, error: error.message };

  const porContato = new Map<string, NonNullable<Lead["conversa"]>>();
  for (const row of (data ?? []) as Array<{
    id: string;
    contact_id: string;
    last_message_preview: string | null;
    last_message_at: string | null;
    unread_count_for_assignee: number | null;
  }>) {
    // Primeira vista vence: a consulta já veio ordenada por atividade.
    if (porContato.has(row.contact_id)) continue;
    porContato.set(row.contact_id, {
      id: row.id,
      preview: row.last_message_preview,
      last_message_at: row.last_message_at,
      unread: row.unread_count_for_assignee ?? 0,
    });
  }

  return {
    leads: leads.map((lead) => {
      const conversa = lead.contact_id ? porContato.get(lead.contact_id) : undefined;
      return conversa ? { ...lead, conversa } : lead;
    }),
    error: null,
  };
}

/**
 * Anexa o PRÓXIMO compromisso da Agenda do contato do negócio (data/hora +
 * status). A fonte é `calendar_appointments`, a mesma tabela da grade da
 * Agenda — marcar, remarcar, cancelar ou confirmar em qualquer lugar aparece
 * aqui sem sincronização nenhuma (ver `lib/leads/next-meeting.ts`).
 */
async function withNextMeetings(
  supabase: Awaited<ReturnType<typeof createClient>>,
  organizationId: string,
  leads: Lead[],
): Promise<{ leads: Lead[]; error: string | null }> {
  const contatos = [...new Set(leads.map((l) => l.contact_id).filter((id): id is string => Boolean(id)))];
  if (contatos.length === 0) return { leads, error: null };

  const agora = new Date();
  const desde = new Date(agora.getTime() - 24 * 60 * 60_000).toISOString();
  const { data, error } = await consultaEmLotes(contatos, (lote) =>
    supabase
      .from("calendar_appointments")
      .select("contact_id, starts_at, ends_at, status")
      .eq("organization_id", organizationId)
      .in("status", ["pending", "confirmed", "declined"])
      .in("contact_id", lote)
      .gte("starts_at", desde)
      .order("starts_at", { ascending: true }),
  );
  if (error) return { leads, error: error.message };

  const porContato = proximoCompromissoPorContato((data ?? []) as CompromissoDoContato[], agora);

  return {
    leads: leads.map((lead) => {
      const proxima = lead.contact_id ? porContato.get(lead.contact_id) : undefined;
      return proxima ? { ...lead, next_meeting_at: proxima.starts_at, next_meeting_status: proxima.status } : lead;
    }),
    error: null,
  };
}

async function withNextActions(
  supabase: Awaited<ReturnType<typeof createClient>>,
  organizationId: string,
  leads: Lead[],
  defaultPipelineId: string | null,
): Promise<{ leads: Lead[]; error: string | null }> {
  const contactIds = [
    ...new Set(leads.map((l) => l.contact_id).filter((c): c is string => !!c)),
  ];
  if (contactIds.length === 0) return { leads, error: null };

  const [{ data: estados, error: estadosErr }, { data: candidatos, error: candErr }] =
    await Promise.all([
      consultaEmLotes(contactIds, (lote) =>
        supabase
          .from("lead_state")
          .select("contact_id, next_action, next_action_seq, updated_at")
          .eq("organization_id", organizationId)
          .in("contact_id", lote)
          .not("next_action", "is", null),
      ),
      consultaEmLotes(contactIds, (lote) =>
        supabase
          .from("crm_leads")
          .select(
            "id, organization_id, pipeline_id, status, last_activity_at, created_at, contact_id",
          )
          .eq("organization_id", organizationId)
          .eq("status", "open")
          .in("contact_id", lote),
      ),
    ]);
  if (estadosErr) return { leads, error: estadosErr.message };
  if (candErr) return { leads, error: candErr.message };
  if (!estados || estados.length === 0) return { leads, error: null };

  const { porLead, ambiguas } = roteiaProximasAcoes(
    estados as EstadoDoContato[],
    (candidatos ?? []) as Array<LeadCandidate & { contact_id: string | null }>,
    { defaultPipelineId },
  );

  // Recusar o palpite não pode virar silêncio: a proposta que não achou dono vai
  // para a caixa, onde um humano desambigua. Escrever a partir de um GET não é
  // bonito, e é deliberado — a ambiguidade só EXISTE quando se olha o conjunto
  // de negócios abertos AGORA, e é aqui que esse olhar acontece. Fazer no
  // momento da escrita da proposta perderia o caso em que o segundo negócio
  // nasce depois dela.
  await avisaAmbiguas(supabase, organizationId, ambiguas);

  if (porLead.size === 0) return { leads, error: null };

  return {
    leads: leads.map((lead) => {
      const acao = porLead.get(lead.id);
      return acao ? { ...lead, next_action: acao } : lead;
    }),
    error: null,
  };
}

/**
 * Funde o resultado das 5 enriquecedoras (rodadas em paralelo contra a MESMA
 * `base`) de volta numa lista só, por id de lead.
 *
 * Pura e exportada de propósito — é o pedaço que prova que paralelizar não
 * mudou o resultado final, sem precisar montar um Supabase de mentira pra
 * testar. `!== undefined` replica o `valor ? {...lead, campo: valor} : lead`
 * que cada enriquecedora já fazia: nenhum dos 5 campos é um valor "falso mas
 * presente" (todos são objeto/string quando existem), então as duas checagens
 * sempre concordam — só a de `undefined` dá pra fazer sem reimportar a
 * lógica de cada enriquecedora aqui.
 */
export function mesclaEnriquecimentos(
  base: Lead[],
  enriquecidos: {
    owner: Lead[];
    score: Lead[];
    conversa: Lead[];
    reuniao: Lead[];
    acao: Lead[];
  },
): Lead[] {
  const ownerById = new Map(enriquecidos.owner.map((l) => [l.id, l.owner_agent]));
  const scoreById = new Map(enriquecidos.score.map((l) => [l.id, l.score]));
  const conversaById = new Map(enriquecidos.conversa.map((l) => [l.id, l.conversa]));
  const reuniaoById = new Map(enriquecidos.reuniao.map((l) => [l.id, l.next_meeting_at]));
  const statusDaReuniaoById = new Map(enriquecidos.reuniao.map((l) => [l.id, l.next_meeting_status]));
  const acaoById = new Map(enriquecidos.acao.map((l) => [l.id, l.next_action]));

  return base.map((lead) => ({
    ...lead,
    ...(ownerById.get(lead.id) !== undefined ? { owner_agent: ownerById.get(lead.id) } : {}),
    ...(scoreById.get(lead.id) !== undefined ? { score: scoreById.get(lead.id) } : {}),
    ...(conversaById.get(lead.id) !== undefined ? { conversa: conversaById.get(lead.id) } : {}),
    ...(reuniaoById.get(lead.id) !== undefined ? { next_meeting_at: reuniaoById.get(lead.id) } : {}),
    ...(statusDaReuniaoById.get(lead.id) !== undefined ? { next_meeting_status: statusDaReuniaoById.get(lead.id) } : {}),
    ...(acaoById.get(lead.id) !== undefined ? { next_action: acaoById.get(lead.id) } : {}),
  }));
}

/**
 * Os 5 enriquecimentos do card (dono-agente, score, conversa, compromisso da
 * Agenda, próxima ação) sobre uma lista de leads. É o MESMO caminho para o board
 * inteiro e para o delta de poucos leads — um card atualizado pelo delta tem que
 * ser idêntico ao que a recarga completa montaria.
 */
async function enriquecerLeads(
  supabase: Awaited<ReturnType<typeof createClient>>,
  orgId: string,
  baseLeads: Lead[],
): Promise<{ leads: Lead[]; etapa?: undefined; erro?: undefined } | { etapa: string; erro: string; leads?: undefined }> {
  // As 5 enriquecidas abaixo são independentes entre si — cada uma só lê
  // campos da linha ORIGINAL do lead (id/contact_id/owner_kind/...) e só
  // ACRESCENTA seu próprio campo (owner_agent/score/conversa/next_meeting_at),
  // nunca lê o que outra escreveu. Rodavam em cadeia (6 round trips
  // sequenciais) sem necessidade — medido como o maior ganho de latência
  // disponível no carregamento do quadro sem mexer em schema nem em índice.
  // A exceção é `withNextActions`, que precisa do pipeline padrão da org
  // ANTES de rodar — essa consulta entra no MESMO Promise.all (ela também
  // não depende de nenhuma das outras 4), e só `withNextActions` em si fica
  // de fato sequencial, depois do grupo.
  const [
    { data: pipelinePadrao },
    leadsWithOwner,
    leadsComScore,
    leadsComConversa,
    leadsComReuniao,
  ] = await Promise.all([
    supabase
      .from("crm_pipelines")
      .select("id")
      .eq("organization_id", orgId)
      .eq("is_default", true)
      .maybeSingle(),
    withOwnerAgents(supabase, orgId, baseLeads),
    withScores(supabase, orgId, baseLeads),
    withConversas(supabase, orgId, baseLeads),
    withNextMeetings(supabase, orgId, baseLeads),
  ]);
  if (leadsWithOwner.error) return { etapa: "owner_agents", erro: leadsWithOwner.error };
  if (leadsComScore.error) return { etapa: "scores", erro: leadsComScore.error };
  if (leadsComConversa.error) return { etapa: "conversas", erro: leadsComConversa.error };
  if (leadsComReuniao.error) return { etapa: "reunioes", erro: leadsComReuniao.error };

  const leadsComAcao = await withNextActions(
    supabase,
    orgId,
    baseLeads,
    (pipelinePadrao as { id: string } | null)?.id ?? null,
  );
  if (leadsComAcao.error) return { etapa: "proximas_acoes", erro: leadsComAcao.error };

  return {
    leads: mesclaEnriquecimentos(baseLeads, {
      owner: leadsWithOwner.leads,
      score: leadsComScore.leads,
      conversa: leadsComConversa.leads,
      reuniao: leadsComReuniao.leads,
      acao: leadsComAcao.leads,
    }),
  };
}

/**
 * O que o board mostra de um pipeline: tudo menos arquivado e "cliente já
 * existente" (Fase 4) — esse sai do board de vez, diferente de won/lost, que
 * continuam visíveis na coluna terminal do funil. Não é aquisição nova nem
 * demanda pra acompanhar aqui; a conversa segue normal no Inbox, só o card some.
 * Vale para o board inteiro e para o delta: um lead que deixou de valer aqui
 * volta como `ausente` e sai da tela.
 */
function leadsVisiveisDoPipeline(supabase: Awaited<ReturnType<typeof createClient>>, pipelineId: string) {
  return supabase
    .from("crm_leads")
    .select("*")
    .eq("pipeline_id", pipelineId)
    .neq("status", "archived")
    .neq("status", "existing_customer");
}

/** `?leads=a,b,c` — o delta. Teto em `lib/kanban/aplicar-delta.ts` (a aba usa o mesmo). */
const ParamLeads = z
  .string()
  .transform((v) => [...new Set(v.split(",").map((s) => s.trim()).filter(Boolean))])
  .pipe(z.array(z.string().uuid()).min(1).max(MAX_LEADS_NO_DELTA));

export async function GET(req: NextRequest, ctx: RouteCtx): Promise<Response> {
  const requestId = randomUUID();
  const { id: pipelineId } = await ctx.params;

  const supabase = await createClient();
  const {
    data: { user },
    error: authErr,
  } = await supabase.auth.getUser();
  if (authErr || !user) {
    return fail("unauthenticated", "Auth required.", 401, { requestId });
  }

  // ── Delta: só os leads pedidos (camada 2 da queda de 2026-12-03) ──────────
  // O board mudava a cada evento do Realtime recarregando os 1000+ leads com os
  // 5 enriquecimentos. Agora o evento traz o id; a aba pede só aquele(s) lead(s)
  // e encaixa no que já tem (`lib/kanban/aplicar-delta.ts`).
  const paramLeads = new URL(req.url).searchParams.get("leads");
  if (paramLeads !== null) {
    const ids = ParamLeads.safeParse(paramLeads);
    if (!ids.success) {
      return fail("validation_failed", `leads: até ${MAX_LEADS_NO_DELTA} ids (uuid) separados por vírgula.`, 400, {
        requestId,
      });
    }
    const [{ data: pipeline, error: pipelineErr }, { data: leads, error: leadsErr }] = await Promise.all([
      supabase.from("crm_pipelines").select("id, organization_id").eq("id", pipelineId).maybeSingle(),
      leadsVisiveisDoPipeline(supabase, pipelineId).in("id", ids.data),
    ]);
    if (pipelineErr) return fail("internal_error", pipelineErr.message, 500, { requestId });
    if (leadsErr) return fail("internal_error", leadsErr.message, 500, { requestId });
    if (!pipeline) return fail("resource_not_found", "Pipeline não encontrado.", 404, { requestId });

    const orgId = (pipeline as { organization_id: string }).organization_id;
    const enriquecidos = await enriquecerLeads(supabase, orgId, (leads ?? []) as Lead[]);
    if (enriquecidos.erro !== undefined) {
      logger.error("board: consulta falhou", {
        requestId,
        pipelineId,
        organization_id: orgId,
        etapa: enriquecidos.etapa,
        mensagem: enriquecidos.erro,
        modo: "delta",
      });
      return fail("internal_error", enriquecidos.erro, 500, { requestId });
    }
    const presentes = new Set(enriquecidos.leads.map((l) => l.id));
    const delta: BoardDelta = {
      leads: enriquecidos.leads,
      ausentes: ids.data.filter((id) => !presentes.has(id)),
    };
    return ok(delta, { requestId });
  }

  const [
    { data: pipeline, error: pipelineErr },
    { data: stages, error: stagesErr },
    { data: leads, error: leadsErr },
  ] = await Promise.all([
    supabase.from("crm_pipelines").select("*").eq("id", pipelineId).maybeSingle(),
    supabase
      .from("crm_stages")
      .select("*")
      .eq("pipeline_id", pipelineId)
      .eq("is_archived", false)
      .order("position"),
    leadsVisiveisDoPipeline(supabase, pipelineId).order("position_in_stage"),
  ]);

  if (pipelineErr) return fail("internal_error", pipelineErr.message, 500, { requestId });
  if (stagesErr) return fail("internal_error", stagesErr.message, 500, { requestId });
  if (leadsErr) return fail("internal_error", leadsErr.message, 500, { requestId });
  if (!pipeline) return fail("resource_not_found", "Pipeline não encontrado.", 404, { requestId });

  const orgId = (pipeline as Pipeline).organization_id;
  const enriquecidos = await enriquecerLeads(supabase, orgId, (leads ?? []) as Lead[]);
  // O erro vai ao log com a ETAPA: a resposta só carrega a mensagem da biblioteca
  // ("TypeError: fetch failed"), que não diz qual consulta nem por quê.
  if (enriquecidos.erro !== undefined) {
    logger.error("board: consulta falhou", {
      requestId,
      pipelineId,
      organization_id: orgId,
      etapa: enriquecidos.etapa,
      mensagem: enriquecidos.erro,
    });
    return fail("internal_error", enriquecidos.erro, 500, { requestId });
  }

  const leadsEnriquecidos = enriquecidos.leads;
  const board: BoardData = {
    pipeline: pipeline as Pipeline,
    stages: (stages ?? []) as Stage[],
    leads: leadsEnriquecidos,
  };

  return ok(board, { requestId });
}
