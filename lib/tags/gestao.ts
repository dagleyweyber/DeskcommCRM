/**
 * Tela de Tags (migration 0264) — regras PURAS: o que pode ser renomeado, como o
 * nome novo é limpo, quais tags parecem a mesma escrita de outro jeito e onde uma
 * tag aparece dentro de configurações (automação, follow-up, campanha, Brevo).
 *
 * Sem I/O: quem lê o banco é `gestao-server.ts`; a tela importa daqui também.
 */
import { GRUPOS, lerTag, SEPARADOR } from "./estruturadas";

/** Mesmo teto da ação "adicionar tag" das automações e da lista da Brevo. */
export const LIMITE_DO_NOME = 60;

export interface TagEmUso {
  tag: string;
  contatos: number;
  negocios: number;
  conversas: number;
}

export type TipoDeConfiguracao = "automacao" | "follow_up" | "campanha" | "brevo";

/** Um lugar de configuração que cita a tag pelo nome — renomear não o atualiza. */
export interface UsoEmConfiguracao {
  tipo: TipoDeConfiguracao;
  id: string;
  nome: string;
  href: string;
}

export interface LinhaDeTag extends TagEmUso {
  /** Rótulo do grupo automático (Origem, Campanha…) ou null se é tag comum. */
  grupo: string | null;
  /** Tags comuns que parecem a mesma, escritas de outro jeito. */
  parecidas: string[];
  usos: UsoEmConfiguracao[];
}

/**
 * Tag de grupo conhecido (`origem:`, `campanha:`, `anuncio:`, `temperatura:`) é
 * do sistema: a atribuição recria as automáticas a cada lead novo e a temperatura
 * tem vocabulário fechado. Renomear à mão quebraria filtros e relatórios.
 */
export function grupoDaTag(tag: string): string | null {
  const lida = lerTag(tag);
  if (!lida) return null;
  return GRUPOS.find((g) => g.chave === lida.grupo)?.rotulo ?? null;
}

export function limparNome(texto: string): string {
  return texto.replace(/\s+/g, " ").trim();
}

export type ResultadoDoNome = { ok: true; nome: string; juntar: boolean } | { ok: false; erro: string };

/**
 * Confere o nome de destino. `existentes` = tags já em uso na empresa: se o nome
 * já existe é JUNTAR (as duas viram uma só), e aí o teto de tamanho não se aplica
 * — a tag já está lá.
 */
export function validarDestino(de: string, texto: string, existentes: ReadonlySet<string>): ResultadoDoNome {
  const nome = limparNome(texto);
  if (!nome) return { ok: false, erro: "Escreva o novo nome." };
  if (nome === de) return { ok: false, erro: "O nome novo é igual ao atual." };
  if (grupoDaTag(nome)) {
    return { ok: false, erro: `Nomes que começam com ${GRUPOS.map((g) => g.chave + SEPARADOR).join(", ")} são do sistema.` };
  }
  const juntar = existentes.has(nome);
  if (!juntar && nome.length > LIMITE_DO_NOME) return { ok: false, erro: `Use até ${LIMITE_DO_NOME} letras.` };
  return { ok: true, nome, juntar };
}

/** Chave de semelhança: sem acento, sem diferença de maiúscula, espaço = _ = -. */
export function chaveDeSemelhanca(tag: string): string {
  return tag
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[\s_-]+/g, " ")
    .trim();
}

/** Para cada tag comum, as outras tags comuns com a mesma chave de semelhança. */
export function agruparParecidas(tags: readonly string[]): Map<string, string[]> {
  const porChave = new Map<string, string[]>();
  for (const t of tags) {
    if (grupoDaTag(t)) continue;
    const k = chaveDeSemelhanca(t);
    porChave.set(k, [...(porChave.get(k) ?? []), t]);
  }
  const r = new Map<string, string[]>();
  for (const grupo of porChave.values()) {
    if (grupo.length < 2) continue;
    for (const t of grupo) r.set(t, grupo.filter((o) => o !== t));
  }
  return r;
}

/** Todos os textos de um JSON (configuração de automação, grafo de follow-up…). */
export function textosDoJson(valor: unknown, acc: Set<string> = new Set()): Set<string> {
  if (typeof valor === "string") acc.add(valor);
  else if (Array.isArray(valor)) for (const v of valor) textosDoJson(v, acc);
  else if (valor && typeof valor === "object") for (const v of Object.values(valor)) textosDoJson(v, acc);
  return acc;
}

/** Uma configuração e os textos dela — a tag "é usada" se aparece igualzinha. */
export interface ConfiguracaoComTextos {
  uso: UsoEmConfiguracao;
  textos: ReadonlySet<string>;
}

export function montarLinhas(
  emUso: readonly TagEmUso[],
  configuracoes: readonly ConfiguracaoComTextos[],
): LinhaDeTag[] {
  const parecidas = agruparParecidas(emUso.map((t) => t.tag));
  return emUso.map((t) => ({
    ...t,
    grupo: grupoDaTag(t.tag),
    parecidas: parecidas.get(t.tag) ?? [],
    usos: configuracoes.filter((c) => c.textos.has(t.tag)).map((c) => c.uso),
  }));
}

export interface TotaisDaTroca {
  contatos: number;
  negocios: number;
  conversas: number;
}

export function somarTotais(a: TotaisDaTroca, b: TotaisDaTroca): TotaisDaTroca {
  return { contatos: a.contatos + b.contatos, negocios: a.negocios + b.negocios, conversas: a.conversas + b.conversas };
}

export function semMudanca(t: TotaisDaTroca): boolean {
  return t.contatos === 0 && t.negocios === 0 && t.conversas === 0;
}
