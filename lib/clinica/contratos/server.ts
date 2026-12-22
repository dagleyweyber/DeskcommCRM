/**
 * Contrato — acesso ao banco, geração do PDF e bucket (servidor).
 *
 * `sb` é o client da SESSÃO (RLS vale; as funções do banco conferem papel e org
 * de novo). `admin` (service role) só toca o bucket `contratos`, que não tem
 * policy para authenticated — e sempre com caminho montado a partir do `orgId`
 * do gate, nunca do corpo do pedido.
 *
 * O CPF é decifrado só aqui, para entrar no PDF. Não vai para tabela, log,
 * audit nem resposta JSON.
 */
import { createHash, randomUUID } from "node:crypto";

import type { SupabaseClient } from "@supabase/supabase-js";

import { decifrarCpf, formatarCpf } from "@/lib/contacts/cpf";
import { rotuloDoContato } from "@/lib/contacts/rotulo-do-contato";
import { ROTULO_FORMA_PAGAMENTO, parcelasDoPagamento, type Venda } from "@/lib/clinica/vendas";
import { lerVenda } from "@/lib/clinica/vendas/server";
import { formatCentsBRL } from "@/lib/money";

import {
  montarBlocos,
  substituirVariaveis,
  variaveisDesconhecidas,
  type Contrato,
  type ModeloContrato,
  type RascunhoContrato,
  type VariavelContrato,
} from "./index";
import { renderizarContratoPdf, type DocumentoContrato, type LinhaItemContrato } from "./pdf";

type Erro = { code?: string; message?: string };
type Resultado<T> = { ok: true; data: T } | { ok: false; error: Erro };

export const BUCKET_CONTRATOS = "contratos";

/** Mensagem para cada erro nomeado das funções da 0230 (lida por `falhaDoBanco`). */
export const MENSAGENS_CONTRATO: Record<string, string> = {
  duplicado: "Já existe um modelo ativo com este nome.",
  clinica_contrato_modelo_nao_encontrado: "Modelo não encontrado.",
  clinica_contrato_sem_rascunho: "Não há rascunho para publicar. Salve o texto primeiro.",
  clinica_versao_publicada_imutavel: "Versão publicada não muda. Salve para abrir uma nova versão.",
  clinica_contrato_versao_invalida: "Escolha um modelo publicado.",
  clinica_contrato_pdf_ausente: "O PDF não foi salvo. Tente gerar de novo.",
  clinica_contrato_hash_invalido: "Falha ao gerar o PDF. Tente de novo.",
  clinica_contrato_ja_enviado: "O contrato já foi enviado ao cliente; não dá para gerar outro por aqui.",
  clinica_contrato_sem_cpf: "O contato não tem CPF legível. Confira o CPF na ficha do contato.",
  clinica_contrato_variavel_desconhecida: "O modelo usa uma variável que não existe. Corrija e publique de novo.",
  clinica_contrato_pdf_corrompido: "O PDF guardado não confere com o registrado. Avise o suporte.",
  clinica_venda_nao_encontrada: "Venda não encontrada.",
  clinica_venda_estado_invalido: "Só dá para gerar contrato de venda aguardando contrato.",
  clinica_sem_permissao: "Seu papel não permite esta ação.",
  clinica_modulo_inativo: "Módulo não contratado.",
};

// ---------------------------------------------------------------------------
// Modelos
// ---------------------------------------------------------------------------

const COLUNAS_MODELO =
  "id, nome, tipo, arquivado_em, created_at, updated_at, versoes:clinica_contrato_modelo_versoes(id, versao, status, corpo, clausula_aceite, publicada_em, updated_at)";

function ordenar(m: ModeloContrato): ModeloContrato {
  return { ...m, versoes: [...(m.versoes ?? [])].sort((a, b) => b.versao - a.versao) };
}

export async function listarModelosContrato(
  sb: SupabaseClient,
  orgId: string,
  opts: { incluirArquivados?: boolean } = {},
): Promise<Resultado<ModeloContrato[]>> {
  let q = sb.from("clinica_contrato_modelos").select(COLUNAS_MODELO).eq("organization_id", orgId).order("nome");
  if (!opts.incluirArquivados) q = q.is("arquivado_em", null);
  const { data, error } = await q;
  if (error) return { ok: false, error };
  return { ok: true, data: ((data ?? []) as unknown as ModeloContrato[]).map(ordenar) };
}

export async function lerModeloContrato(
  sb: SupabaseClient,
  orgId: string,
  id: string,
): Promise<Resultado<ModeloContrato | null>> {
  const { data, error } = await sb
    .from("clinica_contrato_modelos")
    .select(COLUNAS_MODELO)
    .eq("organization_id", orgId)
    .eq("id", id)
    .maybeSingle();
  if (error) return { ok: false, error };
  return { ok: true, data: data ? ordenar(data as unknown as ModeloContrato) : null };
}

export async function salvarRascunhoContrato(
  sb: SupabaseClient,
  orgId: string,
  modeloId: string | null,
  dados: RascunhoContrato,
): Promise<Resultado<{ modelo_id: string; versao_id: string; versao: number }>> {
  const { data, error } = await sb.rpc("fn_clinica_salvar_rascunho_contrato", {
    p_org: orgId,
    p_modelo: modeloId,
    p_dados: dados,
  });
  if (error) return { ok: false, error };
  return { ok: true, data: data as { modelo_id: string; versao_id: string; versao: number } };
}

export async function publicarModeloContrato(
  sb: SupabaseClient,
  orgId: string,
  modeloId: string,
): Promise<Resultado<{ versao_id: string; versao: number }>> {
  const { data, error } = await sb.rpc("fn_clinica_publicar_modelo_contrato", { p_org: orgId, p_modelo: modeloId });
  if (error) return { ok: false, error };
  return { ok: true, data: data as { versao_id: string; versao: number } };
}

export async function arquivarModeloContrato(
  sb: SupabaseClient,
  orgId: string,
  id: string,
  arquivado: boolean,
): Promise<Resultado<boolean>> {
  const { data, error } = await sb
    .from("clinica_contrato_modelos")
    .update({ arquivado_em: arquivado ? new Date().toISOString() : null, updated_at: new Date().toISOString() })
    .eq("organization_id", orgId)
    .eq("id", id)
    .select("id");
  if (error) return { ok: false, error };
  return { ok: true, data: (data ?? []).length > 0 };
}

// ---------------------------------------------------------------------------
// Montagem do documento
// ---------------------------------------------------------------------------

function formatarCnpj(cnpj: string | null): string {
  const d = (cnpj ?? "").replace(/\D/g, "");
  if (d.length !== 14) return cnpj ?? "";
  return `${d.slice(0, 2)}.${d.slice(2, 5)}.${d.slice(5, 8)}/${d.slice(8, 12)}-${d.slice(12)}`;
}

const dataCurta = (isoDia: string) => isoDia.split("-").reverse().join("/");

function dataNoFuso(iso: string | Date, fuso: string, longa = false): string {
  return new Intl.DateTimeFormat(
    "pt-BR",
    longa
      ? { timeZone: fuso, day: "numeric", month: "long", year: "numeric" }
      : { timeZone: fuso, day: "2-digit", month: "2-digit", year: "numeric" },
  ).format(typeof iso === "string" ? new Date(iso) : iso);
}

interface DadosDoContrato {
  cliente: { nome: string; cpf: string; nascimento: string; telefone: string; email: string; cep: string };
  clinica: { razao_social: string; nome_fantasia: string; cnpj: string; fuso: string };
  venda: Pick<Venda, "created_at" | "subtotal_cents" | "desconto_cents" | "total_cents" | "itens" | "pagamentos">;
}

function linhasDeItens(venda: DadosDoContrato["venda"]): LinhaItemContrato[] {
  return venda.itens.map((it) => {
    const snap = it.snapshot as {
      validade_dias?: number;
      itens?: Array<{ servico: string; quantidade: number }>;
    };
    const sessoes = (snap.itens ?? [])
      .map((s) => `${s.quantidade * it.quantidade} sessões de ${s.servico}`)
      .join(" · ");
    return {
      descricao: `${it.tipo === "pacote" ? "Pacote" : "Produto"}: ${it.descricao}`,
      quantidade: it.quantidade,
      detalhe: sessoes,
      validade: it.tipo === "pacote" && snap.validade_dias ? `${snap.validade_dias} dias` : "-",
      total: formatCentsBRL(it.total_cents),
    };
  });
}

function linhasDePagamento(venda: DadosDoContrato["venda"]): string[] {
  if (venda.pagamentos.length === 0) return ["Sem pagamento (valor zero)."];
  return venda.pagamentos.map((p) => {
    const rotulo = ROTULO_FORMA_PAGAMENTO[p.forma];
    if (p.parcelas <= 1) {
      return `${rotulo}: ${formatCentsBRL(p.valor_cents)}${p.primeiro_vencimento ? `, vencimento em ${dataCurta(p.primeiro_vencimento)}` : ""}`;
    }
    const parcelas = parcelasDoPagamento(p.valor_cents, p.parcelas, p.primeiro_vencimento);
    const valores =
      parcelas[0]!.valor_cents === parcelas[1]!.valor_cents
        ? `${p.parcelas}x de ${formatCentsBRL(parcelas[1]!.valor_cents)}`
        : `${p.parcelas}x (1ª de ${formatCentsBRL(parcelas[0]!.valor_cents)} e as demais de ${formatCentsBRL(parcelas[1]!.valor_cents)})`;
    const venc = p.primeiro_vencimento ? `, a 1ª em ${dataCurta(p.primeiro_vencimento)} e as demais mensais` : "";
    return `${rotulo}: ${formatCentsBRL(p.valor_cents)} em ${valores}${venc}`;
  });
}

function montarDocumento(
  dados: DadosDoContrato,
  versao: { corpo: string; clausula_aceite: string; versao: number; modeloNome: string },
  codigo: string,
  previa = false,
): DocumentoContrato {
  const pagamento = linhasDePagamento(dados.venda);
  const itens = linhasDeItens(dados.venda);
  const valores: Record<VariavelContrato, string> = {
    "cliente.nome": dados.cliente.nome,
    "cliente.cpf": dados.cliente.cpf,
    "cliente.nascimento": dados.cliente.nascimento,
    "cliente.telefone": dados.cliente.telefone,
    "cliente.email": dados.cliente.email,
    "cliente.cep": dados.cliente.cep,
    "clinica.razao_social": dados.clinica.razao_social,
    "clinica.nome_fantasia": dados.clinica.nome_fantasia,
    "clinica.cnpj": dados.clinica.cnpj,
    "venda.data": dataNoFuso(dados.venda.created_at, dados.clinica.fuso),
    "venda.subtotal": formatCentsBRL(dados.venda.subtotal_cents),
    "venda.desconto": formatCentsBRL(dados.venda.desconto_cents),
    "venda.total": formatCentsBRL(dados.venda.total_cents),
    // Usadas no meio de uma frase (não sozinhas na linha), viram resumo em texto.
    "venda.itens": itens.map((i) => `${i.descricao} (${i.quantidade}x)`).join("; "),
    "venda.pagamento": pagamento.join("; "),
    "contrato.codigo": codigo,
    "data.hoje": dataNoFuso(new Date(), dados.clinica.fuso, true),
  };
  return {
    codigo,
    modeloNome: versao.modeloNome,
    versao: versao.versao,
    blocos: montarBlocos(versao.corpo, valores),
    itens,
    totais: {
      subtotal: formatCentsBRL(dados.venda.subtotal_cents),
      desconto: dados.venda.desconto_cents > 0 ? formatCentsBRL(dados.venda.desconto_cents) : null,
      total: formatCentsBRL(dados.venda.total_cents),
    },
    pagamento,
    clausula: substituirVariaveis(versao.clausula_aceite, valores),
    previa,
  };
}

// ---------------------------------------------------------------------------
// Prévia (editor) — dados de exemplo, nada é gravado
// ---------------------------------------------------------------------------

const VENDA_EXEMPLO: DadosDoContrato["venda"] = {
  created_at: new Date().toISOString(),
  subtotal_cents: 250000,
  desconto_cents: 25000,
  total_cents: 225000,
  itens: [
    {
      id: "exemplo-1",
      tipo: "pacote",
      pacote_modelo_id: null,
      produto_id: null,
      descricao: "Laser axila + Criolipólise",
      quantidade: 1,
      preco_unitario_cents: 240000,
      subtotal_cents: 240000,
      desconto_cents: 24000,
      total_cents: 216000,
      snapshot: {
        validade_dias: 365,
        itens: [
          { servico: "Laser axila", quantidade: 10 },
          { servico: "Criolipólise", quantidade: 5 },
        ],
      },
      posicao: 0,
    },
    {
      id: "exemplo-2",
      tipo: "produto",
      pacote_modelo_id: null,
      produto_id: null,
      descricao: "Protetor solar FPS 50",
      quantidade: 1,
      preco_unitario_cents: 10000,
      subtotal_cents: 10000,
      desconto_cents: 1000,
      total_cents: 9000,
      snapshot: {},
      posicao: 1,
    },
  ],
  pagamentos: [
    {
      id: "exemplo-p",
      forma: "cartao_credito",
      valor_cents: 225000,
      parcelas: 10,
      primeiro_vencimento: null,
      observacao: null,
      posicao: 0,
    },
  ],
};

export async function previaDoContrato(
  org: { razao_social: string; nome_fantasia: string; cnpj: string | null; fuso: string },
  rascunho: Pick<RascunhoContrato, "corpo" | "clausula_aceite" | "nome">,
): Promise<Buffer> {
  const doc = montarDocumento(
    {
      cliente: {
        nome: "Maria Exemplo da Silva",
        cpf: "000.000.000-00",
        nascimento: "20/05/1990",
        telefone: "+55 84 99999-0000",
        email: "maria@exemplo.com",
        cep: "59600-000",
      },
      clinica: { ...org, cnpj: formatarCnpj(org.cnpj) },
      venda: VENDA_EXEMPLO,
    },
    { corpo: rascunho.corpo, clausula_aceite: rascunho.clausula_aceite, versao: 0, modeloNome: rascunho.nome },
    "EXEMPLO",
    true,
  );
  return renderizarContratoPdf(doc);
}

/** Dados da clínica para o contrato (a org do gate). */
export async function dadosDaClinica(
  sb: SupabaseClient,
  orgId: string,
): Promise<Resultado<{ razao_social: string; nome_fantasia: string; cnpj: string | null; fuso: string }>> {
  const { data, error } = await sb
    .from("organizations")
    .select("legal_name, display_name, cnpj, timezone")
    .eq("id", orgId)
    .maybeSingle();
  if (error) return { ok: false, error };
  const o = data as { legal_name: string; display_name: string; cnpj: string | null; timezone: string } | null;
  if (!o) return { ok: false, error: { code: "P0002", message: "organizacao_nao_encontrada" } };
  return {
    ok: true,
    data: { razao_social: o.legal_name, nome_fantasia: o.display_name, cnpj: o.cnpj, fuso: o.timezone || "America/Sao_Paulo" },
  };
}

// ---------------------------------------------------------------------------
// Gerar o contrato de uma venda
// ---------------------------------------------------------------------------

export async function gerarContrato(
  sb: SupabaseClient,
  admin: SupabaseClient,
  orgId: string,
  vendaId: string,
  versaoId: string,
): Promise<Resultado<{ id: string; pdf_sha256: string }>> {
  const venda = await lerVenda(sb, orgId, vendaId);
  if (!venda.ok) return venda;
  if (!venda.data) return { ok: false, error: { code: "P0002", message: "clinica_venda_nao_encontrada" } };
  if (venda.data.status !== "aguardando_contrato") {
    return { ok: false, error: { code: "55000", message: "clinica_venda_estado_invalido" } };
  }

  const { data: v, error: errVersao } = await sb
    .from("clinica_contrato_modelo_versoes")
    .select("id, versao, corpo, clausula_aceite, status, modelo:clinica_contrato_modelos(nome)")
    .eq("organization_id", orgId)
    .eq("id", versaoId)
    .maybeSingle();
  if (errVersao) return { ok: false, error: errVersao };
  const versao = v as unknown as {
    versao: number;
    corpo: string;
    clausula_aceite: string;
    status: string;
    modelo: { nome: string } | null;
  } | null;
  if (!versao || versao.status !== "publicada") {
    return { ok: false, error: { code: "23514", message: "clinica_contrato_versao_invalida" } };
  }
  if (variaveisDesconhecidas(versao.corpo + "\n" + versao.clausula_aceite).length > 0) {
    return { ok: false, error: { code: "23514", message: "clinica_contrato_variavel_desconhecida" } };
  }

  const { data: c, error: errContato } = await sb
    .from("contacts")
    .select("name, display_name, phone_number, email, birthdate, cpf_encrypted, postal_code")
    .eq("organization_id", orgId)
    .eq("id", venda.data.contact_id)
    .maybeSingle();
  if (errContato) return { ok: false, error: errContato };
  const contato = c as {
    name: string | null;
    display_name: string | null;
    phone_number: string | null;
    email: string | null;
    birthdate: string | null;
    cpf_encrypted: unknown;
    postal_code: string | null;
  } | null;
  if (!contato?.cpf_encrypted || !contato.birthdate) {
    return { ok: false, error: { code: "23514", message: "clinica_contrato_sem_cpf" } };
  }
  let cpf: string;
  try {
    cpf = formatarCpf(decifrarCpf(contato.cpf_encrypted));
  } catch {
    return { ok: false, error: { code: "23514", message: "clinica_contrato_sem_cpf" } };
  }

  const clinica = await dadosDaClinica(sb, orgId);
  if (!clinica.ok) return clinica;

  const contratoId = randomUUID();
  const doc = montarDocumento(
    {
      cliente: {
        // O nome completo pedido na venda (0255) fica em `name`; o rótulo da
        // tela prefere o do WhatsApp (display_name), que costuma vir curto.
        nome: contato.name?.trim() || rotuloDoContato(contato),
        cpf,
        nascimento: dataCurta(contato.birthdate),
        telefone: contato.phone_number ?? "",
        email: contato.email ?? "",
        cep: contato.postal_code ? `${contato.postal_code.slice(0, 5)}-${contato.postal_code.slice(5)}` : "",
      },
      clinica: { ...clinica.data, cnpj: formatarCnpj(clinica.data.cnpj) },
      venda: venda.data,
    },
    { corpo: versao.corpo, clausula_aceite: versao.clausula_aceite, versao: versao.versao, modeloNome: versao.modelo?.nome ?? "Contrato" },
    contratoId.slice(0, 8).toUpperCase(),
  );

  const pdf = await renderizarContratoPdf(doc);
  const sha = createHash("sha256").update(pdf).digest("hex");
  const caminho = `${orgId}/${vendaId}/${sha}.pdf`;

  const { error: errUpload } = await admin.storage
    .from(BUCKET_CONTRATOS)
    .upload(caminho, pdf, { contentType: "application/pdf", upsert: false });
  // Mesmo hash = mesmo arquivo: o objeto já existir não é erro.
  if (errUpload && !/exist|duplicate/i.test(errUpload.message)) {
    return { ok: false, error: { code: "upload", message: errUpload.message } };
  }

  const { error: errReg } = await sb.rpc("fn_clinica_registrar_contrato", {
    p_org: orgId,
    p_venda: vendaId,
    p_contrato: contratoId,
    p_versao: versaoId,
    p_sha256: sha,
    p_bytes: pdf.length,
  });
  if (errReg) return { ok: false, error: errReg };
  return { ok: true, data: { id: contratoId, pdf_sha256: sha } };
}

// ---------------------------------------------------------------------------
// Leitura de contratos e do PDF
// ---------------------------------------------------------------------------

export async function listarContratosDaVenda(
  sb: SupabaseClient,
  orgId: string,
  vendaId: string,
): Promise<Resultado<Contrato[]>> {
  const { data, error } = await sb
    .from("clinica_contratos")
    .select(
      "id, venda_id, status, modelo_versao_id, pdf_sha256, pdf_bytes, created_at, cancelado_em, cancelado_motivo, versao:clinica_contrato_modelo_versoes(versao, modelo:clinica_contrato_modelos(nome))",
    )
    .eq("organization_id", orgId)
    .eq("venda_id", vendaId)
    .order("created_at", { ascending: false });
  if (error) return { ok: false, error };
  const linhas = (data ?? []) as unknown as Array<
    Omit<Contrato, "modelo_nome" | "versao"> & { versao: { versao: number; modelo: { nome: string } | null } | null }
  >;
  return {
    ok: true,
    data: linhas.map(({ versao, ...resto }) => ({
      ...resto,
      versao: versao?.versao ?? null,
      modelo_nome: versao?.modelo?.nome ?? null,
    })),
  };
}

/**
 * Baixa o PDF do contrato e CONFERE o hash (ADR-0006: o Storage não tem object
 * lock; a garantia de integridade é conferir em toda leitura).
 */
export async function baixarPdfDoContrato(
  sb: SupabaseClient,
  admin: SupabaseClient,
  orgId: string,
  contratoId: string,
): Promise<Resultado<{ pdf: Buffer; sha256: string; venda_id: string } | null>> {
  const { data, error } = await sb
    .from("clinica_contratos")
    .select("pdf_path, pdf_sha256, venda_id")
    .eq("organization_id", orgId)
    .eq("id", contratoId)
    .maybeSingle();
  if (error) return { ok: false, error };
  const reg = data as { pdf_path: string; pdf_sha256: string; venda_id: string } | null;
  if (!reg) return { ok: true, data: null };
  if (!reg.pdf_path.startsWith(`${orgId}/`)) {
    return { ok: false, error: { code: "23514", message: "clinica_contrato_pdf_corrompido" } };
  }
  const { data: blob, error: errDl } = await admin.storage.from(BUCKET_CONTRATOS).download(reg.pdf_path);
  if (errDl || !blob) return { ok: false, error: { code: "download", message: errDl?.message ?? "sem_arquivo" } };
  const pdf = Buffer.from(await blob.arrayBuffer());
  const sha = createHash("sha256").update(pdf).digest("hex");
  if (sha !== reg.pdf_sha256) {
    return { ok: false, error: { code: "23514", message: "clinica_contrato_pdf_corrompido" } };
  }
  return { ok: true, data: { pdf, sha256: sha, venda_id: reg.venda_id } };
}
