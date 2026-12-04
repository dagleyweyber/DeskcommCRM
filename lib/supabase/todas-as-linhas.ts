/**
 * Lê TODAS as linhas de uma consulta, página por página.
 *
 * ─── O defeito, medido ──────────────────────────────────────────────────────
 * O PostgREST devolve no máximo `max_rows` linhas (1000 no Supabase) e NÃO avisa
 * que cortou: a consulta "funciona", só que com menos dado. Achado em
 * 2026-12-04: o observador de risco lia os leads abertos e os estados gravados
 * sem paginar. Na B'Laser Parnamirim (2044 estados, 1000+ leads) cada leitura
 * trazia um recorte DIFERENTE de 1000 — e ~395 leads apareciam como "sem estado"
 * a cada passada: "esfriou" de novo a cada 15 min, 35 mil linhas falsas por dia
 * na linha do tempo dos leads (e no log do Supabase).
 *
 * ─── A regra ────────────────────────────────────────────────────────────────
 * Consulta cuja quantidade de linhas CRESCE com os dados do cliente (leads,
 * contatos, estados) e que precisa do conjunto inteiro passa por aqui. A ordem
 * tem de ser TOTAL e estável (por `id`), senão uma linha pode cair entre páginas
 * ou aparecer em duas.
 */

/** Tamanho da página — o `max_rows` do Supabase. */
export const LINHAS_POR_PAGINA = 1000;

/** Teto de segurança: uma consulta que nunca termina vira erro, não laço. */
const MAX_PAGINAS = 500;

interface Resposta<R> {
  data: R[] | null;
  error: { message: string } | null;
}

/**
 * `montar(de, ate)` devolve a consulta JÁ ORDENADA por uma chave única e com
 * `.range(de, ate)` aplicado. Falhou uma página, falha tudo: metade do conjunto
 * é pior que erro, porque parece certo.
 */
export async function todasAsLinhas<R>(
  montar: (de: number, ate: number) => PromiseLike<Resposta<R>>,
  porPagina: number = LINHAS_POR_PAGINA,
): Promise<{ data: R[]; error: { message: string } | null }> {
  const linhas: R[] = [];
  for (let pagina = 0; pagina < MAX_PAGINAS; pagina++) {
    const de = pagina * porPagina;
    const { data, error } = await montar(de, de + porPagina - 1);
    if (error) return { data: [], error };
    const lote = data ?? [];
    linhas.push(...lote);
    if (lote.length < porPagina) return { data: linhas, error: null };
  }
  return { data: [], error: { message: `todasAsLinhas: mais de ${MAX_PAGINAS} páginas` } };
}
