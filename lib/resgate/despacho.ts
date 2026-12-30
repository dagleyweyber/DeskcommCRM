/**
 * Um tick do envio do Resgate, chamado a cada minuto pelo cron `resgate-dispatch`.
 *
 * Quem decide quem recebe é o BANCO (migration 0267): `fn_resgate_reservar` confere de novo a pessoa,
 * a pausa e a capacidade, e grava a reserva antes do envio. Aqui só se passa pelos freios, se monta
 * o modelo e se registra o desfecho. O envio é o mesmo das campanhas (`sendMessageHandler`).
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { sendMessageHandler } from "@/app/api/v1/messages/_handler";
import { ensureConversation } from "@/lib/automation/start-conversation";
import { withinSendWindow } from "@/lib/automation/throttle";
import {
  CODIGO_META_COBRANCA,
  RECUSAS_PARA_PAUSAR,
  freioDeSaidas,
  freioDoErroDeEnvio,
  freioDoEstado,
} from "@/lib/campaigns/freios";
import { FALHAS_SEGUIDAS_PARA_FREAR, ritmoDe } from "@/lib/campaigns/velocidade";
import { logger } from "@/lib/logger";
import { motivoDaFalha } from "@/lib/messaging/motivo-da-falha";

import {
  dataEHora,
  escolherAssunto,
  nomeParaSaudacao,
  textoPreenchido,
  valoresDoModelo,
  variaveisDoTexto,
  type CategoriaDoResgate,
} from "./mensagens";
import { virouMarketing } from "./painel";
import { pausarResgate, type FreioDoResgate } from "./pausa";

/** Margem sob os 25 s do cron. */
const ORCAMENTO_MS = 20_000;
/** Quantas falas recentes da pessoa servem para achar o assunto. */
const FALAS_PARA_O_ASSUNTO = 30;

export interface DepsDoDespacho {
  now?: () => Date;
  sleep?: (ms: number) => Promise<void>;
  ensureConversationFn?: typeof ensureConversation;
  sendMessageFn?: typeof sendMessageHandler;
  orcamentoMs?: number;
}

export interface ResumoDoDespacho {
  clinicas: number;
  entraram: number;
  enviadas: number;
  falharam: number;
  encerradas: number;
}

interface ConfigDoEnvio {
  channel_session_id: string;
  velocidade: string;
  retomado_em: string | null;
  freios_dispensados: string[] | null;
  assuntos: string[] | null;
  assunto_padrao: string;
}

interface Reserva {
  envio_id: string;
  entrada_id: string;
  contact_id: string;
  caso: string;
  passo: number;
  display_name: string | null;
  name: string | null;
}

interface MensagemPronta {
  caso: string;
  passo: number;
  texto: string;
  categoria: CategoriaDoResgate;
  template_name: string | null;
  template_language: string;
}

async function rpc<T>(admin: SupabaseClient, nome: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await admin.rpc(nome, args);
  if (error) throw new Error(`${nome}: ${error.message}`);
  return data as T;
}

/** As razões para não mandar nada nesta rodada: modelo, número, cobrança e pedidos para sair. */
async function freioDaRodada(
  admin: SupabaseClient,
  org: string,
  config: ConfigDoEnvio,
  mensagens: MensagemPronta[],
): Promise<FreioDoResgate | null> {
  const [{ data: canal }, { data: modelos, error }] = await Promise.all([
    admin
      .from("channel_sessions")
      .select("meta_quality_rating")
      .eq("organization_id", org)
      .eq("id", config.channel_session_id)
      .maybeSingle(),
    admin
      .from("meta_templates")
      .select("name, language, status, category, quality_score")
      .eq("organization_id", org)
      .eq("channel_session_id", config.channel_session_id)
      .in("name", mensagens.map((m) => m.template_name ?? "")),
  ]);
  if (error) throw new Error(error.message);
  const qualidadeDoNumero = (canal as { meta_quality_rating: string | null } | null)?.meta_quality_rating ?? null;

  for (const m of mensagens) {
    const modelo = ((modelos ?? []) as Array<{ name: string; language: string; status: string; category: string | null; quality_score: string | null }>)
      .find((t) => t.name === m.template_name && t.language === m.template_language);
    if (!modelo) {
      return { motivo: "modelo_desativado", detalhe: `A mensagem ${m.passo} ficou sem modelo aprovado na Meta.` };
    }
    if (virouMarketing(m.categoria, modelo.category)) {
      return {
        motivo: "categoria_mudou",
        detalhe: `A mensagem ${m.passo} foi pedida como utilidade e a Meta passou para marketing.`,
      };
    }
    const freio = freioDoEstado(
      {
        id: org,
        organization_id: org,
        channel_session_id: config.channel_session_id,
        template_name: modelo.name,
        freios_dispensados: config.freios_dispensados,
      },
      { modelo, qualidadeDoNumero },
    );
    if (freio) return freio;
  }

  const saude = await rpc<{ aceitas: number; saidas: number; cobrancas_recusadas: number }>(admin, "fn_resgate_saude", {
    p_org: org,
    p_desde: config.retomado_em,
  });
  if (saude.cobrancas_recusadas >= RECUSAS_PARA_PAUSAR) {
    return {
      motivo: "cobranca_recusada",
      detalhe: `As últimas mensagens voltaram com o erro ${CODIGO_META_COBRANCA} (pagamento) e não chegaram às pessoas.`,
    };
  }
  return freioDeSaidas({ aceitas: saude.aceitas, entregues: 0, saidas: saude.saidas });
}

async function assuntoDaPessoa(
  admin: SupabaseClient,
  org: string,
  config: ConfigDoEnvio,
  contactId: string,
): Promise<string> {
  const assuntos = config.assuntos ?? [];
  if (assuntos.length === 0) return config.assunto_padrao;
  const { data: conversas } = await admin
    .from("conversations")
    .select("id")
    .eq("organization_id", org)
    .eq("contact_id", contactId)
    .eq("channel_session_id", config.channel_session_id)
    .eq("is_group", false);
  const conversa = ((conversas ?? []) as Array<{ id: string }>)[0];
  if (!conversa) return config.assunto_padrao;
  const { data: falas } = await admin
    .from("messages")
    .select("body")
    .eq("organization_id", org)
    .eq("conversation_id", conversa.id)
    .eq("direction", "inbound")
    .order("sent_at", { ascending: false })
    .limit(FALAS_PARA_O_ASSUNTO);
  return escolherAssunto(
    assuntos,
    ((falas ?? []) as Array<{ body: string | null }>).map((f) => f.body ?? ""),
    config.assunto_padrao,
  );
}

/** `{data}` e `{hora}`: o horário da avaliação, que o banco guardou como referência da entrada. */
async function horarioDaPessoa(admin: SupabaseClient, org: string, entradaId: string): Promise<Record<string, string>> {
  const [entrada, empresa] = await Promise.all([
    admin.from("resgate_entradas").select("referencia").eq("organization_id", org).eq("id", entradaId).maybeSingle(),
    admin.from("organizations").select("timezone").eq("id", org).maybeSingle(),
  ]);
  const erro = entrada.error ?? empresa.error;
  if (erro) throw new Error(erro.message);
  const { referencia } = entrada.data as { referencia: string };
  return dataEHora(referencia, (empresa.data as { timezone: string | null }).timezone ?? "America/Sao_Paulo");
}

async function processarClinica(
  admin: SupabaseClient,
  org: string,
  prazo: number,
  deps: Required<Omit<DepsDoDespacho, "orcamentoMs">>,
  resumo: ResumoDoDespacho,
): Promise<void> {
  // Encerrar vem antes de tudo, inclusive da pausa: quem respondeu sai da fila mesmo sem envio.
  resumo.encerradas += await rpc<number>(admin, "fn_resgate_encerrar", { p_org: org });
  await rpc<number>(admin, "fn_resgate_recuperar", { p_org: org });
  if (!withinSendWindow(deps.now())) return;
  if (!(await rpc<boolean>(admin, "fn_resgate_pode_enviar", { p_org: org }))) return;

  const [{ data: lida }, { data: ativos }, { data: escritas }] = await Promise.all([
    admin
      .from("resgate_config")
      .select("channel_session_id, velocidade, retomado_em, freios_dispensados, assuntos, assunto_padrao")
      .eq("organization_id", org)
      .maybeSingle(),
    admin.from("resgate_casos").select("caso").eq("organization_id", org).eq("ativo", true),
    admin
      .from("resgate_mensagens")
      .select("caso, passo, texto, categoria, template_name, template_language")
      .eq("organization_id", org),
  ]);
  const config = lida as ConfigDoEnvio | null;
  if (!config) return;
  const casos = new Set(((ativos ?? []) as Array<{ caso: string }>).map((c) => c.caso));
  const mensagens = ((escritas ?? []) as MensagemPronta[]).filter((m) => casos.has(m.caso));
  if (mensagens.length < casos.size * 3) return;

  const freio = await freioDaRodada(admin, org, config, mensagens);
  if (freio) {
    await pausarResgate(admin, org, freio);
    return;
  }

  resumo.clinicas += 1;
  const ritmo = ritmoDe(config.velocidade);
  resumo.entraram += await rpc<number>(admin, "fn_resgate_entrar", {
    p_org: org,
    p_vagas: Math.ceil(ritmo.porHora / 60),
  });

  const registrar = (r: Reserva, saiu: boolean, messageId: string | null, erro: string | null) =>
    rpc<null>(admin, "fn_resgate_registrar", {
      p_org: org,
      p_envio: r.envio_id,
      p_saiu: saiu,
      p_message_id: messageId,
      p_erro: erro,
    });

  /** Manda UMA reserva. Devolve o freio quando a Meta recusou o modelo, não a pessoa. */
  async function enviar(r: Reserva): Promise<{ saiu: boolean; freio?: FreioDoResgate }> {
    const m = mensagens.find((x) => x.caso === r.caso && x.passo === r.passo)!;
    let erro: string;
    let messageId: string | null = null;
    try {
      const valores: Record<string, string> = { nome: nomeParaSaudacao(r) };
      const usadas = variaveisDoTexto(m.texto);
      if (usadas.includes("data") || usadas.includes("hora")) {
        Object.assign(valores, await horarioDaPessoa(admin, org, r.entrada_id));
      }
      if (usadas.includes("assunto")) {
        valores.assunto = await assuntoDaPessoa(admin, org, config!, r.contact_id);
      }
      const conversationId = await deps.ensureConversationFn(admin, org, r.contact_id, config!.channel_session_id);
      const message = await deps.sendMessageFn(
        admin,
        { organization_id: org, actor: { type: "webhook_source", id: r.entrada_id }, requestId: `resgate:${r.envio_id}` },
        {
          conversation_id: conversationId,
          type: "template",
          template_name: m.template_name!,
          template_language: m.template_language,
          template_values: valoresDoModelo(m.texto, valores),
          body: textoPreenchido(m.texto, valores),
          metadata: { resgate: { entrada_id: r.entrada_id, caso: r.caso, passo: r.passo } },
        },
      );
      messageId = message.id;
      if (message.status === "sent") {
        await registrar(r, true, messageId, null);
        resumo.enviadas += 1;
        return { saiu: true };
      }
      erro = motivoDaFalha(message);
    } catch (err) {
      erro = err instanceof Error ? err.message.slice(0, 500) : "erro desconhecido";
    }
    const doModelo = freioDoErroDeEnvio(erro, m.template_name!);
    if (doModelo) {
      await rpc<null>(admin, "fn_resgate_devolver", { p_org: org, p_envio: r.envio_id });
      return { saiu: false, freio: doModelo };
    }
    await registrar(r, false, messageId, erro);
    resumo.falharam += 1;
    return { saiu: false };
  }

  let falhasSeguidas = 0;
  while (Date.now() < prazo) {
    const lote = await rpc<Reserva[]>(admin, "fn_resgate_reservar", { p_org: org, p_limite: ritmo.lote });
    if (lote.length === 0) return;
    const desfechos = await Promise.all(lote.map(enviar));
    const recusa = desfechos.find((d) => d.freio)?.freio;
    if (recusa) {
      await pausarResgate(admin, org, recusa);
      return;
    }
    for (const d of desfechos) falhasSeguidas = d.saiu ? 0 : falhasSeguidas + 1;
    if (falhasSeguidas >= FALHAS_SEGUIDAS_PARA_FREAR) {
      await pausarResgate(admin, org, {
        motivo: "falhas_seguidas",
        detalhe: `Os últimos ${falhasSeguidas} envios falharam seguidos.`,
      });
      return;
    }
    await deps.sleep(ritmo.pausaMs);
  }
}

export async function dispatchResgateTick(admin: SupabaseClient, deps: DepsDoDespacho = {}): Promise<ResumoDoDespacho> {
  const prazo = Date.now() + (deps.orcamentoMs ?? ORCAMENTO_MS);
  const completas = {
    now: deps.now ?? (() => new Date()),
    sleep: deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms))),
    ensureConversationFn: deps.ensureConversationFn ?? ensureConversation,
    sendMessageFn: deps.sendMessageFn ?? sendMessageHandler,
  };
  const resumo: ResumoDoDespacho = { clinicas: 0, entraram: 0, enviadas: 0, falharam: 0, encerradas: 0 };

  const { data, error } = await admin.from("resgate_casos").select("organization_id").eq("ativo", true);
  if (error) throw new Error(error.message);
  const orgs = [...new Set(((data ?? []) as Array<{ organization_id: string }>).map((c) => c.organization_id))];
  await Promise.all(
    orgs.map((org) =>
      // Uma clínica com problema não para o Resgate das outras.
      processarClinica(admin, org, prazo, completas, resumo).catch((err: unknown) =>
        logger.error("[resgate] clínica falhou", {
          organization_id: org,
          error: err instanceof Error ? err.message : String(err),
        }),
      ),
    ),
  );
  return resumo;
}
