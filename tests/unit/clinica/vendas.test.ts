import { describe, expect, it } from "vitest";

import {
  cadastroClienteSchema,
  cepValido,
  descontoEmCentavos,
  formatarCep,
  nomeCompleto,
  excedeLimite,
  parcelasDoPagamento,
  somarMeses,
  vendaInputSchema,
} from "@/lib/clinica/vendas";

/**
 * A prévia da tela usa as MESMAS contas do banco (migration 0229, R-FIN-06).
 * Se divergirem por um centavo, o pagamento que a tela monta não fecha com o
 * total do banco e a venda é recusada — por isso cada regra é testada aqui.
 */

describe("R-FIN-06 descontoEmCentavos (= round(subtotal × pct / 100) do banco)", () => {
  it("percentual inteiro", () => {
    expect(descontoEmCentavos(200000, { tipo: "pct", valor: 10 })).toBe(20000);
  });

  it("meio centavo arredonda para cima, como round(numeric)", () => {
    // 12345 × 12,5% = 1543,125 → 1543 ; 101 × 50% = 50,5 → 51
    expect(descontoEmCentavos(12345, { tipo: "pct", valor: 12.5 })).toBe(1543);
    expect(descontoEmCentavos(101, { tipo: "pct", valor: 50 })).toBe(51);
  });

  it("sem erro de ponto flutuante (1,15% de 1.000.000,00)", () => {
    expect(descontoEmCentavos(100000000, { tipo: "pct", valor: 1.15 })).toBe(1150000);
  });

  it("valor fixo, limitado ao subtotal", () => {
    expect(descontoEmCentavos(5000, { tipo: "valor", valor: 1001 })).toBe(1001);
    expect(descontoEmCentavos(5000, { tipo: "valor", valor: 9999 })).toBe(5000);
  });

  it("sem desconto", () => {
    expect(descontoEmCentavos(5000, undefined)).toBe(0);
  });
});

describe("R-DES-01 excedeLimite (mesma comparação do banco, em centavos)", () => {
  it("exatamente no limite não excede", () => {
    expect(excedeLimite(200000, 20000, 10)).toBe(false);
  });
  it("um centavo acima excede", () => {
    expect(excedeLimite(200000, 20001, 10)).toBe(true);
  });
  it("sem limite (dono) nunca excede", () => {
    expect(excedeLimite(200000, 200000, null)).toBe(false);
  });
});

describe("parcelas (calculadas, não gravadas)", () => {
  it("o resto vai na 1ª parcela e a soma fecha", () => {
    const p = parcelasDoPagamento(10000, 3, "2026-12-10");
    expect(p.map((x) => x.valor_cents)).toEqual([3334, 3333, 3333]);
    expect(p.reduce((s, x) => s + x.valor_cents, 0)).toBe(10000);
    expect(p.map((x) => x.vencimento)).toEqual(["2026-12-10", "2027-01-10", "2027-02-10"]);
  });

  it("vencimento no dia 31 prende no último dia do mês", () => {
    expect(somarMeses("2027-01-31", 1)).toBe("2027-02-28");
    expect(somarMeses("2028-01-31", 1)).toBe("2028-02-29");
  });

  it("sem 1º vencimento: parcelas sem data", () => {
    expect(parcelasDoPagamento(100, 1, null)[0]).toEqual({ numero: 1, valor_cents: 100, vencimento: null });
  });
});

describe("vendaInputSchema", () => {
  const base = {
    idempotency_key: "8f1c4e8a-7f5b-4c3d-9a2e-1b6d5f4e3c2a",
    contact_id: "1f1c4e8a-7f5b-4c3d-9a2e-1b6d5f4e3c2a",
    itens: [{ tipo: "pacote", ref_id: "2f1c4e8a-7f5b-4c3d-9a2e-1b6d5f4e3c2a", quantidade: 1 }],
    pagamentos: [{ forma: "pix", valor_cents: 1000, parcelas: 1 }],
    cadastro: { nome: "Maria da Silva", cep: "59600-000" },
  };

  it("aceita a venda mínima", () => {
    expect(vendaInputSchema.safeParse(base).success).toBe(true);
  });

  it("recusa preço vindo do navegador (campo estranho)", () => {
    const comPreco = { ...base, itens: [{ ...base.itens[0], preco_unitario_cents: 1 }] };
    expect(vendaInputSchema.safeParse(comPreco).success).toBe(false);
  });

  it("recusa CPF inválido", () => {
    expect(vendaInputSchema.safeParse({ ...base, documento: { cpf: "111.111.111-11" } }).success).toBe(false);
    expect(vendaInputSchema.safeParse({ ...base, documento: { cpf: "529.982.247-25" } }).success).toBe(true);
  });

  it("pix não parcela; cartão de crédito parcela", () => {
    const pix3 = { ...base, pagamentos: [{ forma: "pix", valor_cents: 1000, parcelas: 3 }] };
    const cc3 = { ...base, pagamentos: [{ forma: "cartao_credito", valor_cents: 1000, parcelas: 3 }] };
    expect(vendaInputSchema.safeParse(pix3).success).toBe(false);
    expect(vendaInputSchema.safeParse(cc3).success).toBe(true);
  });

  it("venda sem item é recusada", () => {
    expect(vendaInputSchema.safeParse({ ...base, itens: [] }).success).toBe(false);
  });
});

describe("cadastro do cliente na venda (0255): contrato completo", () => {
  it("venda sem o cadastro é recusada", () => {
    const { cadastro: _c, ...semCadastro } = {
      idempotency_key: "8f1c4e8a-7f5b-4c3d-9a2e-1b6d5f4e3c2a",
      contact_id: "1f1c4e8a-7f5b-4c3d-9a2e-1b6d5f4e3c2a",
      itens: [{ tipo: "pacote", ref_id: "2f1c4e8a-7f5b-4c3d-9a2e-1b6d5f4e3c2a", quantidade: 1 }],
      pagamentos: [],
      cadastro: null,
    };
    expect(vendaInputSchema.safeParse(semCadastro).success).toBe(false);
  });

  it("nome completo = nome e sobrenome; espaços sobrando somem", () => {
    expect(nomeCompleto("Dagley")).toBe(false);
    expect(nomeCompleto("  Dagley   Weyber ")).toBe(true);
    expect(cadastroClienteSchema.parse({ nome: "  Maria   da  Silva ", cep: "59600000" }).nome).toBe("Maria da Silva");
    expect(cadastroClienteSchema.safeParse({ nome: "Maria", cep: "59600000" }).success).toBe(false);
  });

  it("CEP: 8 números, com ou sem traço; grava só dígitos", () => {
    expect(cepValido("59600-000")).toBe(true);
    expect(cepValido("5960-000")).toBe(false);
    expect(cepValido("00000-000")).toBe(false);
    expect(formatarCep("59600000")).toBe("59600-000");
    expect(cadastroClienteSchema.parse({ nome: "Maria Silva", cep: "59600-000" }).cep).toBe("59600000");
  });

  it("telefone (quando o contato não tem) só no formato do CRM", () => {
    expect(cadastroClienteSchema.safeParse({ nome: "Maria Silva", cep: "59600000", telefone: "+5584999990000" }).success).toBe(true);
    expect(cadastroClienteSchema.safeParse({ nome: "Maria Silva", cep: "59600000", telefone: "84 99999-0000" }).success).toBe(false);
  });
});
