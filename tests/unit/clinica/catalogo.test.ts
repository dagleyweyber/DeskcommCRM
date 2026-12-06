import { describe, expect, it } from "vitest";

import {
  CONFIG_PADRAO,
  configClinicaSchema,
  normalizarConfig,
  pacoteModeloInputSchema,
  produtoInputSchema,
  totalDeSessoes,
  totalDoPacoteCents,
} from "@/lib/clinica/catalogo";

const SERV_A = "aaaaaaaa-0000-4000-8000-000000000001";
const SERV_B = "bbbbbbbb-0000-4000-8000-000000000002";

/** A config inteira, como a tela envia: os padrões escalares + os campos de lista/número (0239). */
const COMPLETA = { ...CONFIG_PADRAO, avisos_canal_id: null, aviso_vencimento_dias: [30, 7] };

describe("regras da clínica — padrões decididos pelo dono do produto (02/12/2026)", () => {
  it("atendente 10%, gerente 20%, validade 365 dias, no-show não consome, link 72 h, inativo 90 dias", () => {
    expect(CONFIG_PADRAO).toEqual({
      desconto_max_pct_atendente: 10,
      desconto_max_pct_gerente: 20,
      validade_pacote_dias_padrao: 365,
      inativo_apos_dias: 90,
      noshow_consome_sessao: false,
      contrato_link_validade_horas: 72,
      // Fase 3c (0239): avisos ao cliente nascem DESLIGADOS.
      avisos_cliente_ativos: false,
      saldo_parado_dias: 30,
    });
  });

  it("org sem linha usa os padrões", () => {
    expect(normalizarConfig(null)).toEqual(COMPLETA);
  });

  it("numeric que chega como string do PostgREST vira número", () => {
    const c = normalizarConfig({ ...COMPLETA, desconto_max_pct_atendente: "12.50" as unknown as number });
    expect(c.desconto_max_pct_atendente).toBe(12.5);
  });

  it("gerente não pode ter limite menor que o atendente", () => {
    const r = configClinicaSchema.safeParse({ ...COMPLETA, desconto_max_pct_gerente: 5 });
    expect(r.success).toBe(false);
  });

  it("percentual fora de 0–100 é recusado; casas além de 2 são arredondadas", () => {
    expect(configClinicaSchema.safeParse({ ...COMPLETA, desconto_max_pct_atendente: 101 }).success).toBe(false);
    const r = configClinicaSchema.safeParse({ ...COMPLETA, desconto_max_pct_atendente: 10.126 });
    expect(r.success && r.data.desconto_max_pct_atendente).toBe(10.13);
  });

  it("campo desconhecido é recusado (strict)", () => {
    expect(configClinicaSchema.safeParse({ ...COMPLETA, organization_id: SERV_A }).success).toBe(false);
  });
});

describe("avisos automáticos ao cliente (0239)", () => {
  it("ligar sem escolher o número é recusado", () => {
    expect(configClinicaSchema.safeParse({ ...COMPLETA, avisos_cliente_ativos: true }).success).toBe(false);
    expect(
      configClinicaSchema.safeParse({ ...COMPLETA, avisos_cliente_ativos: true, avisos_canal_id: SERV_A }).success,
    ).toBe(true);
  });

  it("dias de aviso: sem repetição, do maior para o menor, no máximo 3", () => {
    const r = configClinicaSchema.safeParse({ ...COMPLETA, aviso_vencimento_dias: [7, 30, 7] });
    expect(r.success && r.data.aviso_vencimento_dias).toEqual([30, 7]);
    expect(configClinicaSchema.safeParse({ ...COMPLETA, aviso_vencimento_dias: [60, 30, 15, 7] }).success).toBe(false);
    expect(configClinicaSchema.safeParse({ ...COMPLETA, aviso_vencimento_dias: [0] }).success).toBe(false);
  });

  it("saldo parado entre 7 e 365 dias", () => {
    expect(configClinicaSchema.safeParse({ ...COMPLETA, saldo_parado_dias: 6 }).success).toBe(false);
    expect(configClinicaSchema.safeParse({ ...COMPLETA, saldo_parado_dias: 45 }).success).toBe(true);
  });
});

describe("produto", () => {
  const base = {
    nome: "Protetor solar FPS 50",
    unidade: "un" as const,
    revenda: true,
    insumo: false,
    controla_lote: true,
    preco_venda_cents: 8990,
  };

  it("produto de revenda com preço é válido; SKU/EAN vazios viram null", () => {
    const r = produtoInputSchema.safeParse({ ...base, sku: "  ", ean: "" });
    expect(r.success).toBe(true);
    if (r.success) {
      expect(r.data.sku).toBeNull();
      expect(r.data.ean).toBeNull();
    }
  });

  it("precisa ser revenda, insumo ou os dois", () => {
    expect(produtoInputSchema.safeParse({ ...base, revenda: false, insumo: false }).success).toBe(false);
  });

  it("revenda sem preço é recusada; insumo sem preço é aceito", () => {
    expect(produtoInputSchema.safeParse({ ...base, preco_venda_cents: null }).success).toBe(false);
    expect(
      produtoInputSchema.safeParse({ ...base, revenda: false, insumo: true, preco_venda_cents: null }).success,
    ).toBe(true);
  });

  it("dinheiro só em centavos inteiros (nunca float)", () => {
    expect(produtoInputSchema.safeParse({ ...base, preco_venda_cents: 89.9 }).success).toBe(false);
    expect(produtoInputSchema.safeParse({ ...base, preco_venda_cents: -1 }).success).toBe(false);
  });

  it("EAN só com 8 a 14 dígitos; unidade só do vocabulário do banco", () => {
    expect(produtoInputSchema.safeParse({ ...base, ean: "12AB5678" }).success).toBe(false);
    expect(produtoInputSchema.safeParse({ ...base, ean: "7891234567895" }).success).toBe(true);
    expect(produtoInputSchema.safeParse({ ...base, unidade: "litro" }).success).toBe(false);
  });
});

describe("modelo de pacote", () => {
  const base = {
    nome: "Laser axila 10 sessões",
    descricao: null,
    validade_dias: 365,
    congelavel: false,
    max_congelamento_dias: null,
    itens: [{ event_type_id: SERV_A, quantidade: 10, preco_unitario_cents: 15000 }],
  };

  it("pacote simples é válido", () => {
    expect(pacoteModeloInputSchema.safeParse(base).success).toBe(true);
  });

  it("vários serviços no mesmo pacote (laser + criolipólise)", () => {
    const r = pacoteModeloInputSchema.safeParse({
      ...base,
      itens: [...base.itens, { event_type_id: SERV_B, quantidade: 10, preco_unitario_cents: 30000 }],
    });
    expect(r.success).toBe(true);
  });

  it("pacote sem serviço é recusado", () => {
    expect(pacoteModeloInputSchema.safeParse({ ...base, itens: [] }).success).toBe(false);
  });

  it("o mesmo serviço duas vezes é recusado — ajusta-se a quantidade", () => {
    const r = pacoteModeloInputSchema.safeParse({ ...base, itens: [base.itens[0], base.itens[0]] });
    expect(r.success).toBe(false);
  });

  it("limite de congelamento só em pacote congelável", () => {
    expect(pacoteModeloInputSchema.safeParse({ ...base, max_congelamento_dias: 30 }).success).toBe(false);
    expect(
      pacoteModeloInputSchema.safeParse({ ...base, congelavel: true, max_congelamento_dias: 30 }).success,
    ).toBe(true);
  });

  it("quantidade e validade fora dos limites do banco são recusadas", () => {
    expect(
      pacoteModeloInputSchema.safeParse({ ...base, itens: [{ ...base.itens[0], quantidade: 0 }] }).success,
    ).toBe(false);
    expect(pacoteModeloInputSchema.safeParse({ ...base, validade_dias: 0 }).success).toBe(false);
  });
});

describe("total do pacote é calculado, nunca guardado", () => {
  it("Σ quantidade × preço unitário", () => {
    const itens = [
      { quantidade: 10, preco_unitario_cents: 15000 },
      { quantidade: 5, preco_unitario_cents: 30000 },
    ];
    expect(totalDoPacoteCents(itens)).toBe(300000);
    expect(totalDeSessoes(itens)).toBe(15);
  });

  it("pacote vazio soma zero", () => {
    expect(totalDoPacoteCents([])).toBe(0);
  });
});
