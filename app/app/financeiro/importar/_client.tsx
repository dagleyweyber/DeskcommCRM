"use client";
import Link from "next/link";
import { useMemo, useState } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useCategorias, useContas, useImportar } from "@/hooks/financeiro/useFinanceiro";
import { baixarArquivo, COLUNAS_MODELO, converterPlanilha, lerCsv, paraCsv, type Conversao } from "@/lib/financeiro/csv";
import { formatCentsBRL } from "@/lib/money";
import { DownloadSimple } from "@/lib/ui/icons";

import { dataFmt } from "../_comum";

const MAX_LINHAS = 3000;

type Resultado = { importados: number; duplicados: number; erros: Array<{ linha: number; motivo: string }> };

export function ImportarClient() {
  const [arquivo, setArquivo] = useState<string | null>(null);
  const [conversao, setConversao] = useState<Conversao | null>(null);
  const [resultado, setResultado] = useState<Resultado | null>(null);
  const importar = useImportar();
  const { data: cats } = useCategorias();
  const { data: contas } = useContas();

  const codigos = useMemo(() => new Set((cats?.data ?? []).map((c) => c.codigo.trim().toLowerCase())), [cats]);
  const nomesConta = useMemo(() => new Set((contas?.data ?? []).map((c) => c.nome.trim().toLowerCase())), [contas]);

  const avisos = useMemo(() => {
    if (!conversao) return { semCategoria: 0, categoriaDesconhecida: new Set<string>(), contaDesconhecida: new Set<string>() };
    const categoriaDesconhecida = new Set<string>();
    const contaDesconhecida = new Set<string>();
    let semCategoria = 0;
    for (const l of conversao.linhas) {
      if (!l.categoria_codigo) semCategoria++;
      else if (!codigos.has(l.categoria_codigo.trim().toLowerCase())) categoriaDesconhecida.add(l.categoria_codigo);
      if (l.conta_nome && !nomesConta.has(l.conta_nome.trim().toLowerCase())) contaDesconhecida.add(l.conta_nome);
    }
    return { semCategoria, categoriaDesconhecida, contaDesconhecida };
  }, [conversao, codigos, nomesConta]);

  async function escolher(f: File | undefined) {
    setResultado(null);
    setConversao(null);
    if (!f) return;
    setArquivo(f.name);
    let texto = await f.text();
    // Planilha salva pelo Excel antigo vem em Windows-1252: os acentos viram "�".
    if (texto.includes("�")) texto = new TextDecoder("windows-1252").decode(await f.arrayBuffer());
    setConversao(converterPlanilha(lerCsv(texto)));
  }

  function baixarModelo() {
    baixarArquivo(
      "modelo-lancamentos.csv",
      paraCsv([
        COLUNAS_MODELO,
        ["05/01/2027", "despesa", "Aluguel janeiro", "3500,00", "2.01", "Caixa", "pix", "Imobiliária", "pago", "05/01/2027", "05/01/2027"],
        ["10/01/2027", "receita", "Venda pacote", "1200,00", "1.01", "Caixa", "cartao_credito", "Maria", "pendente", "10/02/2027", ""],
      ]),
    );
  }

  function enviar() {
    if (!conversao?.linhas.length) return;
    importar.mutate(conversao.linhas, {
      onSuccess: (r) => setResultado(r.data),
    });
  }

  const linhas = conversao?.linhas ?? [];
  const totalReceita = linhas.filter((l) => l.tipo === "receita").reduce((a, l) => a + l.valor_cents, 0);
  const totalDespesa = linhas.filter((l) => l.tipo === "despesa").reduce((a, l) => a + l.valor_cents, 0);
  const demais = linhas.length > MAX_LINHAS;

  return (
    <>
      <div className="flex flex-col gap-2 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-xl font-semibold">Importar lançamentos</h1>
          <p className="text-sm text-muted-foreground">
            Planilha CSV (Excel: Salvar como → CSV). Obrigatórias: data, descrição e valor. Importar de novo o mesmo arquivo
            não duplica.
          </p>
        </div>
        <div className="flex gap-2">
          <Button variant="outline" onClick={baixarModelo}>
            <DownloadSimple size={16} aria-hidden /> Baixar modelo
          </Button>
          <Button variant="ghost" asChild>
            <Link href="/app/financeiro">Voltar</Link>
          </Button>
        </div>
      </div>

      <div className="rounded-lg border bg-card p-4 text-sm">
        <Input type="file" accept=".csv,text/csv,text/plain" onChange={(e) => escolher(e.target.files?.[0])} className="max-w-md" />
        <ul className="mt-3 list-disc space-y-1 pl-5 text-xs text-muted-foreground">
          <li>Colunas aceitas: {COLUNAS_MODELO.join(", ")} (com ou sem acento).</li>
          <li>Sem coluna “tipo”: valor negativo vira despesa, positivo vira receita.</li>
          <li>Sem coluna “status”: a linha entra como paga (histórico).</li>
          <li>“categoria” é o código do plano de contas (ex.: 2.01). Código que não existe entra sem categoria.</li>
          <li>“conta” é o nome da conta; vazia ou desconhecida usa a primeira conta ativa.</li>
        </ul>
      </div>

      {conversao && (
        <div className="space-y-3">
          <div className="flex flex-wrap gap-x-6 gap-y-1 text-sm">
            <span>
              <strong>{arquivo}</strong>: {linhas.length} linha(s) prontas
            </span>
            <span className="text-emerald-700">Receitas {formatCentsBRL(totalReceita)}</span>
            <span className="text-red-700">Despesas {formatCentsBRL(totalDespesa)}</span>
            {conversao.erros.length > 0 && <span className="text-destructive">{conversao.erros.length} com erro (ficam de fora)</span>}
          </div>

          {(conversao.colunasIgnoradas.length > 0 ||
            avisos.semCategoria > 0 ||
            avisos.categoriaDesconhecida.size > 0 ||
            avisos.contaDesconhecida.size > 0 ||
            demais) && (
            <div className="rounded-md border border-amber-300 bg-amber-50 p-3 text-xs text-amber-900 dark:bg-amber-950 dark:text-amber-200">
              {demais && <p>O arquivo tem mais de {MAX_LINHAS} linhas: divida em partes.</p>}
              {conversao.colunasIgnoradas.length > 0 && <p>Colunas ignoradas: {conversao.colunasIgnoradas.join(", ")}.</p>}
              {avisos.semCategoria > 0 && <p>{avisos.semCategoria} linha(s) sem categoria: aparecem na DRE como “sem categoria”.</p>}
              {avisos.categoriaDesconhecida.size > 0 && (
                <p>Códigos que não existem no plano de contas (entram sem categoria): {[...avisos.categoriaDesconhecida].join(", ")}.</p>
              )}
              {avisos.contaDesconhecida.size > 0 && (
                <p>Contas não encontradas (usam a primeira conta ativa): {[...avisos.contaDesconhecida].join(", ")}.</p>
              )}
            </div>
          )}

          {conversao.erros.length > 0 && (
            <div className="max-h-40 overflow-auto rounded-md border border-destructive/40 p-3 text-xs">
              {conversao.erros.slice(0, 200).map((e) => (
                <p key={e.linha}>
                  Linha {e.linha}: {e.motivo}
                </p>
              ))}
            </div>
          )}

          {linhas.length > 0 && (
            <div className="max-h-80 overflow-auto rounded-lg border bg-card">
              <table className="w-full text-xs">
                <thead className="sticky top-0 bg-muted">
                  <tr className="text-muted-foreground">
                    <th className="px-2 py-1 text-left">Data</th>
                    <th className="px-2 py-1 text-left">Tipo</th>
                    <th className="px-2 py-1 text-left">Descrição</th>
                    <th className="px-2 py-1 text-right">Valor</th>
                    <th className="px-2 py-1 text-left">Categoria</th>
                    <th className="px-2 py-1 text-left">Conta</th>
                    <th className="px-2 py-1 text-left">Status</th>
                  </tr>
                </thead>
                <tbody>
                  {linhas.slice(0, 100).map((l, i) => (
                    <tr key={i} className="border-t">
                      <td className="px-2 py-1">{dataFmt(l.data_competencia)}</td>
                      <td className="px-2 py-1">{l.tipo}</td>
                      <td className="px-2 py-1">{l.descricao}</td>
                      <td className="px-2 py-1 text-right font-mono">{formatCentsBRL(l.valor_cents)}</td>
                      <td className="px-2 py-1">{l.categoria_codigo ?? "—"}</td>
                      <td className="px-2 py-1">{l.conta_nome ?? "padrão"}</td>
                      <td className="px-2 py-1">{l.status}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {linhas.length > 100 && <p className="p-2 text-xs text-muted-foreground">Mostrando 100 de {linhas.length}.</p>}
            </div>
          )}

          {!resultado && (
            <Button onClick={enviar} disabled={!linhas.length || demais || importar.isPending}>
              {importar.isPending ? "Importando..." : `Importar ${linhas.length} lançamento(s)`}
            </Button>
          )}
        </div>
      )}

      {resultado && (
        <div className="rounded-lg border bg-card p-4 text-sm">
          <p className="font-medium">
            {resultado.importados} importado(s), {resultado.duplicados} já existiam (ignorados)
            {resultado.erros.length > 0 && `, ${resultado.erros.length} com erro`}.
          </p>
          {resultado.erros.length > 0 && (
            <div className="mt-2 max-h-40 overflow-auto text-xs text-destructive">
              {resultado.erros.map((e, i) => (
                <p key={i}>
                  {e.linha}ª linha válida: {e.motivo}
                </p>
              ))}
            </div>
          )}
          <Button variant="outline" className="mt-3" asChild>
            <Link href="/app/financeiro">Ver lançamentos</Link>
          </Button>
        </div>
      )}
    </>
  );
}
