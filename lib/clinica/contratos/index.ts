/**
 * Contrato da clínica — vocabulário, validação do modelo e leitura do texto.
 * Puro (sem banco, sem PDF): a tela do editor e o servidor usam o mesmo código.
 *
 * O MODELO é texto simples, não HTML (sem risco de injeção; o PDF não renderiza
 * HTML). Uma linha por bloco:
 *   `# Título`  `## Subtítulo`  `- item de lista`  linha em branco = novo parágrafo
 *   `**negrito**` dentro da linha
 *   `{{variavel}}` só da lista VARIAVEIS_CONTRATO — variável desconhecida é recusada
 *   ao salvar (e de novo ao gerar), nunca vira texto cru no contrato.
 *   `{{venda.itens}}` e `{{venda.pagamento}}` sozinhas na linha viram TABELA/LISTA.
 */
import { z } from "zod";

// ---------------------------------------------------------------------------
// Variáveis
// ---------------------------------------------------------------------------

export const VARIAVEIS_CONTRATO = [
  { chave: "cliente.nome", descricao: "Nome do cliente" },
  { chave: "cliente.cpf", descricao: "CPF do cliente (000.000.000-00)" },
  { chave: "cliente.nascimento", descricao: "Data de nascimento" },
  { chave: "cliente.telefone", descricao: "Telefone" },
  { chave: "cliente.email", descricao: "E-mail" },
  { chave: "cliente.cep", descricao: "CEP do cliente (00000-000)" },
  { chave: "clinica.razao_social", descricao: "Razão social da clínica" },
  { chave: "clinica.nome_fantasia", descricao: "Nome fantasia" },
  { chave: "clinica.cnpj", descricao: "CNPJ da clínica" },
  { chave: "venda.data", descricao: "Data da venda" },
  { chave: "venda.subtotal", descricao: "Valor sem desconto (R$)" },
  { chave: "venda.desconto", descricao: "Desconto (R$)" },
  { chave: "venda.total", descricao: "Valor total (R$)" },
  { chave: "venda.itens", descricao: "Tabela com pacotes, sessões por serviço, validade e valores", bloco: true },
  { chave: "venda.pagamento", descricao: "Forma de pagamento e parcelas", bloco: true },
  { chave: "contrato.codigo", descricao: "Código do contrato" },
  { chave: "data.hoje", descricao: "Data de hoje" },
] as const;

export type VariavelContrato = (typeof VARIAVEIS_CONTRATO)[number]["chave"];

const CHAVES = new Set<string>(VARIAVEIS_CONTRATO.map((v) => v.chave));
const RE_VARIAVEL = /\{\{\s*([a-z_.]+)\s*\}\}/g;

/** Variáveis usadas no texto que NÃO estão na lista (deveria ser vazio). */
export function variaveisDesconhecidas(texto: string): string[] {
  const fora = new Set<string>();
  for (const m of texto.matchAll(RE_VARIAVEL)) if (!CHAVES.has(m[1]!)) fora.add(m[1]!);
  // `{{` sem fechar também é erro de digitação que viraria texto cru.
  const semVariaveis = texto.replace(RE_VARIAVEL, "");
  if (semVariaveis.includes("{{") || semVariaveis.includes("}}")) fora.add("{{ … }} mal fechada");
  return [...fora];
}

// ---------------------------------------------------------------------------
// Entrada da API
// ---------------------------------------------------------------------------

export const rascunhoContratoSchema = z
  .object({
    nome: z.string().trim().min(1, "Dê um nome ao modelo.").max(120),
    corpo: z.string().min(1, "Escreva o texto do contrato.").max(100000),
    clausula_aceite: z.string().trim().min(10, "Escreva a cláusula de aceite da assinatura eletrônica.").max(4000),
  })
  .strict()
  .superRefine((d, ctx) => {
    for (const campo of ["corpo", "clausula_aceite"] as const) {
      const fora = variaveisDesconhecidas(d[campo]);
      if (fora.length > 0) {
        ctx.addIssue({ code: "custom", path: [campo], message: `Variável desconhecida: ${fora.join(", ")}` });
      }
    }
  });
export type RascunhoContrato = z.infer<typeof rascunhoContratoSchema>;

export const modeloContratoPatchSchema = z.object({ arquivado: z.boolean() }).strict();
export const gerarContratoSchema = z.object({ versao_id: z.uuid() }).strict();

// ---------------------------------------------------------------------------
// Leitura do texto → blocos (o PDF desenha os blocos)
// ---------------------------------------------------------------------------

export interface Trecho {
  texto: string;
  negrito: boolean;
}

export type Bloco =
  | { tipo: "h1" | "h2" | "p" | "li"; trechos: Trecho[] }
  | { tipo: "itens" }
  | { tipo: "pagamento" };

function trechos(linha: string): Trecho[] {
  const out: Trecho[] = [];
  const partes = linha.split("**");
  partes.forEach((texto, i) => {
    if (texto) out.push({ texto, negrito: i % 2 === 1 });
  });
  return out.length > 0 ? out : [{ texto: "", negrito: false }];
}

/**
 * Texto do modelo + valores → blocos. Variável de bloco sozinha na linha vira
 * tabela/lista; no meio de uma frase vira o resumo em texto (`valores[chave]`).
 */
export function montarBlocos(corpo: string, valores: Partial<Record<VariavelContrato, string>>): Bloco[] {
  const blocos: Bloco[] = [];
  let paragrafo: string[] = [];
  const fecharParagrafo = () => {
    if (paragrafo.length > 0) blocos.push({ tipo: "p", trechos: trechos(paragrafo.join(" ")) });
    paragrafo = [];
  };
  const substituir = (s: string) =>
    s.replace(RE_VARIAVEL, (_, chave: string) => (CHAVES.has(chave) ? (valores[chave as VariavelContrato] ?? "") : ""));

  for (const bruta of corpo.replace(/\r\n?/g, "\n").split("\n")) {
    const linha = bruta.trim();
    if (linha === "") {
      fecharParagrafo();
      continue;
    }
    if (/^\{\{\s*venda\.itens\s*\}\}$/.test(linha)) {
      fecharParagrafo();
      blocos.push({ tipo: "itens" });
      continue;
    }
    if (/^\{\{\s*venda\.pagamento\s*\}\}$/.test(linha)) {
      fecharParagrafo();
      blocos.push({ tipo: "pagamento" });
      continue;
    }
    const titulo = /^(#{1,2})\s+(.*)$/.exec(linha);
    if (titulo) {
      fecharParagrafo();
      blocos.push({ tipo: titulo[1] === "#" ? "h1" : "h2", trechos: trechos(substituir(titulo[2]!)) });
      continue;
    }
    const item = /^[-*]\s+(.*)$/.exec(linha);
    if (item) {
      fecharParagrafo();
      blocos.push({ tipo: "li", trechos: trechos(substituir(item[1]!)) });
      continue;
    }
    paragrafo.push(substituir(linha));
  }
  fecharParagrafo();
  return blocos;
}

/** Substitui as variáveis num texto corrido (a cláusula de aceite). */
export function substituirVariaveis(texto: string, valores: Partial<Record<VariavelContrato, string>>): string {
  return texto.replace(RE_VARIAVEL, (_, chave: string) =>
    CHAVES.has(chave) ? (valores[chave as VariavelContrato] ?? "") : "",
  );
}

// ---------------------------------------------------------------------------
// Vocabulário (pareado com os CHECKs da 0230)
// ---------------------------------------------------------------------------

export const STATUS_CONTRATO = ["gerado", "enviado", "visualizado", "assinado", "expirado", "cancelado"] as const;
export type StatusContrato = (typeof STATUS_CONTRATO)[number];

export const ROTULO_STATUS_CONTRATO: Record<StatusContrato, string> = {
  gerado: "Gerado",
  enviado: "Enviado ao cliente",
  visualizado: "Visto pelo cliente",
  assinado: "Assinado",
  expirado: "Link expirado",
  cancelado: "Cancelado",
};

export const STATUS_VERSAO_CONTRATO = ["rascunho", "publicada"] as const;
export type StatusVersaoContrato = (typeof STATUS_VERSAO_CONTRATO)[number];

/** Pareado com o CHECK de clinica_contrato_eventos.tipo (0230, ampliado na 0231). */
export const TIPOS_EVENTO_CONTRATO = [
  "gerado",
  "cancelado",
  "enviado",
  "envio_falhou",
  "visualizado",
  "codigo_enviado",
  "documento_conferido",
  "confirmacao_solicitada",
  "telefone_confirmado",
  "assinado",
  "copia_enviada",
  "expirado",
] as const;
export type TipoEventoContrato = (typeof TIPOS_EVENTO_CONTRATO)[number];

// ---------------------------------------------------------------------------
// Leitura
// ---------------------------------------------------------------------------

export interface VersaoContrato {
  id: string;
  versao: number;
  status: StatusVersaoContrato;
  corpo: string;
  clausula_aceite: string;
  publicada_em: string | null;
  updated_at: string;
}

export interface ModeloContrato {
  id: string;
  nome: string;
  tipo: "contrato" | "distrato";
  arquivado_em: string | null;
  created_at: string;
  updated_at: string;
  versoes: VersaoContrato[];
}

export interface Contrato {
  id: string;
  venda_id: string;
  status: StatusContrato;
  modelo_versao_id: string;
  modelo_nome: string | null;
  versao: number | null;
  pdf_sha256: string;
  pdf_bytes: number;
  created_at: string;
  cancelado_em: string | null;
  cancelado_motivo: string | null;
}

/** Última versão publicada (a que vale para gerar contrato) e o rascunho, se houver. */
export function versoesDoModelo(m: Pick<ModeloContrato, "versoes">): {
  publicada: VersaoContrato | null;
  rascunho: VersaoContrato | null;
} {
  const publicadas = m.versoes.filter((v) => v.status === "publicada").sort((a, b) => b.versao - a.versao);
  return { publicada: publicadas[0] ?? null, rascunho: m.versoes.find((v) => v.status === "rascunho") ?? null };
}

// ---------------------------------------------------------------------------
// Modelo de exemplo (ponto de partida — REVISAR COM ADVOGADO antes de usar)
// ---------------------------------------------------------------------------

export const CLAUSULA_ACEITE_EXEMPLO =
  "As partes reconhecem como válida a assinatura deste contrato por meio eletrônico, " +
  "nos termos do art. 10, § 2º, da Medida Provisória nº 2.200-2/2001, e concordam que a " +
  "conferência do CPF e da data de nascimento do CONTRATANTE, a mensagem enviada do WhatsApp " +
  "do CONTRATANTE à CONTRATADA com o código de confirmação e o registro de data, hora e " +
  "endereço IP comprovam a autoria e a integridade deste documento.";

export const CORPO_EXEMPLO = `# Contrato de prestação de serviços estéticos

Contrato nº {{contrato.codigo}}

## Partes

**CONTRATADA:** {{clinica.razao_social}}, inscrita no CNPJ sob o nº {{clinica.cnpj}}, com sede em [ENDEREÇO DA CLÍNICA].

**CONTRATANTE:** {{cliente.nome}}, CPF {{cliente.cpf}}, nascido(a) em {{cliente.nascimento}}, telefone {{cliente.telefone}}.

## 1. Objeto

O presente contrato tem por objeto a prestação dos serviços e o fornecimento dos produtos abaixo:

{{venda.itens}}

## 2. Preço e pagamento

O valor total é de {{venda.total}}, pago da seguinte forma:

{{venda.pagamento}}

## 3. Uso das sessões

- As sessões devem ser agendadas com antecedência e utilizadas dentro da validade indicada para cada pacote.
- Cada sessão realizada será confirmada pelo CONTRATANTE.
- A falta sem aviso prévio de [24] horas poderá ser considerada sessão realizada, conforme as regras da clínica.

## 4. Cancelamento

Em caso de desistência, será devolvido o valor pago, descontadas as sessões já realizadas pelo preço unitário deste contrato e a multa de [10]% sobre o saldo.

## 5. Foro

Fica eleito o foro da comarca de [CIDADE/UF] para dirimir questões oriundas deste contrato.

{{data.hoje}}`;
