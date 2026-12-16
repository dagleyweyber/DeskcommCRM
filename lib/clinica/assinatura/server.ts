/**
 * Assinatura do contrato — servidor.
 *
 * Dois lados, dois clients:
 *  - CLÍNICA (rotas com sessão): `sb` do usuário; as funções do banco conferem
 *    papel, org, número e conversa de novo.
 *  - PÁGINA PÚBLICA (sem login): `admin` (service role) e SEMPRE a partir do hash
 *    do token do link — o token é a fonte confiável da org (doutrina do CRM para
 *    service role). As funções `fn_clinica_assinatura_*` só o service role executa.
 *
 * O token do link (32 bytes aleatórios) só existe em claro na mensagem enviada
 * ao cliente; o banco guarda o SHA-256. O CPF só é decifrado para o relatório
 * (mascarado) e nunca sai em resposta JSON.
 */
import { createHash, randomBytes } from "node:crypto";

import type { SupabaseClient } from "@supabase/supabase-js";
import { PDFDocument } from "pdf-lib";

import { sendMessageHandler } from "@/app/api/v1/messages/_handler";
import { ensureConversation } from "@/lib/automation/start-conversation";
import { capabilitiesOf } from "@/lib/channels";
import { listSelectableChannels } from "@/lib/channels/selectable";
import type { ChannelProvider } from "@/lib/channels/types";
import { BUCKET_CONTRATOS, dadosDaClinica } from "@/lib/clinica/contratos/server";
import { lerVenda } from "@/lib/clinica/vendas/server";
import { decifrarCpf, formatarCpf, hashCpf } from "@/lib/contacts/cpf";
import { rotuloDoContato } from "@/lib/contacts/rotulo-do-contato";
import { env } from "@/lib/env";
import { logger } from "@/lib/logger";

import {
  RE_TOKEN,
  TEMPLATE_LINK_ASSINATURA,
  cpfMascarado,
  mesmoNumero,
  numeroParaExibir,
  primeiroNome,
  textoDeConfirmacao,
  textoDoLink,
  type CanalParaEnvio,
  type EstadoDoLink,
  type PedidoDeAssinatura,
  type VisaoDoLink,
} from "./index";
import { renderizarRelatorioPdf } from "./relatorio";

type Erro = { code?: string; message?: string };
type Resultado<T> = { ok: true; data: T } | { ok: false; error: Erro };

const BUCKET_MIDIA = "whatsapp-media";

export const MENSAGENS_ASSINATURA: Record<string, string> = {
  clinica_contrato_nao_encontrado: "Contrato não encontrado.",
  clinica_contrato_estado_invalido: "Este contrato não pode mais ser enviado (já assinado, cancelado ou a venda mudou).",
  clinica_canal_invalido: "Escolha um número desta clínica.",
  clinica_canal_desconectado: "Este número está desconectado. Reconecte em Conexões ou escolha outro.",
  clinica_conversa_invalida: "Não foi possível abrir a conversa com o cliente por este número.",
  clinica_assinatura_token_invalido: "Falha ao gerar o link. Tente de novo.",
  clinica_assinatura_nao_encontrada: "Pedido de assinatura não encontrado.",
  clinica_modelo_nao_aprovado: "O modelo de mensagem para a API oficial ainda não está aprovado na Meta. Use um número conectado por QR code.",
  clinica_contato_sem_telefone: "O contato não tem telefone de WhatsApp.",
  clinica_mesmo_numero:
    "O telefone do cliente é o mesmo deste número da clínica. Envie por outro número: a confirmação precisa sair do WhatsApp do cliente.",
  clinica_sem_permissao: "Seu papel não permite esta ação.",
  clinica_modulo_inativo: "Módulo não contratado.",
};

export const sha256 = (b: Buffer | string) => createHash("sha256").update(b).digest("hex");

/** Hash do token do link — a única forma em que ele chega ao banco. */
export function hashDoToken(token: string): string | null {
  return RE_TOKEN.test(token) ? sha256(token) : null;
}

function dataHora(iso: string | null | undefined, fuso: string): string {
  if (!iso) return "-";
  return new Intl.DateTimeFormat("pt-BR", {
    timeZone: fuso,
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).format(new Date(iso));
}

const codigoDoContrato = (contratoId: string) => contratoId.slice(0, 8).toUpperCase();

/** Rótulo do tipo de canal pela capacidade, sem nomear o provider (doutrina de canal). */
function rotuloDoCanal(provider: string): string {
  try {
    return capabilitiesOf(provider as ChannelProvider).requiresTemplates ? "(API oficial)" : "(conexão por QR code)";
  } catch {
    return "";
  }
}

// ===========================================================================
// LADO DA CLÍNICA
// ===========================================================================

/**
 * Números da org para um envio do módulo, com o motivo quando um não serve.
 * `modelo` = o modelo da Meta que o canal que exige modelo precisa ter aprovado
 * (o link da assinatura por padrão; o pedido de confirmação de sessão usa outro).
 */
export async function canaisParaEnvio(
  sb: SupabaseClient,
  orgId: string,
  modelo: { nome: string; idioma: string } = TEMPLATE_LINK_ASSINATURA,
): Promise<Resultado<CanalParaEnvio[]>> {
  // Rótulo e estado pelo helper do próprio domínio de canais (ele sabe montar o
  // nome sem que este módulo conheça colunas de transporte); o provider vem à
  // parte, só para perguntar a capacidade.
  let lista: Awaited<ReturnType<typeof listSelectableChannels>>;
  try {
    lista = await listSelectableChannels(sb, orgId);
  } catch (e) {
    return { ok: false, error: { message: e instanceof Error ? e.message : String(e) } };
  }
  const { data: prov, error } = await sb
    .from("channel_sessions")
    .select("id, provider")
    .eq("organization_id", orgId)
    .in("id", lista.length > 0 ? lista.map((c) => c.id) : ["00000000-0000-0000-0000-000000000000"]);
  if (error) return { ok: false, error };
  const providerDe = new Map(((prov ?? []) as Array<{ id: string; provider: string }>).map((r) => [r.id, r.provider]));
  const canais = lista.map((c) => ({ ...c, provider: providerDe.get(c.id) ?? "" }));

  // Doutrina de canal: o módulo não nomeia provider — pergunta o que o canal
  // permite. Canal sem a capacidade conhecida (provider novo) fica de fora.
  const exigeModelo = (provider: string): boolean | null => {
    try {
      return capabilitiesOf(provider as ChannelProvider).requiresTemplates;
    } catch {
      return null;
    }
  };
  const oficiais = canais.filter((c) => exigeModelo(c.provider) === true).map((c) => c.id);
  const aprovados = new Set<string>();
  if (oficiais.length > 0) {
    const { data: t } = await sb
      .from("meta_templates")
      .select("channel_session_id")
      .eq("organization_id", orgId)
      .in("channel_session_id", oficiais)
      .eq("name", modelo.nome)
      .eq("language", modelo.idioma)
      .eq("status", "APPROVED");
    for (const r of (t ?? []) as Array<{ channel_session_id: string }>) aprovados.add(r.channel_session_id);
  }

  return {
    ok: true,
    data: canais
      .filter((c) => exigeModelo(c.provider) !== null)
      .map((c) => {
        const conectado = c.status === "WORKING";
        const exige = exigeModelo(c.provider) === true;
        let bloqueio: string | null = null;
        if (!conectado) bloqueio = "Desconectado";
        else if (exige && !aprovados.has(c.id)) {
          bloqueio = `Modelo "${modelo.nome}" ainda não aprovado na Meta`;
        }
        return {
          id: c.id,
          nome: c.display_name,
          telefone: c.phone_number,
          exige_modelo: exige,
          conectado,
          bloqueio,
        };
      }),
  };
}

export async function listarPedidosDoContrato(
  sb: SupabaseClient,
  orgId: string,
  contratoId: string,
): Promise<Resultado<PedidoDeAssinatura[]>> {
  const { data, error } = await sb
    .from("clinica_contrato_assinaturas")
    .select(
      "id, status, canal_provider, channel_session_id, expira_em, envio_erro, envio_mensagem_id, visualizado_em, documento_conferido_em, telefone_confirmado_em, assinado_em, codigo_verificacao, pdf_assinado_sha256, created_at",
    )
    .eq("organization_id", orgId)
    .eq("contrato_id", contratoId)
    .order("created_at", { ascending: false });
  if (error) return { ok: false, error };
  return { ok: true, data: (data ?? []) as PedidoDeAssinatura[] };
}

/**
 * Envia o link de assinatura pelo número escolhido. A mensagem passa pelo MESMO
 * caminho de envio do CRM (fica na conversa do contato, no inbox).
 */
export async function enviarParaAssinatura(
  sb: SupabaseClient,
  admin: SupabaseClient,
  ctx: { orgId: string; userId: string; requestId: string },
  contratoId: string,
  canalId: string,
): Promise<Resultado<{ assinatura_id: string; expira_em: string; enviado: boolean; erro: string | null }>> {
  const { data: c, error: errC } = await sb
    .from("clinica_contratos")
    .select("id, venda_id, contact_id, status")
    .eq("organization_id", ctx.orgId)
    .eq("id", contratoId)
    .maybeSingle();
  if (errC) return { ok: false, error: errC };
  const contrato = c as { id: string; venda_id: string; contact_id: string; status: string } | null;
  if (!contrato) return { ok: false, error: { code: "P0002", message: "clinica_contrato_nao_encontrado" } };

  const canais = await canaisParaEnvio(sb, ctx.orgId);
  if (!canais.ok) return canais;
  const canal = canais.data.find((x) => x.id === canalId);
  if (!canal) return { ok: false, error: { code: "23514", message: "clinica_canal_invalido" } };
  if (!canal.conectado) return { ok: false, error: { code: "55000", message: "clinica_canal_desconectado" } };
  if (canal.bloqueio) return { ok: false, error: { code: "55000", message: "clinica_modelo_nao_aprovado" } };

  const { data: ct } = await sb
    .from("contacts")
    .select("name, display_name, phone_number")
    .eq("organization_id", ctx.orgId)
    .eq("id", contrato.contact_id)
    .maybeSingle();
  const contato = ct as { name: string | null; display_name: string | null; phone_number: string | null } | null;
  if (!contato?.phone_number) return { ok: false, error: { code: "23514", message: "clinica_contato_sem_telefone" } };
  if (mesmoNumero(contato.phone_number, canal.telefone)) {
    return { ok: false, error: { code: "23514", message: "clinica_mesmo_numero" } };
  }

  const [venda, clinica] = await Promise.all([lerVenda(sb, ctx.orgId, contrato.venda_id), dadosDaClinica(sb, ctx.orgId)]);
  if (!venda.ok) return venda;
  if (!clinica.ok) return clinica;
  if (!venda.data) return { ok: false, error: { code: "P0002", message: "clinica_contrato_nao_encontrado" } };

  let conversaId: string;
  try {
    conversaId = await ensureConversation(admin, ctx.orgId, contrato.contact_id, canalId);
  } catch (e) {
    logger.warn("[clinica/assinatura] conversa não abriu", { erro: e instanceof Error ? e.message : String(e) });
    return { ok: false, error: { code: "23514", message: "clinica_conversa_invalida" } };
  }

  const token = randomBytes(32).toString("base64url");
  const { data: reg, error: errReg } = await sb.rpc("fn_clinica_contrato_enviar", {
    p_org: ctx.orgId,
    p_contrato: contratoId,
    p_canal: canalId,
    p_conversa: conversaId,
    p_token_hash: sha256(token),
  });
  if (errReg) return { ok: false, error: errReg };
  const { assinatura_id, expira_em } = reg as { assinatura_id: string; expira_em: string };

  const url = `${env.NEXT_PUBLIC_APP_URL.replace(/\/$/, "")}/assinar/${token}`;
  const nome = rotuloDoContato(contato);
  const resumo = venda.data.itens.map((i) => (i.quantidade > 1 ? `${i.quantidade}x ${i.descricao}` : i.descricao)).join(", ");
  const horas = Math.max(1, Math.round((new Date(expira_em).getTime() - Date.now()) / 3_600_000));
  const corpo = textoDoLink({
    nome,
    clinica: clinica.data.nome_fantasia,
    resumo,
    url,
    expiraEm: dataHora(expira_em, clinica.data.fuso).slice(0, 17),
  });

  let mensagemId: string | null = null;
  let erroEnvio: string | null = null;
  try {
    const msg = await sendMessageHandler(
      sb,
      { organization_id: ctx.orgId, actor: { type: "user", id: ctx.userId }, requestId: ctx.requestId },
      canal.exige_modelo
        ? {
            conversation_id: conversaId,
            type: "template",
            template_name: TEMPLATE_LINK_ASSINATURA.nome,
            template_language: TEMPLATE_LINK_ASSINATURA.idioma,
            template_values: {
              "1": primeiroNome(nome),
              "2": clinica.data.nome_fantasia,
              "3": resumo,
              "4": String(horas),
              "button0:1": token,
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

  await sb.rpc("fn_clinica_contrato_envio_resultado", {
    p_org: ctx.orgId,
    p_assinatura: assinatura_id,
    p_mensagem: mensagemId,
    p_erro: erroEnvio,
  });

  return { ok: true, data: { assinatura_id, expira_em, enviado: mensagemId !== null, erro: erroEnvio } };
}

// ===========================================================================
// PÁGINA PÚBLICA (service role, sempre pelo hash do token)
// ===========================================================================

interface Aberto {
  estado: EstadoDoLink;
  assinatura_id: string;
  organization_id: string;
  contrato_id: string;
  venda_id: string;
  contact_id: string;
  channel_session_id: string;
  conversation_id: string;
  expira_em: string;
  documento_conferido: boolean;
  documento_tentativas: number;
  confirmacao_solicitada: boolean;
  telefone_confirmado: boolean;
  assinado_em: string | null;
  pdf_sha256: string;
  pdf_assinado_path: string | null;
  codigo_verificacao: string | null;
}

async function abrir(admin: SupabaseClient, tokenHash: string): Promise<Resultado<Aberto | null>> {
  const { data, error } = await admin.rpc("fn_clinica_assinatura_abrir", { p_token_hash: tokenHash });
  if (error) return { ok: false, error };
  const r = data as Aberto | { estado: "invalido" };
  if (r.estado === "invalido") return { ok: true, data: null };
  return { ok: true, data: r as Aberto };
}

export async function visaoDoLink(admin: SupabaseClient, token: string): Promise<Resultado<VisaoDoLink | null>> {
  const h = hashDoToken(token);
  if (!h) return { ok: true, data: null };
  const a = await abrir(admin, h);
  if (!a.ok || !a.data) return a as Resultado<null>;
  const x = a.data;

  const [{ data: org }, { data: ct }, { data: ctr }] = await Promise.all([
    admin.from("organizations").select("display_name").eq("id", x.organization_id).maybeSingle(),
    admin.from("contacts").select("name, display_name, phone_number").eq("id", x.contact_id).eq("organization_id", x.organization_id).maybeSingle(),
    admin
      .from("clinica_contratos")
      .select("versao:clinica_contrato_modelo_versoes(clausula_aceite)")
      .eq("id", x.contrato_id)
      .eq("organization_id", x.organization_id)
      .maybeSingle(),
  ]);
  const clausula = ((ctr as unknown as { versao: { clausula_aceite: string } | null } | null)?.versao?.clausula_aceite ?? "").trim();

  return {
    ok: true,
    data: {
      estado: x.estado,
      clinica: (org as { display_name: string } | null)?.display_name ?? "Clínica",
      primeiro_nome: primeiroNome(rotuloDoContato(ct as { name: string | null; display_name: string | null } | null)),
      codigo_contrato: codigoDoContrato(x.contrato_id),
      expira_em: x.expira_em,
      documento_conferido: x.documento_conferido,
      documento_bloqueado: !x.documento_conferido && x.documento_tentativas >= 5,
      telefone_confirmado: x.telefone_confirmado,
      clausula,
      documento_sha256: x.pdf_sha256,
      assinado_em: x.assinado_em,
      codigo_verificacao: x.codigo_verificacao,
    },
  };
}

async function baixarDoBucket(admin: SupabaseClient, caminho: string, shaEsperado: string): Promise<Buffer | null> {
  const { data, error } = await admin.storage.from(BUCKET_CONTRATOS).download(caminho);
  if (error || !data) return null;
  const pdf = Buffer.from(await data.arrayBuffer());
  return sha256(pdf) === shaEsperado ? pdf : null;
}

/** PDF original (o que o cliente lê antes de assinar), com o hash conferido. */
export async function pdfOriginalDoLink(admin: SupabaseClient, token: string): Promise<Buffer | null> {
  const h = hashDoToken(token);
  if (!h) return null;
  const a = await abrir(admin, h);
  if (!a.ok || !a.data || a.data.estado === "substituido" || a.data.estado === "expirado") return null;
  const { data } = await admin
    .from("clinica_contratos")
    .select("pdf_path, pdf_sha256")
    .eq("id", a.data.contrato_id)
    .eq("organization_id", a.data.organization_id)
    .maybeSingle();
  const c = data as { pdf_path: string; pdf_sha256: string } | null;
  if (!c || !c.pdf_path.startsWith(`${a.data.organization_id}/`)) return null;
  return baixarDoBucket(admin, c.pdf_path, c.pdf_sha256);
}

export async function conferirDocumentoDoLink(
  admin: SupabaseClient,
  token: string,
  cpf: string,
  nascimento: string,
): Promise<Resultado<{ ok: boolean; motivo?: string; restantes?: number }>> {
  const h = hashDoToken(token);
  if (!h) return { ok: true, data: { ok: false, motivo: "link_invalido" } };
  const { data, error } = await admin.rpc("fn_clinica_assinatura_conferir_documento", {
    p_token_hash: h,
    p_cpf_hash: hashCpf(cpf),
    p_nascimento: nascimento,
  });
  if (error) return { ok: false, error };
  return { ok: true, data: data as { ok: boolean; motivo?: string; restantes?: number } };
}

/**
 * Código que o CLIENTE manda do WhatsApp dele, respondendo NA CONVERSA em que
 * recebeu o link. Sem link wa.me de propósito: ele abre o WhatsApp padrão do
 * celular, que pode ser outra conta (ex.: o Business da loja) — caso Mossoró
 * 2026-12-16. A tela mostra o número do canal que enviou o contrato só para o
 * cliente conferir.
 */
export async function pedirConfirmacaoDoLink(
  admin: SupabaseClient,
  token: string,
): Promise<Resultado<{ ok: boolean; motivo?: string; codigo?: string; texto?: string; numero?: string | null }>> {
  const h = hashDoToken(token);
  if (!h) return { ok: true, data: { ok: false, motivo: "link_invalido" } };
  const { data, error } = await admin.rpc("fn_clinica_assinatura_pedir_confirmacao", { p_token_hash: h });
  if (error) return { ok: false, error };
  const r = data as { ok: boolean; motivo?: string; codigo?: string };
  if (!r.ok || !r.codigo) return { ok: true, data: r };

  const a = await abrir(admin, h);
  if (!a.ok || !a.data) return { ok: true, data: { ok: false, motivo: "link_invalido" } };
  const { data: canal } = await admin
    .from("channel_sessions")
    .select("phone_number")
    .eq("id", a.data.channel_session_id)
    .eq("organization_id", a.data.organization_id)
    .maybeSingle();
  const texto = textoDeConfirmacao(codigoDoContrato(a.data.contrato_id), r.codigo);
  // O número é o do canal que ENVIOU o contrato (gravado na assinatura) — nunca
  // o "principal" da clínica: o código só é aceito se chegar nessa conversa.
  const telefone = (canal as { phone_number: string | null } | null)?.phone_number ?? null;
  return {
    ok: true,
    data: { ok: true, codigo: r.codigo, texto, numero: numeroParaExibir(telefone) },
  };
}

export async function checarConfirmacaoDoLink(admin: SupabaseClient, token: string): Promise<Resultado<{ confirmado: boolean }>> {
  const h = hashDoToken(token);
  if (!h) return { ok: true, data: { confirmado: false } };
  const { data, error } = await admin.rpc("fn_clinica_assinatura_checar_confirmacao", { p_token_hash: h });
  if (error) return { ok: false, error };
  return { ok: true, data: { confirmado: (data as { confirmado: boolean }).confirmado } };
}

export async function assinarPeloLink(
  admin: SupabaseClient,
  token: string,
  d: { aceite: string; documentoSha256: string; ip: string; userAgent: string },
): Promise<Resultado<{ codigo_verificacao: string }>> {
  const h = hashDoToken(token);
  if (!h) return { ok: false, error: { code: "P0002", message: "clinica_link_invalido" } };
  const { data, error } = await admin.rpc("fn_clinica_assinatura_assinar", {
    p_token_hash: h,
    p_aceite: d.aceite,
    p_ip: d.ip,
    p_user_agent: d.userAgent,
    p_documento_sha256: d.documentoSha256,
  });
  if (error) return { ok: false, error };
  const r = data as { assinatura_id: string; codigo_verificacao: string };

  // O contrato JÁ está assinado. Montar o PDF final e mandar a cópia é
  // consequência: se falhar, a próxima abertura do link refaz (idempotente).
  try {
    await garantirPdfAssinado(admin, r.assinatura_id, { enviarCopia: true });
  } catch (e) {
    logger.error("[clinica/assinatura] PDF final falhou — será refeito na próxima abertura", {
      assinatura_id: r.assinatura_id,
      erro: e instanceof Error ? e.message : String(e),
    });
  }
  return { ok: true, data: { codigo_verificacao: r.codigo_verificacao } };
}

/** PDF assinado (original + relatório) pelo link; monta se ainda não existe. */
export async function pdfAssinadoDoLink(admin: SupabaseClient, token: string): Promise<Buffer | null> {
  const h = hashDoToken(token);
  if (!h) return null;
  const a = await abrir(admin, h);
  if (!a.ok || !a.data || a.data.estado !== "assinado") return null;
  return garantirPdfAssinado(admin, a.data.assinatura_id, { enviarCopia: false });
}

// ---------------------------------------------------------------------------
// PDF final: original (bytes intactos) + relatório de assinatura
// ---------------------------------------------------------------------------

interface LinhaAssinada {
  id: string;
  organization_id: string;
  contrato_id: string;
  contact_id: string;
  channel_session_id: string;
  conversation_id: string;
  canal_provider: string;
  status: string;
  visualizado_em: string | null;
  documento_conferido_em: string | null;
  telefone_confirmado_em: string | null;
  assinado_em: string | null;
  aceite_texto: string | null;
  ip: string | null;
  user_agent: string | null;
  documento_sha256_no_aceite: string | null;
  pdf_assinado_path: string | null;
  pdf_assinado_sha256: string | null;
  codigo_verificacao: string | null;
}

export async function garantirPdfAssinado(
  admin: SupabaseClient,
  assinaturaId: string,
  opts: { enviarCopia: boolean },
): Promise<Buffer | null> {
  const { data } = await admin.from("clinica_contrato_assinaturas").select("*").eq("id", assinaturaId).maybeSingle();
  const a = data as LinhaAssinada | null;
  if (!a || a.status !== "assinado" || !a.codigo_verificacao) return null;

  if (a.pdf_assinado_path && a.pdf_assinado_sha256) {
    return baixarDoBucket(admin, a.pdf_assinado_path, a.pdf_assinado_sha256);
  }

  const { data: c } = await admin
    .from("clinica_contratos")
    .select("venda_id, pdf_path, pdf_sha256")
    .eq("id", a.contrato_id)
    .eq("organization_id", a.organization_id)
    .maybeSingle();
  const contrato = c as { venda_id: string; pdf_path: string; pdf_sha256: string } | null;
  if (!contrato) return null;
  const original = await baixarDoBucket(admin, contrato.pdf_path, contrato.pdf_sha256);
  if (!original) throw new Error("pdf_original_indisponivel_ou_alterado");

  const [{ data: ct }, { data: canal }, clinica] = await Promise.all([
    admin
      .from("contacts")
      .select("name, display_name, phone_number, cpf_encrypted")
      .eq("id", a.contact_id)
      .eq("organization_id", a.organization_id)
      .maybeSingle(),
    admin.from("channel_sessions").select("display_name, phone_number").eq("id", a.channel_session_id).maybeSingle(),
    dadosDaClinica(admin, a.organization_id),
  ]);
  if (!clinica.ok) throw new Error("clinica_indisponivel");
  const contato = ct as { name: string | null; display_name: string | null; phone_number: string | null; cpf_encrypted: unknown } | null;
  let cpf = "***";
  try {
    if (contato?.cpf_encrypted) cpf = cpfMascarado(formatarCpf(decifrarCpf(contato.cpf_encrypted)));
  } catch {
    cpf = "***";
  }
  const fuso = clinica.data.fuso;
  const nomeCanal = (canal as { display_name: string | null; phone_number: string | null } | null) ?? null;
  const base = env.NEXT_PUBLIC_APP_URL.replace(/\/$/, "");

  const relatorio = await renderizarRelatorioPdf({
    codigoContrato: codigoDoContrato(a.contrato_id),
    clinica: `${clinica.data.razao_social}${clinica.data.cnpj ? ` (CNPJ ${clinica.data.cnpj})` : ""}`,
    cliente: rotuloDoContato(contato),
    cpfMascarado: cpf,
    telefoneCliente: contato?.phone_number ?? "-",
    documentoSha256: contrato.pdf_sha256,
    visualizadoEm: dataHora(a.visualizado_em, fuso),
    documentoConferidoEm: dataHora(a.documento_conferido_em, fuso),
    telefoneConfirmadoEm: dataHora(a.telefone_confirmado_em, fuso),
    assinadoEm: dataHora(a.assinado_em, fuso),
    assinadoEmUtc: a.assinado_em ? new Date(a.assinado_em).toISOString().replace("T", " ").slice(0, 19) : "-",
    canal: `WhatsApp ${rotuloDoCanal(a.canal_provider)} — ${nomeCanal?.display_name ?? nomeCanal?.phone_number ?? "número da clínica"}`,
    ip: a.ip ?? "-",
    navegador: a.user_agent ?? "-",
    aceite: a.aceite_texto ?? "",
    codigoVerificacao: a.codigo_verificacao,
    urlVerificacao: `${base}/verificar/${a.codigo_verificacao}`,
  });

  const final = await PDFDocument.load(original);
  const anexo = await PDFDocument.load(relatorio);
  for (const p of await final.copyPages(anexo, anexo.getPageIndices())) final.addPage(p);
  final.setTitle(`Contrato ${codigoDoContrato(a.contrato_id)} — assinado`);
  final.setProducer("DeskcommCRM");
  final.setCreator("DeskcommCRM");
  const bytes = Buffer.from(await final.save());
  const sha = sha256(bytes);
  const caminho = `${a.organization_id}/${contrato.venda_id}/assinado-${sha}.pdf`;

  const { error: errUp } = await admin.storage
    .from(BUCKET_CONTRATOS)
    .upload(caminho, bytes, { contentType: "application/pdf", upsert: false });
  if (errUp && !/exist|duplicate/i.test(errUp.message)) throw new Error(`upload_falhou: ${errUp.message}`);

  const { data: reg, error: errReg } = await admin.rpc("fn_clinica_assinatura_registrar_pdf", {
    p_assinatura: a.id,
    p_sha256: sha,
  });
  if (errReg) throw new Error(errReg.message);

  // Outra chamada registrou primeiro (corrida): vale o que está no banco.
  if ((reg as { ja_registrado?: boolean }).ja_registrado) {
    return garantirPdfAssinado(admin, assinaturaId, { enviarCopia: false });
  }

  if (opts.enviarCopia) await enviarCopiaAssinada(admin, a, bytes, clinica.data.nome_fantasia);
  return bytes;
}

/** Cópia do contrato assinado na mesma conversa (best-effort; vai para a trilha). */
async function enviarCopiaAssinada(admin: SupabaseClient, a: LinhaAssinada, pdf: Buffer, clinica: string): Promise<void> {
  const caminho = `${a.organization_id}/${a.conversation_id}/contrato-assinado-${a.codigo_verificacao}.pdf`;
  try {
    const { error: errUp } = await admin.storage
      .from(BUCKET_MIDIA)
      .upload(caminho, pdf, { contentType: "application/pdf", upsert: true });
    if (errUp) throw new Error(errUp.message);
    const msg = await sendMessageHandler(
      admin,
      { organization_id: a.organization_id, actor: { type: "webhook_source", id: a.id }, requestId: `assinatura:${a.id}` },
      {
        conversation_id: a.conversation_id,
        type: "document",
        media_storage_path: caminho,
        media_mime: "application/pdf",
        media_size_bytes: pdf.length,
        body: `Contrato assinado com a ${clinica}. Guarde este arquivo. Código de verificação: ${a.codigo_verificacao}`,
      },
    );
    await admin.from("clinica_contrato_eventos").insert({
      organization_id: a.organization_id,
      contrato_id: a.contrato_id,
      tipo: "copia_enviada",
      payload: { assinatura_id: a.id, mensagem_id: msg.id, status: msg.status },
    });
  } catch (e) {
    logger.warn("[clinica/assinatura] cópia assinada não foi enviada", {
      assinatura_id: a.id,
      erro: e instanceof Error ? e.message : String(e),
    });
  }
}

// ---------------------------------------------------------------------------
// Verificação pública
// ---------------------------------------------------------------------------

export interface ResultadoVerificacao {
  valido: boolean;
  documento?: "assinado" | "original";
  clinica?: string;
  codigo_contrato?: string;
  assinado_em?: string | null;
  codigo_verificacao?: string;
}

/** Por código de verificação ou pelo SHA-256 de um PDF. Mostra só o mínimo. */
export async function verificarDocumento(
  admin: SupabaseClient,
  busca: { codigo?: string; sha256?: string },
): Promise<ResultadoVerificacao> {
  type Linha = { organization_id: string; contrato_id: string; assinado_em: string | null; codigo_verificacao: string };
  let linha: Linha | null = null;
  let documento: "assinado" | "original" = "assinado";

  const colunas = "organization_id, contrato_id, assinado_em, codigo_verificacao";
  if (busca.codigo && /^[0-9A-F]{12}$/.test(busca.codigo)) {
    const { data } = await admin.from("clinica_contrato_assinaturas").select(colunas).eq("codigo_verificacao", busca.codigo).eq("status", "assinado").maybeSingle();
    linha = data as Linha | null;
  } else if (busca.sha256 && /^[0-9a-f]{64}$/.test(busca.sha256)) {
    const { data } = await admin.from("clinica_contrato_assinaturas").select(colunas).eq("pdf_assinado_sha256", busca.sha256).maybeSingle();
    linha = data as Linha | null;
    if (!linha) {
      const { data: d2 } = await admin
        .from("clinica_contrato_assinaturas")
        .select(colunas)
        .eq("documento_sha256_no_aceite", busca.sha256)
        .eq("status", "assinado")
        .limit(1)
        .maybeSingle();
      linha = d2 as Linha | null;
      documento = "original";
    }
  }
  if (!linha) return { valido: false };

  const { data: org } = await admin.from("organizations").select("display_name").eq("id", linha.organization_id).maybeSingle();
  return {
    valido: true,
    documento,
    clinica: (org as { display_name: string } | null)?.display_name ?? "",
    codigo_contrato: codigoDoContrato(linha.contrato_id),
    assinado_em: linha.assinado_em,
    codigo_verificacao: linha.codigo_verificacao,
  };
}

// ---------------------------------------------------------------------------
// Clínica: baixar o contrato assinado (original + relatório)
// ---------------------------------------------------------------------------

export async function pdfAssinadoDaClinica(
  sb: SupabaseClient,
  admin: SupabaseClient,
  orgId: string,
  contratoId: string,
): Promise<Resultado<Buffer | null>> {
  const { data, error } = await sb
    .from("clinica_contrato_assinaturas")
    .select("id")
    .eq("organization_id", orgId)
    .eq("contrato_id", contratoId)
    .eq("status", "assinado")
    .maybeSingle();
  if (error) return { ok: false, error };
  const linha = data as { id: string } | null;
  if (!linha) return { ok: true, data: null };
  return { ok: true, data: await garantirPdfAssinado(admin, linha.id, { enviarCopia: false }) };
}
