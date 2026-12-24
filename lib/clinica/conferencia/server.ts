/**
 * Conferência financeira — chamadas ao banco (migration 0261). Toda regra de
 * acesso, transição e auditoria está nas funções do banco; aqui só se chama com
 * a sessão do usuário e se devolve o resultado tipado.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import type { AcaoConferenciaInput, EventoConferencia, Extrato, MembroEquipe, PermissoesConferencia } from "./index";

type Resultado<T> = { ok: true; data: T } | { ok: false; error: { code?: string; message?: string } };

export const MENSAGENS_CONFERENCIA: Record<string, string> = {
  clinica_sem_permissao: "Você não tem acesso a esta ação da conferência.",
  clinica_extrato_periodo_invalido: "Escolha um período de até 92 dias.",
  clinica_conferencia_acao_invalida: "Ação inválida.",
  clinica_conferencia_sem_linhas: "Selecione ao menos uma linha (até 500 por vez).",
  clinica_conferencia_uma_por_vez: "Esta ação é feita em uma linha por vez.",
  clinica_conferencia_texto_obrigatorio: "Escreva o motivo (mínimo 5 caracteres).",
  clinica_conferencia_texto_longo: "Texto muito longo (máximo 1000 caracteres).",
  clinica_conferencia_transicao_invalida: "Esta linha mudou de situação. Atualize a página.",
  clinica_conferencia_nao_encontrada: "Linha não encontrada.",
  clinica_financeiro_nao_e_membro: "Esta pessoa não faz parte da unidade.",
  clinica_modulo_inativo: "Módulo não contratado.",
};

export async function minhasPermissoes(sb: SupabaseClient, orgId: string): Promise<PermissoesConferencia> {
  const { data } = await sb.rpc("fn_clinica_financeiro_minhas_permissoes", { p_org: orgId });
  const p = (data ?? {}) as Partial<PermissoesConferencia>;
  return {
    ver: !!p.ver,
    conferir: !!p.conferir,
    responder: !!p.responder,
    gerenciar_equipe: !!p.gerenciar_equipe,
    financeiro: !!p.financeiro,
  };
}

export async function lerExtrato(sb: SupabaseClient, orgId: string, de: string, ate: string): Promise<Resultado<Extrato>> {
  const { data, error } = await sb.rpc("fn_clinica_extrato_vendas", { p_org: orgId, p_de: de, p_ate: ate });
  if (error) return { ok: false, error };
  return { ok: true, data: data as Extrato };
}

export async function lerHistorico(
  sb: SupabaseClient,
  orgId: string,
  pagamentoId: string,
): Promise<Resultado<EventoConferencia[]>> {
  const { data, error } = await sb.rpc("fn_clinica_conferencia_historico", { p_org: orgId, p_pagamento: pagamentoId });
  if (error) return { ok: false, error };
  return { ok: true, data: (data as EventoConferencia[] | null) ?? [] };
}

export async function executarAcao(
  sb: SupabaseClient,
  orgId: string,
  input: AcaoConferenciaInput,
): Promise<Resultado<{ linhas: number }>> {
  const { data, error } = await sb.rpc("fn_clinica_conferencia_acao", {
    p_org: orgId,
    p_pagamentos: input.acao === "conferir" ? input.pagamentos : [input.pagamento],
    p_acao: input.acao,
    p_texto: input.acao === "conferir" ? (input.referencia ?? null) : input.texto,
  });
  if (error) return { ok: false, error };
  return { ok: true, data: { linhas: Number(data ?? 0) } };
}

export async function lerEquipe(sb: SupabaseClient, orgId: string): Promise<Resultado<MembroEquipe[]>> {
  const { data, error } = await sb.rpc("fn_clinica_financeiro_equipe", { p_org: orgId });
  if (error) return { ok: false, error };
  return { ok: true, data: (data as MembroEquipe[] | null) ?? [] };
}

export async function definirMembroEquipe(
  sb: SupabaseClient,
  orgId: string,
  userId: string,
  financeiro: boolean,
): Promise<Resultado<null>> {
  const { error } = await sb.rpc("fn_clinica_financeiro_membro_definir", {
    p_org: orgId,
    p_user: userId,
    p_financeiro: financeiro,
  });
  if (error) return { ok: false, error };
  return { ok: true, data: null };
}
