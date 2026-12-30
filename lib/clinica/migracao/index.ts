/**
 * Migração de pacotes de outro sistema (Zandu, Uno) — formato do arquivo,
 * tipos e textos (migration 0266). Puro: roda no cliente e no servidor.
 *
 * Fluxo: o extrator (script lido na aba do sistema de origem, só GET) gera o
 * arquivo `deskcomm.migracao.v1`; o gerente sobe o arquivo; o banco casa
 * contato (celular) e serviço (nome) e confere o saldo; a tela mostra
 * bloqueios e avisos; o gerente grava; se preciso, desfaz (cancela os pacotes,
 * só se ninguém usou). O CRM nunca guarda credencial do sistema de origem.
 */
import { z } from "zod";

export const FORMATO_MIGRACAO = "deskcomm.migracao.v1" as const;
export type SistemaOrigem = "zandu" | "uno";
export type StatusLote = "conferencia" | "gravado" | "desfeito";

const inteiro = z.number().int().min(-100_000).max(100_000);
const quando = z.string().min(10).max(40).refine((s) => !Number.isNaN(Date.parse(s)), "data inválida");

const servicoSchema = z.object({
  servico: z.string().trim().min(1).max(200),
  comprado: inteiro.min(1),
  ajustes: inteiro.default(0),
  consumido: inteiro.min(0).default(0),
  agendado: inteiro.min(0).default(0),
  a_agendar: inteiro.min(0).default(0),
  valor_unitario_cents: z.number().int().min(0).max(100_000_000).optional(),
  origem_ref: z.string().max(200).optional(),
});

const contratoSchema = z.object({
  titulo: z.string().trim().min(1).max(300),
  criado_em: quando.nullable().optional(),
  origem_ref: z.string().max(200).optional(),
  texto: z.string().max(200_000),
  assinatura: z
    .object({
      assinado_em: quando.nullable(),
      visualizado_em: quando.nullable().optional(),
      chave: z.string().max(100).nullable().optional(),
      nome: z.string().max(200).nullable().optional(),
    })
    .nullable()
    .optional(),
  outros_contratos: z.number().int().min(0).max(100).default(0),
  /**
   * PDFs originais no sistema de origem (assinado e relatório da assinatura).
   * O servidor COPIA para o bucket do CRM ao subir o arquivo e grava só
   * caminho + sha256 em `arquivos`; o link de lá não fica guardado.
   */
  arquivos_origem: z
    .object({ assinado_url: z.url().max(500).optional(), relatorio_url: z.url().max(500).optional() })
    .optional(),
});

/** PDF original copiado para o bucket `contratos` (preenchido pelo servidor). */
export interface ArquivoGuardado {
  caminho: string;
  sha256: string;
  bytes: number;
}
export type TipoArquivoOrigem = "assinado" | "relatorio";

const itemSchema = z.object({
  origem_ref: z.string().trim().min(1).max(200),
  cliente: z.object({
    nome: z.string().trim().min(1).max(200),
    telefone: z.string().trim().regex(/^\+\d{10,15}$/, "celular em E.164 (+55…)"),
    email: z.string().max(200).nullable().optional(),
    origem_ref: z.string().max(200).optional(),
  }),
  pacote: z.object({
    nome: z.string().trim().min(1).max(200),
    compra_em: quando.nullable().optional(),
    servicos: z.array(servicoSchema).min(1).max(50),
  }),
  contrato: contratoSchema.nullable().optional(),
});

/** O arquivo inteiro. Limites largos o bastante para uma clínica inteira. */
export const arquivoMigracaoSchema = z.object({
  formato: z.literal(FORMATO_MIGRACAO),
  sistema: z.enum(["zandu", "uno"]),
  arquivo_nome: z.string().trim().min(1).max(200).optional(),
  capturado_em: quando,
  validade_meses: z.number().int().min(1).max(60).default(12),
  totais_origem: z.record(z.string(), z.unknown()).default({}),
  itens: z.array(itemSchema).min(1).max(5000),
});
export type ArquivoMigracao = z.infer<typeof arquivoMigracaoSchema>;
export type ItemArquivoMigracao = z.infer<typeof itemSchema>;

export const definirContatoSchema = z.object({ contact_id: z.uuid() });
export const desfazerLoteSchema = z.object({ motivo: z.string().trim().min(5).max(500) });

export interface LoteMigracao {
  id: string;
  sistema: SistemaOrigem;
  status: StatusLote;
  arquivo_nome: string;
  capturado_em: string;
  validade_meses: number;
  totais_origem: Record<string, unknown>;
  created_at: string;
  gravado_em: string | null;
  desfeito_em: string | null;
  desfeito_motivo: string | null;
  itens_total: number;
  itens_prontos: number;
  itens_bloqueados: number;
  itens_gravados: number;
}

export interface ItemMigracao {
  id: string;
  posicao: number;
  origem_ref: string;
  cliente: ItemArquivoMigracao["cliente"];
  pacote: ItemArquivoMigracao["pacote"];
  contrato: (z.infer<typeof contratoSchema> & { arquivos?: Partial<Record<TipoArquivoOrigem, ArquivoGuardado>> }) | null;
  contact_id: string | null;
  contato_nome: string | null;
  contato_telefone: string | null;
  contato_por: "telefone" | "manual" | null;
  bloqueios: string[];
  avisos: string[];
  pacote_id: string | null;
}

export const ROTULO_SISTEMA: Record<SistemaOrigem, string> = { zandu: "Zandu", uno: "Uno" };

export const ROTULO_STATUS_LOTE: Record<StatusLote, string> = {
  conferencia: "Em conferência",
  gravado: "Gravado",
  desfeito: "Desfeito",
};

/** Bloqueio vem do banco como `codigo` ou `codigo:detalhe` (ex.: nome do serviço). */
export function textoDoBloqueio(b: string): string {
  const [codigo, ...resto] = b.split(":");
  const detalhe = resto.join(":");
  switch (codigo) {
    case "sem_contato":
      return "Nenhum contato com este celular — crie o contato ou escolha um.";
    case "contato_ambiguo":
      return "Mais de um contato com este celular — escolha qual é o cliente.";
    case "sem_servicos":
      return "Pacote sem serviços.";
    case "sem_saldo":
      return "Sem sessões a realizar — não precisa migrar.";
    case "servico_desconhecido":
      return `O serviço "${detalhe}" não existe na Agenda desta clínica (o nome tem de ser igual).`;
    case "saldo_divergente":
      return `Conta não fecha em "${detalhe}": comprado + ajustes − consumido ≠ agendado + a agendar.`;
    case "servico_repetido":
      return `O serviço "${detalhe}" aparece duas vezes no mesmo pacote — junte as linhas no arquivo.`;
    case "ja_migrado":
      return "Este pacote já foi migrado antes (está ativo no CRM).";
    default:
      return b;
  }
}

export const TEXTO_AVISO: Record<string, string> = {
  sem_contrato: "Sem contrato no sistema de origem.",
  contrato_nao_assinado: "Contrato não assinado no sistema de origem.",
  contratos_duplicados: "Havia mais de um contrato para este pacote; veio o mais recente.",
};

/** Saldo a realizar de um serviço do arquivo (o que entra no CRM). */
export function saldoDoServico(s: { comprado: number; ajustes?: number; consumido?: number }): number {
  return s.comprado + (s.ajustes ?? 0) - (s.consumido ?? 0);
}

export function saldoDoItem(item: Pick<ItemMigracao, "pacote">): number {
  return item.pacote.servicos.reduce((t, s) => t + Math.max(saldoDoServico(s), 0), 0);
}
