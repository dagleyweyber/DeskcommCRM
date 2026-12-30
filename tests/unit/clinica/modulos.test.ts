import { describe, expect, it } from "vitest";

import {
  MODULOS_CLINICA,
  MODULO_INFO,
  isModuloClinica,
  moduloClinicaSchema,
  temModulo,
} from "@/lib/clinica/modulos";

describe("catálogo de módulos Clínica", () => {
  it("espelha o CHECK organization_modules_module_check da migration 0226", () => {
    expect([...MODULOS_CLINICA]).toEqual(["clinica_pacotes", "clinica_estoque", "financeiro"]);
  });

  it("todo módulo tem nome e descrição para a tela", () => {
    for (const m of MODULOS_CLINICA) {
      expect(MODULO_INFO[m].nome.length).toBeGreaterThan(0);
      expect(MODULO_INFO[m].descricao.length).toBeGreaterThan(0);
    }
  });

  it("valida só valores do vocabulário", () => {
    expect(isModuloClinica("clinica_pacotes")).toBe(true);
    expect(isModuloClinica("financeiro")).toBe(true);
    expect(isModuloClinica(undefined)).toBe(false);
    expect(moduloClinicaSchema.safeParse("clinica_estoque").success).toBe(true);
    expect(moduloClinicaSchema.safeParse("CLINICA_ESTOQUE").success).toBe(false);
  });

  it("temModulo falha fechada", () => {
    expect(temModulo(undefined, "clinica_pacotes")).toBe(false);
    expect(temModulo(null, "clinica_pacotes")).toBe(false);
    expect(temModulo([], "clinica_pacotes")).toBe(false);
    expect(temModulo(["clinica_estoque"], "clinica_pacotes")).toBe(false);
    expect(temModulo(["clinica_pacotes"], "clinica_pacotes")).toBe(true);
  });
});
