/**
 * PDF do contrato (@react-pdf/renderer, servidor). Desenha os blocos que
 * `montarBlocos` leu do modelo — nunca interpreta HTML.
 *
 * Helvetica embutida (WinAnsi): cobre os acentos do português. Emoji/símbolos
 * fora do WinAnsi saem em branco — aceitável para contrato.
 */
import { Document, Page, StyleSheet, Text, View, renderToBuffer } from "@react-pdf/renderer";
import React from "react";

import type { Bloco, Trecho } from "./index";

export interface LinhaItemContrato {
  descricao: string;
  quantidade: number;
  detalhe: string;
  validade: string;
  total: string;
}

export interface DocumentoContrato {
  codigo: string;
  modeloNome: string;
  versao: number;
  blocos: Bloco[];
  itens: LinhaItemContrato[];
  totais: { subtotal: string; desconto: string | null; total: string };
  pagamento: string[];
  clausula: string;
  /** Prévia do editor: marca d'água, dados de exemplo. */
  previa?: boolean;
}

const s = StyleSheet.create({
  page: { paddingTop: 48, paddingBottom: 56, paddingHorizontal: 52, fontSize: 10.5, fontFamily: "Helvetica", color: "#111827", lineHeight: 1.45 },
  h1: { fontSize: 15, fontFamily: "Helvetica-Bold", marginBottom: 10, textAlign: "center" },
  h2: { fontSize: 11.5, fontFamily: "Helvetica-Bold", marginTop: 12, marginBottom: 4 },
  p: { marginBottom: 6, textAlign: "justify" },
  li: { flexDirection: "row", marginBottom: 3, paddingLeft: 8 },
  bullet: { width: 10 },
  liText: { flex: 1, textAlign: "justify" },
  bold: { fontFamily: "Helvetica-Bold" },
  tabela: { marginVertical: 6, borderTop: "0.75pt solid #9ca3af" },
  tr: { flexDirection: "row", borderBottom: "0.5pt solid #d1d5db", paddingVertical: 4 },
  th: { fontFamily: "Helvetica-Bold", fontSize: 9 },
  cDesc: { flex: 3, paddingRight: 6 },
  cQtd: { width: 34, textAlign: "center" },
  cVal: { width: 70, paddingHorizontal: 4 },
  cTot: { width: 78, textAlign: "right" },
  detalhe: { fontSize: 8.5, color: "#4b5563" },
  totais: { alignSelf: "flex-end", width: 220, marginTop: 4, marginBottom: 6 },
  totalLinha: { flexDirection: "row", justifyContent: "space-between", marginBottom: 2 },
  aceite: { marginTop: 14, padding: 8, border: "0.75pt solid #9ca3af", backgroundColor: "#f9fafb" },
  aceiteTitulo: { fontFamily: "Helvetica-Bold", marginBottom: 4, fontSize: 10 },
  rodapeEsq: { position: "absolute", bottom: 26, left: 52, fontSize: 7.5, color: "#6b7280" },
  marca: { position: "absolute", top: 360, left: 0, right: 0, textAlign: "center", fontSize: 110, color: "#eceff3", transform: "rotate(-30deg)" },
});

function Linha({ trechos }: { trechos: Trecho[] }) {
  return (
    <>
      {trechos.map((t, i) => (
        <Text key={i} style={t.negrito ? s.bold : undefined}>
          {t.texto}
        </Text>
      ))}
    </>
  );
}

function TabelaItens({ doc }: { doc: DocumentoContrato }) {
  return (
    <View>
      <View style={s.tabela}>
        <View style={s.tr}>
          <Text style={[s.th, s.cDesc]}>Descrição</Text>
          <Text style={[s.th, s.cQtd]}>Qtd.</Text>
          <Text style={[s.th, s.cVal]}>Validade</Text>
          <Text style={[s.th, s.cTot]}>Valor</Text>
        </View>
        {doc.itens.map((it, i) => (
          <View key={i} style={s.tr} wrap={false}>
            <View style={s.cDesc}>
              <Text>{it.descricao}</Text>
              {it.detalhe ? <Text style={s.detalhe}>{it.detalhe}</Text> : null}
            </View>
            <Text style={s.cQtd}>{it.quantidade}</Text>
            <Text style={s.cVal}>{it.validade}</Text>
            <Text style={s.cTot}>{it.total}</Text>
          </View>
        ))}
      </View>
      <View style={s.totais}>
        <View style={s.totalLinha}>
          <Text>Subtotal</Text>
          <Text>{doc.totais.subtotal}</Text>
        </View>
        {doc.totais.desconto ? (
          <View style={s.totalLinha}>
            <Text>Desconto</Text>
            <Text>- {doc.totais.desconto}</Text>
          </View>
        ) : null}
        <View style={s.totalLinha}>
          <Text style={s.bold}>Total</Text>
          <Text style={s.bold}>{doc.totais.total}</Text>
        </View>
      </View>
    </View>
  );
}

function ContratoPdf({ doc }: { doc: DocumentoContrato }) {
  return (
    <Document title={`Contrato ${doc.codigo}`} author="DeskcommCRM" creator="DeskcommCRM" producer="DeskcommCRM">
      <Page size="A4" style={s.page}>
        {/* Rodapé em toda página: Text fixo e absoluto. Sem "Página X de Y": o `render`
            dinâmico do react-pdf não saiu no PDF renderizado em Node (conferido a olho). */}
        <Text style={s.rodapeEsq} fixed>
          {`Contrato ${doc.codigo} · ${doc.modeloNome} (versão ${doc.versao})`}
        </Text>
        {doc.previa ? (
          <Text style={s.marca} fixed>
            PRÉVIA
          </Text>
        ) : null}
        {doc.blocos.map((b, i) => {
          switch (b.tipo) {
            case "h1":
              return (
                <Text key={i} style={s.h1}>
                  <Linha trechos={b.trechos} />
                </Text>
              );
            case "h2":
              return (
                <Text key={i} style={s.h2} minPresenceAhead={40}>
                  <Linha trechos={b.trechos} />
                </Text>
              );
            case "li":
              return (
                <View key={i} style={s.li}>
                  <Text style={s.bullet}>•</Text>
                  <Text style={s.liText}>
                    <Linha trechos={b.trechos} />
                  </Text>
                </View>
              );
            case "itens":
              return <TabelaItens key={i} doc={doc} />;
            case "pagamento":
              return (
                <View key={i} style={{ marginBottom: 6 }}>
                  {doc.pagamento.map((l, j) => (
                    <View key={j} style={s.li}>
                      <Text style={s.bullet}>•</Text>
                      <Text style={s.liText}>{l}</Text>
                    </View>
                  ))}
                </View>
              );
            default:
              return (
                <Text key={i} style={s.p}>
                  <Linha trechos={b.trechos} />
                </Text>
              );
          }
        })}
        <View style={s.aceite} wrap={false}>
          <Text style={s.aceiteTitulo}>Aceite da assinatura eletrônica</Text>
          <Text style={{ textAlign: "justify" }}>{doc.clausula}</Text>
        </View>
      </Page>
    </Document>
  );
}

export async function renderizarContratoPdf(doc: DocumentoContrato): Promise<Buffer> {
  return renderToBuffer(<ContratoPdf doc={doc} />);
}
