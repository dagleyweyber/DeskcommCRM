/**
 * Migração de pacotes — acesso ao banco (servidor). Leitura com o client da
 * SESSÃO (RLS: gerente+ com o módulo); escrita só pelas funções da 0266, que
 * conferem papel, módulo e org de novo.
 */
import { createHash } from "node:crypto";

import type { SupabaseClient } from "@supabase/supabase-js";

import { BUCKET_CONTRATOS } from "@/lib/clinica/contratos/server";
import { rotuloDoContato } from "@/lib/contacts/rotulo-do-contato";

import type { ArquivoGuardado, ArquivoMigracao, ItemMigracao, LoteMigracao, SistemaOrigem, TipoArquivoOrigem } from "./index";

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
  clinica_migracao_arquivo_origem: "Não foi possível copiar um PDF de contrato do sistema de origem. Confira o arquivo e tente de novo.",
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
  arquivo: Record<string, unknown>,
): Promise<Resultado<string>> {
  const { data, error } = await db.rpc("fn_clinica_migracao_preparar", {
    p_org: orgId,
    p_dados: arquivo,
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

// ---------------------------------------------------------------------------
// PDFs originais do sistema de origem → bucket do CRM
// ---------------------------------------------------------------------------

/**
 * Só estes hosts são baixados (lista fechada: o link vem num arquivo subido
 * pelo usuário — sem isto a rota viraria um proxy para qualquer endereço).
 */
const HOSTS_DE_ORIGEM: Record<SistemaOrigem, readonly string[]> = {
  zandu: ["zandu-customers-files.s3.amazonaws.com"],
  uno: [],
};
const MAX_BYTES_PDF = 15 * 1024 * 1024;

async function baixarPdfDeOrigem(sistema: SistemaOrigem, url: string): Promise<Buffer> {
  const u = new URL(url);
  if (u.protocol !== "https:" || !HOSTS_DE_ORIGEM[sistema].includes(u.hostname)) {
    throw new Error("clinica_migracao_arquivo_origem");
  }
  const r = await fetch(u, { redirect: "error", signal: AbortSignal.timeout(30_000) });
  if (!r.ok) throw new Error("clinica_migracao_arquivo_origem");
  const tamanho = Number(r.headers.get("content-length") ?? "0");
  if (tamanho > MAX_BYTES_PDF) throw new Error("clinica_migracao_arquivo_origem");
  const pdf = Buffer.from(await r.arrayBuffer());
  if (pdf.length === 0 || pdf.length > MAX_BYTES_PDF || pdf.subarray(0, 5).toString("latin1") !== "%PDF-") {
    throw new Error("clinica_migracao_arquivo_origem");
  }
  return pdf;
}

/**
 * Copia os PDFs originais dos contratos do arquivo para o bucket `contratos`
 * (`<org>/migracao/<sha256>.pdf`) e devolve o arquivo com `contrato.arquivos`
 * (caminho + sha256) no lugar dos links. Mesmo hash = mesmo objeto (subir de
 * novo não duplica). Qualquer falha recusa o arquivo inteiro: migração pela
 * metade não serve.
 */
export async function guardarArquivosDeOrigem(
  admin: SupabaseClient,
  orgId: string,
  arquivo: ArquivoMigracao,
): Promise<Resultado<Record<string, unknown>>> {
  const guardados = new Map<string, ArquivoGuardado>();
  async function guardar(url: string): Promise<ArquivoGuardado> {
    const ja = guardados.get(url);
    if (ja) return ja;
    const pdf = await baixarPdfDeOrigem(arquivo.sistema, url);
    const sha256 = createHash("sha256").update(pdf).digest("hex");
    const caminho = `${orgId}/migracao/${sha256}.pdf`;
    const { error } = await admin.storage
      .from(BUCKET_CONTRATOS)
      .upload(caminho, pdf, { contentType: "application/pdf", upsert: false });
    if (error && !/exist|duplicate/i.test(error.message)) throw new Error("clinica_migracao_arquivo_origem");
    const g = { caminho, sha256, bytes: pdf.length };
    guardados.set(url, g);
    return g;
  }

  try {
    const itens = [];
    for (const item of arquivo.itens) {
      if (!item.contrato) {
        itens.push(item);
        continue;
      }
      const { arquivos_origem, ...contrato } = item.contrato;
      const arquivos: Partial<Record<TipoArquivoOrigem, ArquivoGuardado>> = {};
      if (arquivos_origem?.assinado_url) arquivos.assinado = await guardar(arquivos_origem.assinado_url);
      if (arquivos_origem?.relatorio_url) arquivos.relatorio = await guardar(arquivos_origem.relatorio_url);
      itens.push({ ...item, contrato: { ...contrato, arquivos } });
    }
    return { ok: true, data: { ...arquivo, itens } };
  } catch {
    return { ok: false, error: { code: "22023", message: "clinica_migracao_arquivo_origem" } };
  }
}

/** Lê do bucket um PDF original guardado pela migração, conferindo org e hash. */
export async function baixarArquivoDeOrigem(
  admin: SupabaseClient,
  orgId: string,
  guardado: ArquivoGuardado,
): Promise<Resultado<Buffer>> {
  if (!guardado.caminho.startsWith(`${orgId}/migracao/`)) {
    return { ok: false, error: { code: "23514", message: "clinica_contrato_pdf_corrompido" } };
  }
  const { data: blob, error } = await admin.storage.from(BUCKET_CONTRATOS).download(guardado.caminho);
  if (error || !blob) return { ok: false, error: { code: "download", message: error?.message ?? "sem_arquivo" } };
  const pdf = Buffer.from(await blob.arrayBuffer());
  if (createHash("sha256").update(pdf).digest("hex") !== guardado.sha256) {
    return { ok: false, error: { code: "23514", message: "clinica_contrato_pdf_corrompido" } };
  }
  return { ok: true, data: pdf };
}
