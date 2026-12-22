/**
 * Rede de franquia — servidor do ADMIN DA PLATAFORMA (service role).
 *
 * Só as rotas /api/v1/admin/redes/* (atrás de `requirePlatformAdmin()`, MFA) usam
 * isto. A escrita passa pelas funções fn_rede_admin_* (0252/0254), que guardam as
 * regras (uma central por rede, uma rede ativa por org, pedido em andamento
 * trava saída e troca de central) — a rota não é a única trava.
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

/**
 * Todas as redes ativas com a central e os franqueados, + as empresas para
 * escolher — com o que ajuda a não escolher a errada: estoque ligado, usuários
 * ativos e se é uma central própria.
 */
export async function listarRedesAdmin(admin: SupabaseClient): Promise<Resultado<{ redes: RedeAdmin[]; orgs: OrgParaRede[] }>> {
  const [redes, membros, orgs, estoque, usuarios] = await Promise.all([
    admin.from("org_networks").select("id, nome, created_at").is("arquivada_em", null).order("nome"),
    admin.from("org_network_members").select("network_id, organization_id, role, joined_at").is("left_at", null),
    admin.from("organizations").select("id, display_name, status, settings").neq("status", "redacted").order("display_name").limit(2000),
    admin.from("organization_modules").select("organization_id").eq("module", "clinica_estoque").eq("status", "active"),
    admin.from("user_organizations").select("organization_id").is("revoked_at", null).limit(20000),
  ]);
  if (redes.error) return { ok: false, error: redes.error };
  if (membros.error) return { ok: false, error: membros.error };
  if (orgs.error) return { ok: false, error: orgs.error };
  if (estoque.error) return { ok: false, error: estoque.error };
  if (usuarios.error) return { ok: false, error: usuarios.error };

  type OrgRow = { id: string; display_name: string; status: string; settings: Record<string, unknown> | null };
  const linhas = (orgs.data ?? []) as OrgRow[];
  const nomes = new Map<string, string>();
  for (const o of linhas) nomes.set(o.id, o.display_name);
  const comEstoque = new Set(((estoque.data ?? []) as Array<{ organization_id: string }>).map((m) => m.organization_id));
  const qtdUsuarios = new Map<string, number>();
  for (const u of (usuarios.data ?? []) as Array<{ organization_id: string }>) {
    qtdUsuarios.set(u.organization_id, (qtdUsuarios.get(u.organization_id) ?? 0) + 1);
  }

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
  const paraEscolher: OrgParaRede[] = linhas.map((o) => ({
    id: o.id,
    nome: o.display_name,
    estoque: comEstoque.has(o.id),
    usuarios: qtdUsuarios.get(o.id) ?? 0,
    central_propria: o.settings?.central_da_rede === true,
    ativa: o.status === "active",
    rede_id: redeDaOrg.get(o.id)?.rede_id ?? null,
    papel: redeDaOrg.get(o.id)?.papel ?? null,
  }));
  return { ok: true, data: { redes: lista, orgs: paraEscolher } };
}

export interface CentralCriada {
  organization_id: string;
  slug: string;
  network_id: string;
}

/** Cria a rede: com empresa existente (0252) ou com central nova (0254, atômico). */
export async function criarRede(
  admin: SupabaseClient,
  input: CriarRedeInput,
  ator: string,
): Promise<Resultado<{ id: string; central_criada: CentralCriada | null }>> {
  if ("franqueadora_id" in input) {
    const inativa = await exigirEmpresaAtiva(admin, input.franqueadora_id);
    if (inativa) return { ok: false, error: inativa };
    const r = await rpc<{ id: string }>(admin, "fn_rede_admin_criar", {
      p_nome: input.nome,
      p_franqueadora: input.franqueadora_id,
      p_ator: ator,
    });
    return r.ok ? { ok: true, data: { id: r.data.id, central_criada: null } } : r;
  }
  const r = await criarCentral(admin, input.nova_central.nome, ator, { rede_nome: input.nome });
  return r.ok ? { ok: true, data: { id: r.data.network_id, central_criada: r.data } } : r;
}

/** Cria a empresa da central + estoque ligado e a põe numa rede nova ou existente. */
export const criarCentral = (
  admin: SupabaseClient,
  nome: string,
  ator: string,
  destino: { rede_nome: string } | { network_id: string; antiga_vira_franqueada: boolean },
) =>
  rpc<CentralCriada>(admin, "fn_rede_admin_criar_central", {
    p_nome_central: nome,
    p_ator: ator,
    p_rede_nome: "rede_nome" in destino ? destino.rede_nome : null,
    p_network: "network_id" in destino ? destino.network_id : null,
    p_antiga_vira_franqueada: "network_id" in destino ? destino.antiga_vira_franqueada : true,
  });

/**
 * Só empresa ATIVA entra na rede (como central ou franqueada). Suspensa/arquivada
 * costuma ser cadastro duplicado ou desativado — a tela já não mostra, e isto
 * barra também a chamada direta à API. Erro 22023 → 422 em `falhaDaRede`.
 */
async function exigirEmpresaAtiva(admin: SupabaseClient, orgId: string): Promise<Erro | null> {
  const { data, error } = await admin.from("organizations").select("status").eq("id", orgId).maybeSingle();
  if (error) return error;
  if (!data) return { code: "P0002", message: "rede_org_nao_encontrada" };
  if ((data as { status: string }).status !== "active") return { code: "22023", message: "rede_org_inativa" };
  return null;
}

export async function trocarCentral(admin: SupabaseClient, redeId: string, orgId: string, ator: string, antigaViraFranqueada: boolean) {
  const inativa = await exigirEmpresaAtiva(admin, orgId);
  if (inativa) return { ok: false, error: inativa } as const;
  return rpc<{ ja_era: boolean; central_anterior: string | null; antiga_ficou?: boolean }>(admin, "fn_rede_admin_trocar_central", {
    p_network: redeId,
    p_nova: orgId,
    p_ator: ator,
    p_antiga_vira_franqueada: antigaViraFranqueada,
  });
}

export const renomearRede = (admin: SupabaseClient, redeId: string, nome: string) =>
  rpc<null>(admin, "fn_rede_admin_renomear", { p_network: redeId, p_nome: nome });

export async function incluirNaRede(admin: SupabaseClient, redeId: string, orgId: string, ator: string, mover: boolean) {
  const inativa = await exigirEmpresaAtiva(admin, orgId);
  if (inativa) return { ok: false, error: inativa } as const;
  return rpc<{ ja_estava: boolean; saiu_de?: string | null }>(admin, "fn_rede_admin_incluir", {
    p_network: redeId,
    p_org: orgId,
    p_ator: ator,
    p_mover: mover,
  });
}

export const tirarDaRede = (admin: SupabaseClient, redeId: string, orgId: string, ator: string) =>
  rpc<null>(admin, "fn_rede_admin_remover", { p_network: redeId, p_org: orgId, p_ator: ator });

/** Mensagem pt-BR do erro do banco (+ o detalhe da pendência quando houver). */
export function mensagemDaRede(error: Erro, mensagens: Record<string, string>): string {
  const base = mensagens[error.message?.trim() ?? ""];
  if (!base) return "Não foi possível gravar. Tente de novo.";
  return error.details && error.message?.trim() === "rede_org_com_pendencia" ? `${base} (${error.details})` : base;
}
