/**
 * Turno do Agente Financeiro — handler do job `fin_agente_turn` no worker.
 *
 * Fluxo:
 *   1. vínculo e canal pela LINHA do banco (org do job = org do canal, fonte
 *      confiável; o payload só aponta o vínculo);
 *   2. trava por vínculo (um turno por vez por pessoa; o segundo reagenda);
 *   3. lê as mensagens pendentes + histórico curto;
 *   4. chama o modelo pelo seam único (`runModelCall`: credencial da org,
 *      teto de gasto, custo em llm_calls — só números, nunca o texto) com as
 *      ferramentas "vestidas" como o usuário (ferramentas.ts);
 *   5. responde pelo WhatsApp e grava o par em `fin_agente_mensagens`.
 *
 * Nada de conteúdo vai para log: só ids, contagens e desfecho.
 */
import type pg from "pg";
import { z } from "zod";

import { getAdapter } from "@/lib/channels";
import type { Logger } from "@/lib/agent-engine/obs/logger";
import { runModelCall, type LlmEdgeConfig, type ModelMessage } from "@/lib/agent-engine/edge/llm/run-model-call";
import type { JobRow } from "@/lib/agent-engine/queue/queue";

import { criarFerramentas, type Unidade } from "./ferramentas";
import { AVISO_MIDIA, BOAS_VINDAS, FALHA, REGRAS, contextoDoTurno, quebrarMensagem } from "./prompt";

export interface FinAgenteDeps {
  llmCfg: LlmEdgeConfig;
  log: Logger;
  /** Modelo do turno; sem ele vale o binding do ponto ou o padrão da org. */
  model?: string;
  maxSteps: number;
}

const payloadSchema = z.object({ vinculo_id: z.string().uuid(), evento: z.string().optional() });

const HISTORICO_MAX = 16;
const TENTATIVAS_ANTES_DO_AVISO = 2;
/** O que a entrada grava no lugar do código de vínculo (o código não é guardado). */
export const MARCA_DO_CODIGO = "[código de vínculo]";

interface Vinculo {
  id: string;
  organization_id: string;
  channel_session_id: string;
  user_id: string;
  wa_chat_id: string | null;
  ativo: boolean;
  verificado_em: Date | null;
}

interface Mensagem {
  id: string;
  direcao: "entrada" | "saida";
  texto: string | null;
  midia_tipo: string | null;
  status: string;
}

const DIAS = ["domingo", "segunda-feira", "terça-feira", "quarta-feira", "quinta-feira", "sexta-feira", "sábado"];

/** Data e dia da semana em Brasília (o worker roda em UTC). */
export function hojeEmBrasilia(agora: Date = new Date()): { hoje: string; diaDaSemana: string } {
  const partes = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Sao_Paulo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(agora);
  const dia = new Date(`${partes}T12:00:00Z`).getUTCDay();
  return { hoje: partes, diaDaSemana: DIAS[dia]! };
}

/** Histórico + pendentes no formato do modelo. Puro — testado. */
export function montarMensagens(historico: Mensagem[], pendentes: Mensagem[]): ModelMessage[] {
  const msgs: ModelMessage[] = [];
  for (const m of historico) {
    if (!m.texto) continue;
    msgs.push({ role: m.direcao === "entrada" ? "user" : "assistant", content: m.texto });
  }
  const textos = pendentes
    .map((m) => m.texto ?? (m.midia_tipo ? "[enviou um arquivo]" : null))
    .filter((t): t is string => Boolean(t));
  if (textos.length > 0) msgs.push({ role: "user", content: textos.join("\n") });
  return msgs;
}

export function createFinAgenteTurnHandler(deps: FinAgenteDeps) {
  return async (job: JobRow, pool: pg.Pool, ctx: { workerId: string }): Promise<void> => {
    const parsed = payloadSchema.safeParse(job.payload);
    if (!parsed.success) {
      deps.log.warn("fin_agente: payload inválido", { job_id: job.id });
      return;
    }
    const { vinculo_id: vinculoId } = parsed.data;

    const v = (
      await pool.query<Vinculo>(
        `select id, organization_id, channel_session_id, user_id, wa_chat_id, ativo, verificado_em
           from public.fin_agente_vinculos where id = $1 and organization_id = $2`,
        [vinculoId, job.organization_id],
      )
    ).rows[0];
    if (!v || !v.ativo || !v.verificado_em || !v.wa_chat_id) return;

    const canal = (
      await pool.query<{ waha_session_name: string | null; finalidade: string; archived_at: Date | null }>(
        `select waha_session_name, finalidade, archived_at from public.channel_sessions
          where id = $1 and organization_id = $2`,
        [v.channel_session_id, job.organization_id],
      )
    ).rows[0];
    if (!canal || canal.finalidade !== "financeiro" || canal.archived_at || !canal.waha_session_name) return;
    const sessionRef = canal.waha_session_name;
    const chatId = v.wa_chat_id;

    // Um turno por vez por pessoa. A trava é da CONEXÃO: segurada até o fim.
    const trava = await pool.connect();
    try {
      const ok = await trava.query<{ ok: boolean }>("select pg_try_advisory_lock(hashtext($1)) as ok", [
        `fin_agente:${v.id}`,
      ]);
      if (!ok.rows[0]?.ok) {
        // Outro turno da mesma pessoa está rodando; ele (ou o próximo) lê tudo.
        await pool.query(
          `update job_queue set status = 'pending', locked_by = null, locked_at = null,
                  run_after = now() + interval '4 seconds', attempts = greatest(attempts - 1, 0)
            where id = $1 and status = 'running' and locked_by = $2`,
          [job.id, ctx.workerId],
        );
        return;
      }
      try {
        await rodarTurno({ deps, pool, job, v, sessionRef, chatId });
      } finally {
        await trava.query("select pg_advisory_unlock(hashtext($1))", [`fin_agente:${v.id}`]).catch(() => undefined);
      }
    } finally {
      trava.release();
    }
  };
}

async function enviar(sessionRef: string, chatId: string, texto: string): Promise<void> {
  const adapter = getAdapter("waha");
  for (const parte of quebrarMensagem(texto)) {
    await adapter.send({ sessionRef, to: chatId, kind: "text", body: parte });
  }
}

async function gravarSaida(pool: pg.Pool, v: Vinculo, texto: string, status: "enviada" | "falhou") {
  await pool.query(
    `insert into public.fin_agente_mensagens (organization_id, vinculo_id, user_id, direcao, texto, status)
     values ($1, $2, $3, 'saida', $4, $5)`,
    [v.organization_id, v.id, v.user_id, texto, status],
  );
}

async function marcar(pool: pg.Pool, ids: string[], status: "respondida" | "erro") {
  if (ids.length === 0) return;
  await pool.query(`update public.fin_agente_mensagens set status = $2 where id = any($1::uuid[])`, [ids, status]);
}

async function rodarTurno(a: {
  deps: FinAgenteDeps;
  pool: pg.Pool;
  job: JobRow;
  v: Vinculo;
  sessionRef: string;
  chatId: string;
}): Promise<void> {
  const { deps, pool, job, v, sessionRef, chatId } = a;

  const pendentes = (
    await pool.query<Mensagem>(
      `select id, direcao, texto, midia_tipo, status from public.fin_agente_mensagens
        where vinculo_id = $1 and direcao = 'entrada' and status = 'pendente'
        order by created_at`,
      [v.id],
    )
  ).rows;
  if (pendentes.length === 0) return;

  // Vínculo recém-feito: boas-vindas fixas, sem modelo. Pergunta que veio junto
  // segue para o turno normal.
  const codigos = pendentes.filter((m) => m.texto === MARCA_DO_CODIGO).map((m) => m.id);
  if (codigos.length > 0) {
    await enviar(sessionRef, chatId, BOAS_VINDAS(null));
    await gravarSaida(pool, v, BOAS_VINDAS(null), "enviada");
    await marcar(pool, codigos, "respondida");
  }
  const restantes = pendentes.filter((m) => m.texto !== MARCA_DO_CODIGO);
  const idsRestantes = restantes.map((m) => m.id);
  if (restantes.length === 0) return;

  const unidades = (
    await pool.query<Unidade>("select organization_id, nome, papel from public.fn_fin_agente_unidades($1)", [v.user_id])
  ).rows;
  if (unidades.length === 0) {
    // Perdeu o acesso entre a mensagem e o turno.
    await marcar(pool, idsRestantes, "erro");
    return;
  }

  const comTexto = restantes.filter((m) => m.texto);
  if (comTexto.length === 0) {
    // Só arquivo: na F6a ainda não há leitura de comprovante.
    await enviar(sessionRef, chatId, AVISO_MIDIA);
    await gravarSaida(pool, v, AVISO_MIDIA, "enviada");
    await marcar(pool, idsRestantes, "respondida");
    return;
  }

  const historico = (
    await pool.query<Mensagem>(
      `select id, direcao, texto, midia_tipo, status from (
         select id, direcao, texto, midia_tipo, status, created_at from public.fin_agente_mensagens
          where vinculo_id = $1 and status in ('respondida', 'enviada')
            and created_at > now() - interval '24 hours'
            and coalesce(texto, '') <> '[código de vínculo]'
          order by created_at desc limit $2) h
       order by created_at`,
      [v.id, HISTORICO_MAX],
    )
  ).rows;

  const { hoje, diaDaSemana } = hojeEmBrasilia();
  const unidadePadrao = unidades.find((u) => u.organization_id === v.organization_id) ?? (unidades.length === 1 ? unidades[0]! : null);
  const system = `${REGRAS}\n\n${contextoDoTurno({ hoje, diaDaSemana, nomeDaPessoa: null, unidades, unidadePadrao })}`;
  const tools = criarFerramentas({ pool, userId: v.user_id, unidades, hoje });

  let resposta: string;
  try {
    const r = await runModelCall(
      pool,
      deps.llmCfg,
      {
        tenantId: job.organization_id,
        jobId: job.id,
        purpose: 'financeiro_agente',
        system,
        messages: montarMensagens(historico, comTexto),
        tools,
        maxSteps: deps.maxSteps,
        ...(deps.model ? { model: deps.model } : {}),
      },
      { log: deps.log },
    );
    resposta = r.result.text.trim();
    if (!resposta) throw new Error("modelo devolveu resposta vazia");
  } catch (err) {
    deps.log.error("fin_agente: turno falhou", {
      job_id: job.id,
      organization_id: job.organization_id,
      tentativa: job.attempts,
      error: (err instanceof Error ? err.message : String(err)).split("\n", 1)[0]?.slice(0, 200),
    });
    // Erro passageiro: deixa a fila tentar de novo. Depois disso, avisa a pessoa
    // em vez de deixá-la sem resposta.
    if (job.attempts < TENTATIVAS_ANTES_DO_AVISO) throw err;
    await enviar(sessionRef, chatId, FALHA).catch(() => undefined);
    await gravarSaida(pool, v, FALHA, "enviada");
    await marcar(pool, idsRestantes, "erro");
    return;
  }

  try {
    await enviar(sessionRef, chatId, resposta);
  } catch (err) {
    await gravarSaida(pool, v, resposta, "falhou");
    throw err;
  }
  await gravarSaida(pool, v, resposta, "enviada");
  await marcar(pool, idsRestantes, "respondida");
  deps.log.info("fin_agente: respondido", {
    job_id: job.id,
    organization_id: job.organization_id,
    mensagens: idsRestantes.length,
  });
}
