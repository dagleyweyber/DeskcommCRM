/**
 * Onde a próxima consulta à Brevo começa. Puro.
 *
 * A consulta é `modifiedSince=<cursor>&sort=asc&offset=<offset>`. A documentação não
 * diz se `modifiedSince` inclui o instante exato, então o cursor recua 1 s (reler é
 * inofensivo: o processamento é idempotente). Risco que o `offset` cobre: uma
 * importação em massa grava milhares de contatos no MESMO segundo — recuar 1 s
 * voltaria sempre ao começo do lote. Quando o cursor não avança, o offset anda.
 */
export interface Cursor {
  cursor: string | null;
  offset: number;
}

const RECUO_MS = 1_000;

export function proximoCursor(inicio: Cursor, modificados: readonly (string | null)[], terminou: boolean): Cursor {
  const tempos = modificados.map((m) => (m ? Date.parse(m) : NaN)).filter((t) => Number.isFinite(t));
  if (tempos.length === 0) {
    // Nada lido (ou nada com data): se terminou, fica onde está e zera o offset.
    return terminou ? { cursor: inicio.cursor, offset: 0 } : { cursor: inicio.cursor, offset: inicio.offset + modificados.length };
  }
  const ultimo = Math.max(...tempos);
  const candidato = new Date(ultimo - RECUO_MS).toISOString();
  const antes = inicio.cursor ? Date.parse(inicio.cursor) : -Infinity;
  if (Date.parse(candidato) > antes) return { cursor: candidato, offset: 0 };
  // O cursor não avançou (tudo no mesmo segundo). No meio do lote, anda pelo offset;
  // no fim, pula para o instante exato do último (sem recuo) — senão a próxima rodada
  // releria o lote inteiro de novo, para sempre.
  if (!terminou) return { cursor: inicio.cursor, offset: inicio.offset + modificados.length };
  const exato = new Date(ultimo).toISOString();
  return Date.parse(exato) > antes ? { cursor: exato, offset: 0 } : { cursor: inicio.cursor, offset: 0 };
}
