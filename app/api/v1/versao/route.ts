/**
 * GET /api/v1/versao — a versão do CRM que está no ar.
 *
 * A aba aberta pergunta isto de tempos em tempos e compara com a versão do
 * próprio bundle (`lib/versao/build.ts`); se diferir, ela se recarrega num
 * momento seguro (`hooks/app/useVersaoNova.ts`).
 *
 * Pública (sem sessão) de propósito: a resposta é uma constante gravada no build,
 * sem banco, Redis nem leitura de cookie — o mesmo dado que já aparece nos nomes
 * dos arquivos em `/_next/static` e em `/api/v1/health`. Por isso também não
 * passa por rate limit: custa o mesmo que servir um arquivo estático, e o
 * limitador (Redis) seria a parte cara da requisição.
 */
import { ok } from "@/lib/api/wrappers";
import { VERSAO_DO_BUILD } from "@/lib/versao/build";

export const dynamic = "force-dynamic";

export function GET() {
  return ok({ versao: VERSAO_DO_BUILD }, { headers: { "Cache-Control": "no-store" } });
}
