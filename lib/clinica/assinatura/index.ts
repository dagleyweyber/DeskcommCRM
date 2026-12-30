/**
 * Assinatura do contrato — vocabulário, validação e textos. Puro (sem banco):
 * a tela da clínica, a página pública e o servidor usam o mesmo código.
 *
 * PROVA DE AUTORIA (ADR-0006, emenda 2026-12-03): o cliente MANDA um código do
 * próprio WhatsApp para a conversa da clínica; o banco procura essa mensagem
 * recebida. Não é a clínica que envia um código ao cliente — esse código ficaria
 * no WhatsApp da clínica e no inbox, legível para a equipe.
 */
import { z } from "zod";

import { isValidCpf } from "@/lib/schemas/contacts";

// ---------------------------------------------------------------------------
// Vocabulário (pareado com os CHECKs da 0231)
// ---------------------------------------------------------------------------

export const STATUS_ASSINATURA = ["ativo", "assinado", "substituido", "cancelado"] as const;
export type StatusAssinatura = (typeof STATUS_ASSINATURA)[number];

/** Estado do link como a página pública o vê. */
export type EstadoDoLink = "ativo" | "assinado" | "substituido" | "expirado" | "invalido";

/** Modelo da Meta para o envio pela API oficial (texto em docs/specs/clinica/templates-whatsapp.md). */
export const TEMPLATE_LINK_ASSINATURA = { nome: "clinica_contrato_para_assinar", idioma: "pt_BR" } as const;

/** Token do link: 32 bytes em base64url = 43 caracteres. */
export const RE_TOKEN = /^[A-Za-z0-9_-]{43}$/;

// ---------------------------------------------------------------------------
// Entrada
// ---------------------------------------------------------------------------

export const enviarContratoSchema = z.object({ canal_id: z.uuid() }).strict();

export const conferirDocumentoSchema = z
  .object({
    cpf: z.string().refine(isValidCpf, "CPF inválido."),
    nascimento: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Data inválida."),
  })
  .strict();

export const assinarSchema = z
  .object({
    /** O texto exato da cláusula que a pessoa viu e marcou. O banco compara com a versão. */
    aceite_texto: z.string().min(10).max(4000),
    /** SHA-256 do PDF que a página mostrou. O banco recusa se não for o do contrato. */
    documento_sha256: z.string().regex(/^[0-9a-f]{64}$/),
    concordo: z.literal(true),
  })
  .strict();

// ---------------------------------------------------------------------------
// Textos
// ---------------------------------------------------------------------------

export function primeiroNome(nome: string): string {
  const n = nome.trim().split(/\s+/)[0] ?? "";
  return n.length > 0 ? n : "tudo bem";
}

/** Mensagem com o link (envio pela conexão por QR, onde não há modelo da Meta). */
export function textoDoLink(d: {
  nome: string;
  clinica: string;
  resumo: string;
  url: string;
  expiraEm: string;
}): string {
  return [
    `Olá, ${primeiroNome(d.nome)}! Seu contrato com a ${d.clinica} está pronto para assinatura.`,
    "",
    `Ele inclui: ${d.resumo}.`,
    "",
    "Para ler e assinar pelo celular, acesse:",
    d.url,
    "",
    `O link é pessoal e vale até ${d.expiraEm}. Se você não reconhece este contrato, ignore esta mensagem.`,
  ].join("\n");
}

/** O que o cliente manda do WhatsApp dele para confirmar (pré-preenchido no wa.me). */
export function textoDeConfirmacao(codigoContrato: string, codigo: string): string {
  return `Confirmo que estou assinando o contrato ${codigoContrato}. Código: ${codigo}`;
}

/**
 * Celular BR gravado sem o nono dígito (55 + DDD + 8 dígitos começando em 6-9 —
 * é como o WhatsApp Web/QR devolve o número de contas antigas) → com o 9. O
 * wa.me com o número incompleto pode abrir outra conversa/conta no celular do
 * cliente; com o 9 é o número canônico. Fixo (começa em 2-5) fica como está.
 */
export function numeroCanonicoWhatsApp(digitos: string): string {
  const m = /^55(\d{2})([6-9]\d{7})$/.exec(digitos);
  return m ? `55${m[1]}9${m[2]}` : digitos;
}

/** "+55 (84) 99982-4155" para o cliente conferir na tela; null sem número. */
export function numeroParaExibir(telefoneClinica: string | null): string | null {
  const d = numeroCanonicoWhatsApp((telefoneClinica ?? "").replace(/\D/g, ""));
  const m = /^55(\d{2})(\d{4,5})(\d{4})$/.exec(d);
  return m ? `+55 (${m[1]}) ${m[2]}-${m[3]}` : d.length >= 10 ? `+${d}` : null;
}

/**
 * Link do código de confirmação: SEMPRE o número que enviou o contrato
 * (`telefoneClinica` = o canal gravado na assinatura). wa.me só aceita dígitos;
 * sem número conhecido, a página orienta a responder na conversa.
 */
export function linkWhatsApp(telefoneClinica: string | null, texto: string): string | null {
  const digitos = (telefoneClinica ?? "").replace(/\D/g, "");
  if (digitos.length < 10) return null;
  return `https://wa.me/${numeroCanonicoWhatsApp(digitos)}?text=${encodeURIComponent(texto)}`;
}

/**
 * O cliente e o número da clínica são o MESMO WhatsApp? (compara os 8 últimos
 * dígitos: cobre +55 e o nono dígito). Aí a confirmação nunca chegaria como
 * mensagem recebida — e não deve: mensagem do número da clínica não prova autoria.
 */
export function mesmoNumero(a: string | null | undefined, b: string | null | undefined): boolean {
  const da = (a ?? "").replace(/\D/g, "");
  const db = (b ?? "").replace(/\D/g, "");
  return da.length >= 8 && db.length >= 8 && da.slice(-8) === db.slice(-8);
}

/** CPF mascarado para o relatório: ***.982.247-** */
export function cpfMascarado(cpfFormatado: string): string {
  const d = cpfFormatado.replace(/\D/g, "");
  if (d.length !== 11) return "***";
  return `***.${d.slice(3, 6)}.${d.slice(6, 9)}-**`;
}

// ---------------------------------------------------------------------------
// Leitura (tela da clínica)
// ---------------------------------------------------------------------------

export interface PedidoDeAssinatura {
  id: string;
  status: StatusAssinatura;
  /** Cópia de channel_sessions.provider — só para exibir; decisão é por capabilitiesOf. */
  canal_provider: string;
  channel_session_id: string;
  expira_em: string;
  envio_erro: string | null;
  envio_mensagem_id: string | null;
  visualizado_em: string | null;
  documento_conferido_em: string | null;
  telefone_confirmado_em: string | null;
  assinado_em: string | null;
  codigo_verificacao: string | null;
  pdf_assinado_sha256: string | null;
  created_at: string;
}

export interface CanalParaEnvio {
  id: string;
  nome: string;
  /** Telefone do próprio número da clínica (para barrar envio ao mesmo número). */
  telefone: string | null;
  /** O canal só envia fora da conversa com modelo aprovado (capabilitiesOf). */
  exige_modelo: boolean;
  conectado: boolean;
  /** Por que não dá para enviar por este número (null = pode). */
  bloqueio: string | null;
}

/** O que a página pública mostra. Sem CPF, sem dado além do necessário. */
export interface VisaoDoLink {
  estado: EstadoDoLink;
  clinica: string;
  primeiro_nome: string;
  codigo_contrato: string;
  expira_em: string;
  documento_conferido: boolean;
  documento_bloqueado: boolean;
  telefone_confirmado: boolean;
  clausula: string;
  documento_sha256: string;
  assinado_em: string | null;
  codigo_verificacao: string | null;
}
