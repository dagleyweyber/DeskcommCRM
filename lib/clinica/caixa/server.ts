/**
 * Caixa diário — leitura e escrita no banco (migration 0260). Toda regra está
 * nas funções do banco; aqui só se chama com a sessão do usuário e se devolve
 * o resultado tipado.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import type { AbrirCaixaInput, DiaDoCaixa, FecharCaixaInput, MovimentoCaixaInput } from "./index";

type Resultado<T> = { ok: true; data: T } | { ok: false; error: { code?: string; message?: string } };

/** Erros nomeados das funções → texto para a pessoa (via `falhaDoBanco`). */
export const MENSAGENS_CAIXA: Record<string, string> = {
  clinica_caixa_anterior_aberto: "Um caixa de dia anterior ficou aberto. Feche ele antes de abrir o de hoje.",
  clinica_caixa_abertura_obrigatoria: "Informe quanto dinheiro tem na gaveta para abrir o primeiro caixa.",
  clinica_caixa_nao_encontrado: "Caixa não encontrado.",
  clinica_caixa_fechado: "Este caixa já foi fechado. Peça ao gerente para reabrir.",
  clinica_caixa_ja_aberto: "Este caixa já está aberto.",
  clinica_caixa_movimento_invalido: "Tipo de lançamento inválido.",
  clinica_caixa_movimento_nao_encontrado: "Lançamento não encontrado.",
  clinica_caixa_valor_invalido: "Valor inválido.",
  clinica_caixa_sangria_incompleta: "Na sangria, informe quem retirou e o destino do dinheiro.",
  clinica_caixa_saida_sem_descricao: "Diga para que foi a saída.",
  clinica_caixa_justificativa_obrigatoria: "O valor contado não bate com o esperado: escreva o motivo da diferença.",
  clinica_caixa_motivo_obrigatorio: "Escreva o motivo da reabertura (mínimo 5 caracteres).",
  clinica_caixa_tem_posterior: "Só dá para reabrir o último caixa — o dia seguinte já abriu com este valor.",
  clinica_sem_permissao: "Seu papel não permite esta ação no caixa.",
  clinica_modulo_inativo: "Módulo não contratado.",
};

/** O dia do caixa numa ida ao banco (`p_data` ausente = hoje na unidade). */
export async function lerDiaDoCaixa(
  sb: SupabaseClient,
  orgId: string,
  data?: string,
): Promise<Resultado<DiaDoCaixa | null>> {
  const { data: d, error } = await sb.rpc("fn_clinica_caixa_dia", { p_org: orgId, p_data: data ?? null });
  if (error) return { ok: false, error };
  return { ok: true, data: (d as DiaDoCaixa | null) ?? null };
}

export async function abrirCaixa(
  sb: SupabaseClient,
  orgId: string,
  input: AbrirCaixaInput,
): Promise<Resultado<{ id: string; data: string; ja_existia: boolean; abertura_cents?: number }>> {
  const { data, error } = await sb.rpc("fn_clinica_caixa_abrir", {
    p_org: orgId,
    p_abertura_cents: input.abertura_cents ?? null,
  });
  if (error) return { ok: false, error };
  return { ok: true, data: data as { id: string; data: string; ja_existia: boolean; abertura_cents?: number } };
}

export async function lancarMovimento(
  sb: SupabaseClient,
  orgId: string,
  caixaId: string,
  input: MovimentoCaixaInput,
): Promise<Resultado<{ id: string }>> {
  const { data, error } = await sb.rpc("fn_clinica_caixa_movimentar", {
    p_org: orgId,
    p_caixa: caixaId,
    p_tipo: input.tipo,
    p_valor_cents: input.valor_cents,
    p_descricao: input.descricao ?? null,
    p_responsavel: input.tipo === "sangria" ? input.responsavel : null,
    p_destino: input.tipo === "sangria" ? input.destino : null,
  });
  if (error) return { ok: false, error };
  return { ok: true, data: { id: data as string } };
}

export async function excluirMovimento(
  sb: SupabaseClient,
  orgId: string,
  movimentoId: string,
): Promise<Resultado<null>> {
  const { error } = await sb.rpc("fn_clinica_caixa_movimento_excluir", { p_org: orgId, p_movimento: movimentoId });
  if (error) return { ok: false, error };
  return { ok: true, data: null };
}

export async function fecharCaixa(
  sb: SupabaseClient,
  orgId: string,
  caixaId: string,
  input: FecharCaixaInput,
): Promise<Resultado<{ id: string; data: string; esperado_cents: number; contado_cents: number; diferenca_cents: number }>> {
  const { data, error } = await sb.rpc("fn_clinica_caixa_fechar", {
    p_org: orgId,
    p_caixa: caixaId,
    p_contado_cents: input.contado_cents,
    p_justificativa: input.justificativa ?? null,
  });
  if (error) return { ok: false, error };
  return {
    ok: true,
    data: data as { id: string; data: string; esperado_cents: number; contado_cents: number; diferenca_cents: number },
  };
}

export async function reabrirCaixa(
  sb: SupabaseClient,
  orgId: string,
  caixaId: string,
  motivo: string,
): Promise<Resultado<null>> {
  const { error } = await sb.rpc("fn_clinica_caixa_reabrir", { p_org: orgId, p_caixa: caixaId, p_motivo: motivo });
  if (error) return { ok: false, error };
  return { ok: true, data: null };
}
