import { describe, expect, it } from "vitest";

import {
  CLAUSULA_ACEITE_EXEMPLO,
  CORPO_EXEMPLO,
  montarBlocos,
  rascunhoContratoSchema,
  substituirVariaveis,
  variaveisDesconhecidas,
  versoesDoModelo,
  type VersaoContrato,
} from "@/lib/clinica/contratos";

/**
 * O texto do modelo NÃO é HTML e só aceita variáveis da lista: variável
 * desconhecida não pode virar texto cru (ou vazio silencioso) dentro de um
 * contrato que o cliente vai assinar.
 */

describe("variaveisDesconhecidas", () => {
  it("o modelo de exemplo só usa variáveis conhecidas", () => {
    expect(variaveisDesconhecidas(CORPO_EXEMPLO)).toEqual([]);
    expect(variaveisDesconhecidas(CLAUSULA_ACEITE_EXEMPLO)).toEqual([]);
  });

  it("aponta variável fora da lista", () => {
    expect(variaveisDesconhecidas("Olá {{cliente.nome}} e {{cliente.rg}}")).toEqual(["cliente.rg"]);
  });

  it("aponta chave mal fechada", () => {
    expect(variaveisDesconhecidas("Olá {{cliente.nome}")).toEqual(["{{ … }} mal fechada"]);
  });

  it("aceita espaços dentro das chaves", () => {
    expect(variaveisDesconhecidas("{{ cliente.nome }}")).toEqual([]);
  });
});

describe("rascunhoContratoSchema", () => {
  const base = { nome: "Contrato", corpo: "# Contrato\n\n{{cliente.nome}}", clausula_aceite: CLAUSULA_ACEITE_EXEMPLO };

  it("aceita o rascunho válido", () => {
    expect(rascunhoContratoSchema.safeParse(base).success).toBe(true);
  });

  it("recusa variável desconhecida no corpo e na cláusula", () => {
    expect(rascunhoContratoSchema.safeParse({ ...base, corpo: "{{cliente.senha}}" }).success).toBe(false);
    expect(rascunhoContratoSchema.safeParse({ ...base, clausula_aceite: "Aceito {{x.y}} eletronicamente" }).success).toBe(false);
  });

  it("recusa cláusula de aceite vazia (a assinatura eletrônica exige)", () => {
    expect(rascunhoContratoSchema.safeParse({ ...base, clausula_aceite: "ok" }).success).toBe(false);
  });
});

describe("montarBlocos", () => {
  const valores = { "cliente.nome": "Maria", "venda.total": "R$ 2.000,00", "venda.itens": "Laser (1x)" } as const;

  it("títulos, parágrafos, listas e negrito", () => {
    const b = montarBlocos("# Contrato\n\n## Partes\n**Cliente:** {{cliente.nome}}\nsegunda linha\n\n- item {{venda.total}}", valores);
    expect(b).toEqual([
      { tipo: "h1", trechos: [{ texto: "Contrato", negrito: false }] },
      { tipo: "h2", trechos: [{ texto: "Partes", negrito: false }] },
      {
        tipo: "p",
        trechos: [
          { texto: "Cliente:", negrito: true },
          { texto: " Maria segunda linha", negrito: false },
        ],
      },
      { tipo: "li", trechos: [{ texto: "item R$ 2.000,00", negrito: false }] },
    ]);
  });

  it("variável de bloco sozinha na linha vira tabela; no meio da frase vira texto", () => {
    expect(montarBlocos("{{venda.itens}}", valores)).toEqual([{ tipo: "itens" }]);
    expect(montarBlocos("{{ venda.pagamento }}", valores)).toEqual([{ tipo: "pagamento" }]);
    expect(montarBlocos("Itens: {{venda.itens}}.", valores)).toEqual([
      { tipo: "p", trechos: [{ texto: "Itens: Laser (1x).", negrito: false }] },
    ]);
  });

  it("HTML no texto sai como texto, nunca como marcação", () => {
    const b = montarBlocos("<script>alert(1)</script>", valores);
    expect(b).toEqual([{ tipo: "p", trechos: [{ texto: "<script>alert(1)</script>", negrito: false }] }]);
  });

  it("substituirVariaveis troca só as conhecidas", () => {
    expect(substituirVariaveis("Eu, {{cliente.nome}}, aceito.", valores)).toBe("Eu, Maria, aceito.");
  });
});

describe("versoesDoModelo", () => {
  const v = (versao: number, status: "rascunho" | "publicada"): VersaoContrato => ({
    id: `v${versao}`,
    versao,
    status,
    corpo: "",
    clausula_aceite: "",
    publicada_em: status === "publicada" ? "2026-12-03T00:00:00Z" : null,
    updated_at: "2026-12-03T00:00:00Z",
  });

  it("vale a ÚLTIMA publicada; o rascunho é separado", () => {
    const r = versoesDoModelo({ versoes: [v(1, "publicada"), v(3, "rascunho"), v(2, "publicada")] });
    expect(r.publicada?.versao).toBe(2);
    expect(r.rascunho?.versao).toBe(3);
  });

  it("nunca publicado", () => {
    expect(versoesDoModelo({ versoes: [v(1, "rascunho")] }).publicada).toBeNull();
  });
});
