/**
 * Sessões — servidor (Fase 3b, migration 0233). Exportado por `./server`.
 *
 * Registrar debita o saldo na hora (função do banco) e, se escolhido, manda o
 * pedido de confirmação pelo WhatsApp pelo MESMO caminho de envio do CRM. Quem
 * confirma é a RESPOSTA do cliente (mensagem recebida), processada no banco a
 * partir do evento `message.received` (handler abaixo) — nunca a marcação da
 * clínica. O módulo não nomeia provider: o que o canal exige vem de
 * `capabilitiesOf`, via `canaisParaEnvio`.
 */
import { createHash } from "node:crypto";

import type { SupabaseClient } from "@supabase/supabase-js";

import { sendMessageHandler } from "@/app/api/v1/messages/_handler";
import { ensureConversation } from "@/lib/automation/start-conversation";
import { mesmoNumero } from "@/lib/clinica/assinatura";
import { canaisParaEnvio } from "@/lib/clinica/assinatura/server";
import { dadosDaClinica } from "@/lib/clinica/contratos/server";
import { rotuloDoContato } from "@/lib/contacts/rotulo-do-contato";
import type { EventHandler, EventRow, HandlerResult } from "@/lib/event-log/dispatcher";
import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";

import { textoPedidoConfirmacao, type RegistrarSessaoInput, type Sessao, type StatusSessao } from "./index";

type Erro = { code?: string; message?: string };
type Resultado<T> = { ok: true; data: T } | { ok: false; error: Erro };

/** Modelo da Meta para pedir confirmação pela API oficial (pela conexão QR vai texto livre). */
export const TEMPLATE_CONFIRMAR_SESSAO = { nome: "clinica_confirmar_sessao", idioma: "pt_BR" } as const;

export const BUCKET_EVIDENCIAS = "clinica-evidencias";

export const MENSAGENS_SESSAO: Record<string, string> = {
  duplicado: "Este serviço já tem sessão registrada neste agendamento.",
  clinica_sessao_agendamento_ja_baixado: "Este serviço já tem sessão registrada neste agendamento.",
  clinica_sessao_sem_chave: "Pedido sem chave de idempotência.",
  clinica_sessao_tipo_invalido: "Tipo de sessão inválido.",
  clinica_sessao_saldo_invalido: "Serviço do pacote não encontrado.",
  clinica_sessao_pacote_congelado: "O pacote está congelado. Descongele antes de registrar.",
  clinica_sessao_pacote_inativo: "O pacote não está ativo.",
  clinica_sessao_pacote_vencido: "O pacote venceu. O gerente pode prorrogar a validade.",
  clinica_sessao_agendamento_invalido: "O agendamento não é deste cliente.",
  clinica_sessao_agendamento_cancelado: "O agendamento foi cancelado.",
  clinica_sessao_servico_diferente: "O serviço do agendamento é diferente do serviço do pacote escolhido.",
  clinica_sessao_sem_saldo: "Não há saldo deste serviço no pacote.",
  clinica_sessao_estado_invalido: "A sessão já mudou de situação. Atualize a página.",
  clinica_sessao_nao_encontrada: "Sessão não encontrada.",
  clinica_sessao_evidencia_invalida: "Assinatura inválida. Peça para o cliente assinar de novo.",
  clinica_sessao_evidencia_ausente: "A assinatura não foi salva. Tente de novo.",
  clinica_conversa_invalida: "Não foi possível abrir a conversa com o cliente por este número.",
  clinica_canal_invalido: "Escolha um número desta clínica.",
  clinica_canal_desconectado: "Este número está desconectado.",
  clinica_modelo_nao_aprovado: `O modelo "${TEMPLATE_CONFIRMAR_SESSAO.nome}" ainda não está aprovado na Meta. Use um número por QR code ou a confirmação presencial.`,
  clinica_mesmo_numero: "O telefone do cliente é o mesmo deste número da clínica. Use outro número ou a confirmação presencial.",
  clinica_contato_sem_telefone: "O contato não tem telefone de WhatsApp. Use a confirmação presencial.",
  clinica_motivo_obrigatorio: "Escreva o motivo (mínimo 5 caracteres).",
  clinica_sem_permissao: "Seu papel não permite esta ação.",
  clinica_modulo_inativo: "Módulo não contratado.",
};

/** "A", "A e B", "A, B e C". */
const listarServicos = (nomes: string[]) =>
  nomes.length <= 1 ? (nomes[0] ?? "") : `${nomes.slice(0, -1).join(", ")} e ${nomes[nomes.length - 1]}`;

const dataHora = (iso: string, fuso: string) =>
  new Intl.DateTimeFormat("pt-BR", { timeZone: fuso, day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }).format(
    new Date(iso),
  );

export const canaisParaConfirmacao = (sb: SupabaseClient, orgId: string) => canaisParaEnvio(sb, orgId, TEMPLATE_CONFIRMAR_SESSAO);

// ---------------------------------------------------------------------------
// Registrar
// ---------------------------------------------------------------------------

export async function registrarSessao(
  sb: SupabaseClient,
  admin: SupabaseClient,
  ctx: { orgId: string; userId: string; requestId: string },
  input: RegistrarSessaoInput,
): Promise<
  Resultado<{ id: string; status: StatusSessao; saldo: number | null; ja_existia: boolean; pedido: { enviado: boolean; erro: string | null } | null }>
> {
  // Valida o número ANTES de debitar: um pedido impossível não deve nascer.
  let canal: { id: string; exige_modelo: boolean; telefone: string | null } | null = null;
  if (input.confirmacao.modo === "whatsapp") {
    const canais = await canaisParaConfirmacao(sb, ctx.orgId);
    if (!canais.ok) return canais;
    const c = canais.data.find((x) => x.id === (input.confirmacao as { canal_id: string }).canal_id);
    if (!c) return { ok: false, error: { code: "23514", message: "clinica_canal_invalido" } };
    if (!c.conectado) return { ok: false, error: { code: "55000", message: "clinica_canal_desconectado" } };
    if (c.bloqueio) return { ok: false, error: { code: "55000", message: "clinica_modelo_nao_aprovado" } };
    canal = c;
  }

  const { data: saldoRow } = await sb
    .from("clinica_pacote_saldos_atuais")
    .select("saldo_id, pacote_id, servico_nome, quantidade_contratada")
    .eq("organization_id", ctx.orgId)
    .eq("saldo_id", input.saldo_id)
    .maybeSingle();
  const saldoInfo = saldoRow as { pacote_id: string; servico_nome: string; quantidade_contratada: number } | null;
  if (!saldoInfo) return { ok: false, error: { code: "P0002", message: "clinica_sessao_saldo_invalido" } };

  const { data: pac } = await sb
    .from("clinica_pacotes_cliente")
    .select("contact_id, contacts(name, display_name, phone_number)")
    .eq("organization_id", ctx.orgId)
    .eq("id", saldoInfo.pacote_id)
    .maybeSingle();
  const pacote = pac as unknown as {
    contact_id: string;
    contacts: { name: string | null; display_name: string | null; phone_number: string | null } | null;
  } | null;
  if (!pacote) return { ok: false, error: { code: "P0002", message: "clinica_sessao_saldo_invalido" } };

  if (canal) {
    if (!pacote.contacts?.phone_number) return { ok: false, error: { code: "23514", message: "clinica_contato_sem_telefone" } };
    if (mesmoNumero(pacote.contacts.phone_number, canal.telefone)) {
      return { ok: false, error: { code: "23514", message: "clinica_mesmo_numero" } };
    }
  }

  const { data: reg, error } = await sb.rpc("fn_clinica_sessao_registrar", {
    p_org: ctx.orgId,
    p_dados: {
      idempotency_key: input.idempotency_key,
      saldo_id: input.saldo_id,
      tipo: input.tipo,
      appointment_id: input.appointment_id ?? null,
      profissional_user_id: input.profissional_user_id ?? null,
    },
  });
  if (error) return { ok: false, error };
  const r = reg as { id: string; status: StatusSessao; saldo?: number; ja_existia: boolean };
  if (r.ja_existia || !canal) {
    return { ok: true, data: { id: r.id, status: r.status, saldo: r.saldo ?? null, ja_existia: r.ja_existia, pedido: null } };
  }

  // Lote (vários serviços do mesmo agendamento) por número de QR code: o cliente recebe UM pedido só.
  // Pela API oficial cada sessão leva o seu modelo (o texto do modelo é fixo, com o saldo de UM serviço).
  const lote = canal.exige_modelo ? null : (input.lote ?? null);
  if (lote?.pedido_de) {
    const { data: base } = await sb
      .from("clinica_sessoes")
      .select("pedido_conversation_id, pedido_canal_id, pedido_mensagem_id, pedido_enviado_em, pedido_erro")
      .eq("organization_id", ctx.orgId)
      .eq("id", lote.pedido_de)
      .maybeSingle();
    const b = base as {
      pedido_conversation_id: string | null;
      pedido_canal_id: string | null;
      pedido_mensagem_id: string | null;
      pedido_enviado_em: string | null;
      pedido_erro: string | null;
    } | null;
    if (b?.pedido_conversation_id && b.pedido_canal_id === canal.id) {
      await sb.rpc("fn_clinica_sessao_marcar_pedido", {
        p_org: ctx.orgId,
        p_sessao: r.id,
        p_canal: canal.id,
        p_conversa: b.pedido_conversation_id,
        p_mensagem: b.pedido_enviado_em ? b.pedido_mensagem_id : null,
        p_erro: b.pedido_erro,
      });
      return {
        ok: true,
        data: { id: r.id, status: r.status, saldo: r.saldo ?? null, ja_existia: false, pedido: { enviado: Boolean(b.pedido_enviado_em), erro: b.pedido_erro } },
      };
    }
    // Sem pedido da primeira para aproveitar (ele falhou antes de existir): segue e manda o seu.
  }

  // Pedido de confirmação pelo WhatsApp (o débito já aconteceu; falha aqui não o desfaz —
  // a sessão fica pendente e cai na fila da gerência se ninguém confirmar).
  let mensagemId: string | null = null;
  let erroEnvio: string | null = null;
  let conversaId: string | null = null;
  try {
    conversaId = await ensureConversation(admin, ctx.orgId, pacote.contact_id, canal.id);
    const clinica = await dadosDaClinica(sb, ctx.orgId);
    const fuso = clinica.ok ? clinica.data.fuso : "America/Sao_Paulo";
    const { data: s } = await sb
      .from("clinica_sessoes")
      .select("realizada_em")
      .eq("organization_id", ctx.orgId)
      .eq("id", r.id)
      .maybeSingle();
    const quando = dataHora((s as { realizada_em: string } | null)?.realizada_em ?? new Date().toISOString(), fuso);
    const nome = rotuloDoContato(pacote.contacts);
    const listados = lote?.servicos && lote.servicos.length > 1 ? lote.servicos : null;
    const corpo = textoPedidoConfirmacao({
      nome,
      servico: listados ? listarServicos(listados) : saldoInfo.servico_nome,
      quando,
      clinica: clinica.ok ? clinica.data.nome_fantasia : "clínica",
      saldo: listados ? null : (r.saldo ?? 0),
      total: listados ? null : saldoInfo.quantidade_contratada,
      falta: input.tipo === "falta",
    });
    const msg = await sendMessageHandler(
      sb,
      { organization_id: ctx.orgId, actor: { type: "user", id: ctx.userId }, requestId: ctx.requestId },
      canal.exige_modelo
        ? {
            conversation_id: conversaId,
            type: "template",
            template_name: TEMPLATE_CONFIRMAR_SESSAO.nome,
            template_language: TEMPLATE_CONFIRMAR_SESSAO.idioma,
            template_values: {
              "1": nome.split(/\s+/)[0] ?? nome,
              "2": saldoInfo.servico_nome,
              "3": quando,
              "4": String(r.saldo ?? 0),
              "5": String(saldoInfo.quantidade_contratada),
            },
            body: corpo,
          }
        : { conversation_id: conversaId, type: "text", body: corpo },
    );
    if (msg.status === "failed") erroEnvio = msg.error_message ?? "falha no envio";
    else mensagemId = msg.id;
  } catch (e) {
    erroEnvio = e instanceof Error ? e.message : String(e);
  }

  if (conversaId) {
    await sb.rpc("fn_clinica_sessao_marcar_pedido", {
      p_org: ctx.orgId,
      p_sessao: r.id,
      p_canal: canal.id,
      p_conversa: conversaId,
      p_mensagem: mensagemId,
      p_erro: erroEnvio,
    });
  }

  return {
    ok: true,
    data: { id: r.id, status: r.status, saldo: r.saldo ?? null, ja_existia: false, pedido: { enviado: mensagemId !== null, erro: erroEnvio } },
  };
}

// ---------------------------------------------------------------------------
// Presencial (assinatura com o dedo)
// ---------------------------------------------------------------------------

const PNG_ASSINATURA = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

export async function confirmarPresencial(
  sb: SupabaseClient,
  admin: SupabaseClient,
  orgId: string,
  sessaoId: string,
  dataUrl: string,
): Promise<Resultado<{ id: string; status: string }>> {
  const png = Buffer.from(dataUrl.slice(dataUrl.indexOf(",") + 1), "base64");
  // Confere o conteúdo, não só o rótulo: tem de ser PNG de verdade e de tamanho razoável.
  if (png.length < 100 || png.length > 300_000 || !png.subarray(0, 8).equals(PNG_ASSINATURA)) {
    return { ok: false, error: { code: "22023", message: "clinica_sessao_evidencia_invalida" } };
  }
  const sha = createHash("sha256").update(png).digest("hex");
  const caminho = `${orgId}/${sessaoId}/${sha}.png`;
  const { error: errUp } = await admin.storage.from(BUCKET_EVIDENCIAS).upload(caminho, png, { contentType: "image/png", upsert: false });
  if (errUp && !/exist|duplicate/i.test(errUp.message)) return { ok: false, error: { code: "upload", message: errUp.message } };

  const { data, error } = await sb.rpc("fn_clinica_sessao_confirmar_presencial", { p_org: orgId, p_sessao: sessaoId, p_sha256: sha });
  if (error) return { ok: false, error };
  return { ok: true, data: data as { id: string; status: string } };
}

// ---------------------------------------------------------------------------
// Gerência
// ---------------------------------------------------------------------------

export async function decidirSessao(
  sb: SupabaseClient,
  orgId: string,
  sessaoId: string,
  acao: "confirmar" | "estornar",
  motivo: string,
): Promise<Resultado<{ id: string; status: string }>> {
  const { data, error } = await sb.rpc(acao === "confirmar" ? "fn_clinica_sessao_override" : "fn_clinica_sessao_estornar", {
    p_org: orgId,
    p_sessao: sessaoId,
    p_motivo: motivo,
  });
  if (error) return { ok: false, error };
  return { ok: true, data: data as { id: string; status: string } };
}

// ---------------------------------------------------------------------------
// Leitura
// ---------------------------------------------------------------------------

export async function listarSessoes(
  sb: SupabaseClient,
  orgId: string,
  filtro: { pacoteId?: string; contactId?: string; fila?: boolean },
): Promise<Resultado<Sessao[]>> {
  let q = sb
    .from("clinica_sessoes")
    .select(
      "id, pacote_id, saldo_id, contact_id, appointment_id, tipo, consome, status, realizada_em, pedido_enviado_em, pedido_erro, confirmacao_metodo, confirmada_em, contestada_em, estornada_em, estorno_motivo, created_at, contacts(name, display_name, phone_number), saldo:clinica_pacote_saldos(servico_nome)",
    )
    .eq("organization_id", orgId)
    .order("realizada_em", { ascending: false })
    .limit(300);
  if (filtro.pacoteId) q = q.eq("pacote_id", filtro.pacoteId);
  if (filtro.contactId) q = q.eq("contact_id", filtro.contactId);
  if (filtro.fila) q = q.in("status", ["pendente", "contestada"]);
  const { data, error } = await q;
  if (error) return { ok: false, error };
  return {
    ok: true,
    data: ((data ?? []) as unknown as Array<
      Omit<Sessao, "servico_nome" | "contato_nome"> & {
        contacts: { name: string | null; display_name: string | null; phone_number: string | null } | null;
        saldo: { servico_nome: string } | null;
      }
    >).map(({ contacts, saldo, ...s }) => ({ ...s, contato_nome: rotuloDoContato(contacts), servico_nome: saldo?.servico_nome ?? "" })),
  };
}

// ---------------------------------------------------------------------------
// Resposta do cliente (handler de message.received)
// ---------------------------------------------------------------------------

export const CLINICA_SESSAO_RESPOSTA_KEY = "clinica-sessao-resposta";

/** Orgs com o módulo, em cache curto: o handler roda para TODA mensagem recebida de todas as orgs. */
const cacheModulo = new Map<string, { ativo: boolean; ate: number }>();

async function moduloAtivo(admin: SupabaseClient, orgId: string): Promise<boolean | null> {
  const agora = Date.now();
  const c = cacheModulo.get(orgId);
  if (c && c.ate > agora) return c.ativo;
  const { data, error } = await admin
    .from("organization_modules")
    .select("status")
    .eq("organization_id", orgId)
    .eq("module", "clinica_pacotes")
    .maybeSingle();
  if (error) return null;
  const ativo = (data as { status?: string } | null)?.status === "active";
  cacheModulo.set(orgId, { ativo, ate: agora + 60_000 });
  return ativo;
}

export async function tratarRespostaDoCliente(row: EventRow, admin: SupabaseClient): Promise<HandlerResult> {
  const r = (status: HandlerResult["status"], detail?: string): HandlerResult => ({ consumer_key: CLINICA_SESSAO_RESPOSTA_KEY, status, detail });
  const p = row.payload as { message_id?: string; direction?: string; conversation_id?: string };
  if (p.direction !== "inbound" || !p.message_id) return r("skipped", "nao_e_resposta");

  const ativo = await moduloAtivo(admin, row.organization_id);
  if (ativo === null) return r("error", "falha_ao_ler_modulo");
  if (!ativo) return r("skipped", "modulo_inativo");

  // Atalho barato: sem pedido pendente nesta conversa — ou numa EQUIVALENTE (a
  // mesma pessoa no mesmo número da clínica, com o celular gravado com/sem o 9;
  // migration 0236) —, nada a fazer. Olhar só a conversa exata descartava o SIM
  // que chegava pelo gêmeo do contato.
  const conversa = p.conversation_id ?? "";
  const { data: equivalentes, error: errEq } = await admin.rpc("fn_conversas_equivalentes" as never, {
    p_conversation: conversa,
  } as never);
  if (errEq) return r("error", errEq.message);
  const conversas = Array.isArray(equivalentes) && equivalentes.length > 0 ? (equivalentes as string[]) : [conversa];
  const { count, error: errCount } = await admin
    .from("clinica_sessoes")
    .select("id", { count: "exact", head: true })
    .eq("organization_id", row.organization_id)
    .in("pedido_conversation_id", conversas)
    .eq("status", "pendente");
  if (errCount) return r("error", errCount.message);
  if (!count) return r("skipped", "sem_pedido_pendente");

  const { data, error } = await admin.rpc("fn_clinica_sessoes_processar_resposta", { p_mensagem: p.message_id });
  if (error) return r("error", error.message);
  const res = data as { decisao: "confirmar" | "contestar" | null; sessoes: string[]; conversation_id?: string };
  if (!res.decisao || res.sessoes.length === 0) return r("ok", "resposta_nao_reconhecida");

  // Retorno ao cliente na mesma conversa (a janela está aberta: ele acabou de responder).
  try {
    let corpo: string;
    if (res.decisao === "confirmar") {
      // Service role: o organization_id do evento é a fonte confiável, e filtra tudo.
      const { data: saldos } = await admin
        .from("clinica_sessoes")
        .select("saldo_id")
        .eq("organization_id", row.organization_id)
        .in("id", res.sessoes);
      const ids = [...new Set(((saldos ?? []) as Array<{ saldo_id: string }>).map((s) => s.saldo_id))];
      const { data: atuais } = await admin
        .from("clinica_pacote_saldos_atuais")
        .select("servico_nome, saldo, quantidade_contratada")
        .eq("organization_id", row.organization_id)
        .in("saldo_id", ids);
      const linhas = ((atuais ?? []) as Array<{ servico_nome: string; saldo: number; quantidade_contratada: number }>).map(
        (s) => `${s.servico_nome}: restam ${s.saldo} de ${s.quantidade_contratada} sessões`,
      );
      corpo = ["Obrigado! Sessão confirmada. ✅", ...linhas].join("\n");
    } else {
      corpo = "Recebemos. A sessão não foi descontada do seu pacote e a nossa equipe vai verificar.";
    }
    await sendMessageHandler(
      admin,
      { organization_id: row.organization_id, actor: { type: "webhook_source", id: CLINICA_SESSAO_RESPOSTA_KEY }, requestId: `sessao:${p.message_id}` },
      { conversation_id: res.conversation_id ?? p.conversation_id ?? "", type: "text", body: corpo },
    );
  } catch (e) {
    logger.warn("[clinica/sessoes] retorno ao cliente não enviado", { erro: e instanceof Error ? e.message : String(e) });
  }
  return r("ok", res.decisao);
}

export const clinicaSessaoRespostaHandler: EventHandler = {
  key: CLINICA_SESSAO_RESPOSTA_KEY,
  events: ["message.received"],
  async handle(row) {
    return tratarRespostaDoCliente(row, createAdminClient());
  },
};
