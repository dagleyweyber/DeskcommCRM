/**
 * Quando a aba aberta deve se recarregar para pegar a versão nova do CRM.
 *
 * Regra pura (sem DOM) para ser testada de verdade; o hook só coleta os sinais.
 *
 * O princípio é não tirar nada da mão de quem está usando:
 *   - aba escondida (outra aba/janela em primeiro plano) → recarrega: ninguém
 *     está olhando, e ao voltar a pessoa já encontra a versão nova;
 *   - alguém digitando (campo de texto com foco e conteúdo) → só avisa, nunca
 *     recarrega por cima de uma mensagem pela metade;
 *   - sem mexer no mouse/teclado há OCIOSO_MS → recarrega (o computador da
 *     recepção que fica o dia todo na mesma tela — o caso que motivou isto);
 *   - de resto → mostra a faixa com o botão "Atualizar agora".
 *
 * Trava contra laço: se a aba já recarregou por versão há menos de
 * INTERVALO_MIN_ENTRE_RECARGAS_MS e a versão ainda não bate (proxy/CDN servindo
 * bundle velho, deploy pela metade), ela para de recarregar sozinha e só avisa.
 */

export const OCIOSO_MS = 5 * 60_000;
export const INTERVALO_MIN_ENTRE_RECARGAS_MS = 10 * 60_000;

export type Sinais = {
  /** A versão deste bundle. */
  versaoDaAba: string;
  /** A versão que o servidor respondeu; null se não deu para perguntar. */
  versaoDoServidor: string | null;
  /** `document.hidden`. */
  oculta: boolean;
  /** Há quanto tempo não há tecla/clique/toque. */
  ociosoHaMs: number;
  /** Campo de texto com foco e conteúdo (mensagem sendo escrita). */
  digitando: boolean;
  /** Quando esta aba recarregou por versão pela última vez (ms), se recarregou. */
  ultimaRecargaEm: number | null;
  agora: number;
};

export type Decisao = "nada" | "avisar" | "recarregar";

export function decidirRecarga(s: Sinais): Decisao {
  if (s.versaoDaAba === "dev" || !s.versaoDoServidor || s.versaoDoServidor === "dev") {
    return "nada";
  }
  if (s.versaoDoServidor === s.versaoDaAba) return "nada";

  const recarregouHaPouco =
    s.ultimaRecargaEm !== null && s.agora - s.ultimaRecargaEm < INTERVALO_MIN_ENTRE_RECARGAS_MS;
  if (recarregouHaPouco || s.digitando) return "avisar";

  if (s.oculta || s.ociosoHaMs >= OCIOSO_MS) return "recarregar";
  return "avisar";
}
