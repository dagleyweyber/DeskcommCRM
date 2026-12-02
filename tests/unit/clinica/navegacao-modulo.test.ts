import { describe, expect, it } from "vitest";

import { NAV_DESTINATIONS, canSee, searchable, type NavDestination } from "@/lib/navigation/registry";
import { Gauge } from "@/lib/ui/icons";

/**
 * Trava 3 do ADR-0003: tela de módulo só aparece para org que contratou.
 */

const TELA_DE_MODULO: NavDestination = {
  href: "/app/clinica/pacotes",
  label: "Pacotes",
  description: "tela fictícia de teste",
  icon: Gauge,
  group: "crm",
  minRole: "agent",
  module: "clinica_pacotes",
};

const TELA_COMUM: NavDestination = { ...TELA_DE_MODULO, module: undefined };

describe("canSee com módulo", () => {
  it("org sem o módulo não vê, qualquer que seja o papel", () => {
    expect(canSee(TELA_DE_MODULO, false, "admin", [])).toBe(false);
    expect(canSee(TELA_DE_MODULO, false, "admin", ["clinica_estoque"])).toBe(false);
  });

  it("nem o admin da plataforma vê tela de módulo que a org não tem", () => {
    expect(canSee(TELA_DE_MODULO, true, null, [])).toBe(false);
  });

  it("org com o módulo vê, respeitando o papel mínimo", () => {
    expect(canSee(TELA_DE_MODULO, false, "agent", ["clinica_pacotes"])).toBe(true);
    expect(canSee(TELA_DE_MODULO, false, "viewer", ["clinica_pacotes"])).toBe(false);
    expect(canSee(TELA_DE_MODULO, true, null, ["clinica_pacotes"])).toBe(true);
  });

  it("chamada sem a lista de módulos (padrão) esconde tela de módulo", () => {
    expect(canSee(TELA_DE_MODULO, false, "admin")).toBe(false);
  });

  it("tela comum não muda nada — mesmo comportamento de antes", () => {
    expect(canSee(TELA_COMUM, false, "agent")).toBe(true);
    expect(canSee(TELA_COMUM, false, "viewer")).toBe(false);
    expect(canSee(TELA_COMUM, true, null)).toBe(true);
  });
});

describe("registro real", () => {
  it("para quem não tem módulo, o ⌘K mostra exatamente as telas sem módulo", () => {
    const semModulo = NAV_DESTINATIONS.filter((d) => !d.module);
    expect(searchable(true, null, [])).toEqual(semModulo);
  });
});
