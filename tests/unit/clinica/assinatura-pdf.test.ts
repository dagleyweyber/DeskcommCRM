// @vitest-environment node
import { createHash } from "node:crypto";

import { PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";

import { renderizarRelatorioPdf } from "@/lib/clinica/assinatura/relatorio";
import { CLAUSULA_ACEITE_EXEMPLO, montarBlocos } from "@/lib/clinica/contratos";
import { renderizarContratoPdf } from "@/lib/clinica/contratos/pdf";

/**
 * O PDF assinado = páginas do ORIGINAL (intactas) + relatório. Prova que o
 * relatório renderiza (com QR) e que juntar com pdf-lib mantém as páginas do
 * contrato e acrescenta a do relatório — o hash aceito continua do original.
 */
describe("PDF assinado", () => {
  it("anexa o relatório ao contrato original", async () => {
    const original = await renderizarContratoPdf({
      codigo: "3F9A12BC",
      modeloNome: "Contrato",
      versao: 1,
      blocos: montarBlocos("# Contrato\n\nTexto.", {}),
      itens: [],
      totais: { subtotal: "R$ 1,00", desconto: null, total: "R$ 1,00" },
      pagamento: ["Pix: R$ 1,00"],
      clausula: CLAUSULA_ACEITE_EXEMPLO,
    });
    const shaOriginal = createHash("sha256").update(original).digest("hex");

    const relatorio = await renderizarRelatorioPdf({
      codigoContrato: "3F9A12BC",
      clinica: "Clínica Exemplo LTDA",
      cliente: "Maria Conceição",
      cpfMascarado: "***.982.247-**",
      telefoneCliente: "+5584999990000",
      documentoSha256: shaOriginal,
      visualizadoEm: "03/12/2026 10:00:00",
      documentoConferidoEm: "03/12/2026 10:01:00",
      telefoneConfirmadoEm: "03/12/2026 10:02:00",
      assinadoEm: "03/12/2026 10:03:00",
      assinadoEmUtc: "2026-12-03 13:03:00",
      canal: "WhatsApp (conexão por QR code) — Recepção",
      ip: "203.0.113.7",
      navegador: "Mozilla/5.0",
      aceite: CLAUSULA_ACEITE_EXEMPLO,
      codigoVerificacao: "0123456789AB",
      urlVerificacao: "https://crm.exemplo/verificar/0123456789AB",
    });
    expect(relatorio.subarray(0, 5).toString("latin1")).toBe("%PDF-");

    const docOriginal = await PDFDocument.load(original);
    const final = await PDFDocument.load(original);
    const anexo = await PDFDocument.load(relatorio);
    for (const p of await final.copyPages(anexo, anexo.getPageIndices())) final.addPage(p);
    const bytes = await final.save();

    const lido = await PDFDocument.load(bytes);
    expect(lido.getPageCount()).toBe(docOriginal.getPageCount() + anexo.getPageCount());
    // O original não foi tocado: o hash aceito continua valendo para ele.
    expect(createHash("sha256").update(original).digest("hex")).toBe(shaOriginal);
  }, 30000);
});
