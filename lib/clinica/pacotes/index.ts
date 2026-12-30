/**
 * Pacote do cliente — vocabulário, situação calculada e validação. Puro (sem
 * banco): tela e servidor usam o mesmo código.
 *
 * O banco grava só o estado que é DECISÃO (ativo, congelado, cancelado). Vencido
 * e concluído são CALCULADOS aqui e no banco a partir de `expira_em` e do saldo
 * (soma do livro-razão) — nada de rotina noturna que possa falhar e deixar o
 * estado mentindo (migration 0232).
 */
import { z } from "zod";

// ---------------------------------------------------------------------------
// Vocabulário (pareado com os CHECKs da 0232)
// ---------------------------------------------------------------------------

export const STATUS_PACOTE = ["ativo", "congelado", "cancelado"] as const;
export type StatusPacote = (typeof STATUS_PACOTE)[number];

export const TIPOS_MOVIMENTO_PACOTE = ["compra", "consumo", "estorno", "ajuste", "bonus", "expiracao", "cancelamento"] as const;
export type TipoMovimentoPacote = (typeof TIPOS_MOVIMENTO_PACOTE)[number];

export const TIPOS_EVENTO_PACOTE = ["ativado", "congelado", "descongelado", "prorrogado", "ajustado", "cancelado"] as const;
export type TipoEventoPacote = (typeof TIPOS_EVENTO_PACOTE)[number];

export const ROTULO_MOVIMENTO: Record<TipoMovimentoPacote, string> = {
  compra: "Compra",
  consumo: "Sessão",
  estorno: "Estorno",
  ajuste: "Ajuste",
  bonus: "Bônus",
  expiracao: "Expiração",
  cancelamento: "Cancelamento",
};

export const ROTULO_EVENTO_PACOTE: Record<TipoEventoPacote, string> = {
  ativado: "Ativado (contrato assinado)",
  congelado: "Congelado",
  descongelado: "Descongelado",
  prorrogado: "Validade prorrogada",
  ajustado: "Saldo ajustado",
  cancelado: "Cancelado",
};

// ---------------------------------------------------------------------------
// Situação (calculada)
// ---------------------------------------------------------------------------

export type SituacaoPacote = "ativo" | "vencendo" | "vencido" | "congelado" | "concluido" | "cancelado";

export const ROTULO_SITUACAO: Record<SituacaoPacote, string> = {
  ativo: "Ativo",
  vencendo: "Vence em breve",
  vencido: "Vencido",
  congelado: "Congelado",
  concluido: "Concluído",
  cancelado: "Cancelado",
};

/** Janela de "vence em breve" (spec §6.4: avisos 30 e 7 dias antes). */
export const DIAS_VENCENDO = 30;

export function situacaoDoPacote(
  p: { status: StatusPacote; expira_em: string; saldo_total: number },
  agora: Date = new Date(),
): SituacaoPacote {
  if (p.status === "cancelado") return "cancelado";
  if (p.status === "congelado") return "congelado";
  if (p.saldo_total <= 0) return "concluido";
  const expira = new Date(p.expira_em).getTime();
  if (expira <= agora.getTime()) return "vencido";
  if (expira - agora.getTime() <= DIAS_VENCENDO * 86_400_000) return "vencendo";
  return "ativo";
}

/** Dias inteiros até vencer (negativo = vencido há N dias). */
export function diasParaVencer(expiraEm: string, agora: Date = new Date()): number {
  return Math.ceil((new Date(expiraEm).getTime() - agora.getTime()) / 86_400_000);
}

// ---------------------------------------------------------------------------
// Entrada da API
// ---------------------------------------------------------------------------

const motivo = z.string().trim().min(5, "Escreva o motivo (mínimo 5 caracteres).").max(500);

export const motivoPacoteSchema = z.object({ motivo }).strict();
export const prorrogarSchema = z.object({ dias: z.number().int().min(1).max(3650), motivo }).strict();
export const ajustarSaldoSchema = z
  .object({ quantidade: z.number().int().min(-1000).max(1000).refine((n) => n !== 0, "Informe uma quantidade."), motivo })
  .strict();

// ---------------------------------------------------------------------------
// Leitura
// ---------------------------------------------------------------------------

export interface SaldoDoPacote {
  saldo_id: string;
  event_type_id: string | null;
  servico_nome: string;
  quantidade_contratada: number;
  valor_unitario_cents: number;
  saldo: number;
  usadas: number;
  posicao: number;
}

export interface PacoteDoCliente {
  id: string;
  contact_id: string;
  contato_nome: string;
  /** Null quando o pacote veio de outro sistema (origem 'migracao', 0266). */
  venda_id: string | null;
  contrato_id: string | null;
  origem: "venda" | "migracao";
  origem_sistema: "zandu" | "uno" | null;
  /** PDFs originais do sistema de origem guardados no CRM (só pacote migrado). */
  originais_migracao: { assinado?: unknown; relatorio?: unknown } | null;
  nome: string;
  status: StatusPacote;
  situacao: SituacaoPacote;
  ativado_em: string;
  expira_em: string;
  congelavel: boolean;
  max_congelamento_dias: number | null;
  congelado_desde: string | null;
  dias_congelados: number;
  saldos: SaldoDoPacote[];
  saldo_total: number;
  contratado_total: number;
}

export interface MovimentoDoPacote {
  id: string;
  saldo_id: string;
  tipo: TipoMovimentoPacote;
  quantidade: number;
  motivo: string | null;
  created_at: string;
}

export interface EventoDoPacote {
  id: string;
  tipo: TipoEventoPacote;
  motivo: string | null;
  payload: Record<string, unknown>;
  ocorrido_em: string;
}

export interface PacoteDetalhe extends PacoteDoCliente {
  movimentos: MovimentoDoPacote[];
  eventos: EventoDoPacote[];
  /** Avisos automáticos ao cliente (Fase 3c). */
  avisos: AvisoDoPacote[];
}

export interface AvisoDoPacote {
  id: string;
  tipo: "vencendo" | "saldo_parado";
  status: "enviando" | "enviado" | "falhou" | "pulado";
  motivo: string | null;
  created_at: string;
}

// ===========================================================================
// Sessões (Fase 3b — migration 0233)
// ===========================================================================

export const STATUS_SESSAO = ["pendente", "confirmada", "contestada", "estornada"] as const;
export type StatusSessao = (typeof STATUS_SESSAO)[number];

export const TIPOS_SESSAO = ["realizada", "falta"] as const;
export type TipoSessao = (typeof TIPOS_SESSAO)[number];

export const METODOS_CONFIRMACAO_SESSAO = ["whatsapp", "presencial", "gerencia"] as const;
export type MetodoConfirmacaoSessao = (typeof METODOS_CONFIRMACAO_SESSAO)[number];

export const ROTULO_STATUS_SESSAO: Record<StatusSessao, string> = {
  pendente: "Aguardando confirmação",
  confirmada: "Confirmada",
  contestada: "Contestada pelo cliente",
  estornada: "Estornada",
};

export const ROTULO_METODO_CONFIRMACAO: Record<MetodoConfirmacaoSessao, string> = {
  whatsapp: "pelo cliente no WhatsApp",
  presencial: "pelo cliente, assinando na clínica",
  gerencia: "pela gerência",
};

/** Pendente há mais que isso vai para a fila da gerência (calculado, não gravado). */
export const HORAS_SEM_CONFIRMACAO = 24;

export const registrarSessaoSchema = z
  .object({
    idempotency_key: z.uuid(),
    saldo_id: z.uuid(),
    tipo: z.enum(TIPOS_SESSAO),
    appointment_id: z.uuid().nullish(),
    profissional_user_id: z.uuid().nullish(),
    /**
     * Baixa de VÁRIOS serviços do mesmo agendamento (uma sessão por serviço, uma chamada cada).
     * A primeira manda o pedido ao cliente listando todos os `servicos`; as demais trazem
     * `pedido_de` (a primeira sessão) e só se juntam ao mesmo pedido — o cliente responde SIM uma vez.
     */
    lote: z
      .object({ servicos: z.array(z.string().min(1).max(200)).min(1).max(12).optional(), pedido_de: z.uuid().optional() })
      .strict()
      .nullish(),
    /** Como o cliente confirma: pedido pelo WhatsApp (número escolhido) ou presencial (assinatura na tela). */
    confirmacao: z.discriminatedUnion("modo", [
      z.object({ modo: z.literal("whatsapp"), canal_id: z.uuid() }).strict(),
      z.object({ modo: z.literal("presencial") }).strict(),
    ]),
  })
  .strict();
export type RegistrarSessaoInput = z.infer<typeof registrarSessaoSchema>;

/** PNG da assinatura em base64 (data URL do canvas). Limite folgado de 300 KB. */
export const presencialSchema = z
  .object({ assinatura_png: z.string().regex(/^data:image\/png;base64,[A-Za-z0-9+/=]+$/).max(400_000) })
  .strict();

export interface Sessao {
  id: string;
  pacote_id: string;
  saldo_id: string;
  servico_nome: string;
  contact_id: string;
  contato_nome: string;
  appointment_id: string | null;
  tipo: TipoSessao;
  consome: boolean;
  status: StatusSessao;
  realizada_em: string;
  pedido_enviado_em: string | null;
  pedido_erro: string | null;
  confirmacao_metodo: MetodoConfirmacaoSessao | null;
  confirmada_em: string | null;
  contestada_em: string | null;
  estornada_em: string | null;
  estorno_motivo: string | null;
  created_at: string;
}

/** Vai para a fila da gerência? Contestada sempre; pendente depois de 24 h. */
export function precisaDaGerencia(s: Pick<Sessao, "status" | "created_at">, agora: Date = new Date()): boolean {
  if (s.status === "contestada") return true;
  return s.status === "pendente" && agora.getTime() - new Date(s.created_at).getTime() > HORAS_SEM_CONFIRMACAO * 3_600_000;
}

/** Texto do pedido de confirmação (envio pela conexão por QR; a oficial usa modelo aprovado). */
export function textoPedidoConfirmacao(d: {
  nome: string;
  servico: string;
  quando: string;
  clinica: string;
  /** Sem saldo/total (pedido de vários serviços), a linha do saldo não aparece. */
  saldo?: number | null;
  total?: number | null;
  falta: boolean;
}): string {
  const primeiro = d.nome.trim().split(/\s+/)[0] || "tudo bem";
  const evento = d.falta ? `a falta na sessão de ${d.servico} de ${d.quando}` : `sua sessão de ${d.servico} de ${d.quando}`;
  return [
    `Olá, ${primeiro}! A ${d.clinica} registrou ${evento}.`,
    ...(d.saldo != null && d.total != null ? [`Saldo do pacote: ${d.saldo} de ${d.total} sessões.`] : []),
    "",
    "Responda *SIM* para confirmar ou *NÃO* se não reconhece.",
  ].join("\n");
}

// ---------------------------------------------------------------------------
// Avisos ao cliente (Fase 3c — spec §6.4, migration 0239)
// ---------------------------------------------------------------------------

export const TIPOS_AVISO_PACOTE = ["vencendo", "saldo_parado"] as const;
export type TipoAvisoPacote = (typeof TIPOS_AVISO_PACOTE)[number];

export const STATUS_AVISO_PACOTE = ["enviando", "enviado", "falhou", "pulado"] as const;
export type StatusAvisoPacote = (typeof STATUS_AVISO_PACOTE)[number];

export const ROTULO_AVISO_PACOTE: Record<TipoAvisoPacote, string> = {
  vencendo: "Aviso de vencimento",
  saldo_parado: "Convite para agendar (saldo parado)",
};

export const ROTULO_STATUS_AVISO: Record<StatusAvisoPacote, string> = {
  enviando: "Enviando",
  enviado: "Enviado",
  falhou: "Falhou",
  pulado: "Não enviado",
};

/** Por que um aviso não saiu — dito em português para a equipe. */
export const MOTIVO_AVISO_PULADO: Record<string, string> = {
  mesmo_numero: "o telefone do cliente é o número da clínica",
  modelo_nao_aprovado: "o modelo da mensagem não está aprovado na Meta para este número",
  canal_desconectado: "o número da clínica está desconectado",
  canal_invalido: "o número configurado para os avisos não existe mais",
};

/** Modelos da Meta (só para número da API oficial; pelo WhatsApp por QR sai o texto). */
export const TEMPLATE_PACOTE_VENCENDO = { nome: "clinica_pacote_vencendo", idioma: "pt_BR" } as const;
export const TEMPLATE_PACOTE_SALDO_PARADO = { nome: "clinica_pacote_saldo_parado", idioma: "pt_BR" } as const;

export interface DadosDoAviso {
  nome: string;
  pacote: string;
  clinica: string;
  /** "03/03/2027". */
  vence_em: string;
  saldo: number;
  /** "Laser (8), Crio (2)". */
  servicos: string;
}

const primeiroNome = (nome: string) => nome.trim().split(/\s+/)[0] || "tudo bem";
const sessoes = (n: number) => (n === 1 ? "1 sessão" : `${n} sessões`);

export function textoAvisoVencendo(d: DadosDoAviso): string {
  return [
    `Olá, ${primeiroNome(d.nome)}! Seu pacote *${d.pacote}* na ${d.clinica} vence em *${d.vence_em}*.`,
    `Você ainda tem ${sessoes(d.saldo)}: ${d.servicos}.`,
    "",
    "Quer agendar? É só responder esta mensagem.",
  ].join("\n");
}

export function textoAvisoSaldoParado(d: DadosDoAviso): string {
  return [
    `Olá, ${primeiroNome(d.nome)}! Você ainda tem ${sessoes(d.saldo)} do pacote *${d.pacote}* na ${d.clinica}: ${d.servicos}.`,
    `O pacote vale até ${d.vence_em}.`,
    "",
    "Que tal agendar a próxima? É só responder esta mensagem.",
  ].join("\n");
}

/**
 * Variáveis dos modelos da Meta — na ORDEM em que o modelo as declara.
 * vencendo:      {{1}} nome, {{2}} pacote, {{3}} clínica, {{4}} vence em, {{5}} sessões restantes
 * saldo_parado:  {{1}} nome, {{2}} sessões restantes, {{3}} pacote, {{4}} clínica, {{5}} vence em
 */
export function variaveisDoModelo(tipo: TipoAvisoPacote, d: DadosDoAviso): Record<string, string> {
  return tipo === "vencendo"
    ? { "1": primeiroNome(d.nome), "2": d.pacote, "3": d.clinica, "4": d.vence_em, "5": String(d.saldo) }
    : { "1": primeiroNome(d.nome), "2": String(d.saldo), "3": d.pacote, "4": d.clinica, "5": d.vence_em };
}

/** Janela de envio: segunda a sábado, das 9h às 19h no fuso da clínica (regra anti-banimento). */
export const HORARIO_AVISOS = { inicio: 9, fim: 19 } as const;

export function dentroDoHorarioDeAvisos(agora: Date, fuso: string): boolean {
  const partes = new Intl.DateTimeFormat("en-US", {
    timeZone: fuso,
    weekday: "short",
    hour: "numeric",
    hour12: false,
  }).formatToParts(agora);
  const dia = partes.find((p) => p.type === "weekday")?.value;
  const hora = Number(partes.find((p) => p.type === "hour")?.value);
  if (dia === "Sun") return false;
  return hora >= HORARIO_AVISOS.inicio && hora < HORARIO_AVISOS.fim;
}
