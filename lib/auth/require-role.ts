/**
 * Helper ÚNICO de autorização por role nas rotas /api/v1 (spec 13 §4 — G2-01).
 *
 * Resolve o role efetivo do usuário na org ativa e nega com 403 padronizado
 * (`fail("forbidden_role", ...)`). Nenhuma rota deve reimplementar a checagem
 * na mão (comparação com ROLE_RANK direto em rota é proibida — anti-padrão
 * "matriz advisória").
 *
 * Fluxo:
 *  1. `loadAuthUser()` — valida o JWT via `supabase.auth.getUser()` (nunca
 *     `getSession()`); 401 se não autenticado.
 *  2. `resolveActiveOrg()` — org ativa de fonte confiável (cookie validado
 *     contra memberships), NUNCA do body; 403 `forbidden_tenant` se ausente.
 *  3. `rpc fn_user_role_in_org(org)` — role efetivo direto do banco, a MESMA
 *     função SECURITY DEFINER que as policies RLS usam (fonte única de
 *     verdade); falha fechada se membership foi revogado.
 *  4. Rank insuficiente → audit `authz.denied` (fire-and-forget) + 403.
 */
import type { NextResponse } from "next/server";

import { fail, type ApiError } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { papelNoDominio, type DominioDoPerfil } from "@/lib/auth/perfil-financeiro";
import { loadAuthUser, mfaEmDivida, resolveActiveOrg } from "@/lib/auth/server";
import { ROLE_RANK, type ActiveOrg, type AuthUser, type Role } from "@/lib/auth/types";
import { createClient } from "@/lib/supabase/server";

export type RoleCheck =
  | { ok: true; user: AuthUser; org: ActiveOrg }
  | { ok: false; response: NextResponse<ApiError> };

interface RequireRoleOpts {
  /** Correlaciona a resposta e o audit com o X-Request-Id da rota. */
  requestId?: string;
  /** resource_type gravado no audit `authz.denied` (ex.: "api_tokens"). */
  resource?: string;
  /** Platform admin (role transversal) bypassa o rank do tenant. */
  allowPlatformAdmin?: boolean;
  /**
   * Override da org onde o role é resolvido (default: org ativa do cookie).
   * Use quando a autorização é sobre a org do RECURSO (ex.: LGPD anonymize —
   * admin na org do CONTATO), resolvida de fonte confiável (query RLS-scoped),
   * NUNCA do body. O role vem de `fn_user_role_in_org(p_org)` nessa org.
   */
  organizationId?: string;
  /**
   * Domínio da rota (só os gates dos módulos passam). O perfil Financeiro
   * (0282) tem rank 0 e é negado em todo o CRM; dentro do domínio declarado
   * ele vale o papel de `PAPEL_DO_PERFIL_NO_DOMINIO`. Outros papéis: sem efeito.
   */
  dominio?: DominioDoPerfil;
}

/**
 * Gate de rota: `const authz = await requireRole("manager", { requestId });`
 * `if (!authz.ok) return authz.response;`
 */
export async function requireRole(min: Role, opts: RequireRoleOpts = {}): Promise<RoleCheck> {
  const { requestId, resource, allowPlatformAdmin = false, organizationId, dominio } = opts;

  const user = await loadAuthUser();
  if (!user) {
    return { ok: false, response: fail("unauthenticated", "Auth required.", 401, { requestId }) };
  }

  let org: ActiveOrg | null;
  if (organizationId) {
    const membership = user.organizations.find((o) => o.organization_id === organizationId);
    org = membership
      ? {
          orgId: membership.organization_id,
          name: membership.organization_name,
          role: membership.role,
        }
      : allowPlatformAdmin && user.is_platform_admin
        ? { orgId: organizationId, name: "—", role: "viewer" }
        : null;
  } else {
    org = await resolveActiveOrg(user);
  }
  if (!org) {
    return {
      ok: false,
      response: fail("forbidden_tenant", "Sem organização ativa.", 403, { requestId }),
    };
  }

  if (allowPlatformAdmin && user.is_platform_admin) {
    return { ok: true, user, org };
  }

  // Role efetivo do banco (não do snapshot do cookie/membership em memória) —
  // EXCETO em impersonate: fn_user_role_in_org() olha user_organizations, e o
  // admin de plataforma nunca tem linha lá pro tenant do cliente. Nesse caso
  // o role já veio verificado de resolveActiveOrg() (cookie assinado +
  // platformAdminId conferido), e é exatamente o que a RLS já concede sem
  // condição via fn_is_platform_admin() — re-derivar do banco aqui só
  // devolveria "sem papel nenhum" e quebraria a feature.
  let effectiveRole: Role | null;
  if (org.viaImpersonate) {
    effectiveRole = org.role;
  } else {
    const supabase = await createClient();
    const { data, error } = await supabase.rpc("fn_user_role_in_org", {
      p_org: org.orgId,
    });
    if (error) {
      return { ok: false, response: fail("internal_error", error.message, 500, { requestId }) };
    }
    effectiveRole = data as Role | null;
  }
  // A política de MFA olha o papel REAL (o perfil financeiro exige MFA em
  // qualquer rota); a autorização olha o papel traduzido para o domínio.
  const papelReal = effectiveRole;
  if (effectiveRole) effectiveRole = papelNoDominio(effectiveRole, dominio);

  const rank = effectiveRole ? (ROLE_RANK[effectiveRole] ?? 0) : 0;

  // MFA como política de SESSÃO, não só de cadastro.
  //
  // O gate de MFA vivia em `app/app/layout.tsx`, e layout não roda em rota de
  // API: uma sessão `aal1` de admin com TOTP cadastrado chamava direto as 33
  // rotas gateadas por `requireRole("admin")` — criar token de API (plaintext
  // mostrado uma vez), convidar membro, LGPD anonymize, publicar agente,
  // credenciais. Pior, o layout perguntava a coisa errada: `isMfaEnrolled()` é
  // "tem fator", não "provou o fator agora".
  //
  // Fica DEPOIS do rank e ANTES do retorno de sucesso, de propósito: quem não
  // tem papel suficiente continua levando 403 por falta de papel, sem que a
  // resposta revele o estado de MFA de quem nem chegaria lá.
  if (rank >= ROLE_RANK[min] && (await mfaEmDivida(papelReal ?? undefined, user.is_platform_admin, user.mfa_totp_verificado))) {
    void audit({
      action: "authz.denied",
      actorUserId: user.id,
      organizationId: org.orgId,
      resourceType: resource ?? null,
      requestId,
      metadata: { reason: "mfa_required", effective_role: effectiveRole ?? null },
    });
    return {
      ok: false,
      response: fail(
        "mfa_required",
        "Esta sessão precisa da verificação em duas etapas. Entre novamente com o código do aplicativo.",
        403,
        { requestId },
      ),
    };
  }

  if (rank < ROLE_RANK[min]) {
    // Fire-and-forget: falha de audit alerta, não bloqueia o 403.
    void audit({
      action: "authz.denied",
      actorUserId: user.id,
      organizationId: org.orgId,
      resourceType: resource ?? null,
      requestId,
      metadata: { required_role: min, effective_role: effectiveRole ?? null },
    });
    return {
      ok: false,
      response: fail("forbidden_role", `Permissão insuficiente. Requer role >= ${min}.`, 403, {
        requestId,
      }),
    };
  }

  return { ok: true, user, org: { ...org, role: effectiveRole as Role } };
}
