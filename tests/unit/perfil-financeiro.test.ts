/**
 * Perfil Financeiro (migration 0282) — as regras do app.
 *
 * O que se prova aqui é o "negado por padrão": a lista do perímetro só deixa
 * passar o que foi liberado de propósito (com o método exato), o papel só muda
 * dentro do domínio declarado, e a navegação nunca mostra o que o perímetro
 * barraria.
 */
import { describe, expect, it } from "vitest";

import {
  contaComPerfilFinanceiro,
  decidirRotaDoPerfilFinanceiro,
  DESTINO_INICIAL_DO_PERFIL,
  papelNoDominio,
  PAPEIS_QUE_ATENDEM,
  podeSerResponsavel,
} from "@/lib/auth/perfil-financeiro";
import { ROLE_RANK, type Role } from "@/lib/auth/types";
import { can } from "@/lib/clinica/permissoes";
import { canSee, NAV_DESTINATIONS, sidebarGroups } from "@/lib/navigation/registry";

const TODOS_OS_MODULOS = ["financeiro", "clinica_pacotes", "clinica_estoque"];

describe("perímetro — decidirRotaDoPerfilFinanceiro", () => {
  it.each([
    "/app/financeiro",
    "/app/financeiro/dre",
    "/app/financeiro/rede",
    "/app/clinica/vendas",
    "/app/clinica/vendas/nova",
    "/app/clinica/estoque",
    "/app/settings/profile",
    "/app/settings/security",
  ])("libera a tela %s", (p) => {
    expect(decidirRotaDoPerfilFinanceiro(p, "GET")).toEqual({ tipo: "seguir" });
  });

  it.each([
    "/app",
    "/app/inbox",
    "/app/kanban",
    "/app/contacts",
    "/app/campaigns",
    "/app/settings",
    "/app/settings/tenant",
    "/app/team",
    "/app/financeirox",
    "/app/clinicas",
    "/onboarding",
    "/admin/tenants",
  ])("manda %s para o Financeiro", (p) => {
    expect(decidirRotaDoPerfilFinanceiro(p, "GET")).toEqual({ tipo: "redirecionar", para: DESTINO_INICIAL_DO_PERFIL });
  });

  it.each([
    ["/api/v1/financeiro/lancamentos", "POST"],
    ["/api/v1/financeiro/rede/abc", "GET"],
    ["/api/v1/clinica/vendas", "POST"],
    ["/api/v1/clinica/estoque/produtos/1", "PATCH"],
    ["/api/v1/contacts", "GET"],
    ["/api/v1/contacts", "POST"],
    ["/api/v1/agenda/tipos", "GET"],
    ["/api/v1/auth/realtime-token", "GET"],
    ["/api/v1/system/version", "GET"],
    ["/api/v1/contacts/", "GET"],
    ["/api/v1/contacts", "HEAD"],
  ])("libera a API %s %s", (p, m) => {
    expect(decidirRotaDoPerfilFinanceiro(p, m)).toEqual({ tipo: "seguir" });
  });

  it.each([
    ["/api/v1/conversations", "GET"],
    ["/api/v1/messages/1/media", "GET"],
    ["/api/v1/leads/bulk", "POST"],
    ["/api/v1/channels/partner/templates", "GET"],
    ["/api/v1/contacts/123", "GET"],
    ["/api/v1/contacts/123/avatar", "GET"],
    ["/api/v1/contacts", "DELETE"],
    ["/api/v1/agenda/tipos", "POST"],
    ["/api/v1/system/update", "POST"],
    ["/api/v1/team", "GET"],
    ["/api/v1/ai/inbox", "GET"],
    ["/api/v1/financeirox", "GET"],
    ["/api/v1/admin/redes", "GET"],
    ["/api/internal/x", "POST"],
  ])("nega a API %s %s", (p, m) => {
    expect(decidirRotaDoPerfilFinanceiro(p, m)).toEqual({ tipo: "negar_api" });
  });
});

describe("papel por domínio", () => {
  it("o perfil vira admin no Financeiro e gerente na Clínica", () => {
    expect(papelNoDominio("financeiro", "financeiro")).toBe("admin");
    expect(papelNoDominio("financeiro", "clinica")).toBe("manager");
  });

  it("sem domínio o perfil continua com rank 0", () => {
    expect(papelNoDominio("financeiro")).toBe("financeiro");
    expect(ROLE_RANK.financeiro).toBe(0);
    expect(ROLE_RANK.financeiro).toBeLessThan(ROLE_RANK.viewer);
  });

  it.each<Role>(["viewer", "agent", "manager", "admin"])("não muda o papel %s", (r) => {
    expect(papelNoDominio(r, "financeiro")).toBe(r);
    expect(papelNoDominio(r, "clinica")).toBe(r);
  });
});

describe("responsável por atendimento — regra de inclusão", () => {
  it("só atendente para cima", () => {
    expect(podeSerResponsavel("agent")).toBe(true);
    expect(podeSerResponsavel("manager")).toBe(true);
    expect(podeSerResponsavel("admin")).toBe(true);
    expect(podeSerResponsavel("viewer")).toBe(false);
    expect(podeSerResponsavel("financeiro")).toBe(false);
    expect(podeSerResponsavel("papel_que_nao_existe")).toBe(false);
    expect(podeSerResponsavel(null)).toBe(false);
  });

  it("a lista para consulta bate com a regra", () => {
    for (const r of PAPEIS_QUE_ATENDEM) expect(podeSerResponsavel(r)).toBe(true);
    for (const r of Object.keys(ROLE_RANK) as Role[]) {
      if (r === "ai_operator") continue; // não é pessoa: nunca está em user_organizations
      expect(PAPEIS_QUE_ATENDEM.includes(r)).toBe(podeSerResponsavel(r));
    }
  });
});

describe("marca da conta (app_metadata)", () => {
  it("só o valor exato marca", () => {
    expect(contaComPerfilFinanceiro({ perfil: "financeiro" })).toBe(true);
    expect(contaComPerfilFinanceiro({ perfil: "Financeiro" })).toBe(false);
    expect(contaComPerfilFinanceiro({ perfil: null })).toBe(false);
    expect(contaComPerfilFinanceiro({})).toBe(false);
    expect(contaComPerfilFinanceiro(null)).toBe(false);
    expect(contaComPerfilFinanceiro("financeiro")).toBe(false);
  });
});

describe("Clínica — can() com o perfil", () => {
  it("faz o que um gerente faz", () => {
    expect(can({ role: "financeiro" }, "venda.criar")).toBe(true);
    expect(can({ role: "financeiro" }, "caixa.operar")).toBe(true);
    expect(can({ role: "financeiro" }, "caixa.reabrir")).toBe(true);
  });

  it("não faz o que é só do dono", () => {
    expect(can({ role: "financeiro" }, "clinica.configurar")).toBe(false);
    expect(can({ role: "financeiro" }, "contrato_modelo.publicar")).toBe(false);
  });
});

describe("navegação — nunca mostra o que o perímetro barra", () => {
  const visiveis = NAV_DESTINATIONS.filter((d) => canSee(d, false, "financeiro", TODOS_OS_MODULOS));

  it("toda tela visível passa no perímetro", () => {
    expect(visiveis.length).toBeGreaterThan(0);
    for (const d of visiveis) {
      expect(decidirRotaDoPerfilFinanceiro(d.href, "GET"), d.href).toEqual({ tipo: "seguir" });
    }
  });

  it("vê Financeiro, Clínica, o consolidado e a própria conta", () => {
    const hrefs = visiveis.map((d) => d.href);
    expect(hrefs).toContain("/app/financeiro");
    expect(hrefs).toContain("/app/financeiro/rede");
    expect(hrefs).toContain("/app/clinica/vendas");
    expect(hrefs).toContain("/app/settings/security");
  });

  it("não vê nada do atendimento", () => {
    const hrefs = visiveis.map((d) => d.href);
    for (const h of hrefs) {
      expect(h.startsWith("/app/financeiro") || h.startsWith("/app/clinica") || h.startsWith("/app/settings/")).toBe(true);
    }
  });

  it("sem o módulo contratado, o item do módulo some", () => {
    const soClinica = NAV_DESTINATIONS.filter((d) => canSee(d, false, "financeiro", ["clinica_pacotes"]));
    expect(soClinica.some((d) => d.href.startsWith("/app/financeiro"))).toBe(false);
  });

  it("o menu lateral do perfil só tem itens liberados", () => {
    for (const g of sidebarGroups(false, "financeiro", TODOS_OS_MODULOS)) {
      for (const d of g.items) expect(decidirRotaDoPerfilFinanceiro(d.href, "GET").tipo).toBe("seguir");
    }
  });
});
