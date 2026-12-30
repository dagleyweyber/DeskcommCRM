/**
 * Gate ÚNICO das rotas `/api/v1/clinica/*` (ADR-0003 trava 2 + spec §10).
 *
 * Ordem: sessão/MFA/papel mínimo (`requireRole`) → módulo contratado
 * (`requireModule`, 404 se não) → permissão fina da ação (`can`, 403). Rota
 * nenhuma reimplementa a sequência: esquecer um passo é o defeito que este
 * arquivo existe para impedir.
 *
 * O papel mínimo do `requireRole` é sempre `viewer` — quem decide o piso real é
 * a matriz `can()`, para que a regra viva num lugar só.
 */
import type { ZodType } from "zod";

import { ApiError } from "@/lib/api/types";
import { fail } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { requireRole } from "@/lib/auth/require-role";
import type { ActiveOrg, AuthUser } from "@/lib/auth/types";
import type { ModuloClinica } from "@/lib/clinica/modulos";
import { requireModule } from "@/lib/clinica/modulos/server";
import { can, type AcaoClinica } from "@/lib/clinica/permissoes";
import { validateRequest } from "@/lib/schemas";

/** O perfil Financeiro (0282) entra aqui como gerente — ver lib/auth/perfil-financeiro. */
const DOMINIO = "clinica" as const;

export type GateClinica =
  | { ok: true; user: AuthUser; org: ActiveOrg }
  | { ok: false; response: Response };

export async function exigirClinica(opts: {
  acao: AcaoClinica;
  modulo: ModuloClinica | readonly ModuloClinica[];
  requestId: string;
  recurso: string;
}): Promise<GateClinica> {
  const authz = await requireRole("viewer", { requestId: opts.requestId, resource: opts.recurso, dominio: DOMINIO });
  if (!authz.ok) return authz;

  const mod = await requireModule(authz.org.orgId, opts.modulo, { requestId: opts.requestId });
  if (!mod.ok) return mod;

  // Admin da plataforma em impersonate opera como a RLS o trata (bypass).
  const permitido = authz.user.is_platform_admin || can({ role: authz.org.role }, opts.acao);
  if (!permitido) {
    void audit({
      action: "authz.denied",
      actorUserId: authz.user.id,
      organizationId: authz.org.orgId,
      resourceType: opts.recurso,
      requestId: opts.requestId,
      metadata: { reason: "clinica_acao_negada", acao: opts.acao, role: authz.org.role },
    });
    return {
      ok: false,
      response: fail("forbidden_role", "Seu papel não permite esta ação.", 403, { requestId: opts.requestId }),
    };
  }
  return { ok: true, user: authz.user, org: authz.org };
}

/** Corpo JSON validado por Zod, com o formato de erro padrão do repo (422). */
export async function lerCorpo<T>(
  schema: ZodType<T>,
  req: Request,
  requestId: string,
): Promise<{ ok: true; data: T } | { ok: false; response: Response }> {
  try {
    return { ok: true, data: await validateRequest(schema, req) };
  } catch (err) {
    if (err instanceof ApiError) {
      return {
        ok: false,
        response: fail(err.code, err.message, err.status, {
          details: err.details as Record<string, unknown> | undefined,
          requestId,
        }),
      };
    }
    throw err;
  }
}

/**
 * Erro do PostgREST/Postgres → resposta HTTP sem vazar detalhe interno.
 *
 * `mensagens` aceita as chaves genéricas (`duplicado`, `invalido`) e o NOME do
 * erro levantado pelas funções do módulo (`raise exception 'clinica_…'`): o
 * PostgREST devolve esse nome em `message`, e só a mensagem amigável mapeada
 * sai na resposta — nunca o texto do banco.
 */
export function falhaDoBanco(
  error: { code?: string; message?: string },
  requestId: string,
  mensagens: Partial<Record<string, string>> = {},
): Response {
  const nomeado = error.message ? mensagens[error.message.trim()] : undefined;
  if (error.code === "23505") {
    return fail("state_conflict", nomeado ?? mensagens.duplicado ?? "Já existe um registro com estes dados.", 409, {
      requestId,
    });
  }
  if (error.code === "42501") {
    return fail("forbidden_role", nomeado ?? "Seu papel não permite esta ação.", 403, { requestId });
  }
  if (error.code === "55000") {
    return fail("state_conflict", nomeado ?? "Este registro mudou de situação. Atualize a página.", 409, {
      requestId,
    });
  }
  if (error.code === "23514" || error.code === "23503" || error.code === "22023") {
    return fail("validation_failed", nomeado ?? mensagens.invalido ?? "Dados inválidos para esta operação.", 422, {
      requestId,
    });
  }
  if (error.code === "P0002") {
    return fail("not_found", nomeado ?? "Registro não encontrado.", 404, { requestId });
  }
  return fail("internal_error", "Erro ao gravar. Tente de novo.", 500, { requestId });
}
