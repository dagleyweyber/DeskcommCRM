/**
 * Rede de franquia — servidor do ADMIN DA PLATAFORMA (service role).
 *
 * Só as rotas /api/v1/admin/redes/* (atrás de `requirePlatformAdmin()`, MFA) usam
 * isto. A escrita passa pelas funções fn_rede_admin_* da 0252, que guardam as
 * regras (uma central por rede, uma rede ativa por org, pedido em andamento
 * trava a saída) — a rota não é a única trava.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import type { CriarRedeInput, MembroDaRede, OrgParaRede, PapelNaRede, RedeAdmin } from "./index";

type Erro = { code?: string; message?: string; details?: string };
type Resultado<T> = { ok: true; data: T } | { ok: false; error: Erro };

async function rpc<T>(sb: SupabaseClient, fn: string, args: Record<string, unknown>): Promise<Resultado<T>> {
  const { data, error } = await sb.rpc(fn, args);
  if (error) return { ok: false, error };
  return { ok: true, data: data as T };
}

/** Todas as redes ativas com a central e os franqueados, + as orgs para escolher. */
export async function listarRedesAdmin(admin: SupabaseClient): Promise<Resultado<{ redes: RedeAdmin[]; orgs: OrgParaRede[] }>> {
  const [redes, membros, orgs] = await Promise.all([
    admin.from("org_networks").select("id, nome, created_at").is("arquivada_em", null).order("nome"),
    admin.from("org_network_members").select("network_id, organization_id, role, joined_at").is("left_at", null),
    admin.from("organizations").select("id, display_name, status").neq("status", "redacted").order("display_name").limit(2000),
  ]);
  if (redes.error) return { ok: false, error: redes.error };
  if (membros.error) return { ok: false, error: membros.error };
  if (orgs.error) return { ok: false, error: orgs.error };

  const nomes = new Map<string, string>();
  for (const o of (orgs.data ?? []) as Array<{ id: string; display_name: string }>) nomes.set(o.id, o.display_name);

  const porRede = new Map<string, MembroDaRede[]>();
  const redeDaOrg = new Map<string, { rede_id: string; papel: PapelNaRede }>();
  for (const m of (membros.data ?? []) as Array<{ network_id: string; organization_id: string; role: PapelNaRede; joined_at: string }>) {
    const lista = porRede.get(m.network_id) ?? [];
    lista.push({ organization_id: m.organization_id, nome: nomes.get(m.organization_id) ?? "—", papel: m.role, desde: m.joined_at });
    porRede.set(m.network_id, lista);
    redeDaOrg.set(m.organization_id, { rede_id: m.network_id, papel: m.role });
  }

  const lista: RedeAdmin[] = ((redes.data ?? []) as Array<{ id: string; nome: string; created_at: string }>).map((r) => {
    const ms = porRede.get(r.id) ?? [];
    return {
      ...r,
      central: ms.find((m) => m.papel === "franchisor") ?? null,
      franqueados: ms.filter((m) => m.papel === "franchisee").sort((a, b) => a.nome.localeCompare(b.nome, "pt-BR")),
    };
  });
  const paraEscolher: OrgParaRede[] = ((orgs.data ?? []) as Array<{ id: string; display_name: string }>).map((o) => ({
    id: o.id,
    nome: o.display_name,
    rede_id: redeDaOrg.get(o.id)?.rede_id ?? null,
    papel: redeDaOrg.get(o.id)?.papel ?? null,
  }));
  return { ok: true, data: { redes: lista, orgs: paraEscolher } };
}

export const criarRede = (admin: SupabaseClient, input: CriarRedeInput, ator: string) =>
  rpc<{ id: string }>(admin, "fn_rede_admin_criar", { p_nome: input.nome, p_franqueadora: input.franqueadora_id, p_ator: ator });

export const renomearRede = (admin: SupabaseClient, redeId: string, nome: string) =>
  rpc<null>(admin, "fn_rede_admin_renomear", { p_network: redeId, p_nome: nome });

export const incluirNaRede = (admin: SupabaseClient, redeId: string, orgId: string, ator: string, mover: boolean) =>
  rpc<{ ja_estava: boolean; saiu_de?: string | null }>(admin, "fn_rede_admin_incluir", {
    p_network: redeId,
    p_org: orgId,
    p_ator: ator,
    p_mover: mover,
  });

export const tirarDaRede = (admin: SupabaseClient, redeId: string, orgId: string, ator: string) =>
  rpc<null>(admin, "fn_rede_admin_remover", { p_network: redeId, p_org: orgId, p_ator: ator });

/** Mensagem pt-BR do erro do banco (+ o detalhe da pendência quando houver). */
export function mensagemDaRede(error: Erro, mensagens: Record<string, string>): string {
  const base = mensagens[error.message?.trim() ?? ""];
  if (!base) return "Não foi possível gravar. Tente de novo.";
  return error.details && error.message?.trim() === "rede_org_com_pendencia" ? `${base} (${error.details})` : base;
}
