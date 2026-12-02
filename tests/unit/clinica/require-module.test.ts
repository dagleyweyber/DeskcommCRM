import { beforeEach, describe, expect, it, vi } from "vitest";

import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { modulosAtivosDaOrg, orgsComModulo, requireModule } from "@/lib/clinica/modulos/server";

/**
 * Trava 2 (API) e trava 4 (jobs) do ADR-0003.
 *
 * requireModule pergunta ao banco com a sessão de quem chama — a MESMA função
 * das policies —, então o dublê aqui só controla o que o rpc devolve. O que se
 * prova: sem módulo é 404 (não 403, não revela que o recurso existe); erro do
 * banco não vira "liberado".
 */

vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));

const ORG = "22222222-2222-4222-8222-222222222222";

function rpcDevolve(data: unknown, error: unknown = null) {
  const rpc = vi.fn(async () => ({ data, error }));
  vi.mocked(createClient).mockResolvedValue({ rpc } as never);
  return rpc;
}

function tabelaDevolve(data: unknown, error: unknown = null) {
  const filtros: Array<[string, unknown]> = [];
  const builder = {
    select: () => builder,
    eq: (col: string, val: unknown) => {
      filtros.push([col, val]);
      return builder;
    },
    then(resolve: (v: { data: unknown; error: unknown }) => unknown) {
      return Promise.resolve(resolve({ data, error }));
    },
  };
  const from = vi.fn(() => builder);
  vi.mocked(createAdminClient).mockReturnValue({ from } as never);
  return { from, filtros };
}

beforeEach(() => vi.clearAllMocks());

describe("requireModule", () => {
  it("libera quando o banco diz que a org tem o módulo", async () => {
    const rpc = rpcDevolve(true);
    const r = await requireModule(ORG, "clinica_pacotes");
    expect(r.ok).toBe(true);
    expect(rpc).toHaveBeenCalledWith("fn_org_has_module", {
      p_org: ORG,
      p_module: "clinica_pacotes",
    });
  });

  it("sem módulo responde 404 not_found — não revela que o recurso existe", async () => {
    rpcDevolve(false);
    const r = await requireModule(ORG, "clinica_estoque", { requestId: "req-1" });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.response.status).toBe(404);
    const body = await r.response.json();
    expect(body.error.code).toBe("not_found");
  });

  it("resposta não-booleana (null) também é negada", async () => {
    rpcDevolve(null);
    const r = await requireModule(ORG, "clinica_pacotes");
    expect(r.ok).toBe(false);
  });

  it("erro do banco é 500, nunca liberação", async () => {
    rpcDevolve(null, { message: "boom" });
    const r = await requireModule(ORG, "clinica_pacotes");
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.response.status).toBe(500);
  });
});

describe("modulosAtivosDaOrg (navegação)", () => {
  it("devolve só módulos ativos e conhecidos, filtrando pela org", async () => {
    const { from, filtros } = tabelaDevolve([
      { module: "clinica_pacotes" },
      { module: "modulo_que_nao_existe" },
    ]);
    expect(await modulosAtivosDaOrg(ORG)).toEqual(["clinica_pacotes"]);
    expect(from).toHaveBeenCalledWith("organization_modules");
    expect(filtros).toContainEqual(["organization_id", ORG]);
    expect(filtros).toContainEqual(["status", "active"]);
  });

  it("falha fechada: erro (ex.: tabela ainda não existe) vira lista vazia", async () => {
    tabelaDevolve(null, { code: "42P01", message: "relation does not exist" });
    expect(await modulosAtivosDaOrg(ORG)).toEqual([]);
  });
});

describe("orgsComModulo (jobs)", () => {
  it("lista as orgs com o módulo ativo", async () => {
    const { filtros } = tabelaDevolve([{ organization_id: ORG }]);
    expect(await orgsComModulo("clinica_estoque")).toEqual([ORG]);
    expect(filtros).toContainEqual(["module", "clinica_estoque"]);
    expect(filtros).toContainEqual(["status", "active"]);
  });

  it("erro vira lista vazia: job não roda para ninguém", async () => {
    tabelaDevolve(null, { message: "boom" });
    expect(await orgsComModulo("clinica_estoque")).toEqual([]);
  });
});
