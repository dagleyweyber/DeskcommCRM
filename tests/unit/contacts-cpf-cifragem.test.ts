import { createHash } from "node:crypto";

import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * CPF em repouso: HMAC para busca, AES-256-GCM para guardar, chave fora do banco.
 * Os testes provam as propriedades que importam para LGPD — não a biblioteca.
 */

const envFalso = vi.hoisted(() => ({ CPF_ENCRYPTION_KEY: "" }));
vi.mock("@/lib/env", () => ({ env: envFalso }));

import {
  CpfCifragemIndisponivel,
  cifrarCpf,
  cpfCifragemDisponivel,
  decifrarCpf,
  formatarCpf,
  hashCpf,
} from "@/lib/contacts/cpf";

const CHAVE_A = "Y2hhdmUtZGUtdGVzdGUtMzItYnl0ZXMtYmFzZTY0IQ==";
const CHAVE_B = "b3V0cmEtY2hhdmUtZGUtdGVzdGUtMzItYnl0ZXMhIQ==";
const CPF = "529.982.247-25";

beforeEach(() => {
  envFalso.CPF_ENCRYPTION_KEY = CHAVE_A;
});

describe("hashCpf (cpf_hash)", () => {
  it("é estável e ignora pontuação: busca exata funciona", () => {
    expect(hashCpf(CPF)).toBe(hashCpf("52998224725"));
    expect(hashCpf(CPF)).toMatch(/^[0-9a-f]{64}$/);
  });

  it("NÃO é SHA-256 puro: sem a chave, o hash não se reverte por força bruta", () => {
    const sha256Puro = createHash("sha256").update("52998224725").digest("hex");
    expect(hashCpf(CPF)).not.toBe(sha256Puro);
  });

  it("depende da chave", () => {
    const comA = hashCpf(CPF);
    envFalso.CPF_ENCRYPTION_KEY = CHAVE_B;
    expect(hashCpf(CPF)).not.toBe(comA);
  });
});

describe("cifrarCpf / decifrarCpf (cpf_encrypted)", () => {
  it("ida e volta devolve os 11 dígitos", () => {
    expect(decifrarCpf(cifrarCpf(CPF))).toBe("52998224725");
  });

  it("o literal bytea não contém o CPF em claro", () => {
    const lit = cifrarCpf(CPF);
    expect(lit.startsWith("\\x01")).toBe(true);
    expect(Buffer.from(lit.slice(2), "hex").toString("latin1")).not.toContain("52998224725");
  });

  it("IV aleatório: cifrar duas vezes dá resultados diferentes", () => {
    expect(cifrarCpf(CPF)).not.toBe(cifrarCpf(CPF));
  });

  it("com outra chave não decifra (GCM autentica)", () => {
    const lit = cifrarCpf(CPF);
    envFalso.CPF_ENCRYPTION_KEY = CHAVE_B;
    expect(() => decifrarCpf(lit)).toThrow();
  });

  it("cifrado adulterado é recusado", () => {
    const lit = cifrarCpf(CPF);
    const ultimo = lit.slice(-2) === "00" ? "01" : "00";
    expect(() => decifrarCpf(lit.slice(0, -2) + ultimo)).toThrow();
  });

  it("aceita o formato que o PostgREST devolve (Buffer)", () => {
    const lit = cifrarCpf(CPF);
    expect(decifrarCpf(Buffer.from(lit.slice(2), "hex"))).toBe("52998224725");
  });
});

describe("sem chave configurada", () => {
  it("falha fechado com erro próprio (o chamador responde 503)", () => {
    envFalso.CPF_ENCRYPTION_KEY = "";
    expect(cpfCifragemDisponivel()).toBe(false);
    expect(() => hashCpf(CPF)).toThrow(CpfCifragemIndisponivel);
    expect(() => cifrarCpf(CPF)).toThrow(CpfCifragemIndisponivel);
  });

  it("chave curta demais também conta como ausente", () => {
    envFalso.CPF_ENCRYPTION_KEY = "curta";
    expect(cpfCifragemDisponivel()).toBe(false);
  });
});

it("formatarCpf", () => {
  expect(formatarCpf("52998224725")).toBe("529.982.247-25");
});
