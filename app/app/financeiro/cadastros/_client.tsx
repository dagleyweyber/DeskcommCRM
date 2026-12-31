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
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  useCategorias,
  useContas,
  useCriarRecorrencia,
  useDesativarRecorrencia,
  useRecorrencias,
  useSalvarCategoria,
  useSalvarConta,
} from "@/hooks/financeiro/useFinanceiro";
import {
  ROTULO_TIPO_CONTA,
  TIPOS_CONTA,
  TIPOS_CONTA_NOVA,
  type Categoria,
  type ContaBancaria,
  type TipoConta,
} from "@/lib/financeiro";
import type { PodeFinanceiro } from "@/lib/financeiro/pagina";
import { formatCentsBRL, parseReaisToCents } from "@/lib/money";

import { SeletorCategoria, dataFmt, hojeIso } from "../_comum";

export function CadastrosClient({ pode }: { pode: PodeFinanceiro }) {
  return (
    <>
      <div>
        <h1 className="text-xl font-semibold">Contas e categorias</h1>
        <p className="text-sm text-muted-foreground">
          Onde o dinheiro entra e sai, como ele é classificado e o que se repete todo mês.
        </p>
      </div>
      <Tabs defaultValue="contas">
        <TabsList>
          <TabsTrigger value="contas">Contas</TabsTrigger>
          <TabsTrigger value="categorias">Plano de contas</TabsTrigger>
          <TabsTrigger value="recorrencias">Recorrências</TabsTrigger>
        </TabsList>
        <TabsContent value="contas" className="mt-4">
          <AbaContas pode={pode} />
        </TabsContent>
        <TabsContent value="categorias" className="mt-4">
          <AbaCategorias pode={pode} />
        </TabsContent>
        <TabsContent value="recorrencias" className="mt-4">
          <AbaRecorrencias pode={pode} />
        </TabsContent>
      </Tabs>
    </>
  );
}

// ---------------------------------------------------------------------------
// Contas
// ---------------------------------------------------------------------------

function AbaContas({ pode }: { pode: PodeFinanceiro }) {
  const { data, isLoading } = useContas(true);
  const salvar = useSalvarConta();
  const [editando, setEditando] = useState<ContaBancaria | "nova" | null>(null);
  const contas = data?.data ?? [];

  if (isLoading) return <Skeleton className="h-40 w-full" />;

  return (
    <div className="space-y-3">
      {pode.gerenciar && (
        <div className="flex justify-end">
          <Button onClick={() => setEditando("nova")}>Nova conta</Button>
        </div>
      )}
      <div className="overflow-auto rounded-lg border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Nome</TableHead>
              <TableHead>Tipo</TableHead>
              <TableHead>Banco / agência / conta</TableHead>
              <TableHead className="text-right">Saldo inicial</TableHead>
              <TableHead className="text-right">Saldo atual</TableHead>
              <TableHead />
            </TableRow>
          </TableHeader>
          <TableBody>
            {contas.map((c) => (
              <TableRow key={c.id} className={c.ativa ? undefined : "opacity-60"}>
                <TableCell className="font-medium">
                  {c.nome} {!c.ativa && <Badge variant="neutral">Inativa</Badge>}
                </TableCell>
                <TableCell>{ROTULO_TIPO_CONTA[c.tipo] ?? c.tipo}</TableCell>
                <TableCell className="text-xs text-muted-foreground">
                  {[c.banco, c.agencia, c.numero_conta].filter(Boolean).join(" / ") || "—"}
                </TableCell>
                <TableCell className="text-right font-mono">{formatCentsBRL(c.saldo_inicial_cents)}</TableCell>
                <TableCell
                  className={`text-right font-mono ${(c.saldo_cents ?? 0) < 0 ? "text-red-600" : ""}`}
                >
                  {formatCentsBRL(c.saldo_cents ?? c.saldo_inicial_cents)}
                </TableCell>
                <TableCell>
                  {pode.gerenciar && (
                    <div className="flex justify-end gap-1">
                      <Button size="sm" variant="outline" onClick={() => setEditando(c)}>
                        Editar
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={salvar.isPending}
                        onClick={() => salvar.mutate({ id: c.id, nome: c.nome, tipo: c.tipo, ativa: !c.ativa })}
                      >
                        {c.ativa ? "Desativar" : "Reativar"}
                      </Button>
                    </div>
                  )}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      <p className="text-xs text-muted-foreground">
        Saldo atual = saldo inicial + recebimentos − pagamentos já confirmados nesta conta.
      </p>
      {editando && (
        <DialogoConta conta={editando === "nova" ? null : editando} onClose={() => setEditando(null)} />
      )}
    </div>
  );
}

function DialogoConta({ conta, onClose }: { conta: ContaBancaria | null; onClose: () => void }) {
  const salvar = useSalvarConta();
  const [nome, setNome] = useState(conta?.nome ?? "");
  const [tipo, setTipo] = useState<TipoConta>(conta?.tipo ?? "corrente");
  const [banco, setBanco] = useState(conta?.banco ?? "");
  const [agencia, setAgencia] = useState(conta?.agencia ?? "");
  const [numero, setNumero] = useState(conta?.numero_conta ?? "");
  const [saldoStr, setSaldoStr] = useState(conta ? (conta.saldo_inicial_cents / 100).toFixed(2).replace(".", ",") : "");
  const [negativo, setNegativo] = useState((conta?.saldo_inicial_cents ?? 0) < 0);

  const saldoAbs = saldoStr.trim() ? parseReaisToCents(saldoStr.replace(/^-/, "")) : 0;
  const valido = nome.trim().length >= 2 && saldoAbs !== null;

  return (
    <Dialog open onOpenChange={(aberto) => !aberto && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{conta ? "Editar conta" : "Nova conta"}</DialogTitle>
          <DialogDescription>Banco, caixa da recepção ou carteira digital. Cartão de crédito tem tela própria, em Cartões.</DialogDescription>
        </DialogHeader>
        <div className="grid gap-3 py-2">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <Label>Nome</Label>
              <Input value={nome} onChange={(e) => setNome(e.target.value)} placeholder="Ex.: Itaú PJ" />
            </div>
            <div>
              <Label>Tipo</Label>
              <Select value={tipo} onValueChange={(v) => setTipo(v as TipoConta)}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {(conta?.tipo === "cartao_credito" ? TIPOS_CONTA : TIPOS_CONTA_NOVA).map((t) => (
                    <SelectItem key={t} value={t}>
                      {ROTULO_TIPO_CONTA[t]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
          <div className="grid grid-cols-3 gap-3">
            <div>
              <Label>Banco</Label>
              <Input value={banco} onChange={(e) => setBanco(e.target.value)} />
            </div>
            <div>
              <Label>Agência</Label>
              <Input value={agencia} onChange={(e) => setAgencia(e.target.value)} />
            </div>
            <div>
              <Label>Conta</Label>
              <Input value={numero} onChange={(e) => setNumero(e.target.value)} />
            </div>
          </div>
          <div>
            <Label>Saldo inicial (R$)</Label>
            <div className="flex items-center gap-2">
              <Input value={saldoStr} onChange={(e) => setSaldoStr(e.target.value)} placeholder="0,00" inputMode="decimal" />
              <label className="flex items-center gap-1 whitespace-nowrap text-sm">
                <input type="checkbox" checked={negativo} onChange={(e) => setNegativo(e.target.checked)} /> Negativo
              </label>
            </div>
            <p className="mt-1 text-xs text-muted-foreground">
              O saldo da conta no dia em que você começou a usar o Financeiro.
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
                  id: conta?.id,
                  nome: nome.trim(),
                  tipo,
                  banco: banco.trim() || null,
                  agencia: agencia.trim() || null,
                  numero_conta: numero.trim() || null,
                  saldo_inicial_cents: (saldoAbs ?? 0) * (negativo ? -1 : 1),
                  ativa: conta?.ativa ?? true,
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
// Plano de contas
// ---------------------------------------------------------------------------

type EdicaoCategoria =
  | { modo: "grupo"; tipo: "receita" | "despesa" }
  | { modo: "sub"; grupo: Categoria }
  | { modo: "renomear"; categoria: Categoria };

function AbaCategorias({ pode }: { pode: PodeFinanceiro }) {
  const { data, isLoading } = useCategorias(true);
  const salvar = useSalvarCategoria();
  const [mostrarInativas, setMostrarInativas] = useState(false);
  const [edicao, setEdicao] = useState<EdicaoCategoria | null>(null);

  if (isLoading) return <Skeleton className="h-40 w-full" />;
  const todas = (data?.data ?? []).filter((c) => mostrarInativas || c.ativa);

  const alternar = (c: Categoria) => salvar.mutate({ id: c.id, ativa: !c.ativa });

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={mostrarInativas} onChange={(e) => setMostrarInativas(e.target.checked)} />
          Mostrar inativas
        </label>
        {pode.gerenciar && (
          <div className="flex gap-2">
            <Button variant="outline" onClick={() => setEdicao({ modo: "grupo", tipo: "despesa" })}>
              Novo grupo de despesa
            </Button>
            <Button variant="outline" onClick={() => setEdicao({ modo: "grupo", tipo: "receita" })}>
              Novo grupo de receita
            </Button>
          </div>
        )}
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        {(["despesa", "receita"] as const).map((tipo) => (
          <div key={tipo} className="space-y-3">
            <h2 className="text-sm font-semibold">{tipo === "despesa" ? "Despesas" : "Receitas"}</h2>
            {todas
              .filter((g) => g.parent_id === null && g.tipo === tipo)
              .map((grupo) => (
                <div key={grupo.id} className={`rounded-lg border ${grupo.ativa ? "" : "opacity-60"}`}>
                  <div className="flex items-center justify-between gap-2 border-b bg-muted/40 px-3 py-2">
                    <div className="text-sm font-medium">
                      {grupo.codigo} — {grupo.nome}{" "}
                      <span className="text-xs font-normal text-muted-foreground">
                        ({grupo.natureza === "fixa" ? "fixa" : "variável"})
                      </span>
                    </div>
                    {pode.gerenciar && (
                      <div className="flex gap-1">
                        {grupo.ativa && (
                          <Button size="sm" variant="ghost" onClick={() => setEdicao({ modo: "sub", grupo })}>
                            + Subcategoria
                          </Button>
                        )}
                        <Button size="sm" variant="ghost" onClick={() => setEdicao({ modo: "renomear", categoria: grupo })}>
                          Renomear
                        </Button>
                        <Button size="sm" variant="ghost" disabled={salvar.isPending} onClick={() => alternar(grupo)}>
                          {grupo.ativa ? "Desativar" : "Reativar"}
                        </Button>
                      </div>
                    )}
                  </div>
                  <ul className="divide-y">
                    {todas
                      .filter((c) => c.parent_id === grupo.id)
                      .map((c) => (
                        <li
                          key={c.id}
                          className={`flex items-center justify-between gap-2 px-3 py-1.5 text-sm ${c.ativa ? "" : "opacity-60"}`}
                        >
                          <span>
                            <span className="font-mono text-xs text-muted-foreground">{c.codigo}</span> {c.nome}
                          </span>
                          {pode.gerenciar && (
                            <span className="flex gap-1">
                              <Button size="sm" variant="ghost" onClick={() => setEdicao({ modo: "renomear", categoria: c })}>
                                Renomear
                              </Button>
                              <Button size="sm" variant="ghost" disabled={salvar.isPending} onClick={() => alternar(c)}>
                                {c.ativa ? "Desativar" : "Reativar"}
                              </Button>
                            </span>
                          )}
                        </li>
                      ))}
                  </ul>
                </div>
              ))}
          </div>
        ))}
      </div>
      <p className="text-xs text-muted-foreground">
        Categoria desativada some da escolha em lançamentos novos; os lançamentos antigos continuam com ela.
      </p>
      {edicao && <DialogoCategoria edicao={edicao} onClose={() => setEdicao(null)} />}
    </div>
  );
}

function DialogoCategoria({ edicao, onClose }: { edicao: EdicaoCategoria; onClose: () => void }) {
  const salvar = useSalvarCategoria();
  const inicial = edicao.modo === "renomear" ? edicao.categoria : null;
  const [nome, setNome] = useState(inicial?.nome ?? "");
  const [natureza, setNatureza] = useState<"fixa" | "variavel">(
    (inicial?.natureza as "fixa" | "variavel" | null) ??
      (edicao.modo === "sub" ? ((edicao.grupo.natureza as "fixa" | "variavel" | null) ?? "variavel") : "variavel"),
  );

  const titulo =
    edicao.modo === "grupo"
      ? `Novo grupo de ${edicao.tipo}`
      : edicao.modo === "sub"
        ? `Nova subcategoria em ${edicao.grupo.codigo} — ${edicao.grupo.nome}`
        : `Editar ${edicao.categoria.codigo}`;

  function enviar() {
    const n = nome.trim();
    const input =
      edicao.modo === "grupo"
        ? { nome: n, tipo: edicao.tipo, natureza }
        : edicao.modo === "sub"
          ? { parent_id: edicao.grupo.id, nome: n, natureza }
          : { id: edicao.categoria.id, nome: n, natureza };
    salvar.mutate(input, { onSuccess: onClose });
  }

  return (
    <Dialog open onOpenChange={(aberto) => !aberto && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{titulo}</DialogTitle>
          <DialogDescription>O código é gerado automaticamente.</DialogDescription>
        </DialogHeader>
        <div className="grid gap-3 py-2">
          <div>
            <Label>Nome</Label>
            <Input value={nome} onChange={(e) => setNome(e.target.value)} autoFocus />
          </div>
          <div>
            <Label>Natureza</Label>
            <Select value={natureza} onValueChange={(v) => setNatureza(v as "fixa" | "variavel")}>
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="fixa">Fixa (todo mês, valor parecido)</SelectItem>
                <SelectItem value="variavel">Variável</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancelar
          </Button>
          <Button disabled={nome.trim().length < 2 || salvar.isPending} onClick={enviar}>
            {salvar.isPending ? "Salvando..." : "Salvar"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
// Recorrências
// ---------------------------------------------------------------------------

function AbaRecorrencias({ pode }: { pode: PodeFinanceiro }) {
  const { data, isLoading } = useRecorrencias();
  const { data: catData } = useCategorias(true);
  const { data: contasData } = useContas(true);
  const desativar = useDesativarRecorrencia();
  const [criando, setCriando] = useState(false);

  if (isLoading) return <Skeleton className="h-40 w-full" />;
  const recorrencias = data?.data ?? [];
  const nomeCat = new Map((catData?.data ?? []).map((c) => [c.id, `${c.codigo} ${c.nome}`]));
  const nomeConta = new Map((contasData?.data ?? []).map((c) => [c.id, c.nome]));

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <p className="text-sm text-muted-foreground">
          Aluguel, internet, salários: o sistema cria o lançamento a pagar de cada mês sozinho.
        </p>
        {pode.gerenciar && <Button onClick={() => setCriando(true)}>Nova recorrência</Button>}
      </div>
      {recorrencias.length === 0 ? (
        <p className="py-8 text-center text-sm text-muted-foreground">Nenhuma recorrência ativa.</p>
      ) : (
        <div className="overflow-auto rounded-lg border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Descrição</TableHead>
                <TableHead>Categoria</TableHead>
                <TableHead>Conta</TableHead>
                <TableHead>Dia</TableHead>
                <TableHead>Período</TableHead>
                <TableHead className="text-right">Valor</TableHead>
                <TableHead />
              </TableRow>
            </TableHeader>
            <TableBody>
              {recorrencias.map((r) => (
                <TableRow key={r.id}>
                  <TableCell className="font-medium">{r.descricao}</TableCell>
                  <TableCell className="text-xs text-muted-foreground">
                    {r.categoria_id ? nomeCat.get(r.categoria_id) : "—"}
                  </TableCell>
                  <TableCell className="text-xs text-muted-foreground">{nomeConta.get(r.conta_id) ?? "—"}</TableCell>
                  <TableCell>todo dia {r.dia_vencimento}</TableCell>
                  <TableCell className="whitespace-nowrap text-xs">
                    desde {dataFmt(r.inicio)}
                    {r.fim ? ` até ${dataFmt(r.fim)}` : ""}
                  </TableCell>
                  <TableCell className={`text-right font-mono ${r.tipo === "despesa" ? "text-red-600" : "text-emerald-600"}`}>
                    {formatCentsBRL(r.valor_cents)}
                  </TableCell>
                  <TableCell>
                    {pode.gerenciar && (
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={desativar.isPending}
                        onClick={() => {
                          if (window.confirm(`Parar de gerar "${r.descricao}"? Os lançamentos já criados continuam.`)) {
                            desativar.mutate(r.id);
                          }
                        }}
                      >
                        Desativar
                      </Button>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
      {criando && <DialogoRecorrencia onClose={() => setCriando(false)} />}
    </div>
  );
}

function DialogoRecorrencia({ onClose }: { onClose: () => void }) {
  const { data: catData } = useCategorias();
  const { data: contasData } = useContas();
  const criar = useCriarRecorrencia();

  const [tipo, setTipo] = useState<"receita" | "despesa">("despesa");
  const [descricao, setDescricao] = useState("");
  const [valorStr, setValorStr] = useState("");
  const [dia, setDia] = useState("10");
  const [categoriaId, setCategoriaId] = useState("");
  const [contaId, setContaId] = useState("");
  const [inicio, setInicio] = useState(hojeIso);
  const [fim, setFim] = useState("");
  const [beneficiario, setBeneficiario] = useState("");

  const contas = contasData?.data ?? [];
  const contaEfetiva = contaId || (contas.length === 1 ? contas[0]!.id : "");
  const valor = parseReaisToCents(valorStr);
  const diaN = Number(dia);
  const valido =
    descricao.trim().length >= 3 &&
    valor !== null &&
    valor > 0 &&
    Number.isInteger(diaN) &&
    diaN >= 1 &&
    diaN <= 31 &&
    categoriaId !== "" &&
    contaEfetiva !== "" &&
    (!fim || fim >= inicio);

  return (
    <Dialog open onOpenChange={(aberto) => !aberto && onClose()}>
      <DialogContent className="max-h-[90vh] max-w-lg overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Nova recorrência</DialogTitle>
          <DialogDescription>
            O lançamento deste mês e o do próximo já são criados; os seguintes, um mês antes de vencer. Dia 31 vira o
            último dia em meses mais curtos.
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-3 py-2">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <Label>Tipo</Label>
              <Select
                value={tipo}
                onValueChange={(v) => {
                  setTipo(v as "receita" | "despesa");
                  setCategoriaId("");
                }}
              >
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="despesa">Despesa</SelectItem>
                  <SelectItem value="receita">Receita</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label>Vence todo dia</Label>
              <Input type="number" min={1} max={31} value={dia} onChange={(e) => setDia(e.target.value)} />
            </div>
          </div>
          <div>
            <Label>Descrição</Label>
            <Input value={descricao} onChange={(e) => setDescricao(e.target.value)} placeholder="Ex.: Aluguel da sala" />
          </div>
          <div>
            <Label>Valor (R$)</Label>
            <Input value={valorStr} onChange={(e) => setValorStr(e.target.value)} placeholder="0,00" inputMode="decimal" />
          </div>
          <div>
            <Label>Categoria</Label>
            <SeletorCategoria categorias={catData?.data ?? []} tipo={tipo} value={categoriaId} onChange={setCategoriaId} />
          </div>
          <div>
            <Label>Conta</Label>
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
          <div className="grid grid-cols-2 gap-3">
            <div>
              <Label>Começa em</Label>
              <Input type="date" value={inicio} onChange={(e) => setInicio(e.target.value)} />
            </div>
            <div>
              <Label>Termina em (opcional)</Label>
              <Input type="date" value={fim} onChange={(e) => setFim(e.target.value)} />
            </div>
          </div>
          <div>
            <Label>Beneficiário / Fornecedor</Label>
            <Input value={beneficiario} onChange={(e) => setBeneficiario(e.target.value)} placeholder="Opcional" />
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancelar
          </Button>
          <Button
            disabled={!valido || criar.isPending}
            onClick={() =>
              valor !== null &&
              criar.mutate(
                {
                  tipo,
                  descricao: descricao.trim(),
                  valor_cents: valor,
                  dia_vencimento: diaN,
                  categoria_id: categoriaId,
                  conta_id: contaEfetiva,
                  inicio,
                  fim: fim || null,
                  beneficiario: beneficiario.trim() || null,
                },
                { onSuccess: onClose },
              )
            }
          >
            {criar.isPending ? "Salvando..." : "Criar"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
