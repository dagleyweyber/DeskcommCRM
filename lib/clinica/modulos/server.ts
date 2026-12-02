/**
 * Gate de servidor dos módulos Clínica (ADR-0003, travas 2 e 4).
 *
 * - `requireModule()`  — rotas `/api/v1/clinica/*`, DEPOIS de `requireRole()`.
 *   Sem módulo: 404, para não revelar a existência do recurso.
 * - `modulosAtivosDaOrg()` — o layout do app usa para a navegação (trava 3).
 * - `orgsComModulo()` — handlers e crons começam por aqui (trava 4): org sem o
 *   módulo não custa nenhuma query.
 *
 * A trava 1 (banco) é `fn_org_has_module()` nas policies; esta camada não a
 * substitui, só devolve um erro limpo antes de chegar lá.
 */
import type { NextResponse } from "next/server";

import { fail, type ApiError } from "@/lib/api/wrappers";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";

import { isModuloClinica, type ModuloClinica } from "./index";

export type ModuleCheck = { ok: true } | { ok: false; response: NextResponse<ApiError> };

/**
 * `const mod = await requireModule(authz.org.orgId, "clinica_pacotes", { requestId });`
 * `if (!mod.ok) return mod.response;`
 *
 * Pergunta ao banco com a sessão de QUEM CHAMA: a mesma função que as policies
 * usam, então a resposta da API e a da RLS não divergem.
 */
export async function requireModule(
  orgId: string,
  modulo: ModuloClinica | readonly ModuloClinica[],
  opts: { requestId?: string } = {},
): Promise<ModuleCheck> {
  // Lista = basta UM dos módulos (ex.: produtos servem a Pacotes e a Estoque).
  const modulos: readonly ModuloClinica[] = typeof modulo === "string" ? [modulo] : modulo;
  const supabase = await createClient();
  for (const m of modulos) {
    const { data, error } = await supabase.rpc("fn_org_has_module", {
      p_org: orgId,
      p_module: m,
    });
    if (error) {
      return {
        ok: false,
        response: fail("internal_error", "Não foi possível verificar o módulo.", 500, {
          requestId: opts.requestId,
        }),
      };
    }
    if (data === true) return { ok: true };
  }
  return {
    ok: false,
    response: fail("not_found", "Recurso não encontrado.", 404, { requestId: opts.requestId }),
  };
}

/**
 * Módulos ativos de uma org, para a navegação. `orgId` tem de vir de fonte
 * confiável (org ativa já validada), nunca do body.
 *
 * Falha FECHADA: qualquer erro (inclusive tabela ainda inexistente, se a imagem
 * subir antes da migration) devolve lista vazia — o app segue como sempre foi.
 */
export async function modulosAtivosDaOrg(orgId: string): Promise<ModuloClinica[]> {
  const admin = createAdminClient();
  const { data, error } = await admin
    .from("organization_modules")
    .select("module")
    .eq("organization_id", orgId)
    .eq("status", "active");
  if (error || !data) return [];
  return data.map((r: { module: unknown }) => r.module).filter(isModuloClinica);
}

/** Orgs com o módulo ativo — ponto de partida de todo job do módulo. */
export async function orgsComModulo(modulo: ModuloClinica): Promise<string[]> {
  const admin = createAdminClient();
  const { data, error } = await admin
    .from("organization_modules")
    .select("organization_id")
    .eq("module", modulo)
    .eq("status", "active");
  if (error || !data) return [];
  return data.map((r: { organization_id: string }) => r.organization_id);
}
