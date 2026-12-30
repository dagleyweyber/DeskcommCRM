import { describe, expect, it } from "vitest";

import { chavesDeImportacao } from "@/lib/financeiro/server";
import { centsParaPlanilha, converterPlanilha, lerCsv, lerData, paraCsv } from "@/lib/financeiro/csv";

describe("lerCsv", () => {
  it("detecta ; e respeita aspas com separador e quebra de linha dentro", () => {
    const m = lerCsv('﻿data;descricao;valor\r\n01/12/2026;"Aluguel; sala 2";3.500,00\n02/12/2026;"Linha\ncom quebra";10\n');
    expect(m).toEqual([
      ["data", "descricao", "valor"],
      ["01/12/2026", "Aluguel; sala 2", "3.500,00"],
      ["02/12/2026", "Linha\ncom quebra", "10"],
    ]);
  });

  it("detecta vírgula quando é ela que separa o cabeçalho", () => {
    expect(lerCsv("data,descricao,valor\n2026-12-01,Luz,\"1,5\"")[1]).toEqual(["2026-12-01", "Luz", "1,5"]);
  });
});

describe("lerData", () => {
  it("aceita dd/mm/aaaa, dd/mm/aa e ISO; recusa data que não existe", () => {
    expect(lerData("31/12/2026")).toBe("2026-12-31");
    expect(lerData("1/2/26")).toBe("2026-02-01");
    expect(lerData("2026-12-31")).toBe("2026-12-31");
    expect(lerData("31/02/2026")).toBeNull();
    expect(lerData("ontem")).toBeNull();
  });
});

describe("converterPlanilha", () => {
  it("converte com cabeçalho acentuado e valor/forma em pt-BR", () => {
    const r = converterPlanilha([
      ["Data", "Tipo", "Descrição", "Valor", "Categoria", "Forma", "Situação"],
      ["05/12/2026", "Despesa", "Aluguel dezembro", "R$ 3.500,00", "1.01", "Pix", "pago"],
      ["06/12/2026", "receita", "Venda balcão", "249.90", "6.01", "crédito", "pendente"],
    ]);
    expect(r.erros).toEqual([]);
    expect(r.linhas[0]).toMatchObject({
      data_competencia: "2026-12-05", tipo: "despesa", valor_cents: 350000,
      categoria_codigo: "1.01", forma_pagamento: "pix", status: "pago", data_pagamento: "2026-12-05",
    });
    expect(r.linhas[1]).toMatchObject({ tipo: "receita", valor_cents: 24990, forma_pagamento: "cartao_credito", status: "pendente", data_pagamento: null });
  });

  it("sem coluna tipo, valor negativo vira despesa", () => {
    const r = converterPlanilha([["data", "descricao", "valor"], ["01/12/2026", "Tarifa banco", "-12,50"]]);
    expect(r.linhas[0]).toMatchObject({ tipo: "despesa", valor_cents: 1250 });
  });

  it("aponta a linha da planilha em cada erro e segue com as boas", () => {
    const r = converterPlanilha([
      ["data", "descricao", "valor", "tipo"],
      ["99/99/2026", "x data", "10", "despesa"],
      ["01/12/2026", "ok", "10", "despesa"],
      ["01/12/2026", "sem valor", "", "despesa"],
      ["01/12/2026", "Tipo estranho", "10", "talvez"],
      ["01/12/2026", "Linha boa", "10", "despesa"],
    ]);
    expect(r.erros.map((e) => e.linha)).toEqual([2, 3, 4, 5]);
    expect(r.linhas).toHaveLength(1);
  });

  it("recusa planilha sem coluna obrigatória", () => {
    expect(converterPlanilha([["data", "valor"], ["01/12/2026", "1"]]).erros[0]?.motivo).toMatch(/descricao/);
  });
});

describe("exportação", () => {
  it("gera CSV com BOM, ; e aspas onde precisa", () => {
    expect(paraCsv([["a", 'b"c', "d;e"], [1, null, centsParaPlanilha(123456)]])).toBe(
      '﻿a;"b""c";"d;e"\r\n1;;1234,56',
    );
  });
});

describe("chavesDeImportacao", () => {
  const linha = { data_competencia: "2026-12-01", tipo: "despesa" as const, descricao: "Café", valor_cents: 500 };

  it("mesma planilha gera as mesmas chaves (reimportar não duplica)", () => {
    const a = chavesDeImportacao("org", [linha, linha], new Map());
    const b = chavesDeImportacao("org", [linha, linha], new Map());
    expect(a).toEqual(b);
  });

  it("linhas idênticas no mesmo arquivo recebem chaves diferentes; outra org também", () => {
    const [x, y] = chavesDeImportacao("org", [linha, linha], new Map());
    expect(x).not.toBe(y);
    expect(chavesDeImportacao("outra", [linha], new Map())[0]).not.toBe(x);
    expect(x).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });
});
