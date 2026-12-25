/**
 * Brevo → CRM: uma rodada de sincronização de UMA conexão.
 *
 * Lê os contatos alterados desde o cursor (mais antigo primeiro), traduz e, para
 * quem está numa lista ATIVA:
 *   1. acha o contato do CRM (vínculo → WhatsApp em qualquer forma do nono dígito →
 *      e-mail) ou cria um;
 *   2. junta as tags das listas no contato e grava o consentimento de e-mail;
 *   3. acha o lead (vínculo → `source=brevo` + id da Brevo → lead aberto do contato no
 *      funil escolhido) e junta as tags — emitindo `lead.tag_added`, para que uma
 *      automação do CRM possa reagir — ou cria o lead no funil/etapa escolhidos.
 * Quem não está em lista ativa e nunca foi vinculado é ignorado. Quem já foi
 * vinculado só tem o consentimento atualizado (descadastro, bloqueio).
 *
 * Idempotente: reler o mesmo contato não cria nada novo (vínculo + índice
 * `uniq_crm_leads_org_source_external`). Falha de UM contato não para a rodada.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { createLeadHandler } from "@/app/api/v1/leads/_handler";
import { ApiError } from "@/lib/api/types";
import { pontosDaLandingPage } from "@/lib/atribuicao/ponto-de-contato";
import { registrarPontosDeContato } from "@/lib/atribuicao/registrar";
import { acharContatoPorTelefone } from "@/lib/contacts/achar-por-telefone";
import { logger } from "@/lib/logger";
import { decryptWebhookSecret } from "@/lib/webhooks/secrets";

import { ChaveBrevoInvalida, FalhaNaBrevo, criarClienteBrevo, type ClienteBrevo } from "./brevo/api";
import { proximoCursor } from "./cursor";
import type { StatusDaConexaoEmail } from "./schemas";
import { consentimentoNovo, juntarTags, traduzirContato, type ContatoTraduzido, type ListaAtiva } from "./traduzir";

export const ORIGEM_DO_LEAD = "brevo";
export const REF_KIND_ALERTA = "email_marketing";
const LIMITE_POR_PAGINA = 500;
const FALHAS_PARA_AVISAR = 3;

export const COLUNAS_CONEXAO =
  "id, organization_id, credential_encrypted, status, falhas_seguidas, pipeline_id, stage_id, campo_nome, campo_telefone, cursor_em, cursor_offset, sync_pedido_em, last_sync_at";

export interface Conexao {
  id: string;
  organization_id: string;
  credential_encrypted: string;
  status: StatusDaConexaoEmail;
  falhas_seguidas: number;
  pipeline_id: string | null;
  stage_id: string | null;
  campo_nome: string | null;
  campo_telefone: string | null;
  cursor_em: string | null;
  cursor_offset: number;
  sync_pedido_em: string | null;
  last_sync_at: string | null;
}

export interface Contagem {
  lidos: number;
  contatos_criados: number;
  leads_criados: number;
  tags_aplicadas: number;
  ignorados: number;
  falhas: number;
}

const contagemVazia = (): Contagem => ({ lidos: 0, contatos_criados: 0, leads_criados: 0, tags_aplicadas: 0, ignorados: 0, falhas: 0 });

type Db = SupabaseClient;

interface ContatoCrm {
  id: string;
  name: string | null;
  email: string | null;
  tags: string[] | null;
  consent: unknown;
}

const COLUNAS_CONTATO = "id, name, email, tags, consent";

async function acharContato(db: Db, orgId: string, t: ContatoTraduzido, vinculoContato: string | null): Promise<ContatoCrm | null> {
  if (vinculoContato) {
    const { data } = await db
      .from("contacts")
      .select(COLUNAS_CONTATO)
      .eq("organization_id", orgId)
      .eq("id", vinculoContato)
      .is("is_merged_into", null)
      .maybeSingle();
    if (data) return data as ContatoCrm;
  }
  if (t.telefone) {
    const achado = await acharContatoPorTelefone(db, orgId, t.telefone);
    if (achado) {
      const { data } = await db.from("contacts").select(COLUNAS_CONTATO).eq("id", achado.id).maybeSingle();
      if (data) return data as ContatoCrm;
    }
  }
  if (t.email) {
    const { data } = await db
      .from("contacts")
      .select(COLUNAS_CONTATO)
      .eq("organization_id", orgId)
      .eq("email_normalized", t.email)
      .is("is_merged_into", null)
      .limit(1)
      .maybeSingle();
    if (data) return data as ContatoCrm;
  }
  return null;
}

async function criarContato(db: Db, conexao: Conexao, t: ContatoTraduzido, agora: string): Promise<ContatoCrm | null> {
  const { data, error } = await db
    .from("contacts")
    .insert({
      organization_id: conexao.organization_id,
      name: t.nome ?? t.email ?? t.telefone,
      phone_number: t.telefone,
      email: t.email,
      tags: t.tags,
      source: ORIGEM_DO_LEAD,
      source_metadata: { brevo_contact_id: t.externoId, ...t.sourceMetadata },
      consent: consentimentoNovo({}, t, agora) ?? {},
    })
    .select(COLUNAS_CONTATO)
    .maybeSingle();
  if (!error) return (data as ContatoCrm | null) ?? null;
  // Corrida (outro caminho criou o mesmo telefone/e-mail agora): o vencedor serve.
  if (error.code === "23505") return acharContato(db, conexao.organization_id, t, null);
  throw new Error(`contato: ${error.message}`);
}

interface LeadCrm {
  id: string;
  tags: string[] | null;
}

async function acharLead(db: Db, conexao: Conexao, t: ContatoTraduzido, vinculoLead: string | null, contatoId: string): Promise<LeadCrm | null> {
  const org = conexao.organization_id;
  if (vinculoLead) {
    const { data } = await db.from("crm_leads").select("id, tags").eq("organization_id", org).eq("id", vinculoLead).maybeSingle();
    if (data) return data as LeadCrm;
  }
  const { data: porId } = await db
    .from("crm_leads")
    .select("id, tags")
    .eq("organization_id", org)
    .eq("source", ORIGEM_DO_LEAD)
    .eq("external_id", String(t.externoId))
    .maybeSingle();
  if (porId) return porId as LeadCrm;
  // Já é lead aberto neste funil (veio do WhatsApp, por exemplo): não duplica.
  const { data: aberto } = await db
    .from("crm_leads")
    .select("id, tags")
    .eq("organization_id", org)
    .eq("contact_id", contatoId)
    .eq("pipeline_id", conexao.pipeline_id!)
    .eq("status", "open")
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  return (aberto as LeadCrm | null) ?? null;
}

async function juntarTagsNoLead(db: Db, orgId: string, lead: LeadCrm, novas: string[]): Promise<number> {
  const { tags, adicionadas } = juntarTags(lead.tags ?? [], novas);
  if (adicionadas.length === 0) return 0;
  const { error } = await db
    .from("crm_leads")
    .update({ tags, updated_at: new Date().toISOString() })
    .eq("id", lead.id)
    .eq("organization_id", orgId);
  if (error) throw new Error(`tags do lead: ${error.message}`);
  // Entrar numa lista é um fato (a pessoa se inscreveu): automação do CRM pode reagir.
  await db.rpc("emit_event", {
    p_event_type: "lead.tag_added",
    p_entity_kind: "crm_lead",
    p_entity_id: lead.id,
    p_payload: { added_tags: adicionadas, tags },
    p_metadata: { origem: ORIGEM_DO_LEAD },
    p_organization_id: orgId,
  });
  return adicionadas.length;
}

async function criarLead(db: Db, conexao: Conexao, t: ContatoTraduzido, contatoId: string, requestId: string): Promise<string | null> {
  try {
    const lead = await createLeadHandler(
      db,
      { organization_id: conexao.organization_id, actor: { type: "webhook_source", id: conexao.id }, requestId },
      {
        pipeline_id: conexao.pipeline_id!,
        stage_id: conexao.stage_id!,
        title: t.nome ?? t.email ?? t.telefone ?? "Lead da Brevo",
        contact_id: contatoId,
        currency: "BRL",
        tags: t.tags,
        source: ORIGEM_DO_LEAD,
        source_metadata: { brevo_contact_id: t.externoId, email_marketing_conexao_id: conexao.id, ...t.sourceMetadata },
        external_id: String(t.externoId),
      },
    );
    const leadId = String(lead.id);
    await registrarPontosDeContato(
      db,
      { organizationId: conexao.organization_id, leadId, contactId: contatoId },
      pontosDaLandingPage(t.sourceMetadata, t.primeiroContato),
    );
    return leadId;
  } catch (err) {
    // Corrida com outra rodada: o índice único segurou o segundo lead.
    if (err instanceof ApiError && err.message?.includes("uniq_crm_leads_org_source_external")) {
      const { data } = await db
        .from("crm_leads")
        .select("id")
        .eq("organization_id", conexao.organization_id)
        .eq("source", ORIGEM_DO_LEAD)
        .eq("external_id", String(t.externoId))
        .maybeSingle();
      return (data?.id as string | undefined) ?? null;
    }
    throw err;
  }
}

export type ResultadoDoContato = "ignorado" | "atualizado" | { contato_criado: boolean; lead_criado: boolean; tags: number };

export async function processarContato(
  db: Db,
  conexao: Conexao,
  t: ContatoTraduzido,
  requestId: string,
): Promise<ResultadoDoContato> {
  const org = conexao.organization_id;
  const agora = new Date().toISOString();
  const { data: vinculo } = await db
    .from("email_marketing_contatos")
    .select("contact_id, lead_id")
    .eq("conexao_id", conexao.id)
    .eq("contato_externo_id", t.externoId)
    .maybeSingle();
  const v = vinculo as { contact_id: string | null; lead_id: string | null } | null;
  if (!t.entra && !v) return "ignorado";

  let contato = await acharContato(db, org, t, v?.contact_id ?? null);
  let contatoCriado = false;
  if (!contato) {
    if (!t.entra) return "ignorado";
    contato = await criarContato(db, conexao, t, agora);
    contatoCriado = Boolean(contato);
  }
  if (!contato) throw new Error("contato não encontrado nem criado");

  if (!contatoCriado) {
    const patch: Record<string, unknown> = {};
    if (t.entra) {
      const j = juntarTags(contato.tags ?? [], t.tags);
      if (j.adicionadas.length) patch.tags = j.tags;
    }
    if (!contato.email && t.email) patch.email = t.email;
    if (!contato.name && t.nome) patch.name = t.nome;
    const consent = consentimentoNovo(contato.consent, t, agora);
    if (consent) patch.consent = consent;
    if (Object.keys(patch).length) {
      const { error } = await db.from("contacts").update(patch).eq("id", contato.id).eq("organization_id", org);
      // E-mail já usado por outro contato (índice único): grava o resto sem o e-mail.
      if (error?.code === "23505" && "email" in patch) {
        delete patch.email;
        if (Object.keys(patch).length) await db.from("contacts").update(patch).eq("id", contato.id).eq("organization_id", org);
      } else if (error) throw new Error(`contato: ${error.message}`);
    }
  }

  let leadId = v?.lead_id ?? null;
  let leadCriado = false;
  let tags = 0;
  if (t.entra && conexao.pipeline_id && conexao.stage_id) {
    const lead = await acharLead(db, conexao, t, leadId, contato.id);
    if (lead) {
      leadId = lead.id;
      tags = await juntarTagsNoLead(db, org, lead, t.tags);
    } else {
      leadId = await criarLead(db, conexao, t, contato.id, requestId);
      leadCriado = Boolean(leadId);
      tags = t.tags.length;
    }
  }

  const { error: erroVinculo } = await db.from("email_marketing_contatos").upsert(
    {
      conexao_id: conexao.id,
      contato_externo_id: t.externoId,
      organization_id: org,
      email: t.email,
      contact_id: contato.id,
      lead_id: leadId,
      listas: t.listas,
      modificado_em: t.modificadoEm,
      sincronizado_em: agora,
    },
    { onConflict: "conexao_id,contato_externo_id" },
  );
  if (erroVinculo) throw new Error(`vínculo: ${erroVinculo.message}`);

  if (!contatoCriado && !leadCriado && tags === 0) return "atualizado";
  return { contato_criado: contatoCriado, lead_criado: leadCriado, tags };
}

/** Abre (ou mantém) o aviso na Central; um só por conexão enquanto estiver aberto. */
async function avisarNaCentral(db: Db, conexao: Conexao, titulo: string, corpo: string): Promise<void> {
  const { data: aberto } = await db
    .from("agent_inbox_items")
    .select("id")
    .eq("organization_id", conexao.organization_id)
    .eq("ref_kind", REF_KIND_ALERTA)
    .eq("ref_id", conexao.id)
    .neq("status", "resolved")
    .limit(1)
    .maybeSingle();
  if (aberto) return;
  await db.from("agent_inbox_items").insert({
    organization_id: conexao.organization_id,
    kind: "email_marketing_falha",
    severity: "warn",
    title: titulo,
    body: corpo,
    ref_kind: REF_KIND_ALERTA,
    ref_id: conexao.id,
  });
}

async function resolverAvisos(db: Db, conexao: Conexao): Promise<void> {
  await db
    .from("agent_inbox_items")
    .update({ status: "resolved" })
    .eq("organization_id", conexao.organization_id)
    .eq("ref_kind", REF_KIND_ALERTA)
    .eq("ref_id", conexao.id)
    .neq("status", "resolved");
}

export async function listasAtivas(db: Db, conexaoId: string): Promise<ListaAtiva[]> {
  const { data, error } = await db
    .from("email_marketing_listas")
    .select("lista_externa_id, tag")
    .eq("conexao_id", conexaoId)
    .eq("ativa", true)
    .order("nome");
  if (error) throw new Error(`listas: ${error.message}`);
  return ((data ?? []) as { lista_externa_id: number | string; tag: string }[]).map((l) => ({
    lista_externa_id: Number(l.lista_externa_id),
    tag: l.tag,
  }));
}

export async function clienteDaConexao(db: Db, conexao: Pick<Conexao, "credential_encrypted">): Promise<ClienteBrevo | null> {
  const chave = await decryptWebhookSecret(db, conexao.credential_encrypted);
  return chave ? criarClienteBrevo({ chave }) : null;
}

export interface ResultadoDaRodada {
  ok: boolean;
  contagem: Contagem;
  terminou: boolean;
  erro?: string;
}

export async function sincronizarConexao(
  db: Db,
  conexao: Conexao,
  opts: { orcamentoMs: number; requestId: string; cliente?: ClienteBrevo },
): Promise<ResultadoDaRodada> {
  const inicio = Date.now();
  const inicioIso = new Date(inicio).toISOString();
  const contagem = contagemVazia();

  const falhar = async (erro: unknown): Promise<ResultadoDaRodada> => {
    const invalida = erro instanceof ChaveBrevoInvalida;
    const mensagem = erro instanceof Error ? erro.message : "erro inesperado";
    const falhas = conexao.falhas_seguidas + 1;
    await db
      .from("email_marketing_conexoes")
      .update({
        status: invalida ? "invalid" : "error",
        last_error: mensagem.slice(0, 500),
        falhas_seguidas: falhas,
        last_sync_at: inicioIso,
        last_sync_stats: contagem,
      })
      .eq("id", conexao.id);
    if (invalida) {
      await avisarNaCentral(db, conexao, "A Brevo recusou a chave de API", "Os leads da Brevo pararam de entrar no CRM. Gere uma chave nova na Brevo (SMTP e API) e cole em Integrações → Brevo.");
    } else if (falhas >= FALHAS_PARA_AVISAR && !(erro instanceof ChaveBrevoInvalida)) {
      await avisarNaCentral(db, conexao, "A sincronização com a Brevo está falhando", `As últimas ${falhas} tentativas falharam (${mensagem}). O CRM continua tentando; nenhum lead se perde, eles entram quando a Brevo voltar a responder.`);
    }
    if (!(erro instanceof ChaveBrevoInvalida) && !(erro instanceof FalhaNaBrevo)) {
      logger.error("[email-marketing] rodada falhou", { conexaoId: conexao.id, organizationId: conexao.organization_id, erro: mensagem });
    }
    return { ok: false, contagem, terminou: false, erro: mensagem };
  };

  try {
    const cliente = opts.cliente ?? (await clienteDaConexao(db, conexao));
    if (!cliente) return falhar(new Error("não foi possível abrir a chave guardada (chave de criptografia do servidor)"));

    const ativas = await listasAtivas(db, conexao.id);
    let cursor = { cursor: conexao.cursor_em, offset: conexao.cursor_offset };
    let terminou = ativas.length === 0;

    while (!terminou && Date.now() - inicio < opts.orcamentoMs) {
      const pagina = await cliente.contatosAlterados({ desde: cursor.cursor, offset: cursor.offset, limite: LIMITE_POR_PAGINA });
      contagem.lidos += pagina.length;
      for (const c of pagina) {
        try {
          const r = await processarContato(db, conexao, traduzirContato(c, conexao, ativas), opts.requestId);
          if (r === "ignorado") contagem.ignorados += 1;
          else if (r !== "atualizado") {
            if (r.contato_criado) contagem.contatos_criados += 1;
            if (r.lead_criado) contagem.leads_criados += 1;
            contagem.tags_aplicadas += r.tags;
          }
        } catch (err) {
          contagem.falhas += 1;
          logger.warn("[email-marketing] contato falhou", {
            conexaoId: conexao.id,
            brevoContactId: c.id,
            erro: err instanceof Error ? err.message : String(err),
          });
        }
      }
      terminou = pagina.length < LIMITE_POR_PAGINA;
      cursor = proximoCursor(cursor, pagina.map((c) => c.modifiedAt ?? null), terminou);
    }

    await db
      .from("email_marketing_conexoes")
      .update({
        status: "healthy",
        last_error: null,
        falhas_seguidas: 0,
        cursor_em: cursor.cursor,
        cursor_offset: cursor.offset,
        last_sync_at: inicioIso,
        last_sync_stats: contagem,
      })
      .eq("id", conexao.id);
    // O pedido só sai da fila se a rodada inteira terminou e ele é de antes dela:
    // um aviso que chegou durante a rodada pede outra.
    if (terminou) {
      await db.from("email_marketing_conexoes").update({ sync_pedido_em: null }).eq("id", conexao.id).lte("sync_pedido_em", inicioIso);
    }
    // Sempre (é um update filtrado e barato): cobre também quem reconectou pela tela.
    await resolverAvisos(db, conexao);
    return { ok: true, contagem, terminou };
  } catch (err) {
    return falhar(err);
  }
}
