/**
 * Prazo de uma requisição ao PostgREST feita pelo SERVIDOR (clients `server` e
 * `admin`). Não vale para Storage nem Auth.
 *
 * Por que 20 s, e por que isto não corta nada legítimo: no Supabase o papel
 * `authenticator` (por onde TODA requisição do PostgREST entra, inclusive a do
 * service role) tem `statement_timeout = 8s` — consulta acima disso já morre no
 * banco. O que passava de 20 s era só ESPERA: banco fora do ar, e o Cloudflare
 * do Supabase segurando a conexão até ~100 s antes do 522.
 *
 * Em 2026-12-03 22:07–22:10 UTC foi essa espera que derrubou o app: com o
 * Postgres reiniciando, cada requisição ficou pendurada e o heap do Node
 * (≈396 MB) estourou com elas acumuladas. Com o prazo, a requisição falha
 * rápido, a tela mostra o erro e tenta de novo — e o app continua de pé.
 */
export const PRAZO_POSTGREST_MS = 20_000;
