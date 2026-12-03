// @vitest-environment node
import { describe, expect, it } from "vitest";

import { CLAUSULA_ACEITE_EXEMPLO, CORPO_EXEMPLO, montarBlocos } from "@/lib/clinica/contratos";
import { renderizarContratoPdf } from "@/lib/clinica/contratos/pdf";

/**
 * O PDF sai de verdade (react-pdf em Node, como no servidor), com o modelo de
 * exemplo inteiro: títulos, tabela de itens, pagamento e a cláusula de aceite.
 */
describe("renderizarContratoPdf", () => {
  it("gera um PDF válido a partir do modelo de exemplo", async () => {
    const pdf = await renderizarContratoPdf({
      codigo: "ABC12345",
      modeloNome: "Contrato de pacote",
      versao: 1,
      blocos: montarBlocos(CORPO_EXEMPLO, { "cliente.nome": "Maria Conceição", "venda.total": "R$ 2.250,00" }),
      itens: [
        {
          descricao: "Pacote: Laser axila + Criolipólise",
          quantidade: 1,
          detalhe: "10 sessões de Laser axila · 5 sessões de Criolipólise",
          validade: "365 dias",
          total: "R$ 2.160,00",
        },
      ],
      totais: { subtotal: "R$ 2.500,00", desconto: "R$ 250,00", total: "R$ 2.250,00" },
      pagamento: ["Cartão de crédito: R$ 2.250,00 em 10x de R$ 225,00"],
      clausula: CLAUSULA_ACEITE_EXEMPLO,
    });
    expect(pdf.subarray(0, 5).toString("latin1")).toBe("%PDF-");
    expect(pdf.length).toBeGreaterThan(2000);
    expect(pdf.subarray(-6).toString("latin1")).toContain("%%EOF");
  }, 30000);
});
