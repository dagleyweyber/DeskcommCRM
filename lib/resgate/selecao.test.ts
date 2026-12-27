import { describe, expect, it, vi } from "vitest";

import { codificarCursor, lerCursor, lerPessoas, pedidoDePessoasSchema, resgateHabilitado } from "./selecao";

const ORG = "11111111-1111-4111-8111-111111111111";
const id = (n: number) => `22222222-2222-4222-8222-${String(n).padStart(12, "0")}`;

describe("chave por clínica", () => {
  it("só liga com `true` explícito", () => {
    expect(resgateHabilitado({ resgate: { habilitado: true } })).toBe(true);
    for (const s of [null, undefined, {}, { resgate: {} }, { resgate: { habilitado: "true" } }, { resgate: true }]) {
      expect(resgateHabilitado(s)).toBe(false);
    }
  });
});

describe("cursor e pedido", () => {
  it("vai e volta sem perder os microssegundos; lixo vira null", () => {
    const c = { antes: "2026-12-20T10:00:00.123456+00:00", id: id(1) };
    expect(lerCursor(codificarCursor(c))).toEqual(c);
    expect(lerCursor("lixo")).toBeNull();
  });
  it("grupo de fora não é listável", () => {
    expect(pedidoDePessoasSchema.safeParse({ grupo: "parou" }).success).toBe(true);
    expect(pedidoDePessoasSchema.safeParse({ grupo: "cliente" }).success).toBe(false);
  });
});

describe("lerPessoas", () => {
  const linha = (n: number) => ({
    contact_id: id(n),
    display_name: "Contato 123@lid",
    name: null,
    phone_number: "+5584999990000",
    conversation_id: null,
    referencia: "2026-12-20T10:00:00.123456+00:00",
    ultima_da_pessoa: null,
    ultima_da_clinica: null,
    negocio: "aberto",
  });
  it("mostra 50, aponta a próxima página e usa a organização pedida", async () => {
    const rpc = vi.fn(async () => ({ data: Array.from({ length: 51 }, (_, i) => linha(i)), error: null }));
    const r = await lerPessoas({ rpc } as never, ORG, "parou", null);
    expect(rpc).toHaveBeenCalledWith("fn_resgate_pessoas", expect.objectContaining({ p_org: ORG, p_grupo: "parou" }));
    expect(r.pessoas).toHaveLength(50);
    expect(r.pessoas[0]?.nome).toBe("+5584999990000");
    expect(lerCursor(r.proximo!)?.id).toBe(id(49));
  });
  it("última página não oferece próxima", async () => {
    const rpc = vi.fn(async () => ({ data: [linha(1)], error: null }));
    expect((await lerPessoas({ rpc } as never, ORG, "parou", null)).proximo).toBeNull();
  });
});
