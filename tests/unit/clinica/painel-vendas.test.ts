/**
 * As contas do painel de vendas (lib/clinica/vendas/painel.ts). A tela só
 * formata; se uma destas contas errar, o gerente decide o dia com número falso.
 */
import { describe, expect, it } from "vitest";

import { derivarPainel, metaInputSchema, normalizarPainel, type PainelVendasBruto } from "@/lib/clinica/vendas/painel";

const BASE: PainelVendasBruto = {
  hoje: "2026-12-24",
  mes: "2026-12-01",
  dia_do_mes: 24,
  dias_funcionamento_mes: 27,
  dias_funcionamento_restantes: 7,
  meta_vendas_cents: 5_000_000,
  meta_ticket_cents: 150_000,
  vendas: {
    mes_cents: 3_000_000,
    mes_qtd: 20,
    hoje_cents: 0,
    hoje_qtd: 0,
    ontem_cents: 100_000,
    ant_ate_dia_cents: 2_400_000,
    ant_ate_dia_qtd: 15,
    media_3m_cents: 0,
    aguardando_contrato_qtd: 2,
    aguardando_contrato_cents: 300_000,
    aguardando_aprovacao_qtd: 1,
    confirmadas_qtd: 18,
  },
  itens: { pacotes_cents: 2_800_000, produtos_cents: 200_000 },
  avaliacoes: {
    marcadas: 40,
    realizadas: 30,
    convertidas: 9,
    marcadas_anterior: 35,
    realizadas_anterior: 28,
    convertidas_anterior: 7,
  },
};

describe("derivarPainel", () => {
  it("meta: progresso, quanto falta e quanto por dia útil restante (arredonda para cima)", () => {
    const d = derivarPainel(BASE).derivado;
    expect(d.progressoMeta).toBeCloseTo(0.6);
    expect(d.faltaParaMetaCents).toBe(2_000_000);
    expect(d.porDiaParaMetaCents).toBe(Math.ceil(2_000_000 / 7));
  });

  it("ticket médio, variação contra o mês passado e conversão das avaliações", () => {
    const d = derivarPainel(BASE).derivado;
    expect(d.ticketMedioCents).toBe(150_000);
    expect(d.variacaoMesAnterior).toBeCloseTo(0.25);
    expect(d.taxaConversaoAvaliacao).toBeCloseTo(0.3);
  });

  it("projeção usa só os dias úteis JÁ passados (hoje não conta, o dia não acabou)", () => {
    const d = derivarPainel(BASE).derivado;
    // 27 dias úteis, 7 restantes (incluindo hoje) → 20 passados.
    expect(d.projecaoMesCents).toBe(Math.round((3_000_000 / 20) * 27));
  });

  it("meta batida: falta zero, por dia zero, progresso acima de 100%", () => {
    const d = derivarPainel({ ...BASE, vendas: { ...BASE.vendas, mes_cents: 6_000_000 } }).derivado;
    expect(d.faltaParaMetaCents).toBe(0);
    expect(d.porDiaParaMetaCents).toBe(0);
    expect(d.progressoMeta).toBeCloseTo(1.2);
  });

  it("sem meta, sem venda, sem base: nada inventado", () => {
    const d = derivarPainel({
      ...BASE,
      meta_vendas_cents: null,
      dias_funcionamento_restantes: 27,
      vendas: { ...BASE.vendas, mes_cents: 0, mes_qtd: 0, ant_ate_dia_cents: 0 },
      avaliacoes: { ...BASE.avaliacoes, realizadas: 0 },
    }).derivado;
    expect(d.progressoMeta).toBeNull();
    expect(d.faltaParaMetaCents).toBeNull();
    expect(d.porDiaParaMetaCents).toBeNull();
    expect(d.ticketMedioCents).toBeNull();
    expect(d.variacaoMesAnterior).toBeNull();
    expect(d.taxaConversaoAvaliacao).toBeNull();
    expect(d.projecaoMesCents).toBeNull(); // primeiro dia útil: sem ritmo
  });
});

describe("normalizarPainel", () => {
  it("aceita bigint como string (jsonb do Postgres) e devolve números", () => {
    const p = normalizarPainel({
      ...BASE,
      meta_vendas_cents: "5000000",
      vendas: { ...BASE.vendas, mes_cents: "3000000" },
    });
    expect(p?.meta_vendas_cents).toBe(5_000_000);
    expect(p?.vendas.mes_cents).toBe(3_000_000);
  });

  it("null do banco (unidade invisível) vira null", () => {
    expect(normalizarPainel(null)).toBeNull();
  });
});

describe("metaInputSchema", () => {
  it("só aceita o primeiro dia do mês e valores positivos", () => {
    expect(metaInputSchema.safeParse({ mes: "2026-12-01", meta_vendas_cents: 100 }).success).toBe(true);
    expect(metaInputSchema.safeParse({ mes: "2026-12-15", meta_vendas_cents: 100 }).success).toBe(false);
    expect(metaInputSchema.safeParse({ mes: "2026-12-01", meta_vendas_cents: 0 }).success).toBe(false);
    expect(metaInputSchema.safeParse({ mes: "2026-12-01", meta_vendas_cents: 100, meta_ticket_cents: -1 }).success).toBe(false);
  });
});
