"use client";
/**
 * Alertas de estoque (Fase 4d — migration 0245): o que precisa repor e o
 * mínimo/máximo de cada produto.
 *
 * A aba Repor é CALCULADA da posição (saldo × mínimo), com a mesma regra de
 * sugestão do aviso da Central (`sugestaoDeCompra` ↔ `fn_estoque_sugestao_compra`).
 * O aviso na Central abre e fecha sozinho pelo banco; aqui a equipe age:
 * monta o pedido de compra com a sugestão e ajusta o que quiser antes de salvar.
 */
import { useMemo, useState } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useSalvarNivel } from "@/hooks/clinica/useEstoque";
import { ROTULO_UNIDADE, type Unidade } from "@/lib/clinica/catalogo";
import { formatarQuantidade, itensParaRepor, nivelEstoqueSchema, type PosicaoProduto } from "@/lib/clinica/estoque";

import { DialogoEditarPedido } from "./_compras";

const unidade = (u: string) => ROTULO_UNIDADE[u as Unidade] ?? u;

/** "12,5" → 12.5; vazio → null (o campo é opcional). */
function numeroDoCampo(texto: string): number | null {
  const t = texto.trim();
  if (!t) return null;
  const n = Number(t.replace(",", "."));
  return Number.isFinite(n) ? n : Number.NaN;
}

export function Repor({
  posicao,
  pode,
  aoEditarNivel,
}: {
  posicao: PosicaoProduto[];
  pode: { compra: boolean; niveis: boolean };
  aoEditarNivel: (produtoId: string) => void;
}) {
  const itens = useMemo(() => itensParaRepor(posicao), [posicao]);
  const comMinimo = posicao.filter((p) => p.minimo > 0).length;
  const [pedindo, setPedindo] = useState(false);

  if (itens.length === 0) {
    return (
      <Card className="space-y-1 p-8 text-center text-sm text-muted-foreground" data-testid="repor-vazio">
        <p>Nada abaixo do mínimo.</p>
        <p>
          {comMinimo === 0
            ? "Nenhum produto tem estoque mínimo definido. Defina na aba Posição, no botão Mínimo de cada produto."
            : `${comMinimo} produto(s) com mínimo definido, todos acima dele.`}
        </p>
      </Card>
    );
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-muted-foreground">
          Produtos abaixo do mínimo. A sugestão repõe até o máximo (ou 2× o mínimo, se não houver máximo). A Central de avisos também avisa, uma vez a
          cada vez que o produto cai abaixo do mínimo.
        </p>
        {pode.compra && (
          <Button onClick={() => setPedindo(true)} data-testid="repor-criar-pedido">
            Criar pedido com estes itens
          </Button>
        )}
      </div>
      <Card>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Produto</TableHead>
              <TableHead className="text-right">Saldo</TableHead>
              <TableHead className="text-right">Mínimo</TableHead>
              <TableHead className="text-right">Sugestão de compra</TableHead>
              {pode.niveis && <TableHead className="text-right">Ações</TableHead>}
            </TableRow>
          </TableHeader>
          <TableBody>
            {itens.map((i) => (
              <TableRow key={i.produto_id} data-testid="repor-linha">
                <TableCell className="font-medium">{i.nome}</TableCell>
                <TableCell className={`text-right tabular-nums ${i.quantidade <= 0 ? "text-error-fg" : "text-warning-fg"}`}>
                  {formatarQuantidade(i.quantidade)} {unidade(i.unidade)}
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  {formatarQuantidade(i.minimo)}
                  {i.maximo !== null && <span className="text-muted-foreground"> · máx. {formatarQuantidade(i.maximo)}</span>}
                </TableCell>
                <TableCell className="text-right font-medium tabular-nums">
                  {formatarQuantidade(i.sugestao)} {unidade(i.unidade)}
                </TableCell>
                {pode.niveis && (
                  <TableCell className="text-right">
                    <Button size="sm" variant="ghost" onClick={() => aoEditarNivel(i.produto_id)}>
                      Mínimo
                    </Button>
                  </TableCell>
                )}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </Card>

      {pedindo && (
        <DialogoEditarPedido
          pedido={null}
          posicao={posicao}
          aoFechar={() => setPedindo(false)}
          // Custo de partida = custo médio atual (arredondado); a equipe corrige com o preço do fornecedor.
          itensIniciais={itens.map((i) => ({
            produto_id: i.produto_id,
            quantidade: i.sugestao,
            custo_unitario_cents: Math.round(i.custo_medio_cents),
          }))}
        />
      )}
    </div>
  );
}

export function DialogoNivel({ produto, aoFechar }: { produto: PosicaoProduto; aoFechar: () => void }) {
  const salvar = useSalvarNivel();
  const [minimo, setMinimo] = useState(produto.minimo > 0 ? String(produto.minimo).replace(".", ",") : "");
  const [maximo, setMaximo] = useState(produto.maximo !== null ? String(produto.maximo).replace(".", ",") : "");
  const [erro, setErro] = useState<string | null>(null);

  function gravar() {
    setErro(null);
    const min = numeroDoCampo(minimo) ?? 0;
    const max = numeroDoCampo(maximo);
    if (Number.isNaN(min) || (max !== null && Number.isNaN(max))) {
      setErro("Use só números (ex.: 10 ou 2,5).");
      return;
    }
    const parsed = nivelEstoqueSchema.safeParse({ minimo: min, maximo: max });
    if (!parsed.success) {
      setErro(parsed.error.issues[0]?.message ?? "Valores inválidos.");
      return;
    }
    salvar.mutate(
      { produtoId: produto.produto_id, dados: parsed.data },
      {
        onSuccess: () => {
          toast.success(parsed.data.minimo > 0 ? "Estoque mínimo salvo" : "Alerta de mínimo desligado para este produto");
          aoFechar();
        },
        onError: (e) => setErro(e instanceof Error ? e.message : "Não foi possível salvar."),
      },
    );
  }

  return (
    <Dialog open onOpenChange={(aberto) => !aberto && aoFechar()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Estoque mínimo · {produto.nome}</DialogTitle>
          <DialogDescription>
            Quando o saldo ficar abaixo do mínimo, a Central de avisos avisa uma vez e o produto aparece na aba Repor. Deixe o mínimo vazio (ou 0) para não
            avisar.
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1">
            <Label htmlFor="nivel-minimo">Mínimo ({unidade(produto.unidade)})</Label>
            <Input id="nivel-minimo" inputMode="decimal" value={minimo} onChange={(e) => setMinimo(e.target.value)} placeholder="0" />
          </div>
          <div className="space-y-1">
            <Label htmlFor="nivel-maximo">Repor até (opcional)</Label>
            <Input id="nivel-maximo" inputMode="decimal" value={maximo} onChange={(e) => setMaximo(e.target.value)} placeholder="2× o mínimo" />
          </div>
        </div>
        <p className="text-xs text-muted-foreground">
          Saldo atual: {formatarQuantidade(produto.quantidade)} {unidade(produto.unidade)}.
        </p>
        {erro && (
          <p role="alert" className="text-sm text-error-fg">
            {erro}
          </p>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={aoFechar}>
            Cancelar
          </Button>
          <Button onClick={gravar} disabled={salvar.isPending}>
            Salvar
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
