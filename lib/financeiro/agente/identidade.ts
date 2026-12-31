/**
 * "Vestir" o usuário dentro de uma transação — o agente financeiro só enxerga e
 * só faz o que a PESSOA que escreveu pode fazer na tela.
 *
 * Mesmo mecanismo do PostgREST: `request.jwt.claims` com o id dela e
 * `set local role authenticated`. Tudo é LOCAL à transação: ao fim (commit ou
 * rollback) a conexão volta a ser do worker, sem vazar identidade para o
 * próximo uso do pool. `agent_worker` pode ASSUMIR `authenticated` mas não
 * HERDA os privilégios dele (migration 0284), e sozinho não lê nada do
 * financeiro.
 *
 * As claims NÃO trazem `app_metadata`: o agente não herda o "vê tudo" do admin
 * da plataforma, e as unidades permitidas vêm de `fn_fin_agente_unidades`.
 */
import type pg from "pg";

export interface OpcoesDaIdentidade {
  /** `true` = transação READ ONLY: na F6a o agente fisicamente não grava nada. */
  somenteLeitura: boolean;
  /** Teto de cada comando dentro da transação. */
  timeoutMs?: number;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Claims mínimas — exportado para o teste conferir o que vai ao banco. */
export function claimsDoUsuario(userId: string): string {
  if (!UUID.test(userId)) throw new Error("identidade: user_id inválido");
  return JSON.stringify({ sub: userId, role: "authenticated", aud: "authenticated" });
}

export async function comoUsuario<T>(
  pool: pg.Pool,
  userId: string,
  opcoes: OpcoesDaIdentidade,
  fn: (db: pg.PoolClient) => Promise<T>,
): Promise<T> {
  const claims = claimsDoUsuario(userId);
  const db = await pool.connect();
  try {
    await db.query(opcoes.somenteLeitura ? "begin read only" : "begin");
    await db.query("select set_config('statement_timeout', $1, true)", [String(opcoes.timeoutMs ?? 15_000)]);
    await db.query("select set_config('request.jwt.claims', $1, true)", [claims]);
    await db.query("set local role authenticated");
    const resultado = await fn(db);
    await db.query(opcoes.somenteLeitura ? "rollback" : "commit");
    return resultado;
  } catch (err) {
    await db.query("rollback").catch(() => undefined);
    throw err;
  } finally {
    db.release();
  }
}
