import path from "node:path";

import { ESLint } from "eslint";
import { beforeAll, describe, expect, it } from "vitest";

/**
 * As fronteiras dos módulos Clínica (ADR-0002 A8, ADR-0005) são uma regra de
 * ESLint. Este teste prova que a regra DISPARA — regra mal escrita (regex
 * errada, bloco de config sobrescrito) passaria verde em silêncio, e a
 * fronteira só existiria no papel.
 */

const RAIZ = path.resolve(__dirname, "../../..");
let eslint: ESLint;

beforeAll(() => {
  eslint = new ESLint({ cwd: RAIZ });
});

async function violacoes(arquivo: string, codigo: string): Promise<string[]> {
  const [res] = await eslint.lintText(codigo, { filePath: path.join(RAIZ, arquivo) });
  return (res?.messages ?? [])
    .filter((m) => m.ruleId === "no-restricted-imports")
    .map((m) => m.message);
}

describe("fronteiras dos módulos Clínica", () => {
  it("fora de lib/clinica: interface pública passa", async () => {
    const codigo = [
      'import { temModulo } from "@/lib/clinica/modulos";',
      'import { requireModule } from "@/lib/clinica/modulos/server";',
      "export const x = [temModulo, requireModule];",
    ].join("\n");
    expect(await violacoes("app/api/v1/clinica/exemplo/route.ts", codigo)).toEqual([]);
  });

  it("fora de lib/clinica: importar o interior de um módulo é erro", async () => {
    const codigo = 'import { x } from "@/lib/clinica/pacotes/domain/saldo";\nexport const y = x;';
    const v = await violacoes("app/api/v1/clinica/exemplo/route.ts", codigo);
    expect(v).toHaveLength(1);
    expect(v[0]).toMatch(/interface pública/);
  });

  it("entre módulos: relativo para o vizinho é erro", async () => {
    const codigo = 'import { x } from "../vendas/venda";\nexport const y = x;';
    const v = await violacoes("lib/clinica/pacotes/ativacao.ts", codigo);
    expect(v).toHaveLength(1);
  });

  it("dentro do próprio módulo: relativo interno passa", async () => {
    const codigo = 'import { x } from "../dominio/saldo";\nexport const y = x;';
    expect(await violacoes("lib/clinica/pacotes/aplicacao/baixa.ts", codigo)).toEqual([]);
  });

  it("estoque não importa pacotes nem pela interface pública", async () => {
    const codigo = 'import { x } from "@/lib/clinica/pacotes";\nexport const y = x;';
    const v = await violacoes("lib/clinica/estoque/baixa.ts", codigo);
    expect(v.some((m) => /ADR-0005/.test(m))).toBe(true);
  });

  it("estoque pode usar o gate de módulos", async () => {
    const codigo = 'import { temModulo } from "@/lib/clinica/modulos";\nexport const y = temModulo;';
    expect(await violacoes("lib/clinica/estoque/baixa.ts", codigo)).toEqual([]);
  });
});
