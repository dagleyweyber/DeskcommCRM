/**
 * Contato da Brevo → dados do CRM. Puro (sem I/O), testável.
 *
 * Nome e WhatsApp: a Brevo não tem nome fixo de atributo (as contas em português
 * costumam ter NOME/SOBRENOME; as em inglês FIRSTNAME/LASTNAME; telefone em SMS ou
 * WHATSAPP). A tela deixa escolher; sem escolha, valem os palpites abaixo.
 * Rastreamento: atributos `UTM_*`, `FBCLID`, `GCLID`… viram `source_metadata` (mesmo
 * vocabulário da landing page), e `DC_PRIMEIRO_CONTATO` vira o primeiro toque.
 */
import { CAMPO_PRIMEIRO_CONTATO, CHAVES_DE_ATRIBUICAO, valorLimpo } from "@/lib/atribuicao/ponto-de-contato";
import { normalizePhoneBR } from "@/lib/webhooks/inbound";

import type { ContatoBrevo } from "./brevo/api";

export const PALPITES_NOME = ["NOME", "FIRSTNAME", "FIRST_NAME", "PRENOME"] as const;
export const PALPITES_SOBRENOME = ["SOBRENOME", "LASTNAME", "LAST_NAME"] as const;
export const PALPITES_TELEFONE = ["WHATSAPP", "SMS", "CELULAR", "TELEFONE", "PHONE", "MOBILE"] as const;

const ATRIBUICAO: ReadonlySet<string> = new Set(CHAVES_DE_ATRIBUICAO);

export interface CamposEscolhidos {
  /** Atributo da Brevo com o nome (null = palpite NOME/FIRSTNAME + SOBRENOME/LASTNAME). */
  campo_nome: string | null;
  /** Atributo da Brevo com o WhatsApp (null = palpite WHATSAPP, SMS…). */
  campo_telefone: string | null;
}

export interface ListaAtiva {
  lista_externa_id: number;
  tag: string;
}

export interface ContatoTraduzido {
  externoId: number;
  email: string | null;
  nome: string | null;
  telefone: string | null;
  /** Tags das listas ATIVAS em que o contato está, na ordem das listas. */
  tags: string[];
  listas: number[];
  /** Está em pelo menos uma lista ativa → vira lead. */
  entra: boolean;
  /** Descadastrado/bloqueado para e-mail na Brevo. */
  semPermissaoDeEmail: boolean;
  sourceMetadata: Record<string, string>;
  primeiroContato: string | null;
  modificadoEm: string | null;
}

function texto(v: unknown): string | null {
  if (typeof v === "number" && Number.isFinite(v)) return String(v);
  if (typeof v !== "string") return null;
  const t = v.trim();
  return t ? t : null;
}

/** Busca sem diferença de maiúsculas: a Brevo devolve as chaves em MAIÚSCULAS, mas não é garantido. */
function atributo(attrs: Record<string, unknown>, nome: string): string | null {
  if (nome in attrs) return texto(attrs[nome]);
  const alvo = nome.toUpperCase();
  for (const [k, v] of Object.entries(attrs)) if (k.toUpperCase() === alvo) return texto(v);
  return null;
}

function primeiro(attrs: Record<string, unknown>, nomes: readonly string[]): string | null {
  for (const n of nomes) {
    const v = atributo(attrs, n);
    if (v) return v;
  }
  return null;
}

export function nomeDoContato(attrs: Record<string, unknown>, campo: string | null): string | null {
  if (campo) return atributo(attrs, campo);
  const nome = primeiro(attrs, PALPITES_NOME);
  const sobrenome = primeiro(attrs, PALPITES_SOBRENOME);
  const junto = [nome, sobrenome].filter(Boolean).join(" ").trim();
  return junto ? junto.slice(0, 200) : null;
}

export function telefoneDoContato(attrs: Record<string, unknown>, campo: string | null): string | null {
  const bruto = campo ? atributo(attrs, campo) : primeiro(attrs, PALPITES_TELEFONE);
  return normalizePhoneBR(bruto);
}

export function traduzirContato(c: ContatoBrevo, campos: CamposEscolhidos, ativas: readonly ListaAtiva[]): ContatoTraduzido {
  const attrs = c.attributes ?? {};
  const listas = (c.listIds ?? []).filter((n) => Number.isFinite(n));
  const naLista = new Set(listas);
  const tags: string[] = [];
  for (const l of ativas) if (naLista.has(l.lista_externa_id) && !tags.includes(l.tag)) tags.push(l.tag);

  const sourceMetadata: Record<string, string> = {};
  let primeiroContato: string | null = null;
  for (const [k, v] of Object.entries(attrs)) {
    const lower = k.toLowerCase();
    if (lower === CAMPO_PRIMEIRO_CONTATO) {
      primeiroContato = typeof v === "string" ? v.slice(0, 4000) : null;
      continue;
    }
    if (!(lower.startsWith("utm_") || ATRIBUICAO.has(lower))) continue;
    const limpo = valorLimpo(texto(v));
    if (limpo) sourceMetadata[lower] = limpo;
  }

  const email = texto(c.email)?.toLowerCase() ?? null;
  return {
    externoId: c.id,
    email,
    nome: nomeDoContato(attrs, campos.campo_nome),
    telefone: telefoneDoContato(attrs, campos.campo_telefone),
    tags,
    listas,
    entra: tags.length > 0,
    semPermissaoDeEmail: c.emailBlacklisted === true,
    sourceMetadata,
    primeiroContato,
    modificadoEm: c.modifiedAt ?? null,
  };
}

/** Tag sugerida para uma lista: o próprio nome, limpo e curto (a pessoa pode trocar na tela). */
export function tagSugerida(nomeDaLista: string): string {
  const t = nomeDaLista.replace(/\s+/g, " ").trim();
  return (t || "brevo").slice(0, 60);
}

/** Junta tags sem repetir, mantendo as que já existiam primeiro. */
export function juntarTags(atuais: readonly string[], novas: readonly string[]): { tags: string[]; adicionadas: string[] } {
  const adicionadas = novas.filter((t) => !atuais.includes(t));
  return { tags: [...atuais, ...adicionadas], adicionadas };
}

/**
 * Consentimento de marketing (mesma forma que `consentimentoDeMarketing` lê): quem
 * está bloqueado na Brevo fica `revoked_at`; quem entrou numa lista ativa e não está
 * bloqueado ganha `granted_at` — a Brevo é quem coletou o aceite no formulário.
 * Revogado não volta a concedido só por reaparecer: só se a Brevo desbloquear.
 */
export function consentimentoNovo(
  atual: unknown,
  t: Pick<ContatoTraduzido, "semPermissaoDeEmail" | "entra">,
  agora: string,
): Record<string, unknown> | null {
  const base = (atual && typeof atual === "object" && !Array.isArray(atual) ? atual : {}) as Record<string, unknown>;
  const m = (base.marketing && typeof base.marketing === "object" ? base.marketing : {}) as Record<string, unknown>;
  if (t.semPermissaoDeEmail) {
    if (m.revoked_at) return null;
    return { ...base, marketing: { ...m, revoked_at: agora, source: "brevo" } };
  }
  if (!t.entra) return null;
  if (m.granted_at && !m.revoked_at) return null;
  return { ...base, marketing: { granted_at: agora, source: "brevo" } };
}

/** Eventos do aviso (nome no CORPO do POST, em snake_case — difere do da assinatura). */
export type EventoDoAviso = "pedir_sincronizacao" | "sem_permissao" | "ignorar";

export function classificarEvento(evento: unknown): EventoDoAviso {
  switch (typeof evento === "string" ? evento.toLowerCase() : "") {
    case "list_addition":
    case "contact_updated":
      return "pedir_sincronizacao";
    case "unsubscribe":
    case "unsubscribed":
    case "hard_bounce":
    case "spam":
      return "sem_permissao";
    default:
      return "ignorar";
  }
}
