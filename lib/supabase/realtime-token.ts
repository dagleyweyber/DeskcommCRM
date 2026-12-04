/**
 * A FONTE do token do Realtime no browser — e a única.
 *
 * ─── O defeito (medido em produção, 2026-12-03/04) ─────────────────────────
 *
 * O `supabase-js` entrega ao RealtimeClient a SUA fonte de token
 * (`_getAccessToken`), que lê a sessão do storage do browser. Aqui o cookie de
 * sessão é httpOnly (CLAUDE.md), então essa fonte não acha sessão e devolve a
 * ANON KEY. E com uma fonte configurada, o realtime-js a trata como verdade:
 * a cada heartbeat (~25 s) ele a consulta de novo e EMPURRA o resultado para
 * todos os canais — trocando o token do usuário que `setAuth(token)` tinha
 * posto pela anon key.
 *
 * Efeito medido: 17 de 27 assinaturas em `realtime.subscription` com
 * `claims_role = anon`. Anônimo com RLS recebe zero linhas (canal "vivo" que
 * nunca entrega) e, pior, faz o `realtime.apply_rls` do lote inteiro falhar em
 * `permission denied for function fn_is_platform_admin` — derrubando a entrega
 * de todo mundo no mesmo ciclo. Os canais reassinam em laço ("Too many joins on
 * this socket"), e cada reassinatura recarregava o board de 1000+ leads. Em
 * 2026-12-03 22:07 UTC a rajada derrubou o Postgres (instância Micro).
 *
 * ─── O conserto ─────────────────────────────────────────────────────────────
 *
 * Esta função é passada como `realtime.accessToken` no client do browser
 * (`lib/supabase/browser.ts`) e SUBSTITUI a do supabase-js. Ela:
 *   - busca o token na rota do servidor (que lê o cookie httpOnly e renova a
 *     sessão quando preciso);
 *   - guarda em MEMÓRIA (nunca storage) e devolve o mesmo enquanto faltar mais
 *     de MARGEM_MS para expirar — o heartbeat chama isto a cada ~25 s;
 *   - renova antes de expirar, e o realtime-js empurra o novo para os canais;
 *   - uma busca por vez (single-flight): N canais não viram N requisições;
 *   - NUNCA devolve a anon key. Sem token válido ela LANÇA, e o realtime-js
 *     mantém o último token bom em vez de rebaixar o socket para anônimo.
 */

const ROTA = "/api/v1/auth/realtime-token";

/** Renova quando faltar menos que isto para expirar. */
export const MARGEM_MS = 120_000;

/** Sem `expires_at` nem `exp` legível: trata como curto, para renovar logo. */
const VALIDADE_PADRAO_MS = 5 * 60_000;

type Cache = { token: string; expiraEm: number };

let cache: Cache | null = null;
let emVoo: Promise<string> | null = null;

/** Só para teste: o cache é módulo-global de propósito (um por aba). */
export function __resetTokenRealtime(): void {
  cache = null;
  emVoo = null;
}

/** `exp` (segundos) do JWT, sem validar assinatura — só para saber quando renovar. */
function expDoJwt(token: string): number | null {
  try {
    const parte = token.split(".")[1];
    if (!parte) return null;
    const json = atob(parte.replace(/-/g, "+").replace(/_/g, "/"));
    const exp = (JSON.parse(json) as { exp?: unknown }).exp;
    return typeof exp === "number" ? exp : null;
  } catch {
    return null;
  }
}

async function buscar(agora: () => number): Promise<string> {
  const res = await fetch(ROTA, { credentials: "include", cache: "no-store" });
  if (!res.ok) throw new Error(`realtime-token: HTTP ${res.status}`);
  const body = (await res.json()) as { data?: { access_token?: string; expires_at?: number | null } };
  const token = body.data?.access_token;
  if (!token) throw new Error("realtime-token: resposta sem token");
  const exp = body.data?.expires_at ?? expDoJwt(token);
  cache = { token, expiraEm: exp ? exp * 1000 : agora() + VALIDADE_PADRAO_MS };
  return token;
}

/**
 * O token do usuário para o Realtime. Lança se não houver um válido — quem
 * chama (o realtime-js ou o hook) NÃO deve assinar anônimo nesse caso.
 */
export async function obterTokenRealtime(agora: () => number = Date.now): Promise<string> {
  if (cache && cache.expiraEm - agora() > MARGEM_MS) return cache.token;

  emVoo ??= buscar(agora).finally(() => {
    emVoo = null;
  });
  try {
    return await emVoo;
  } catch (err) {
    // Falhou a renovação, mas o token atual ainda vale: segue com ele e a
    // próxima chamada (próximo heartbeat) tenta de novo.
    if (cache && cache.expiraEm > agora()) return cache.token;
    throw err;
  }
}
