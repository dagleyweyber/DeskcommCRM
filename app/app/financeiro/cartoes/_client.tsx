"use client";
import { useState } from "react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import {
  useCancelarCompra,
  useCartoes,
  useCategorias,
  useContas,
  useInformarTotalFatura,
  useItensDaFatura,
  useLancarCompra,
  usePagarFatura,
  useReabrirFatura,
  useSalvarCartao,
} from "@/hooks/financeiro/useFinanceiro";
import {
  BANDEIRAS,
  ROTULO_BANDEIRA,
  competenciaMais,
  datasDaFatura,
  dividirEmParcelas,
  faturaDaCompra,
  rotuloCompetencia,
  totalAPagar,
  type Bandeira,
  type Cartao,
  type FaturaResumo,
} from "@/lib/financeiro/cartoes";
import type { PodeFinanceiro } from "@/lib/financeiro/pagina";
import { formatCentsBRL, parseReaisToCents } from "@/lib/money";
import { randomId } from "@/lib/random-id";

import { CardValor, SeletorCategoria, dataFmt, hojeIso } from "../_comum";

type Dialogo =
  | { tipo: "cartao"; cartao: Cartao | null }
  | { tipo: "compra"; cartaoId?: string }
  | { tipo: "fatura"; cartao: Cartao; fatura: FaturaResumo }
  | { tipo: "pagar"; cartao: Cartao; fatura: FaturaResumo }
  | { tipo: "total"; fatura: FaturaResumo }
  | { tipo: "reabrir"; fatura: FaturaResumo };

export function CartoesClient({ pode }: { pode: PodeFinanceiro }) {
  const { data, isLoading, error } = useCartoes();
  const { data: contasData } = useContas(true);
  const [dialogo, setDialogo] = useState<Dialogo | null>(null);
  const [mostrarInativos, setMostrarInativos] = useState(false);

  const cartoes = data?.data ?? [];
  const ativos = cartoes.filter((c) => c.ativo);
  const visiveis = mostrarInativos ? cartoes : ativos;
  const nomeConta = new Map((contasData?.data ?? []).map((c) => [c.id, c.nome]));

  const hoje = hojeIso();
  const abertas = ativos.flatMap((c) => c.faturas.filter((f) => f.status === "aberta"));
  const emAberto = ativos.reduce((s, c) => s + c.em_aberto_cents, 0);
  const vencidas = abertas.filter((f) => f.vencimento < hoje && totalAPagar(f).total > 0);
  const proxima = abertas
    .filter((f) => f.vencimento >= hoje && totalAPagar(f).total > 0)
    .sort((a, b) => a.vencimento.localeCompare(b.vencimento))[0];

  return (
    <>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold">Cartões de crédito</h1>
          <p className="text-sm text-muted-foreground">
            Cada compra entra na fatura do mês com a sua categoria. O dinheiro sai da conta quando a fatura é paga.
          </p>
        </div>
        <div className="flex gap-2">
          {pode.gerenciar && (
            <Button variant="outline" onClick={() => setDialogo({ tipo: "cartao", cartao: null })}>
              Novo cartão
            </Button>
          )}
          {pode.lancar && ativos.length > 0 && <Button onClick={() => setDialogo({ tipo: "compra" })}>Nova compra</Button>}
        </div>
      </div>

      <div className="grid gap-3 sm:grid-cols-3">
        <CardValor titulo="Em aberto nos cartões" valor={formatCentsBRL(emAberto)} detalhe="Compras lançadas ainda não pagas" />
        <CardValor
          titulo="Próxima fatura"
          valor={proxima ? formatCentsBRL(totalAPagar(proxima).total) : "—"}
          detalhe={proxima ? `vence ${dataFmt(proxima.vencimento)}` : undefined}
        />
        <CardValor
          titulo="Faturas vencidas"
          valor={String(vencidas.length)}
          cor={vencidas.length ? "text-red-600" : undefined}
          detalhe={vencidas.length ? "Abertas com vencimento passado" : "Nenhuma"}
        />
      </div>

      {isLoading ? (
        <Skeleton className="h-40 w-full" />
      ) : error ? (
        <p className="py-8 text-center text-sm text-destructive">Não foi possível carregar: {(error as Error).message}</p>
      ) : cartoes.length === 0 ? (
        <div className="rounded-lg border p-8 text-center text-sm text-muted-foreground">
          Nenhum cartão cadastrado.
          {pode.gerenciar ? " Comece por Novo cartão: nome, dia de fechamento, dia de vencimento e a conta que paga a fatura." : ""}
        </div>
      ) : (
        <div className="space-y-4">
          {cartoes.some((c) => !c.ativo) && (
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={mostrarInativos} onChange={(e) => setMostrarInativos(e.target.checked)} />
              Mostrar cartões desativados
            </label>
          )}
          {visiveis.map((c) => (
            <BlocoCartao
              key={c.id}
              cartao={c}
              pode={pode}
              nomeConta={nomeConta.get(c.conta_pagamento_id) ?? "—"}
              abrir={setDialogo}
            />
          ))}
        </div>
      )}

      {dialogo?.tipo === "cartao" && <DialogoCartao cartao={dialogo.cartao} onClose={() => setDialogo(null)} />}
      {dialogo?.tipo === "compra" && (
        <DialogoCompra cartoes={ativos} cartaoInicial={dialogo.cartaoId} onClose={() => setDialogo(null)} />
      )}
      {dialogo?.tipo === "fatura" && (
        <DialogoFatura cartao={dialogo.cartao} fatura={dialogo.fatura} pode={pode} onClose={() => setDialogo(null)} />
      )}
      {dialogo?.tipo === "pagar" && (
        <DialogoPagarFatura cartao={dialogo.cartao} fatura={dialogo.fatura} onClose={() => setDialogo(null)} />
      )}
      {dialogo?.tipo === "total" && <DialogoTotal fatura={dialogo.fatura} onClose={() => setDialogo(null)} />}
      {dialogo?.tipo === "reabrir" && <DialogoReabrir fatura={dialogo.fatura} onClose={() => setDialogo(null)} />}
    </>
  );
}

function BlocoCartao({
  cartao: c,
  pode,
  nomeConta,
  abrir,
}: {
  cartao: Cartao;
  pode: PodeFinanceiro;
  nomeConta: string;
  abrir: (d: Dialogo) => void;
}) {
  const salvar = useSalvarCartao();
  const hoje = hojeIso();
  const usoPct = c.limite_cents ? Math.min(100, Math.round((c.em_aberto_cents / c.limite_cents) * 100)) : null;

  return (
    <div className={`rounded-lg border ${c.ativo ? "" : "opacity-60"}`}>
      <div className="flex flex-wrap items-center justify-between gap-2 border-b bg-muted/40 px-4 py-3">
        <div className="space-y-0.5">
          <div className="flex flex-wrap items-center gap-2 font-medium">
            {c.nome}
            {c.final && <span className="font-mono text-xs text-muted-foreground">•••• {c.final}</span>}
            {c.bandeira && <Badge variant="neutral">{ROTULO_BANDEIRA[c.bandeira]}</Badge>}
            {c.titular === "terceiro" && (
              <Badge variant="warning" title="Cartão pessoal: a fatura paga é reembolso a essa pessoa">
                de terceiro · {c.titular_nome}
              </Badge>
            )}
            {!c.ativo && <Badge variant="neutral">Desativado</Badge>}
          </div>
          <p className="text-xs text-muted-foreground">
            Fecha dia {c.dia_fechamento} · vence dia {c.dia_vencimento} · paga pela conta {nomeConta}
            {c.limite_cents ? ` · limite ${formatCentsBRL(c.limite_cents)}` : ""}
            {usoPct !== null ? ` (${usoPct}% em uso)` : ""}
          </p>
        </div>
        <div className="flex gap-1">
          {pode.lancar && c.ativo && (
            <Button size="sm" variant="outline" onClick={() => abrir({ tipo: "compra", cartaoId: c.id })}>
              Nova compra
            </Button>
          )}
          {pode.gerenciar && (
            <>
              <Button size="sm" variant="ghost" onClick={() => abrir({ tipo: "cartao", cartao: c })}>
                Editar
              </Button>
              <Button
                size="sm"
                variant="ghost"
                disabled={salvar.isPending}
                onClick={() =>
                  salvar.mutate({
                    id: c.id,
                    nome: c.nome,
                    bandeira: c.bandeira,
                    final: c.final,
                    titular: c.titular,
                    titular_nome: c.titular_nome,
                    conta_pagamento_id: c.conta_pagamento_id,
                    categoria_padrao_id: c.categoria_padrao_id,
                    dia_fechamento: c.dia_fechamento,
                    dia_vencimento: c.dia_vencimento,
                    limite_cents: c.limite_cents,
                    ativo: !c.ativo,
                  })
                }
              >
                {c.ativo ? "Desativar" : "Reativar"}
              </Button>
            </>
          )}
        </div>
      </div>
      {c.faturas.length === 0 ? (
        <p className="px-4 py-4 text-sm text-muted-foreground">Nenhuma fatura ainda. Ela aparece com a primeira compra.</p>
      ) : (
        <div className="overflow-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Fatura</TableHead>
                <TableHead>Fecha</TableHead>
                <TableHead>Vence</TableHead>
                <TableHead className="text-right">Compras lançadas</TableHead>
                <TableHead className="text-right">Total da fatura</TableHead>
                <TableHead>Situação</TableHead>
                <TableHead />
              </TableRow>
            </TableHeader>
            <TableBody>
              {c.faturas.map((f) => {
                const t = totalAPagar(f);
                const vencida = f.status === "aberta" && f.vencimento < hoje && t.total > 0;
                return (
                  <TableRow key={f.id}>
                    <TableCell className="font-medium">{rotuloCompetencia(f.competencia)}</TableCell>
                    <TableCell className="whitespace-nowrap text-xs">{dataFmt(f.fechamento)}</TableCell>
                    <TableCell className="whitespace-nowrap text-xs">{dataFmt(f.vencimento)}</TableCell>
                    <TableCell className="whitespace-nowrap text-right font-mono">
                      {formatCentsBRL(f.itens_cents)}
                      <span className="ml-1 text-xs text-muted-foreground">({f.qtd_itens})</span>
                    </TableCell>
                    <TableCell className="whitespace-nowrap text-right font-mono">
                      {f.status === "paga"
                        ? formatCentsBRL(f.valor_pago_cents ?? 0)
                        : f.valor_informado_cents !== null
                          ? formatCentsBRL(f.valor_informado_cents)
                          : "—"}
                      {t.faltaItens > 0 && f.status === "aberta" && (
                        <p className="text-xs text-red-600">compras passam do total</p>
                      )}
                      {t.naoDetalhado > 0 && f.status === "aberta" && (
                        <p className="text-xs text-muted-foreground">{formatCentsBRL(t.naoDetalhado)} não detalhado</p>
                      )}
                    </TableCell>
                    <TableCell>
                      {f.status === "paga" ? (
                        <Badge variant="success">Paga {dataFmt(f.paga_em)}</Badge>
                      ) : vencida ? (
                        <Badge variant="error">Vencida</Badge>
                      ) : (
                        <Badge variant="neutral">Aberta</Badge>
                      )}
                    </TableCell>
                    <TableCell>
                      <div className="flex justify-end gap-1">
                        <Button size="sm" variant="ghost" onClick={() => abrir({ tipo: "fatura", cartao: c, fatura: f })}>
                          Compras
                        </Button>
                        {pode.lancar && f.status === "aberta" && (
                          <>
                            <Button size="sm" variant="ghost" onClick={() => abrir({ tipo: "total", fatura: f })}>
                              Total
                            </Button>
                            <Button
                              size="sm"
                              variant="outline"
                              disabled={t.total <= 0}
                              onClick={() => abrir({ tipo: "pagar", cartao: c, fatura: f })}
                            >
                              Pagar
                            </Button>
                          </>
                        )}
                        {pode.gerenciar && f.status === "paga" && (
                          <Button size="sm" variant="ghost" onClick={() => abrir({ tipo: "reabrir", fatura: f })}>
                            Reabrir
                          </Button>
                        )}
                      </div>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Cadastro do cartão
// ---------------------------------------------------------------------------

const SEM = "__nenhuma__";

function DialogoCartao({ cartao, onClose }: { cartao: Cartao | null; onClose: () => void }) {
  const salvar = useSalvarCartao();
  const { data: contasData } = useContas();
  const { data: catData } = useCategorias();
  const categorias = catData?.data ?? [];
  const padraoFatura = categorias.find((c) => c.codigo === "3.04" && c.tipo === "despesa")?.id ?? "";

  const [nome, setNome] = useState(cartao?.nome ?? "");
  const [bandeira, setBandeira] = useState<Bandeira | typeof SEM>(cartao?.bandeira ?? SEM);
  const [final, setFinal] = useState(cartao?.final ?? "");
  const [titular, setTitular] = useState<"empresa" | "terceiro">(cartao?.titular ?? "empresa");
  const [titularNome, setTitularNome] = useState(cartao?.titular_nome ?? "");
  const [contaId, setContaId] = useState(cartao?.conta_pagamento_id ?? "");
  const [categoriaId, setCategoriaId] = useState<string | null>(cartao ? cartao.categoria_padrao_id : null);
  const [fecha, setFecha] = useState(String(cartao?.dia_fechamento ?? ""));
  const [vence, setVence] = useState(String(cartao?.dia_vencimento ?? ""));
  const [limiteStr, setLimiteStr] = useState(cartao?.limite_cents ? (cartao.limite_cents / 100).toFixed(2).replace(".", ",") : "");

  const contas = contasData?.data ?? [];
  const contaEfetiva = contaId || (contas.length === 1 ? contas[0]!.id : "");
  const categoriaEfetiva = categoriaId ?? padraoFatura;
  const limite = limiteStr.trim() ? parseReaisToCents(limiteStr) : null;
  const diaF = Number(fecha);
  const diaV = Number(vence);
  const diaOk = (d: number) => Number.isInteger(d) && d >= 1 && d <= 31;
  const valido =
    nome.trim().length >= 2 &&
    diaOk(diaF) &&
    diaOk(diaV) &&
    contaEfetiva !== "" &&
    (final === "" || /^\d{4}$/.test(final)) &&
    (titular === "empresa" || titularNome.trim().length >= 2) &&
    (limiteStr.trim() === "" || (limite !== null && limite > 0));

  const exemplo = diaOk(diaF) && diaOk(diaV) ? datasDaFatura(diaF, diaV, competenciaMais(hojeIso().slice(0, 7) + "-01", 1)) : null;

  return (
    <Dialog open onOpenChange={(aberto) => !aberto && onClose()}>
      <DialogContent className="max-h-[90vh] max-w-lg overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{cartao ? "Editar cartão" : "Novo cartão"}</DialogTitle>
          <DialogDescription>
            O cartão não é uma conta: as compras ficam a pagar na conta que paga a fatura.
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-3 py-2">
          <div className="grid grid-cols-3 gap-3">
            <div className="col-span-2">
              <Label>Nome</Label>
              <Input value={nome} onChange={(e) => setNome(e.target.value)} placeholder="Ex.: Sicoob Cabo" />
            </div>
            <div>
              <Label>Final</Label>
              <Input
                value={final}
                onChange={(e) => setFinal(e.target.value.replace(/\D/g, "").slice(0, 4))}
                placeholder="1234"
                inputMode="numeric"
              />
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <Label>Bandeira</Label>
              <Select value={bandeira} onValueChange={(v) => setBandeira(v as Bandeira | typeof SEM)}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={SEM}>Não informar</SelectItem>
                  {BANDEIRAS.map((b) => (
                    <SelectItem key={b} value={b}>
                      {ROTULO_BANDEIRA[b]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label>Limite (R$, opcional)</Label>
              <Input value={limiteStr} onChange={(e) => setLimiteStr(e.target.value)} placeholder="0,00" inputMode="decimal" />
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <Label>Dia do fechamento</Label>
              <Input type="number" min={1} max={31} value={fecha} onChange={(e) => setFecha(e.target.value)} />
            </div>
            <div>
              <Label>Dia do vencimento</Label>
              <Input type="number" min={1} max={31} value={vence} onChange={(e) => setVence(e.target.value)} />
            </div>
          </div>
          {exemplo && (
            <p className="-mt-1 text-xs text-muted-foreground">
              Ex.: a próxima fatura fecha {dataFmt(exemplo.fechamento)} e vence {dataFmt(exemplo.vencimento)}. Compra no
              dia do fechamento vai para a fatura seguinte.
              {cartao ? " Mudar os dias vale para as faturas que ainda não existem." : ""}
            </p>
          )}
          <div>
            <Label>De quem é o cartão</Label>
            <Select value={titular} onValueChange={(v) => setTitular(v as "empresa" | "terceiro")}>
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="empresa">Da empresa</SelectItem>
                <SelectItem value="terceiro">De sócio ou outra pessoa (a empresa reembolsa)</SelectItem>
              </SelectContent>
            </Select>
          </div>
          {titular === "terceiro" && (
            <div>
              <Label>Nome do titular</Label>
              <Input value={titularNome} onChange={(e) => setTitularNome(e.target.value)} placeholder="Ex.: Juliana" />
            </div>
          )}
          <div>
            <Label>{titular === "terceiro" ? "Conta que reembolsa a fatura" : "Conta que paga a fatura"}</Label>
            <Select value={contaEfetiva} onValueChange={setContaId}>
              <SelectTrigger>
                <SelectValue placeholder="Selecione" />
              </SelectTrigger>
              <SelectContent>
                {contas.map((c) => (
                  <SelectItem key={c.id} value={c.id}>
                    {c.nome}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div>
            <Label>Categoria do valor não detalhado</Label>
            <SeletorCategoria categorias={categorias} tipo="despesa" value={categoriaEfetiva} onChange={setCategoriaId} />
            <p className="mt-1 text-xs text-muted-foreground">
              Quando o total da fatura for maior que as compras lançadas, a diferença entra nesta categoria.
            </p>
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancelar
          </Button>
          <Button
            disabled={!valido || salvar.isPending}
            onClick={() =>
              salvar.mutate(
                {
                  id: cartao?.id,
                  nome: nome.trim(),
                  bandeira: bandeira === SEM ? null : bandeira,
                  final: final || null,
                  titular,
                  titular_nome: titular === "terceiro" ? titularNome.trim() : null,
                  conta_pagamento_id: contaEfetiva,
                  categoria_padrao_id: categoriaEfetiva || null,
                  dia_fechamento: diaF,
                  dia_vencimento: diaV,
                  limite_cents: limite,
                  ativo: cartao?.ativo ?? true,
                },
                { onSuccess: onClose },
              )
            }
          >
            {salvar.isPending ? "Salvando..." : "Salvar"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
// Compra
// ---------------------------------------------------------------------------

const AUTOMATICA = "__auto__";

function DialogoCompra({
  cartoes,
  cartaoInicial,
  onClose,
}: {
  cartoes: Cartao[];
  cartaoInicial?: string;
  onClose: () => void;
}) {
  const lancar = useLancarCompra();
  const { data: catData } = useCategorias();
  const [chave] = useState(randomId);
  const [cartaoId, setCartaoId] = useState(cartaoInicial ?? (cartoes.length === 1 ? cartoes[0]!.id : ""));
  const [descricao, setDescricao] = useState("");
  const [valorStr, setValorStr] = useState("");
  const [parcelasStr, setParcelasStr] = useState("1");
  const [dataCompra, setDataCompra] = useState(hojeIso);
  const [categoriaId, setCategoriaId] = useState("");
  const [beneficiario, setBeneficiario] = useState("");
  const [faturaEscolhida, setFaturaEscolhida] = useState(AUTOMATICA);

  const cartao = cartoes.find((c) => c.id === cartaoId);
  const valor = parseReaisToCents(valorStr);
  const parcelas = Number(parcelasStr);
  const parcelasOk = Number.isInteger(parcelas) && parcelas >= 1 && parcelas <= 24;

  const automatica = cartao && /^\d{4}-\d{2}-\d{2}$/.test(dataCompra)
    ? faturaDaCompra(cartao.dia_fechamento, cartao.dia_vencimento, dataCompra)
    : null;
  const primeira = faturaEscolhida === AUTOMATICA ? automatica : faturaEscolhida;

  const opcoesFatura = automatica ? [-2, -1, 1, 2].map((n) => competenciaMais(automatica, n)) : [];

  const pagas = new Set(cartao?.faturas.filter((f) => f.status === "paga").map((f) => f.competencia) ?? []);
  const valores = valor !== null && valor > 0 && parcelasOk && valor >= parcelas ? dividirEmParcelas(valor, parcelas) : [];
  const caiEmPaga = primeira ? valores.some((_, i) => pagas.has(competenciaMais(primeira, i))) : false;

  const valido =
    Boolean(cartao) &&
    descricao.trim().length >= 3 &&
    valores.length > 0 &&
    categoriaId !== "" &&
    Boolean(primeira) &&
    !caiEmPaga;

  return (
    <Dialog open onOpenChange={(aberto) => !aberto && onClose()}>
      <DialogContent className="max-h-[90vh] max-w-lg overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Nova compra no cartão</DialogTitle>
          <DialogDescription>
            Entra na DRE pela data da compra e na categoria escolhida. Parcelada: uma parcela em cada fatura.
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-3 py-2">
          <div>
            <Label>Cartão</Label>
            <Select value={cartaoId} onValueChange={(v) => { setCartaoId(v); setFaturaEscolhida(AUTOMATICA); }}>
              <SelectTrigger>
                <SelectValue placeholder="Selecione" />
              </SelectTrigger>
              <SelectContent>
                {cartoes.map((c) => (
                  <SelectItem key={c.id} value={c.id}>
                    {c.nome}
                    {c.final ? ` •••• ${c.final}` : ""}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div>
            <Label>Descrição</Label>
            <Input value={descricao} onChange={(e) => setDescricao(e.target.value)} placeholder="Ex.: Material de limpeza" />
          </div>
          <div className="grid grid-cols-3 gap-3">
            <div>
              <Label>Valor total (R$)</Label>
              <Input value={valorStr} onChange={(e) => setValorStr(e.target.value)} placeholder="0,00" inputMode="decimal" />
            </div>
            <div>
              <Label>Parcelas</Label>
              <Input type="number" min={1} max={24} value={parcelasStr} onChange={(e) => setParcelasStr(e.target.value)} />
            </div>
            <div>
              <Label>Data da compra</Label>
              <Input
                type="date"
                value={dataCompra}
                onChange={(e) => {
                  setDataCompra(e.target.value);
                  setFaturaEscolhida(AUTOMATICA);
                }}
              />
            </div>
          </div>
          <div>
            <Label>Categoria</Label>
            <SeletorCategoria categorias={catData?.data ?? []} tipo="despesa" value={categoriaId} onChange={setCategoriaId} />
          </div>
          <div>
            <Label>Fornecedor (opcional)</Label>
            <Input value={beneficiario} onChange={(e) => setBeneficiario(e.target.value)} />
          </div>
          {automatica && (
            <div>
              <Label>Fatura da {parcelas > 1 ? "1ª parcela" : "compra"}</Label>
              <Select value={faturaEscolhida} onValueChange={setFaturaEscolhida}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={AUTOMATICA}>Pela data da compra: {rotuloCompetencia(automatica)}</SelectItem>
                  {opcoesFatura.map((c) => (
                    <SelectItem key={c} value={c}>
                      {rotuloCompetencia(c)}
                      {pagas.has(c) ? " (paga)" : ""}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}
          {primeira && cartao && valores.length > 0 && (
            <div className="rounded-md border bg-muted/30 p-2 text-xs">
              {valores.map((v, i) => {
                const comp = competenciaMais(primeira, i);
                const venc = datasDaFatura(cartao.dia_fechamento, cartao.dia_vencimento, comp).vencimento;
                return (
                  <div key={comp} className={`flex justify-between ${pagas.has(comp) ? "text-red-600" : ""}`}>
                    <span>
                      {valores.length > 1 ? `${i + 1}/${valores.length} · ` : ""}fatura {rotuloCompetencia(comp)} (vence{" "}
                      {dataFmt(venc)}){pagas.has(comp) ? " — já paga" : ""}
                    </span>
                    <span className="font-mono">{formatCentsBRL(v)}</span>
                  </div>
                );
              })}
            </div>
          )}
          {caiEmPaga && (
            <p className="text-xs text-red-600">
              Uma parcela cai numa fatura já paga. Escolha a fatura seguinte ou reabra a fatura paga.
            </p>
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancelar
          </Button>
          <Button
            disabled={!valido || lancar.isPending}
            onClick={() =>
              valor !== null &&
              cartao &&
              lancar.mutate(
                {
                  idempotency_key: chave,
                  cartao_id: cartao.id,
                  descricao: descricao.trim(),
                  valor_cents: valor,
                  parcelas,
                  data_compra: dataCompra,
                  categoria_id: categoriaId,
                  beneficiario: beneficiario.trim() || null,
                  fatura_competencia: faturaEscolhida === AUTOMATICA ? null : faturaEscolhida,
                },
                { onSuccess: onClose },
              )
            }
          >
            {lancar.isPending ? "Salvando..." : "Lançar compra"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
// Fatura: compras, total, pagar, reabrir
// ---------------------------------------------------------------------------

function DialogoFatura({
  cartao,
  fatura,
  pode,
  onClose,
}: {
  cartao: Cartao;
  fatura: FaturaResumo;
  pode: PodeFinanceiro;
  onClose: () => void;
}) {
  const { data, isLoading } = useItensDaFatura(fatura.id);
  const cancelar = useCancelarCompra();
  const [cancelando, setCancelando] = useState<string | null>(null);
  const [motivo, setMotivo] = useState("");
  const itens = data?.data ?? [];

  return (
    <Dialog open onOpenChange={(aberto) => !aberto && onClose()}>
      <DialogContent className="max-h-[90vh] max-w-3xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>
            {cartao.nome} — fatura {rotuloCompetencia(fatura.competencia)}
          </DialogTitle>
          <DialogDescription>
            Fecha {dataFmt(fatura.fechamento)}, vence {dataFmt(fatura.vencimento)}.
            {fatura.status === "paga" ? ` Paga em ${dataFmt(fatura.paga_em)}.` : ""}
          </DialogDescription>
        </DialogHeader>
        {isLoading ? (
          <Skeleton className="h-32 w-full" />
        ) : itens.length === 0 ? (
          <p className="py-6 text-center text-sm text-muted-foreground">Nenhuma compra nesta fatura.</p>
        ) : (
          <div className="overflow-auto rounded-lg border">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Compra</TableHead>
                  <TableHead>Descrição</TableHead>
                  <TableHead>Categoria</TableHead>
                  <TableHead className="text-right">Valor</TableHead>
                  <TableHead />
                </TableRow>
              </TableHeader>
              <TableBody>
                {itens.map((l) => (
                  <TableRow key={l.id} className={l.status === "cancelado" ? "opacity-50 line-through" : undefined}>
                    <TableCell className="whitespace-nowrap text-xs">{dataFmt(l.data_competencia)}</TableCell>
                    <TableCell className="max-w-[260px] truncate" title={l.descricao}>
                      {l.descricao}
                    </TableCell>
                    <TableCell className="text-xs text-muted-foreground">
                      {l.categoria_codigo ? `${l.categoria_codigo} ${l.categoria_nome}` : "—"}
                    </TableCell>
                    <TableCell className="whitespace-nowrap text-right font-mono">{formatCentsBRL(l.valor_cents)}</TableCell>
                    <TableCell>
                      {pode.gerenciar && l.status === "pendente" && l.origem_id && cancelando !== l.id && (
                        <Button size="sm" variant="ghost" onClick={() => { setCancelando(l.id); setMotivo(""); }}>
                          Cancelar
                        </Button>
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
        {cancelando && (
          <div className="space-y-2 rounded-md border p-3">
            <Label>Motivo do cancelamento (mín. 5 caracteres)</Label>
            <Textarea value={motivo} onChange={(e) => setMotivo(e.target.value)} placeholder="Ex.: Compra estornada pela loja" />
            <p className="text-xs text-muted-foreground">
              Cancela todas as parcelas desta compra que ainda não foram pagas. As que estão em fatura paga continuam.
            </p>
            <div className="flex justify-end gap-2">
              <Button variant="outline" size="sm" onClick={() => setCancelando(null)}>
                Voltar
              </Button>
              <Button
                size="sm"
                variant="destructive"
                disabled={motivo.trim().length < 5 || cancelar.isPending}
                onClick={() =>
                  cancelar.mutate({ id: cancelando, motivo: motivo.trim() }, { onSuccess: () => setCancelando(null) })
                }
              >
                {cancelar.isPending ? "Cancelando..." : "Cancelar compra"}
              </Button>
            </div>
          </div>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Fechar
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function DialogoTotal({ fatura, onClose }: { fatura: FaturaResumo; onClose: () => void }) {
  const informar = useInformarTotalFatura();
  const [valorStr, setValorStr] = useState(
    fatura.valor_informado_cents !== null ? (fatura.valor_informado_cents / 100).toFixed(2).replace(".", ",") : "",
  );
  const valor = valorStr.trim() ? parseReaisToCents(valorStr) : null;
  const valido = valorStr.trim() === "" || valor !== null;

  return (
    <Dialog open onOpenChange={(aberto) => !aberto && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Total da fatura {rotuloCompetencia(fatura.competencia)}</DialogTitle>
          <DialogDescription>
            O valor que veio na fatura do banco. Compras lançadas até agora: {formatCentsBRL(fatura.itens_cents)}. Se o
            total for maior, a diferença entra como não detalhado na hora de pagar.
          </DialogDescription>
        </DialogHeader>
        <div className="py-2">
          <Label>Total (R$) — em branco para usar a soma das compras</Label>
          <Input value={valorStr} onChange={(e) => setValorStr(e.target.value)} placeholder="0,00" inputMode="decimal" />
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancelar
          </Button>
          <Button
            disabled={!valido || informar.isPending}
            onClick={() => informar.mutate({ id: fatura.id, valor_informado_cents: valor }, { onSuccess: onClose })}
          >
            {informar.isPending ? "Salvando..." : "Salvar"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function DialogoPagarFatura({ cartao, fatura, onClose }: { cartao: Cartao; fatura: FaturaResumo; onClose: () => void }) {
  const pagar = usePagarFatura();
  const { data: contasData } = useContas();
  const contas = contasData?.data ?? [];
  const t = totalAPagar(fatura);
  const [dataPag, setDataPag] = useState(hojeIso);
  const [contaId, setContaId] = useState(cartao.conta_pagamento_id);
  const [valorStr, setValorStr] = useState((t.total / 100).toFixed(2).replace(".", ","));
  const valor = parseReaisToCents(valorStr);
  const restante = valor !== null ? valor - fatura.itens_cents : 0;
  const semCategoria = restante > 0 && !cartao.categoria_padrao_id;
  const valido = Boolean(dataPag) && valor !== null && valor > 0 && restante >= 0 && !semCategoria && contaId !== "";

  return (
    <Dialog open onOpenChange={(aberto) => !aberto && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            Pagar fatura {cartao.nome} {rotuloCompetencia(fatura.competencia)}
          </DialogTitle>
          <DialogDescription>
            Todas as compras da fatura viram pagas nesta data e saem da conta escolhida.
            {cartao.titular === "terceiro" ? ` Cartão de ${cartao.titular_nome}: é o reembolso a essa pessoa.` : ""}
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-3 py-2">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <Label>Data do pagamento</Label>
              <Input type="date" value={dataPag} onChange={(e) => setDataPag(e.target.value)} />
            </div>
            <div>
              <Label>Valor pago (R$)</Label>
              <Input value={valorStr} onChange={(e) => setValorStr(e.target.value)} inputMode="decimal" />
            </div>
          </div>
          <div>
            <Label>Conta</Label>
            <Select value={contaId} onValueChange={setContaId}>
              <SelectTrigger>
                <SelectValue placeholder="Selecione" />
              </SelectTrigger>
              <SelectContent>
                {contas.map((c) => (
                  <SelectItem key={c.id} value={c.id}>
                    {c.nome}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="rounded-md border bg-muted/30 p-2 text-xs">
            <div className="flex justify-between">
              <span>Compras lançadas ({fatura.qtd_itens})</span>
              <span className="font-mono">{formatCentsBRL(fatura.itens_cents)}</span>
            </div>
            {restante > 0 && (
              <div className="flex justify-between">
                <span>Não detalhado (categoria padrão do cartão)</span>
                <span className="font-mono">{formatCentsBRL(restante)}</span>
              </div>
            )}
          </div>
          {restante < 0 && (
            <p className="text-xs text-red-600">
              O valor é menor que as compras lançadas. Confira as compras (alguma pode ter sido estornada) antes de pagar.
            </p>
          )}
          {semCategoria && (
            <p className="text-xs text-red-600">
              Defina a categoria padrão do cartão (Editar) para lançar a diferença, ou lance as compras que faltam.
            </p>
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancelar
          </Button>
          <Button
            disabled={!valido || pagar.isPending}
            onClick={() =>
              valor !== null &&
              pagar.mutate(
                { id: fatura.id, data_pagamento: dataPag, conta_id: contaId, valor_pago_cents: valor },
                { onSuccess: onClose },
              )
            }
          >
            {pagar.isPending ? "Pagando..." : `Pagar ${valor !== null ? formatCentsBRL(valor) : ""}`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function DialogoReabrir({ fatura, onClose }: { fatura: FaturaResumo; onClose: () => void }) {
  const reabrir = useReabrirFatura();
  const [motivo, setMotivo] = useState("");

  return (
    <Dialog open onOpenChange={(aberto) => !aberto && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Reabrir fatura {rotuloCompetencia(fatura.competencia)}</DialogTitle>
          <DialogDescription>
            Desfaz o pagamento registrado: as compras voltam a ficar a pagar e o valor não detalhado é cancelado. Use
            quando o pagamento foi lançado errado.
          </DialogDescription>
        </DialogHeader>
        <div className="py-2">
          <Label>Motivo (mín. 5 caracteres)</Label>
          <Textarea value={motivo} onChange={(e) => setMotivo(e.target.value)} placeholder="Ex.: Data do pagamento errada" />
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancelar
          </Button>
          <Button
            variant="destructive"
            disabled={motivo.trim().length < 5 || reabrir.isPending}
            onClick={() => reabrir.mutate({ id: fatura.id, motivo: motivo.trim() }, { onSuccess: onClose })}
          >
            {reabrir.isPending ? "Reabrindo..." : "Reabrir fatura"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
