import { describe, expect, it } from "vitest";

import type { Role } from "@/lib/auth/types";
import {
  ACOES_CLINICA,
  ACOES_COM_MOTIVO,
  can,
  exigeMotivo,
  motivoValido,
  type AcaoClinica,
} from "@/lib/clinica/permissoes";

/**
 * Matriz de permissões dos módulos Clínica (spec §10). Cada linha é uma
 * expectativa EXPLÍCITA — não derivada da própria tabela, senão o teste só
 * repetiria o código.
 */
const ESPERADO: Record<AcaoClinica, Record<"viewer" | "agent" | "manager" | "admin", boolean>> = {
  "pacote.ver": { viewer: true, agent: true, manager: true, admin: true },
  "estoque.ver": { viewer: true, agent: true, manager: true, admin: true },
  "venda.criar": { viewer: false, agent: true, manager: true, admin: true },
  "contrato.gerar": { viewer: false, agent: true, manager: true, admin: true },
  "contrato.reenviar": { viewer: false, agent: true, manager: true, admin: true },
  "sessao.registrar": { viewer: false, agent: true, manager: true, admin: true },
  "produto.vender": { viewer: false, agent: true, manager: true, admin: true },
  "estoque.receber": { viewer: false, agent: true, manager: true, admin: true },
  "estoque.pedir_reposicao": { viewer: false, agent: true, manager: true, admin: true },
  "estoque.contar": { viewer: false, agent: true, manager: true, admin: true },
  "estoque.atender_pedido": { viewer: false, agent: true, manager: true, admin: true },
  "venda.cancelar": { viewer: false, agent: false, manager: true, admin: true },
  "desconto.acima_limite": { viewer: false, agent: false, manager: true, admin: true },
  "sessao.estornar": { viewer: false, agent: false, manager: true, admin: true },
  "sessao.override_confirmacao": { viewer: false, agent: false, manager: true, admin: true },
  "pacote.prorrogar": { viewer: false, agent: false, manager: true, admin: true },
  "pacote.congelar": { viewer: false, agent: false, manager: true, admin: true },
  "pacote.ajustar_saldo": { viewer: false, agent: false, manager: true, admin: true },
  "migracao.importar": { viewer: false, agent: false, manager: true, admin: true },
  "estoque.ajustar": { viewer: false, agent: false, manager: true, admin: true },
  "estoque.inventario": { viewer: false, agent: false, manager: true, admin: true },
  "estoque.compra": { viewer: false, agent: false, manager: true, admin: true },
  "estoque.ficha_tecnica": { viewer: false, agent: false, manager: true, admin: true },
  "estoque.niveis": { viewer: false, agent: false, manager: true, admin: true },
  "estoque.recusar_pedido": { viewer: false, agent: false, manager: true, admin: true },
  "catalogo.editar": { viewer: false, agent: false, manager: true, admin: true },
  "venda.meta_definir": { viewer: false, agent: false, manager: true, admin: true },
  "caixa.operar": { viewer: false, agent: true, manager: true, admin: true },
  "caixa.reabrir": { viewer: false, agent: false, manager: true, admin: true },
  "contrato_modelo.editar": { viewer: false, agent: false, manager: true, admin: true },
  "contrato_modelo.publicar": { viewer: false, agent: false, manager: false, admin: true },
  "clinica.configurar": { viewer: false, agent: false, manager: false, admin: true },
};

describe("can() — matriz de permissões dos módulos Clínica", () => {
  it("cobre exatamente as ações declaradas", () => {
    expect(Object.keys(ESPERADO).sort()).toEqual(Object.keys(ACOES_CLINICA).sort());
  });

  for (const [acao, porPapel] of Object.entries(ESPERADO) as Array<
    [AcaoClinica, Record<string, boolean>]
  >) {
    for (const [papel, permitido] of Object.entries(porPapel)) {
      it(`${papel} ${permitido ? "pode" : "NÃO pode"} ${acao}`, () => {
        expect(can({ role: papel as Role }, acao)).toBe(permitido);
      });
    }
  }

  it("sem papel nunca pode nada", () => {
    for (const acao of Object.keys(ACOES_CLINICA) as AcaoClinica[]) {
      expect(can({ role: null }, acao)).toBe(false);
    }
  });

  it("agente de IA (ai_operator) só lê — não vende, não dá baixa, não mexe em estoque", () => {
    for (const acao of Object.keys(ACOES_CLINICA) as AcaoClinica[]) {
      expect(can({ role: "ai_operator" }, acao)).toBe(ESPERADO[acao].viewer);
    }
  });

  it("ação desconhecida é negada (falha fechada)", () => {
    expect(can({ role: "admin" }, "nao.existe" as AcaoClinica)).toBe(false);
  });
});

describe("ações sensíveis exigem motivo", () => {
  it("estorno, override, ajuste, prorrogação, desconto acima do limite e cancelamento", () => {
    expect([...ACOES_COM_MOTIVO].sort()).toEqual(
      [
        "caixa.reabrir",
        "desconto.acima_limite",
        "estoque.ajustar",
        "pacote.ajustar_saldo",
        "pacote.prorrogar",
        "sessao.estornar",
        "sessao.override_confirmacao",
        "venda.cancelar",
      ].sort(),
    );
    expect(exigeMotivo("sessao.estornar")).toBe(true);
    expect(exigeMotivo("sessao.registrar")).toBe(false);
  });

  it("toda ação com motivo é de gerência para cima", () => {
    for (const acao of ACOES_COM_MOTIVO) {
      expect(can({ role: "agent" }, acao)).toBe(false);
    }
  });

  it("motivo vazio, curto ou só espaços é recusado", () => {
    expect(motivoValido(undefined)).toBe(false);
    expect(motivoValido("")).toBe(false);
    expect(motivoValido("   .  ")).toBe(false);
    expect(motivoValido("ok")).toBe(false);
    expect(motivoValido("cliente faltou por doença")).toBe(true);
  });
});
