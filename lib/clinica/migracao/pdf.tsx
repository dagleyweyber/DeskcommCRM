/**
 * PDF do contrato MIGRADO (migration 0266): o texto do contrato como estava no
 * sistema de origem, congelado na cópia do pacote, com a faixa "migrado do
 * <sistema> em dd/mm/aaaa", a assinatura registrada lá e o saldo que entrou.
 * Não é um contrato novo do CRM: é o registro do que veio.
 */
import { Document, Page, StyleSheet, Text, View, renderToBuffer } from "@react-pdf/renderer";
import React from "react";

export interface ContratoMigradoPdf {
  sistema: string;
  migradoEm: string;
  capturadoEm: string;
  origemRef: string;
  clienteNome: string;
  clienteTelefone: string;
  pacoteNome: string;
  compraEm: string | null;
  servicos: { servico: string; comprado: number; consumido: number; saldo: number }[];
  contrato: {
    titulo: string;
    criadoEm: string | null;
    texto: string;
    assinadoEm: string | null;
    visualizadoEm: string | null;
    chave: string | null;
    /** sha256 do PDF original assinado guardado no CRM, se houver. */
    originalSha256: string | null;
  } | null;
}

const s = StyleSheet.create({
  page: { paddingTop: 44, paddingBottom: 56, paddingHorizontal: 52, fontSize: 10.5, fontFamily: "Helvetica", color: "#111827", lineHeight: 1.45 },
  faixa: { padding: 8, marginBottom: 12, border: "0.75pt solid #9ca3af", backgroundColor: "#f3f4f6" },
  faixaTitulo: { fontFamily: "Helvetica-Bold", fontSize: 11, marginBottom: 3 },
  pequeno: { fontSize: 9, color: "#374151" },
  h1: { fontSize: 14, fontFamily: "Helvetica-Bold", marginBottom: 10, textAlign: "center" },
  h2: { fontSize: 11, fontFamily: "Helvetica-Bold", marginTop: 10, marginBottom: 4 },
  p: { marginBottom: 6, textAlign: "justify" },
  tr: { flexDirection: "row", borderBottom: "0.5pt solid #d1d5db", paddingVertical: 3 },
  th: { fontFamily: "Helvetica-Bold", fontSize: 9 },
  cDesc: { flex: 3 },
  cNum: { width: 70, textAlign: "right" },
  rodape: { position: "absolute", bottom: 26, left: 52, right: 52, fontSize: 7.5, color: "#6b7280" },
});

function MigradoPdf({ d }: { d: ContratoMigradoPdf }) {
  const paragrafos = (d.contrato?.texto ?? "")
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean);
  return (
    <Document title={`Contrato migrado ${d.origemRef}`} author="DeskcommCRM" creator="DeskcommCRM" producer="DeskcommCRM">
      <Page size="A4" style={s.page}>
        <Text style={s.rodape} fixed>
          {`Migrado do ${d.sistema} em ${d.migradoEm} · código de origem ${d.origemRef} · cópia do contrato capturada em ${d.capturadoEm}`}
        </Text>
        <View style={s.faixa}>
          <Text style={s.faixaTitulo}>{`Contrato migrado do ${d.sistema} em ${d.migradoEm}`}</Text>
          <Text style={s.pequeno}>{`Cliente: ${d.clienteNome} · ${d.clienteTelefone}`}</Text>
          <Text style={s.pequeno}>
            {`Pacote: ${d.pacoteNome}${d.compraEm ? ` · comprado em ${d.compraEm}` : ""} · código de origem ${d.origemRef}`}
          </Text>
          <Text style={s.pequeno}>
            {d.contrato
              ? d.contrato.assinadoEm
                ? `Assinado eletronicamente no ${d.sistema} em ${d.contrato.assinadoEm}${d.contrato.chave ? ` (chave ${d.contrato.chave})` : ""}.`
                : `Contrato NÃO assinado no ${d.sistema}${d.contrato.visualizadoEm ? ` (visualizado em ${d.contrato.visualizadoEm})` : ""}.`
              : `Sem contrato no ${d.sistema}.`}
          </Text>
          {d.contrato?.originalSha256 ? (
            <Text style={s.pequeno}>{`PDF original assinado arquivado no CRM (SHA-256 ${d.contrato.originalSha256}).`}</Text>
          ) : null}
        </View>

        <Text style={s.h2}>Saldo que entrou no CRM</Text>
        <View style={s.tr}>
          <Text style={[s.th, s.cDesc]}>Serviço</Text>
          <Text style={[s.th, s.cNum]}>Comprado</Text>
          <Text style={[s.th, s.cNum]}>Já usado</Text>
          <Text style={[s.th, s.cNum]}>A realizar</Text>
        </View>
        {d.servicos.map((x, i) => (
          <View key={i} style={s.tr} wrap={false}>
            <Text style={s.cDesc}>{x.servico}</Text>
            <Text style={s.cNum}>{String(x.comprado)}</Text>
            <Text style={s.cNum}>{String(x.consumido)}</Text>
            <Text style={s.cNum}>{String(x.saldo)}</Text>
          </View>
        ))}

        {d.contrato ? (
          <View break={paragrafos.length > 0}>
            <Text style={s.h1}>{d.contrato.titulo}</Text>
            {d.contrato.criadoEm ? <Text style={[s.pequeno, { marginBottom: 8 }]}>{`Emitido no ${d.sistema} em ${d.contrato.criadoEm}`}</Text> : null}
            {paragrafos.map((p, i) => (
              <Text key={i} style={s.p}>
                {p}
              </Text>
            ))}
          </View>
        ) : null}
      </Page>
    </Document>
  );
}

export async function renderizarContratoMigradoPdf(d: ContratoMigradoPdf): Promise<Buffer> {
  return renderToBuffer(<MigradoPdf d={d} />);
}
