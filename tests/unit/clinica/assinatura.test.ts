import { describe, expect, it } from "vitest";

import {
  RE_TOKEN,
  assinarSchema,
  conferirDocumentoSchema,
  cpfMascarado,
  linkWhatsApp,
  mesmoNumero,
  numeroCanonicoWhatsApp,
  numeroParaExibir,
  primeiroNome,
  textoDeConfirmacao,
  textoDoLink,
} from "@/lib/clinica/assinatura";

describe("token do link", () => {
  it("32 bytes em base64url = 43 caracteres; outra coisa não passa", () => {
    expect(RE_TOKEN.test("a".repeat(43))).toBe(true);
    expect(RE_TOKEN.test("a".repeat(42))).toBe(false);
    expect(RE_TOKEN.test(`${"a".repeat(42)}/`)).toBe(false);
  });
});

describe("textos", () => {
  it("mensagem do link: primeiro nome, clínica, resumo, link e validade", () => {
    const t = textoDoLink({ nome: "Maria da Silva", clinica: "Clínica X", resumo: "Laser 10", url: "https://crm/assinar/abc", expiraEm: "05/12/2026 10:00" });
    expect(t).toContain("Olá, Maria!");
    expect(t).toContain("Clínica X");
    expect(t).toContain("https://crm/assinar/abc");
    expect(t).toContain("05/12/2026 10:00");
  });

  it("primeiro nome com nome vazio não quebra a saudação", () => {
    expect(primeiroNome("   ")).toBe("tudo bem");
  });

  it("confirmação leva o código do contrato e o código de 6 dígitos", () => {
    expect(textoDeConfirmacao("3F9A12BC", "482913")).toBe("Confirmo que estou assinando o contrato 3F9A12BC. Código: 482913");
  });

  it("wa.me só com número válido, texto codificado", () => {
    expect(linkWhatsApp("+55 (84) 99999-0000", "olá 1")).toBe("https://wa.me/5584999990000?text=ol%C3%A1%201");
    expect(linkWhatsApp(null, "x")).toBeNull();
    expect(linkWhatsApp("123", "x")).toBeNull();
  });

  it("número do canal gravado sem o nono dígito (QR) → link e tela com o 9 (caso Mossoró 2026-12-16)", () => {
    expect(numeroCanonicoWhatsApp("558499824155")).toBe("5584999824155");
    expect(linkWhatsApp("558499824155", "x")).toBe("https://wa.me/5584999824155?text=x");
    expect(numeroParaExibir("558499824155")).toBe("+55 (84) 99982-4155");
    // já completo, fixo (começa em 2-5) e estrangeiro ficam como estão
    expect(numeroCanonicoWhatsApp("5584999824155")).toBe("5584999824155");
    expect(numeroCanonicoWhatsApp("558432124155")).toBe("558432124155");
    expect(numeroCanonicoWhatsApp("14155550100")).toBe("14155550100");
    expect(numeroParaExibir("+5584959266458")).toBe("+55 (84) 95926-6458");
    expect(numeroParaExibir(null)).toBeNull();
  });

  it("CPF mascarado no relatório não expõe os dígitos das pontas", () => {
    expect(cpfMascarado("529.982.247-25")).toBe("***.982.247-**");
  });
});

describe("validação da página pública", () => {
  it("CPF inválido é recusado antes de ir ao banco", () => {
    expect(conferirDocumentoSchema.safeParse({ cpf: "111.111.111-11", nascimento: "1990-01-01" }).success).toBe(false);
    expect(conferirDocumentoSchema.safeParse({ cpf: "529.982.247-25", nascimento: "1990-01-01" }).success).toBe(true);
  });

  it("assinar exige o aceite marcado e o hash do PDF", () => {
    const base = { aceite_texto: "Aceito assinar eletronicamente.", documento_sha256: "a".repeat(64) };
    expect(assinarSchema.safeParse({ ...base, concordo: true }).success).toBe(true);
    expect(assinarSchema.safeParse({ ...base, concordo: false }).success).toBe(false);
    expect(assinarSchema.safeParse({ ...base, documento_sha256: "x", concordo: true }).success).toBe(false);
  });
});

describe("mesmoNumero (cliente = número da clínica)", () => {
  it("mesmo número com e sem +55 e com o nono dígito", () => {
    expect(mesmoNumero("+55 84 99999-9030", "5584999999030")).toBe(true);
    expect(mesmoNumero("+5584999999030", "558499999030")).toBe(true);
  });
  it("números diferentes ou ausentes", () => {
    expect(mesmoNumero("+5584999999030", "+5584999999031")).toBe(false);
    expect(mesmoNumero(null, "+5584999999030")).toBe(false);
  });
});
