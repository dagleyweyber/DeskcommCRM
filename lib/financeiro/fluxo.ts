import type { FluxoCaixa } from "./index";

export interface LinhaFluxo {
  dia: string;
  entradas: number;
  saidas: number;
  entradasPrevistas: number;
  saidasPrevistas: number;
  /** Saldo considerando só o que já foi pago/recebido. */
  saldoRealizado: number;
  /** Saldo somando também o que está pendente até este dia. */
  saldoProjetado: number;
}

/** Acumula o saldo dia a dia a partir do saldo inicial do período. */
export function acumularFluxo(fluxo: FluxoCaixa): {
  linhas: LinhaFluxo[];
  totais: { entradas: number; saidas: number; entradasPrevistas: number; saidasPrevistas: number };
  saldoFinalRealizado: number;
  saldoFinalProjetado: number;
} {
  let realizado = fluxo.saldo_inicial_cents;
  let projetado = fluxo.saldo_inicial_cents;
  const totais = { entradas: 0, saidas: 0, entradasPrevistas: 0, saidasPrevistas: 0 };

  const linhas = fluxo.dias.map((d) => {
    realizado += d.entradas_cents - d.saidas_cents;
    projetado += d.entradas_cents - d.saidas_cents + d.entradas_previstas_cents - d.saidas_previstas_cents;
    totais.entradas += d.entradas_cents;
    totais.saidas += d.saidas_cents;
    totais.entradasPrevistas += d.entradas_previstas_cents;
    totais.saidasPrevistas += d.saidas_previstas_cents;
    return {
      dia: d.dia,
      entradas: d.entradas_cents,
      saidas: d.saidas_cents,
      entradasPrevistas: d.entradas_previstas_cents,
      saidasPrevistas: d.saidas_previstas_cents,
      saldoRealizado: realizado,
      saldoProjetado: projetado,
    };
  });

  return { linhas, totais, saldoFinalRealizado: realizado, saldoFinalProjetado: projetado };
}
