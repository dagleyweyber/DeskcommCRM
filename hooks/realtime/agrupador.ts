/**
 * Agrupa chamadas em rajada: a PRIMEIRA roda na hora; as que chegam dentro do
 * intervalo viram UMA só, no fim dele. Nada se perde (sempre há uma execução
 * depois da última chamada) e nada roda mais de uma vez por intervalo.
 *
 * Existe para o board: cada evento do Realtime (e cada reassinatura do canal)
 * pedia o board inteiro de novo — 1000+ leads e ~11 consultas por tabela. Em
 * rajada, eram centenas de recargas por minuto por aba; em 2026-12-03 isso
 * derrubou o Postgres. Com o agrupador, a rajada custa no máximo uma recarga
 * por intervalo, e a mudança isolada continua aparecendo na hora.
 *
 * Função pura sobre um relógio injetável, para o teste não depender de timer real.
 */
export interface Agrupador {
  chamar(): void;
  cancelar(): void;
}

export function criarAgrupador(fn: () => void, intervaloMs: number, agora: () => number = Date.now): Agrupador {
  let ultimaExecucao = Number.NEGATIVE_INFINITY;
  let pendente: ReturnType<typeof setTimeout> | null = null;

  const executar = () => {
    pendente = null;
    ultimaExecucao = agora();
    fn();
  };

  return {
    chamar() {
      if (pendente) return; // já há uma execução marcada que vai cobrir esta chamada
      const falta = ultimaExecucao + intervaloMs - agora();
      if (falta <= 0) executar();
      else pendente = setTimeout(executar, falta);
    },
    cancelar() {
      if (pendente) clearTimeout(pendente);
      pendente = null;
    },
  };
}
