/**
 * Perfil Financeiro (migration 0282) — as regras do app num lugar só.
 *
 * Conta EXCLUSIVA, dada só pelo admin da plataforma, por rede inteira: gestão
 * do módulo Financeiro e da Clínica (como gerente); todo o resto negado. O
 * bloqueio tem três camadas, e cada uma nega por padrão sozinha:
 *
 *   1. Banco (0282): o papel `financeiro` fica fora de `fn_user_org_ids()`, e
 *      só os módulos o deixam entrar.
 *   2. App: `ROLE_RANK.financeiro = 0` → `requireRole` nega sempre, EXCETO
 *      quando o gate declara o domínio (`dominio: "clinica" | "financeiro"`) —
 *      aí o papel vira o de `PAPEL_DO_PERFIL_NO_DOMINIO`.
 *   3. Perímetro (proxy): conta marcada em `app_metadata.perfil` só chega às
 *      rotas de `decidirRotaDoPerfilFinanceiro`. Rota nova do CRM nasce
 *      fechada para ela sem ninguém lembrar de fechar.
 *
 * Sem import de servidor: roda no proxy (edge) e no navegador.
 */
import { ROLE_RANK, type Role } from "./types";

export const PAPEL_PERFIL_FINANCEIRO = "financeiro" as const satisfies Role;

/** Chave em `auth.users.app_metadata` (só o servidor grava) que marca a conta. */
export const CLAIM_PERFIL = "perfil";

export type DominioDoPerfil = "clinica" | "financeiro";

/** O que o perfil vale dentro de cada domínio. Espelha os *_exigir_acesso da 0282. */
export const PAPEL_DO_PERFIL_NO_DOMINIO = {
  financeiro: "admin",
  clinica: "manager",
} as const satisfies Record<DominioDoPerfil, Role>;

/** Módulos que o perfil enxerga (navegação). Espelha fn_orgs_com_modulo da 0282. */
export const MODULOS_DO_PERFIL: ReadonlySet<string> = new Set([
  "financeiro",
  "clinica_pacotes",
  "clinica_estoque",
]);

/** Para onde o perfil vai quando pede uma tela que não é dele. */
export const DESTINO_INICIAL_DO_PERFIL = "/app/financeiro";

export function ehPerfilFinanceiro(role: Role | null | undefined): boolean {
  return role === PAPEL_PERFIL_FINANCEIRO;
}

/**
 * Papel efetivo num domínio. Só o perfil muda; qualquer outro papel volta igual.
 * Sem domínio, o perfil continua `financeiro` (rank 0 → nega).
 */
export function papelNoDominio(role: Role, dominio?: DominioDoPerfil): Role {
  if (role !== PAPEL_PERFIL_FINANCEIRO || !dominio) return role;
  return PAPEL_DO_PERFIL_NO_DOMINIO[dominio];
}

/**
 * Pode ser responsável por conversa/negócio/atendimento? Regra de INCLUSÃO
 * (atendente para cima) — nunca "qualquer um menos viewer", que deixaria passar
 * papel novo (achado na 0282: cinco pontos faziam assim).
 */
/** Papéis de PESSOA que atendem (para filtro em consulta). Espelha `podeSerResponsavel`. */
export const PAPEIS_QUE_ATENDEM: readonly Role[] = ["agent", "manager", "admin"];

export function podeSerResponsavel(role: string | null | undefined): boolean {
  if (!role) return false;
  return (ROLE_RANK[role as Role] ?? 0) >= ROLE_RANK.agent;
}

/** A conta é do perfil? Lê só `app_metadata` (o usuário não consegue gravar). */
export function contaComPerfilFinanceiro(appMetadata: unknown): boolean {
  if (!appMetadata || typeof appMetadata !== "object") return false;
  return (appMetadata as Record<string, unknown>)[CLAIM_PERFIL] === PAPEL_PERFIL_FINANCEIRO;
}

// ─── Perímetro ──────────────────────────────────────────────────────────────

export type DecisaoDeRota =
  | { tipo: "seguir" }
  | { tipo: "negar_api" }
  | { tipo: "redirecionar"; para: string };

/** Telas do perfil: os dois módulos e a própria conta (perfil, senha, MFA). */
const TELAS_LIBERADAS: readonly RegExp[] = [
  /^\/app\/financeiro(\/.*)?$/,
  /^\/app\/clinica(\/.*)?$/,
  /^\/app\/settings\/(profile|security)$/,
];

/**
 * APIs do perfil. Fora dos dois módulos, só o mínimo que as telas deles usam,
 * com o método exato: buscar/cadastrar paciente, ler o catálogo de serviços,
 * o token do realtime e a versão no rodapé.
 */
const APIS_LIBERADAS: ReadonlyArray<{ re: RegExp; metodos: ReadonlySet<string> | "todos" }> = [
  { re: /^\/api\/v1\/financeiro(\/.*)?$/, metodos: "todos" },
  { re: /^\/api\/v1\/clinica(\/.*)?$/, metodos: "todos" },
  { re: /^\/api\/v1\/contacts$/, metodos: new Set(["GET", "POST"]) },
  { re: /^\/api\/v1\/agenda\/tipos$/, metodos: new Set(["GET"]) },
  { re: /^\/api\/v1\/auth\/realtime-token$/, metodos: new Set(["GET"]) },
  { re: /^\/api\/v1\/system\/version$/, metodos: new Set(["GET"]) },
];

/**
 * Decide uma rota AUTENTICADA (o proxy já tirou as públicas) para uma conta do
 * perfil. Nega por padrão: o que não está nas listas acima não passa.
 * HEAD/OPTIONS seguem a regra do GET.
 */
export function decidirRotaDoPerfilFinanceiro(pathname: string, metodo: string): DecisaoDeRota {
  const m = metodo.toUpperCase();
  const metodoEfetivo = m === "HEAD" || m === "OPTIONS" ? "GET" : m;
  const caminho = pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname;

  if (caminho.startsWith("/api/")) {
    const liberada = APIS_LIBERADAS.some(
      (a) => a.re.test(caminho) && (a.metodos === "todos" || a.metodos.has(metodoEfetivo)),
    );
    return liberada ? { tipo: "seguir" } : { tipo: "negar_api" };
  }

  if (TELAS_LIBERADAS.some((re) => re.test(caminho))) return { tipo: "seguir" };
  return { tipo: "redirecionar", para: DESTINO_INICIAL_DO_PERFIL };
}
