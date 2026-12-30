import { describe, expect, it } from "vitest";

import {
  compararContagem,
  dataPorExtenso,
  fecharCaixaSchema,
  linkWhatsApp,
  montarMensagemFechamento,
  movimentoCaixaSchema,
  precisaSangria,
  vendasDepoisDoFechamento,
  type DiaDoCaixa,
  type MovimentoCaixa,
  type ResumoCaixa,
} from "@/lib/clinica/caixa";

const resumo = (over: Partial<ResumoCaixa> = {}): ResumoCaixa => ({
  data: "2026-12-23",
  recebido: {
    dinheiro: 35505,
    credito_parcelado: 150000,
    credito_avista: 80000,
    debito: 0,
    transferencia: 0,
    pix: 120000,
    link_pagamento: 20000,
    boleto: 0,
    outro: 0,
    total: 405505,
  },
  vendas: { qtd: 4, total_cents: 405505, servicos_cents: 370505, produtos_cents: 35000 },
  mes: { qtd: 40, total_cents: 8920000, servicos_cents: 8230000, produtos_cents: 690000, meta_cents: 14400000 },
  movimentos: { entradas_cents: 0, saidas_cents: 5000, sangrias_cents: 30000 },
  abertura_cents: 10000,
  esperado_gaveta_cents: 10505,
  ...over,
});

const movs: MovimentoCaixa[] = [
  { id: "1", tipo: "saida", valor_cents: 5000, descricao: "Café", responsavel: null, destino: null, criado_em: "" },
  { id: "2", tipo: "sangria", valor_cents: 30000, descricao: null, responsavel: "João", destino: "deposito", criado_em: "" },
];

const caixa = (contado: number | null, justificativa: string | null = null) => ({
  data: "2026-12-23",
  fechado_em: "2026-12-23T22:05:00Z",
  contado_cents: contado,
  justificativa,
});

describe("caixa — contas", () => {
  it("compara a contagem com o esperado", () => {
    expect(compararContagem(10505, 10505)).toEqual({ situacao: "confere", diferencaCents: 0 });
    expect(compararContagem(10505, 9505)).toEqual({ situacao: "falta", diferencaCents: -1000 });
    expect(compararContagem(10505, 11505)).toEqual({ situacao: "sobra", diferencaCents: 1000 });
  });

  it("pede sangria só ACIMA de R$ 200", () => {
    expect(precisaSangria(20000)).toBe(false);
    expect(precisaSangria(20001)).toBe(true);
  });

  it("data por extenso usa a data civil (sem fuso)", () => {
    expect(dataPorExtenso("2026-12-23")).toBe("Quarta, 23/12/2026");
    expect(dataPorExtenso("2026-12-27")).toBe("Domingo, 27/12/2026");
  });

  it("detecta venda registrada depois do fechamento", () => {
    const foto = resumo();
    const dia = {
      caixa: { resumo: foto },
      resumo: resumo({ recebido: { ...foto.recebido, total: foto.recebido.total + 5000 } }),
    } as unknown as DiaDoCaixa;
    expect(vendasDepoisDoFechamento(dia)).toBe(5000);
  });
});

describe("caixa — validação de entrada", () => {
  it("sangria exige quem retirou e destino", () => {
    expect(movimentoCaixaSchema.safeParse({ tipo: "sangria", valor_cents: 100 }).success).toBe(false);
    expect(
      movimentoCaixaSchema.safeParse({ tipo: "sangria", valor_cents: 100, responsavel: "João", destino: "gestor" }).success,
    ).toBe(true);
    expect(
      movimentoCaixaSchema.safeParse({ tipo: "sangria", valor_cents: 100, responsavel: "João", destino: "banco" }).success,
    ).toBe(false);
  });

  it("saída exige descrição; entrada não", () => {
    expect(movimentoCaixaSchema.safeParse({ tipo: "saida", valor_cents: 100 }).success).toBe(false);
    expect(movimentoCaixaSchema.safeParse({ tipo: "saida", valor_cents: 100, descricao: "Café" }).success).toBe(true);
    expect(movimentoCaixaSchema.safeParse({ tipo: "entrada", valor_cents: 100 }).success).toBe(true);
  });

  it("valor zero ou negativo é recusado; contagem zero é aceita", () => {
    expect(movimentoCaixaSchema.safeParse({ tipo: "entrada", valor_cents: 0 }).success).toBe(false);
    expect(fecharCaixaSchema.safeParse({ contado_cents: 0 }).success).toBe(true);
    expect(fecharCaixaSchema.safeParse({ contado_cents: -1 }).success).toBe(false);
  });
});

describe("caixa — mensagem de fechamento", () => {
  const msg = montarMensagemFechamento({
    unidade: "RevitaFio Mossoró",
    caixa: caixa(10505),
    resumo: resumo(),
    movimentos: movs,
    fechadoPor: "Ana",
  });

  it("tem cabeçalho com unidade, data e quem fechou", () => {
    expect(msg).toContain("📊 *Fechamento de caixa — RevitaFio Mossoró*");
    expect(msg).toContain("📅 Quarta, 23/12/2026 · fechado por Ana às 19:05");
  });

  it("lista só as formas com valor, na ordem do relatório", () => {
    expect(msg).toContain("💰 *Recebido hoje: R$ 4.055,05*");
    const ordem = ["• Dinheiro:", "• Crédito parcelado:", "• Crédito à vista:", "• Pix:", "• Link de pagamento:"];
    const pos = ordem.map((o) => msg.indexOf(o));
    expect(pos.every((p) => p >= 0)).toBe(true);
    expect([...pos].sort((a, b) => a - b)).toEqual(pos);
    expect(msg).not.toContain("Débito");
    expect(msg).not.toContain("Transferência");
    expect(msg).toContain("↳ Serviços R$ 3.705,05 · Produtos R$ 350,00");
  });

  it("mostra a sangria com o gestor e o destino", () => {
    expect(msg).toContain("• Saída: − R$ 50,00 (Café)");
    expect(msg).toContain("• Sangria: − R$ 300,00 (João · depositado na conta da empresa)");
  });

  it("fecha a conta da gaveta e o que fica para amanhã", () => {
    expect(msg).toContain("Abertura R$ 100,00 + dinheiro R$ 355,05 − saídas/sangrias R$ 350,00");
    expect(msg).toContain("Esperado R$ 105,05 · Contado R$ 105,05 ✅");
    expect(msg).toContain("*Fica na loja para amanhã: R$ 105,05*");
    expect(msg).not.toContain("fazer sangria");
  });

  it("acumulado do mês com % da meta", () => {
    expect(msg).toContain("📈 *Acumulado de dezembro*");
    expect(msg).toContain("• *Total: R$ 89.200,00* (62% da meta)");
  });

  it("diferença aparece com o motivo; gaveta acima do limite avisa sangria", () => {
    const m = montarMensagemFechamento({
      unidade: "X",
      caixa: caixa(25505, "troco errado"),
      resumo: resumo({ esperado_gaveta_cents: 24505 }),
      movimentos: [],
    });
    expect(m).toContain("⚠️ sobram R$ 10,00");
    expect(m).toContain("Motivo: troco errado");
    expect(m).toContain("⚠️ Acima de R$ 200,00 — fazer sangria");
    expect(m).not.toContain("Outros movimentos");
  });

  it("dia sem venda diz isso, sem linhas zeradas", () => {
    const zero = resumo({
      recebido: {
        dinheiro: 0, credito_parcelado: 0, credito_avista: 0, debito: 0, transferencia: 0,
        pix: 0, link_pagamento: 0, boleto: 0, outro: 0, total: 0,
      },
      vendas: { qtd: 0, total_cents: 0, servicos_cents: 0, produtos_cents: 0 },
    });
    const m = montarMensagemFechamento({ unidade: "X", caixa: caixa(10000), resumo: zero, movimentos: [] });
    expect(m).toContain("• Nenhum recebimento");
    expect(m).not.toContain("↳ Serviços");
  });

  it("não usa espaço inquebrável (o WhatsApp mostra estranho em alguns aparelhos)", () => {
    expect(msg).not.toMatch(/ /);
  });

  it("link do WhatsApp leva a mensagem codificada", () => {
    expect(linkWhatsApp("a b\nc")).toBe("https://wa.me/?text=a%20b%0Ac");
  });
});
