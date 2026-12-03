/**
 * "Relatório de assinatura eletrônica" — a página que vai ANEXADA ao PDF
 * original do contrato (pdf-lib, em server.ts). O original não é regerado: os
 * bytes que o cliente leu e cujo hash ele aceitou continuam os mesmos.
 */
import { Document, Image, Page, StyleSheet, Text, View, renderToBuffer } from "@react-pdf/renderer";
import QRCode from "qrcode";
import React from "react";

export interface DadosDoRelatorio {
  codigoContrato: string;
  clinica: string;
  cliente: string;
  cpfMascarado: string;
  telefoneCliente: string;
  documentoSha256: string;
  visualizadoEm: string;
  documentoConferidoEm: string;
  telefoneConfirmadoEm: string;
  assinadoEm: string;
  assinadoEmUtc: string;
  canal: string;
  ip: string;
  navegador: string;
  aceite: string;
  codigoVerificacao: string;
  urlVerificacao: string;
}

const s = StyleSheet.create({
  page: { padding: 48, fontSize: 9.5, fontFamily: "Helvetica", color: "#111827", lineHeight: 1.45 },
  titulo: { fontSize: 14, fontFamily: "Helvetica-Bold", marginBottom: 2 },
  sub: { fontSize: 9, color: "#4b5563", marginBottom: 14 },
  secao: { fontSize: 10.5, fontFamily: "Helvetica-Bold", marginTop: 12, marginBottom: 4 },
  linha: { flexDirection: "row", marginBottom: 2 },
  rotulo: { width: 150, color: "#4b5563" },
  valor: { flex: 1 },
  hash: { fontFamily: "Courier", fontSize: 8.5 },
  caixa: { marginTop: 6, padding: 8, border: "0.75pt solid #9ca3af", backgroundColor: "#f9fafb", textAlign: "justify" },
  verificacao: { marginTop: 18, flexDirection: "row", alignItems: "center", gap: 14 },
  qr: { width: 96, height: 96 },
  nota: { marginTop: 18, fontSize: 8, color: "#6b7280", textAlign: "justify" },
});

function Linha({ rotulo, valor, mono }: { rotulo: string; valor: string; mono?: boolean }) {
  return (
    <View style={s.linha}>
      <Text style={s.rotulo}>{rotulo}</Text>
      <Text style={mono ? [s.valor, s.hash] : s.valor}>{valor}</Text>
    </View>
  );
}

function Relatorio({ d, qr }: { d: DadosDoRelatorio; qr: string }) {
  return (
    <Document title={`Relatório de assinatura — contrato ${d.codigoContrato}`} creator="DeskcommCRM" producer="DeskcommCRM">
      <Page size="A4" style={s.page}>
        <Text style={s.titulo}>Relatório de assinatura eletrônica</Text>
        <Text style={s.sub}>
          Contrato {d.codigoContrato} · {d.clinica}
        </Text>

        <Text style={s.secao}>Documento</Text>
        <Linha rotulo="SHA-256 do contrato assinado" valor={d.documentoSha256} mono />
        <Text style={{ fontSize: 8, color: "#6b7280" }}>
          Impressão digital das páginas anteriores, exatamente como foram apresentadas e aceitas.
        </Text>

        <Text style={s.secao}>Signatário</Text>
        <Linha rotulo="Nome" valor={d.cliente} />
        <Linha rotulo="CPF" valor={d.cpfMascarado} />
        <Linha rotulo="WhatsApp" valor={d.telefoneCliente} />

        <Text style={s.secao}>Etapas e evidências</Text>
        <Linha rotulo="Link enviado por" valor={d.canal} />
        <Linha rotulo="Contrato aberto em" valor={d.visualizadoEm} />
        <Linha rotulo="CPF e nascimento conferidos" valor={d.documentoConferidoEm} />
        <Linha rotulo="Confirmação pelo WhatsApp" valor={`${d.telefoneConfirmadoEm} — mensagem enviada pelo próprio número do signatário`} />
        <Linha rotulo="Assinado em" valor={`${d.assinadoEm} (${d.assinadoEmUtc} UTC)`} />
        <Linha rotulo="Endereço IP" valor={d.ip} />
        <Linha rotulo="Navegador" valor={d.navegador} />

        <Text style={s.secao}>Aceite expresso</Text>
        <Text>O signatário marcou que concorda com o texto abaixo, exatamente como está:</Text>
        <Text style={s.caixa}>{d.aceite}</Text>

        <View style={s.verificacao}>
          <Image src={qr} style={s.qr} />
          <View style={{ flex: 1 }}>
            <Text style={{ fontFamily: "Helvetica-Bold" }}>Código de verificação: {d.codigoVerificacao}</Text>
            <Text>Confira a autenticidade em {d.urlVerificacao}</Text>
          </View>
        </View>

        <Text style={s.nota}>
          Assinatura eletrônica simples, nos termos do art. 10, § 2º, da Medida Provisória nº 2.200-2/2001. A autoria
          é comprovada pela conferência do CPF e da data de nascimento com o cadastro e por mensagem enviada do
          WhatsApp do signatário para a contratada contendo o código de confirmação; a integridade, pelo SHA-256 acima,
          registrado antes do envio e conferido no momento do aceite.
        </Text>
      </Page>
    </Document>
  );
}

export async function renderizarRelatorioPdf(d: DadosDoRelatorio): Promise<Buffer> {
  const qr = await QRCode.toDataURL(d.urlVerificacao, { margin: 0, width: 300, errorCorrectionLevel: "M" });
  return renderToBuffer(<Relatorio d={d} qr={qr} />);
}
