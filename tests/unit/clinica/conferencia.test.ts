import { describe, expect, it } from "vitest";

import {
  acaoConferenciaSchema,
  csvDoExtrato,
  filtrarExtrato,
  periodoDoPreset,
  periodoSchema,
  resumirExtrato,
  rotuloForma,
  type LinhaExtrato,
} from "@/lib/clinica/conferencia";

let n = 0;
const linha = (over: Partial<LinhaExtrato> = {}): LinhaExtrato => ({
  pagamento_id: `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`,
  venda_id: "v1",
  criado_em: "2026-12-23T18:30:00Z",
  data: "2026-12-23",
  venda_status: "confirmada",
  cancelamento_motivo: null,
  cliente: "Maria José",
  cliente_telefone: "+5584999990000",
  vendedor: "Ana",
  itens: "Pacote Capilar ×2",
  servicos_cents: 100000,
  produtos_cents: 0,
  venda_subtotal_cents: 100000,
  venda_desconto_cents: 0,
  venda_total_cents: 100000,
  forma: "pix",
  parcelas: 1,
  valor_cents: 100000,
  primeiro_vencimento: null,
  observacao: null,
  conferencia_status: "pendente",
  referencia: null,
  motivo: null,
  resposta: null,
  atualizado_por: null,
  atualizado_em: null,
  ...over,
});

describe("conferência — resumo", () => {
  const linhas = [
    linha({ valor_cents: 60000, forma: "pix", conferencia_status: "conferido" }),
    linha({ valor_cents: 40000, forma: "cartao_credito", parcelas: 3 }),
    linha({ venda_id: "v2", valor_cents: 5000, forma: "dinheiro", conferencia_status: "divergente" }),
    linha({ venda_id: "v3", valor_cents: 99999, venda_status: "cancelada" }),
    linha({ venda_id: "v4", valor_cents: 7777, venda_status: "aguardando_aprovacao" }),
  ];
  const r = resumirExtrato(linhas);

  it("soma só vendas válidas; canceladas e em aprovação ficam fora", () => {
    expect(r.total_cents).toBe(105000);
    expect(r.linhas_validas).toBe(3);
    expect(r.vendas_validas).toBe(2);
    expect(r.fora_da_conta).toBe(2);
  });

  it("separa por situação e calcula o progresso pelo VALOR conferido", () => {
    expect(r.por_status.conferido).toEqual({ qtd: 1, cents: 60000 });
    expect(r.por_status.pendente).toEqual({ qtd: 1, cents: 40000 });
    expect(r.por_status.divergente).toEqual({ qtd: 1, cents: 5000 });
    expect(r.progresso).toBeCloseTo(60000 / 105000);
  });

  it("totais por forma, do maior para o menor", () => {
    expect(r.por_forma.map((f) => f.forma)).toEqual(["pix", "cartao_credito", "dinheiro"]);
  });

  it("período vazio não divide por zero", () => {
    expect(resumirExtrato([]).progresso).toBe(0);
  });
});

describe("conferência — filtros", () => {
  const linhas = [
    linha({ cliente: "João Ávila", forma: "pix" }),
    linha({ cliente: "Maria", forma: "dinheiro", conferencia_status: "conferido", referencia: "NSU 4471" }),
  ];

  it("busca ignora acento e caixa; acha por referência e telefone", () => {
    expect(filtrarExtrato(linhas, { busca: "joao avila" })).toHaveLength(1);
    expect(filtrarExtrato(linhas, { busca: "nsu 4471" })).toHaveLength(1);
    expect(filtrarExtrato(linhas, { busca: "99999" })).toHaveLength(2);
  });

  it("filtra por situação e forma", () => {
    expect(filtrarExtrato(linhas, { status: "conferido" })).toHaveLength(1);
    expect(filtrarExtrato(linhas, { forma: "pix" })).toHaveLength(1);
    expect(filtrarExtrato(linhas, { status: "todos", forma: "todas" })).toHaveLength(2);
  });
});

describe("conferência — períodos", () => {
  it("atalhos a partir de hoje", () => {
    expect(periodoDoPreset("hoje", "2026-12-24")).toEqual({ de: "2026-12-24", ate: "2026-12-24" });
    expect(periodoDoPreset("ontem", "2026-12-01")).toEqual({ de: "2026-11-30", ate: "2026-11-30" });
    expect(periodoDoPreset("7dias", "2026-12-24")).toEqual({ de: "2026-12-18", ate: "2026-12-24" });
    expect(periodoDoPreset("mes", "2026-12-24")).toEqual({ de: "2026-12-01", ate: "2026-12-24" });
    expect(periodoDoPreset("mes_passado", "2026-03-10")).toEqual({ de: "2026-02-01", ate: "2026-02-28" });
  });

  it("período: até 92 dias, fim depois do início", () => {
    expect(periodoSchema.safeParse({ de: "2026-10-01", ate: "2026-12-31" }).success).toBe(true);
    expect(periodoSchema.safeParse({ de: "2026-09-01", ate: "2026-12-31" }).success).toBe(false);
    expect(periodoSchema.safeParse({ de: "2026-12-10", ate: "2026-12-01" }).success).toBe(false);
  });
});

describe("conferência — ações", () => {
  const id = "00000000-0000-4000-8000-000000000001";
  it("divergir/responder/desfazer exigem texto; conferir aceita lote", () => {
    expect(acaoConferenciaSchema.safeParse({ acao: "divergir", pagamento: id, texto: "x" }).success).toBe(false);
    expect(acaoConferenciaSchema.safeParse({ acao: "divergir", pagamento: id, texto: "Pix não caiu" }).success).toBe(true);
    expect(acaoConferenciaSchema.safeParse({ acao: "conferir", pagamentos: [] }).success).toBe(false);
    expect(acaoConferenciaSchema.safeParse({ acao: "conferir", pagamentos: [id, id], referencia: "extrato" }).success).toBe(true);
  });
});

describe("conferência — planilha", () => {
  it("rótulo da forma com parcelas", () => {
    expect(rotuloForma("cartao_credito", 3)).toBe("Cartão de crédito 3x");
    expect(rotuloForma("link_pagamento", 1)).toBe("Link de pagamento");
  });

  it("CSV com BOM, ';', vírgula decimal e campo com aspas escapado", () => {
    const csv = csvDoExtrato([linha({ itens: 'Kit "Revita"; shampoo', valor_cents: 123456 })]);
    expect(csv.startsWith("﻿Data;Hora;Cliente")).toBe(true);
    const [, l1] = csv.slice(1).split("\r\n");
    expect(l1).toContain("23/12/2026;15:30;Maria José");
    expect(l1).toContain('"Kit ""Revita""; shampoo"');
    expect(l1).toContain(";1234,56;");
    expect(l1).toContain(";A conferir;");
  });
});
