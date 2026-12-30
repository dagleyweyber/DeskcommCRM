/**
 * CSV do Financeiro: ler a planilha de importação e gerar as exportações.
 *
 * Funções puras (rodam no navegador e nos testes). A exportação usa `;` e BOM
 * UTF-8 porque é o que o Excel em pt-BR abre direto, com acento e sem juntar
 * colunas — o contador recebe e abre.
 */
import { parseReaisToCents } from "@/lib/money";

import { FORMAS_PAGAMENTO, type FormaPagamento, type LinhaImportacao } from "./index";

type Celula = string | number | null | undefined;

export function paraCsv(linhas: Celula[][]): string {
  const escapar = (v: Celula) => {
    const s = v === null || v === undefined ? "" : String(v);
    return /[;"\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return "﻿" + linhas.map((l) => l.map(escapar).join(";")).join("\r\n");
}

/** Centavos → "1234,56" (sem R$, para o Excel somar). */
export function centsParaPlanilha(cents: number): string {
  return (cents / 100).toFixed(2).replace(".", ",");
}

export function baixarArquivo(nome: string, conteudo: string, tipo = "text/csv;charset=utf-8") {
  const url = URL.createObjectURL(new Blob([conteudo], { type: tipo }));
  const a = document.createElement("a");
  a.href = url;
  a.download = nome;
  a.click();
  URL.revokeObjectURL(url);
}

/** Lê CSV com `;`, `,` ou tab (detectado na 1ª linha), aspas e quebras de linha dentro de aspas. */
export function lerCsv(texto: string): string[][] {
  const t = texto.replace(/^﻿/, "");
  const primeira = t.split(/\r?\n/, 1)[0] ?? "";
  const contar = (c: string) => primeira.split(c).length - 1;
  const sep = [";", "\t", ","].reduce((a, b) => (contar(b) > contar(a) ? b : a), ";");

  const linhas: string[][] = [];
  let linha: string[] = [];
  let campo = "";
  let aspas = false;
  for (let i = 0; i < t.length; i++) {
    const c = t[i]!;
    if (aspas) {
      if (c === '"' && t[i + 1] === '"') {
        campo += '"';
        i++;
      } else if (c === '"') aspas = false;
      else campo += c;
    } else if (c === '"') aspas = true;
    else if (c === sep) {
      linha.push(campo);
      campo = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && t[i + 1] === "\n") i++;
      linha.push(campo);
      if (linha.some((x) => x.trim() !== "")) linhas.push(linha);
      linha = [];
      campo = "";
    } else campo += c;
  }
  linha.push(campo);
  if (linha.some((x) => x.trim() !== "")) linhas.push(linha);
  return linhas;
}

const semAcento = (s: string) =>
  s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().trim();

/** Nomes de coluna aceitos → campo. A planilha do cliente raramente segue o modelo à risca. */
const COLUNAS: Record<string, keyof LinhaImportacao> = {
  data: "data_competencia",
  data_competencia: "data_competencia",
  competencia: "data_competencia",
  tipo: "tipo",
  descricao: "descricao",
  historico: "descricao",
  valor: "valor_cents",
  categoria: "categoria_codigo",
  categoria_codigo: "categoria_codigo",
  codigo: "categoria_codigo",
  conta: "conta_nome",
  forma: "forma_pagamento",
  forma_pagamento: "forma_pagamento",
  beneficiario: "beneficiario",
  fornecedor: "beneficiario",
  status: "status",
  situacao: "status",
  vencimento: "data_vencimento",
  data_vencimento: "data_vencimento",
  pagamento: "data_pagamento",
  data_pagamento: "data_pagamento",
};

export const COLUNAS_MODELO = [
  "data", "tipo", "descricao", "valor", "categoria", "conta",
  "forma", "beneficiario", "status", "vencimento", "pagamento",
];

/** "31/12/2026", "31/12/26" ou "2026-12-31" → "2026-12-31". */
export function lerData(v: string): string | null {
  const s = v.trim();
  if (!s) return null;
  let m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (m) return validarData(+m[1]!, +m[2]!, +m[3]!);
  m = /^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})$/.exec(s);
  if (m) {
    const ano = m[3]!.length === 2 ? 2000 + +m[3]! : +m[3]!;
    return validarData(ano, +m[2]!, +m[1]!);
  }
  return null;
}

function validarData(ano: number, mes: number, dia: number): string | null {
  const d = new Date(Date.UTC(ano, mes - 1, dia));
  if (d.getUTCFullYear() !== ano || d.getUTCMonth() !== mes - 1 || d.getUTCDate() !== dia) return null;
  return d.toISOString().slice(0, 10);
}

const FORMAS_POR_NOME: Record<string, FormaPagamento> = {
  dinheiro: "dinheiro", especie: "dinheiro",
  pix: "pix",
  credito: "cartao_credito", cartao_credito: "cartao_credito", "cartao de credito": "cartao_credito",
  debito: "cartao_debito", cartao_debito: "cartao_debito", "cartao de debito": "cartao_debito",
  boleto: "boleto",
  transferencia: "transferencia", ted: "transferencia", doc: "transferencia",
  link: "link", "link de pagamento": "link",
  outro: "outro",
};

export interface Conversao {
  linhas: LinhaImportacao[];
  /** Número da linha na planilha (contando o cabeçalho como 1). */
  erros: Array<{ linha: number; motivo: string }>;
  colunasIgnoradas: string[];
}

export function converterPlanilha(matriz: string[][]): Conversao {
  const [cabecalho, ...dados] = matriz;
  if (!cabecalho) return { linhas: [], erros: [{ linha: 1, motivo: "Planilha vazia." }], colunasIgnoradas: [] };

  const campos = cabecalho.map((h) => COLUNAS[semAcento(h).replace(/\s+/g, "_")] ?? null);
  const colunasIgnoradas = cabecalho.filter((_, i) => campos[i] === null).map((h) => h.trim()).filter(Boolean);
  for (const obrigatorio of ["data_competencia", "descricao", "valor_cents"] as const) {
    if (!campos.includes(obrigatorio)) {
      return {
        linhas: [],
        erros: [{ linha: 1, motivo: `Falta a coluna obrigatória "${obrigatorio === "valor_cents" ? "valor" : obrigatorio === "descricao" ? "descricao" : "data"}".` }],
        colunasIgnoradas,
      };
    }
  }

  const linhas: LinhaImportacao[] = [];
  const erros: Conversao["erros"] = [];

  dados.forEach((celulas, i) => {
    const numero = i + 2;
    const bruto: Partial<Record<keyof LinhaImportacao, string>> = {};
    campos.forEach((campo, j) => {
      if (campo) bruto[campo] = (celulas[j] ?? "").trim();
    });

    const data = lerData(bruto.data_competencia ?? "");
    if (!data) return erros.push({ linha: numero, motivo: "Data inválida." });

    const valorTexto = (bruto.valor_cents ?? "").replace(/^R\$\s*/i, "");
    const negativo = /^-/.test(valorTexto) || /^\(.*\)$/.test(valorTexto);
    const valor = parseReaisToCents(valorTexto.replace(/^-|^\(|\)$/g, ""));
    if (!valor) return erros.push({ linha: numero, motivo: "Valor inválido ou zero." });

    const tipoTexto = semAcento(bruto.tipo ?? "");
    let tipo: "receita" | "despesa";
    if (["receita", "r", "entrada", "credito", "c"].includes(tipoTexto)) tipo = "receita";
    else if (["despesa", "d", "saida", "debito"].includes(tipoTexto)) tipo = "despesa";
    else if (tipoTexto === "") tipo = negativo ? "despesa" : "receita";
    else return erros.push({ linha: numero, motivo: `Tipo "${bruto.tipo}" não reconhecido (use receita ou despesa).` });

    const descricao = bruto.descricao ?? "";
    if (descricao.length < 3) return erros.push({ linha: numero, motivo: "Descrição com menos de 3 letras." });

    const formaTexto = semAcento(bruto.forma_pagamento ?? "");
    const forma = formaTexto ? (FORMAS_POR_NOME[formaTexto] ?? (FORMAS_PAGAMENTO as readonly string[]).find((f) => f === formaTexto)) : null;
    if (formaTexto && !forma) return erros.push({ linha: numero, motivo: `Forma "${bruto.forma_pagamento}" não reconhecida.` });

    const statusTexto = semAcento(bruto.status ?? "");
    const pagamento = lerData(bruto.data_pagamento ?? "");
    // Sem coluna de situação, histórico importado é o que já aconteceu: pago.
    const status: "pago" | "pendente" =
      statusTexto === "" || ["pago", "paga", "sim", "quitado", "recebido"].includes(statusTexto)
        ? "pago"
        : "pendente";

    linhas.push({
      data_competencia: data,
      tipo,
      descricao: descricao.slice(0, 500),
      valor_cents: valor,
      categoria_codigo: bruto.categoria_codigo || null,
      conta_nome: bruto.conta_nome || null,
      forma_pagamento: (forma as FormaPagamento | null) ?? null,
      beneficiario: bruto.beneficiario?.slice(0, 200) || null,
      status,
      data_vencimento: lerData(bruto.data_vencimento ?? ""),
      data_pagamento: status === "pago" ? (pagamento ?? data) : null,
    });
  });

  return { linhas, erros, colunasIgnoradas };
}
