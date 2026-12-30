/**
 * Dar e tirar o perfil Financeiro (migration 0282) — só o admin da plataforma,
 * pela rota /api/v1/admin/redes/[id]/perfil-financeiro.
 *
 * Duas coisas precisam andar juntas: o vínculo no banco (papel `financeiro` em
 * cada unidade da rede) e a marca da conta (`app_metadata.perfil`), que o proxy
 * usa como barreira de perímetro. A ordem é a que FALHA FECHADA:
 *
 *   dar:  conferir elegibilidade → marcar a conta → vincular no banco.
 *         Se o vínculo falhar, a marca volta (a conta não tinha outro papel —
 *         a elegibilidade acabou de conferir —, então nada se perde).
 *   tirar: desvincular no banco → desmarcar a conta só se não sobrou vínculo.
 *         Se desmarcar falhar, a conta fica restrita sem ver nada: fechado.
 *
 * Marca sem vínculo = conta que não vê nada. Vínculo sem marca não acontece
 * nesta ordem — e, se acontecesse, o banco e o requireRole ainda negariam.
 */
import { randomBytes } from "node:crypto";

import type { SupabaseClient } from "@supabase/supabase-js";

import { CLAIM_PERFIL, PAPEL_PERFIL_FINANCEIRO } from "./perfil-financeiro";

export type ErroPerfil =
  | "conta_em_uso"
  | "admin_plataforma"
  | "rede_nao_encontrada"
  | "falha_conta"
  | "falha_banco";

export interface PessoaComPerfil {
  user_id: string;
  email: string;
  nome: string;
  atribuido_em: string;
  unidades: number;
}

export type ResultadoAtribuir =
  | { ok: true; userId: string; contaCriada: boolean; jaTinha: boolean; unidades: number }
  | { ok: false; erro: ErroPerfil; detalhe?: string };

export type ResultadoRevogar =
  | { ok: true; revogado: boolean; restantes: number; contaDesmarcada: boolean }
  | { ok: false; erro: ErroPerfil; detalhe?: string };

/** Senha que ninguém conhece: a pessoa define a dela em "Esqueci minha senha". */
function senhaDescartavel(): string {
  return `${randomBytes(32).toString("base64url")}Aa1!`;
}

async function marcarConta(admin: SupabaseClient, userId: string, marcada: boolean) {
  return admin.auth.admin.updateUserById(userId, {
    app_metadata: { [CLAIM_PERFIL]: marcada ? PAPEL_PERFIL_FINANCEIRO : null },
  });
}

function erroDoBanco(message: string | undefined): ErroPerfil {
  const m = (message ?? "").trim();
  if (m === "perfil_financeiro_conta_em_uso" || m === "perfil_financeiro_exclusivo") return "conta_em_uso";
  if (m === "perfil_financeiro_admin_plataforma") return "admin_plataforma";
  if (m === "perfil_financeiro_rede_nao_encontrada") return "rede_nao_encontrada";
  return "falha_banco";
}

export async function atribuirPerfilFinanceiro(
  admin: SupabaseClient,
  input: { networkId: string; email: string; nome?: string; atorId: string },
): Promise<ResultadoAtribuir> {
  const email = input.email.trim().toLowerCase();

  const { data: conta, error: errConta } = await admin.rpc("fn_perfil_financeiro_conta", { p_email: email });
  if (errConta) return { ok: false, erro: "falha_banco", detalhe: errConta.message };
  const c = conta as { user_id: string | null; bloqueio: "conta_em_uso" | "admin_plataforma" | null };
  if (c.bloqueio) return { ok: false, erro: c.bloqueio };

  let userId = c.user_id;
  let contaCriada = false;
  if (!userId) {
    const { data: criada, error } = await admin.auth.admin.createUser({
      email,
      email_confirm: true,
      password: senhaDescartavel(),
      app_metadata: { [CLAIM_PERFIL]: PAPEL_PERFIL_FINANCEIRO },
      user_metadata: input.nome?.trim() ? { full_name: input.nome.trim() } : {},
    });
    if (error || !criada.user) return { ok: false, erro: "falha_conta", detalhe: error?.message };
    userId = criada.user.id;
    contaCriada = true;
  } else {
    const { error } = await marcarConta(admin, userId, true);
    if (error) return { ok: false, erro: "falha_conta", detalhe: error.message };
  }

  const { data, error } = await admin.rpc("fn_perfil_financeiro_atribuir", {
    p_network: input.networkId,
    p_user: userId,
    p_ator: input.atorId,
  });
  if (error) {
    // Desfaz a marca só se a pessoa não ficou com vínculo do perfil em outra rede.
    const { count } = await admin
      .from("user_organizations")
      .select("id", { count: "exact", head: true })
      .eq("user_id", userId)
      .eq("role", PAPEL_PERFIL_FINANCEIRO)
      .is("revoked_at", null);
    if (!count) await marcarConta(admin, userId, false);
    return { ok: false, erro: erroDoBanco(error.message), detalhe: error.message };
  }

  const r = data as { ja_tinha: boolean; unidades: number };
  return { ok: true, userId, contaCriada, jaTinha: r.ja_tinha, unidades: r.unidades };
}

export async function revogarPerfilFinanceiro(
  admin: SupabaseClient,
  input: { networkId: string; userId: string; atorId: string },
): Promise<ResultadoRevogar> {
  const { data, error } = await admin.rpc("fn_perfil_financeiro_revogar", {
    p_network: input.networkId,
    p_user: input.userId,
    p_ator: input.atorId,
  });
  if (error) return { ok: false, erro: erroDoBanco(error.message), detalhe: error.message };
  const r = data as { revogado: boolean; restantes: number };

  let contaDesmarcada = false;
  if (r.restantes === 0) {
    const { error: errMarca } = await marcarConta(admin, input.userId, false);
    contaDesmarcada = !errMarca;
  }
  return { ok: true, revogado: r.revogado, restantes: r.restantes, contaDesmarcada };
}

export async function pessoasComPerfil(
  admin: SupabaseClient,
  networkId: string,
): Promise<{ ok: true; data: PessoaComPerfil[] } | { ok: false; detalhe: string }> {
  const { data, error } = await admin.rpc("fn_perfil_financeiro_da_rede", { p_network: networkId });
  if (error) return { ok: false, detalhe: error.message };
  return { ok: true, data: (data ?? []) as PessoaComPerfil[] };
}
