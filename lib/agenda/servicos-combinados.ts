/**
 * Vários serviços no mesmo agendamento (migration 0256) — regras PURAS, sem banco.
 *
 * Um agendamento continua sendo UM horário em UMA sala; os serviços são feitos em
 * sequência, então a duração é a SOMA dos itens. Para reusar o motor de
 * disponibilidade (que só entende "um tipo"), `tipoCombinado` monta um tipo
 * sintético com a duração total — assim tela, servidor e IA seguem calculando
 * "livre" pela mesma função.
 */
import type { ServicoDoCompromisso, TipoDeCompromisso } from "./tipos";

/** Teto de serviços por agendamento — defesa contra payload abusivo e contra agenda de 1 dia inteiro por engano. */
export const MAX_SERVICOS_POR_AGENDAMENTO = 8;

export const DURACAO_MINIMA_DO_ITEM = 5;
export const DURACAO_MAXIMA_DO_ITEM = 480;

/** O que quem agenda pede para cada serviço. */
export interface ItemPedido {
  event_type_id: string;
  /** Ajuste da duração DESTE item; ausente = a do cadastro do serviço. */
  duration_minutes?: number | null;
  /** Saldo do pacote do cliente a que o item pertence (opcional). */
  saldo_id?: string | null;
}

/** Item já casado com o serviço real do banco. */
export interface ItemResolvido {
  tipo: TipoDeCompromisso;
  duration_minutes: number;
  saldo_id: string | null;
}

export class ServicoNaoEncontrado extends Error {
  constructor(public readonly eventTypeId: string) {
    super(`servico_nao_encontrado:${eventTypeId}`);
  }
}

/** Casa cada item pedido com o serviço do banco, preservando a ORDEM pedida. */
export function resolverItens(pedidos: ItemPedido[], tipos: ReadonlyMap<string, TipoDeCompromisso>): ItemResolvido[] {
  return pedidos.map((p) => {
    const tipo = tipos.get(p.event_type_id);
    if (!tipo) throw new ServicoNaoEncontrado(p.event_type_id);
    return {
      tipo,
      duration_minutes: p.duration_minutes ?? tipo.duration_minutes,
      saldo_id: p.saldo_id ?? null,
    };
  });
}

/** Itens já gravados (pelo `position`) viram itens resolvidos — usado ao remarcar sem mudar os serviços. */
export function itensGravadosComoPedidos(servicos: ServicoDoCompromisso[]): ItemPedido[] {
  return [...servicos]
    .sort((a, b) => a.position - b.position)
    .filter((s): s is ServicoDoCompromisso & { event_type_id: string } => s.event_type_id !== null)
    .map((s) => ({ event_type_id: s.event_type_id, duration_minutes: s.duration_minutes, saldo_id: s.saldo_id }));
}

/**
 * Encaixa as durações num novo TOTAL (o término mudou). O último serviço absorve a diferença;
 * se ele ficaria menor que o mínimo, os de trás encolhem (até o mínimo) e, se o total cresce
 * além do máximo do último, o excesso vai para os anteriores. Devolve null se não cabe
 * (total menor que o mínimo de todos juntos, ou maior que o máximo de todos juntos).
 */
export function ajustarDuracoesAoTotal(duracoes: number[], total: number): number[] | null {
  const n = duracoes.length;
  if (n === 0 || !Number.isFinite(total)) return null;
  if (total < n * DURACAO_MINIMA_DO_ITEM || total > n * DURACAO_MAXIMA_DO_ITEM) return null;
  const novas = [...duracoes];
  let diferenca = total - novas.reduce((a, b) => a + b, 0);
  // De trás para frente: cada serviço cede ou recebe o que puder dentro dos limites.
  for (let i = n - 1; i >= 0 && diferenca !== 0; i--) {
    const alvo = Math.min(DURACAO_MAXIMA_DO_ITEM, Math.max(DURACAO_MINIMA_DO_ITEM, novas[i]! + diferenca));
    diferenca -= alvo - novas[i]!;
    novas[i] = alvo;
  }
  return diferenca === 0 ? novas : null;
}

export function duracaoTotal(itens: Pick<ItemResolvido, "duration_minutes">[]): number {
  return itens.reduce((soma, i) => soma + i.duration_minutes, 0);
}

/** "Eletroterapia Capilar + Fotobiomodulação Capilar" — o texto curto que a grade e os avisos mostram. */
export function resumoDosServicos(nomes: string[]): string {
  return nomes.filter((n) => n.trim().length > 0).join(" + ");
}

/**
 * Tipo sintético para o motor de disponibilidade.
 *
 * - duração = soma dos itens (já com os ajustes);
 * - folga ANTES = a do primeiro serviço; folga DEPOIS = a do último (as folgas do meio são
 *   absorvidas pela própria sequência);
 * - antecedência mínima = a MAIOR; janela de reserva = a MENOR (a regra mais restritiva vence);
 * - passo da grade = o MENOR passo entre os serviços (quem não tem passo usa a própria duração),
 *   para o menu de horários não ficar mais grosso do que o do serviço mais fino.
 *
 * Um serviço só, sem ajuste de duração, devolve o próprio tipo (nenhum campo muda).
 */
export function tipoCombinado(itens: ItemResolvido[]): TipoDeCompromisso {
  if (itens.length === 0) throw new Error("tipoCombinado: nenhum item");
  const primeiro = itens[0]!;
  const ultimo = itens[itens.length - 1]!;
  if (itens.length === 1 && primeiro.duration_minutes === primeiro.tipo.duration_minutes) return primeiro.tipo;

  return {
    ...primeiro.tipo,
    name: resumoDosServicos(itens.map((i) => i.tipo.name)),
    duration_minutes: duracaoTotal(itens),
    buffer_before_minutes: primeiro.tipo.buffer_before_minutes,
    buffer_after_minutes: ultimo.tipo.buffer_after_minutes,
    minimum_notice_minutes: Math.max(...itens.map((i) => i.tipo.minimum_notice_minutes)),
    booking_window_days: Math.min(...itens.map((i) => i.tipo.booking_window_days)),
    slot_interval_minutes: Math.min(...itens.map((i) => i.tipo.slot_interval_minutes ?? i.tipo.duration_minutes)),
  };
}

/**
 * Salas onde TODOS os serviços podem ser feitos. Cada entrada é a lista de salas permitidas de um
 * serviço; `null`/vazia = "qualquer sala" (sem restrição cadastrada). Devolve `null` quando nenhum
 * serviço restringe (qualquer sala serve) ou a interseção das listas — vazia = nenhuma sala atende
 * a combinação.
 */
export function salasEmComum(permitidasPorServico: (readonly string[] | null)[]): string[] | null {
  const restritas = permitidasPorServico.filter((p): p is readonly string[] => p !== null && p.length > 0);
  if (restritas.length === 0) return null;
  const [primeira, ...resto] = restritas;
  return primeira!.filter((id) => resto.every((lista) => lista.includes(id)));
}

/**
 * O texto de serviço que a grade e o detalhe mostram: os serviços do agendamento juntos
 * ("Eletroterapia + Fotobiomodulação"); sem itens (importado) o tipo ligado; por último o título.
 */
export function resumoDoCompromisso(c: {
  servicos?: Pick<ServicoDoCompromisso, "service_name">[] | null;
  calendar_event_types?: { name: string } | null;
  title: string;
}): string {
  const nomes = (c.servicos ?? []).map((s) => s.service_name);
  if (nomes.length > 0) return resumoDosServicos(nomes);
  return c.calendar_event_types?.name ?? c.title;
}

/** "1h15" / "45min" / "2h" — a duração total como a recepção lê. */
export function rotuloDaDuracao(minutos: number): string {
  if (minutos < 60) return `${minutos}min`;
  const h = Math.floor(minutos / 60);
  const m = minutos % 60;
  return m === 0 ? `${h}h` : `${h}h${String(m).padStart(2, "0")}`;
}
