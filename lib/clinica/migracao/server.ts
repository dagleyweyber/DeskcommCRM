/**
 * Migração de pacotes — acesso ao banco (servidor). Leitura com o client da
 * SESSÃO (RLS: gerente+ com o módulo); escrita só pelas funções da 0266, que
 * conferem papel, módulo e org de novo.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { rotuloDoContato } from "@/lib/contacts/rotulo-do-contato";

import type { ArquivoMigracao, ItemMigracao, LoteMigracao } from "./index";

export { renderizarContratoMigradoPdf } from "./pdf";

type Erro = { code?: string; message?: string };
type Resultado<T> = { ok: true; data: T } | { ok: false; error: Erro };

export const MENSAGENS_MIGRACAO: Record<string, string> = {
  clinica_migracao_arquivo_invalido: "Arquivo de migração inválido.",
  clinica_migracao_lote_nao_encontrado: "Migração não encontrada.",
  clinica_migracao_item_nao_encontrado: "Item não encontrado ou já gravado.",
  clinica_migracao_lote_estado_invalido: "Esta migração mudou de situação. Atualize a página.",
  clinica_migracao_contato_invalido: "Contato inválido para esta clínica.",
  clinica_migracao_pacote_em_uso:
    "Não dá para desfazer: algum pacote desta migração já foi usado no CRM (sessão, ajuste ou congelamento).",
  clinica_motivo_obrigatorio: "Escreva o motivo (mínimo 5 caracteres).",
  clinica_sem_permissao: "Seu papel não permite esta ação.",
  clinica_modulo_inativo: "Módulo não contratado.",
};

const COLUNAS_LOTE =
  "id, sistema, status, arquivo_nome, capturado_em, validade_meses, totais_origem, created_at, gravado_em, desfeito_em, desfeito_motivo";

type LinhaItem = {
  id: string;
  posicao: number;
  origem_ref: string;
  cliente: ItemMigracao["cliente"];
  pacote: ItemMigracao["pacote"];
  contrato: ItemMigracao["contrato"];
  contact_id: string | null;
  contato_por: ItemMigracao["contato_por"];
  bloqueios: string[];
  avisos: string[];
  pacote_id: string | null;
  contacts: { name: string | null; display_name: string | null; phone_number: string | null } | null;
};

function contarItens(itens: Pick<LinhaItem, "bloqueios" | "pacote_id">[]) {
  return {
    itens_total: itens.length,
    itens_gravados: itens.filter((i) => i.pacote_id).length,
    itens_bloqueados: itens.filter((i) => !i.pacote_id && i.bloqueios.length > 0).length,
    itens_prontos: itens.filter((i) => !i.pacote_id && i.bloqueios.length === 0).length,
  };
}

export async function listarLotes(db: SupabaseClient, orgId: string): Promise<Resultado<LoteMigracao[]>> {
  const { data, error } = await db
    .from("clinica_migracao_lotes")
    .select(`${COLUNAS_LOTE}, clinica_migracao_itens(bloqueios, pacote_id)`)
    .eq("organization_id", orgId)
    .order("created_at", { ascending: false })
    .limit(100);
  if (error) return { ok: false, error };
  return {
    ok: true,
    data: (data ?? []).map((l) => {
      const { clinica_migracao_itens: itens, ...lote } = l as unknown as LoteMigracao & {
        clinica_migracao_itens: Pick<LinhaItem, "bloqueios" | "pacote_id">[];
      };
      return { ...lote, ...contarItens(itens ?? []) };
    }),
  };
}

export async function lerLote(
  db: SupabaseClient,
  orgId: string,
  loteId: string,
): Promise<Resultado<{ lote: LoteMigracao; itens: ItemMigracao[] } | null>> {
  const { data: lote, error } = await db
    .from("clinica_migracao_lotes")
    .select(COLUNAS_LOTE)
    .eq("organization_id", orgId)
    .eq("id", loteId)
    .maybeSingle();
  if (error) return { ok: false, error };
  if (!lote) return { ok: true, data: null };

  const { data: linhas, error: e2 } = await db
    .from("clinica_migracao_itens")
    .select(
      "id, posicao, origem_ref, cliente, pacote, contrato, contact_id, contato_por, bloqueios, avisos, pacote_id, contacts(name, display_name, phone_number)",
    )
    .eq("lote_id", loteId)
    .order("posicao")
    .limit(5000);
  if (e2) return { ok: false, error: e2 };

  const itens = ((linhas ?? []) as unknown as LinhaItem[]).map(({ contacts, ...i }) => ({
    ...i,
    contato_nome: contacts ? rotuloDoContato(contacts) : null,
    contato_telefone: contacts?.phone_number ?? null,
  }));
  return { ok: true, data: { lote: { ...(lote as unknown as LoteMigracao), ...contarItens(itens) }, itens } };
}

export async function prepararLote(
  db: SupabaseClient,
  orgId: string,
  arquivo: ArquivoMigracao,
  arquivoNome: string,
): Promise<Resultado<string>> {
  const { data, error } = await db.rpc("fn_clinica_migracao_preparar", {
    p_org: orgId,
    p_dados: { ...arquivo, arquivo_nome: arquivo.arquivo_nome ?? arquivoNome },
  });
  if (error) return { ok: false, error };
  return { ok: true, data: data as string };
}

export async function definirContato(
  db: SupabaseClient,
  orgId: string,
  itemId: string,
  contatoId: string,
): Promise<Resultado<null>> {
  const { error } = await db.rpc("fn_clinica_migracao_definir_contato", {
    p_org: orgId,
    p_item: itemId,
    p_contato: contatoId,
  });
  if (error) return { ok: false, error };
  return { ok: true, data: null };
}

export async function gravarLote(
  db: SupabaseClient,
  orgId: string,
  loteId: string,
): Promise<Resultado<{ gravados: number; pulados: number; sessoes: number }>> {
  const { data, error } = await db.rpc("fn_clinica_migracao_gravar", { p_org: orgId, p_lote: loteId });
  if (error) return { ok: false, error };
  return { ok: true, data: data as { gravados: number; pulados: number; sessoes: number } };
}

export async function desfazerLote(
  db: SupabaseClient,
  orgId: string,
  loteId: string,
  motivo: string,
): Promise<Resultado<{ cancelados: number }>> {
  const { data, error } = await db.rpc("fn_clinica_migracao_desfazer", {
    p_org: orgId,
    p_lote: loteId,
    p_motivo: motivo,
  });
  if (error) return { ok: false, error };
  return { ok: true, data: data as { cancelados: number } };
}

/** Cópia congelada do pacote migrado (cliente, pacote e contrato de origem). */
export async function lerSnapshotMigrado(
  db: SupabaseClient,
  orgId: string,
  pacoteId: string,
): Promise<Resultado<{ nome: string; created_at: string; snapshot: Record<string, unknown> } | null>> {
  const { data, error } = await db
    .from("clinica_pacotes_cliente")
    .select("nome, origem, created_at, snapshot")
    .eq("organization_id", orgId)
    .eq("id", pacoteId)
    .maybeSingle();
  if (error) return { ok: false, error };
  if (!data || data.origem !== "migracao") return { ok: true, data: null };
  return {
    ok: true,
    data: {
      nome: data.nome as string,
      created_at: data.created_at as string,
      snapshot: data.snapshot as Record<string, unknown>,
    },
  };
}
