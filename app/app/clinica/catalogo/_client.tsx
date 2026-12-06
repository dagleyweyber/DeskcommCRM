"use client";
import { Plus, Trash2 } from "lucide-react";
import { useMemo, useState } from "react";
import { toast } from "sonner";

import { CampoReais } from "@/components/clinica/CampoReais";
import { showApiError } from "@/components/feedback/ApiErrorToast";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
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
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { useEventTypes } from "@/hooks/agenda/useEventTypes";
import {
  useArquivarPacoteModelo,
  useAtualizarProduto,
  useCanaisDeAviso,
  useConfigClinica,
  useCriarProduto,
  usePacoteModelos,
  useProdutos,
  useSalvarConfigClinica,
  useSalvarPacoteModelo,
} from "@/hooks/clinica/useCatalogo";
import {
  CONFIG_PADRAO,
  ROTULO_UNIDADE,
  UNIDADES,
  totalDoPacoteCents,
  type ConfigClinica,
  type PacoteModelo,
  type Produto,
  type Unidade,
} from "@/lib/clinica/catalogo";
import { formatCentsBRL } from "@/lib/money";

interface Props {
  podeEditar: boolean;
  podeConfigurar: boolean;
}

export function CatalogoClient({ podeEditar, podeConfigurar }: Props) {
  return (
    <Tabs defaultValue="pacotes" className="max-w-4xl">
      <TabsList className="flex-wrap">
        <TabsTrigger value="pacotes">Pacotes</TabsTrigger>
        <TabsTrigger value="produtos">Produtos</TabsTrigger>
        <TabsTrigger value="regras">Regras de venda</TabsTrigger>
      </TabsList>
      <TabsContent value="pacotes" className="pt-4">
        <PacotesTab podeEditar={podeEditar} />
      </TabsContent>
      <TabsContent value="produtos" className="pt-4">
        <ProdutosTab podeEditar={podeEditar} />
      </TabsContent>
      <TabsContent value="regras" className="pt-4">
        <RegrasTab podeConfigurar={podeConfigurar} />
      </TabsContent>
    </Tabs>
  );
}

// ---------------------------------------------------------------------------
// Pacotes
// ---------------------------------------------------------------------------

function PacotesTab({ podeEditar }: { podeEditar: boolean }) {
  const [verArquivados, setVerArquivados] = useState(false);
  const { data: modelos, isLoading } = usePacoteModelos({ incluirArquivados: verArquivados });
  const { data: config } = useConfigClinica();
  const arquivar = useArquivarPacoteModelo();
  const [editando, setEditando] = useState<PacoteModelo | "novo" | null>(null);

  return (
    <Card>
      <CardHeader className="flex flex-row items-start justify-between gap-4 space-y-0">
        <div className="space-y-1">
          <CardTitle>Pacotes</CardTitle>
          <CardDescription>
            Quantas sessões de cada serviço o pacote dá, e o valor de cada sessão. O total é a soma.
          </CardDescription>
        </div>
        {podeEditar && (
          <Button size="sm" onClick={() => setEditando("novo")}>
            <Plus className="mr-1 h-4 w-4" /> Novo pacote
          </Button>
        )}
      </CardHeader>
      <CardContent className="space-y-3">
        <label className="flex items-center gap-2 text-sm text-muted-foreground">
          <Switch checked={verArquivados} onCheckedChange={setVerArquivados} aria-label="Mostrar arquivados" />
          Mostrar arquivados
        </label>

        {isLoading && <Skeleton className="h-24 w-full" />}
        {modelos && modelos.length === 0 && (
          <p className="py-6 text-center text-sm text-muted-foreground">
            Nenhum pacote ainda.{podeEditar ? " Crie o primeiro em “Novo pacote”." : ""}
          </p>
        )}

        <ul className="divide-y rounded-md border">
          {modelos?.map((m) => (
            <li key={m.id} className="flex flex-wrap items-center justify-between gap-3 p-3">
              <div className="min-w-0 space-y-1">
                <div className="flex items-center gap-2">
                  <span className="font-medium">{m.nome}</span>
                  {m.arquivado_em && <Badge variant="neutral">Arquivado</Badge>}
                  {m.congelavel && <Badge variant="info">Congelável</Badge>}
                </div>
                <p className="text-xs text-muted-foreground">
                  {m.itens.map((i) => `${i.quantidade}× ${i.servico_nome}`).join(" · ")} — validade{" "}
                  {m.validade_dias} dias
                </p>
              </div>
              <div className="flex items-center gap-3">
                <span className="text-sm font-semibold tabular-nums">{formatCentsBRL(m.total_cents)}</span>
                {podeEditar && !m.arquivado_em && (
                  <Button size="sm" variant="outline" onClick={() => setEditando(m)}>
                    Editar
                  </Button>
                )}
                {podeEditar && (
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={arquivar.isPending}
                    onClick={() =>
                      arquivar.mutate(
                        { id: m.id, arquivado: !m.arquivado_em },
                        {
                          onSuccess: () => toast.success(m.arquivado_em ? "Pacote restaurado" : "Pacote arquivado"),
                          onError: showApiError,
                        },
                      )
                    }
                  >
                    {m.arquivado_em ? "Restaurar" : "Arquivar"}
                  </Button>
                )}
              </div>
            </li>
          ))}
        </ul>
      </CardContent>

      {editando && (
        <EditorDePacote
          modelo={editando === "novo" ? null : editando}
          validadePadrao={config?.validade_pacote_dias_padrao ?? CONFIG_PADRAO.validade_pacote_dias_padrao}
          onClose={() => setEditando(null)}
        />
      )}
    </Card>
  );
}

interface ItemRascunho {
  chave: string;
  event_type_id: string;
  quantidade: number;
  preco_unitario_cents: number | null;
}

function EditorDePacote({
  modelo,
  validadePadrao,
  onClose,
}: {
  modelo: PacoteModelo | null;
  /** Pacote novo nasce com a validade padrão da clínica (Regras de venda). */
  validadePadrao: number;
  onClose: () => void;
}) {
  const { data: servicos } = useEventTypes();
  const salvar = useSalvarPacoteModelo();

  const [nome, setNome] = useState(modelo?.nome ?? "");
  const [descricao, setDescricao] = useState(modelo?.descricao ?? "");
  const [validade, setValidade] = useState<number>(modelo?.validade_dias ?? validadePadrao);
  const [congelavel, setCongelavel] = useState(modelo?.congelavel ?? false);
  const [maxCongelamento, setMaxCongelamento] = useState<number | null>(modelo?.max_congelamento_dias ?? null);
  const [itens, setItens] = useState<ItemRascunho[]>(
    modelo?.itens.map((i) => ({
      chave: i.id,
      event_type_id: i.event_type_id,
      quantidade: i.quantidade,
      preco_unitario_cents: i.preco_unitario_cents,
    })) ?? [{ chave: "novo-0", event_type_id: "", quantidade: 10, preco_unitario_cents: null }],
  );

  const total = totalDoPacoteCents(
    itens.map((i) => ({ quantidade: i.quantidade, preco_unitario_cents: i.preco_unitario_cents ?? 0 })),
  );
  const servicosUsados = new Set(itens.map((i) => i.event_type_id));
  const completo =
    nome.trim().length > 0 &&
    validade >= 1 &&
    itens.length > 0 &&
    itens.every((i) => i.event_type_id && i.quantidade >= 1 && i.preco_unitario_cents !== null);

  function atualizarItem(chave: string, patch: Partial<ItemRascunho>) {
    setItens((atual) => atual.map((i) => (i.chave === chave ? { ...i, ...patch } : i)));
  }

  function enviar() {
    salvar.mutate(
      {
        id: modelo?.id ?? null,
        dados: {
          nome: nome.trim(),
          descricao: descricao.trim() || null,
          validade_dias: validade,
          congelavel,
          max_congelamento_dias: congelavel ? maxCongelamento : null,
          itens: itens.map((i) => ({
            event_type_id: i.event_type_id,
            quantidade: i.quantidade,
            preco_unitario_cents: i.preco_unitario_cents ?? 0,
          })),
        },
      },
      {
        onSuccess: () => {
          toast.success(modelo ? "Pacote atualizado" : "Pacote criado");
          onClose();
        },
        onError: showApiError,
      },
    );
  }

  return (
    <Dialog open onOpenChange={(aberto) => !aberto && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{modelo ? "Editar pacote" : "Novo pacote"}</DialogTitle>
          <DialogDescription>
            Vendas já feitas não mudam: cada venda guarda uma cópia do pacote como era no dia.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="pacote-nome">Nome</Label>
            <Input id="pacote-nome" value={nome} maxLength={120} onChange={(e) => setNome(e.target.value)} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="pacote-descricao">Descrição (opcional)</Label>
            <Textarea
              id="pacote-descricao"
              value={descricao}
              maxLength={1000}
              onChange={(e) => setDescricao(e.target.value)}
            />
          </div>

          <div className="space-y-2">
            <Label>Serviços do pacote</Label>
            {(servicos ?? []).length === 0 && (
              <p className="text-sm text-muted-foreground">
                Nenhum serviço cadastrado. Cadastre em Configurações → Agenda: salas e serviços.
              </p>
            )}
            {itens.map((item, idx) => (
              <div key={item.chave} className="grid grid-cols-12 items-end gap-2">
                <div className="col-span-12 space-y-1 sm:col-span-6">
                  {idx === 0 && <span className="text-xs text-muted-foreground">Serviço</span>}
                  <Select
                    value={item.event_type_id}
                    onValueChange={(v) => atualizarItem(item.chave, { event_type_id: v })}
                  >
                    <SelectTrigger aria-label={`Serviço ${idx + 1}`}>
                      <SelectValue placeholder="Escolha o serviço" />
                    </SelectTrigger>
                    <SelectContent>
                      {(servicos ?? [])
                        .filter((s) => s.id === item.event_type_id || !servicosUsados.has(s.id))
                        .map((s) => (
                          <SelectItem key={s.id} value={s.id}>
                            {s.name}
                          </SelectItem>
                        ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="col-span-4 space-y-1 sm:col-span-2">
                  {idx === 0 && <span className="text-xs text-muted-foreground">Sessões</span>}
                  <Input
                    type="number"
                    min={1}
                    max={1000}
                    aria-label={`Sessões ${idx + 1}`}
                    value={item.quantidade}
                    onChange={(e) => atualizarItem(item.chave, { quantidade: Math.max(1, Number(e.target.value) || 1) })}
                  />
                </div>
                <div className="col-span-6 space-y-1 sm:col-span-3">
                  {idx === 0 && <span className="text-xs text-muted-foreground">Valor por sessão (R$)</span>}
                  <CampoReais
                    id={`preco-${item.chave}`}
                    cents={item.preco_unitario_cents}
                    onChange={(c) => atualizarItem(item.chave, { preco_unitario_cents: c })}
                  />
                </div>
                <div className="col-span-2 sm:col-span-1">
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label={`Remover serviço ${idx + 1}`}
                    disabled={itens.length === 1}
                    onClick={() => setItens((a) => a.filter((i) => i.chave !== item.chave))}
                  >
                    <Trash2 className="h-4 w-4" />
                  </Button>
                </div>
              </div>
            ))}
            <Button
              variant="outline"
              size="sm"
              disabled={(servicos ?? []).length <= itens.length}
              onClick={() =>
                setItens((a) => [
                  ...a,
                  { chave: `novo-${Date.now()}`, event_type_id: "", quantidade: 10, preco_unitario_cents: null },
                ])
              }
            >
              <Plus className="mr-1 h-4 w-4" /> Adicionar serviço
            </Button>
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="pacote-validade">Validade (dias após a assinatura)</Label>
              <Input
                id="pacote-validade"
                type="number"
                min={1}
                max={3650}
                value={validade}
                onChange={(e) => setValidade(Number(e.target.value) || 0)}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="pacote-congelavel">Pode congelar?</Label>
              <div className="flex items-center gap-3">
                <Switch id="pacote-congelavel" checked={congelavel} onCheckedChange={setCongelavel} />
                {congelavel && (
                  <Input
                    type="number"
                    min={1}
                    max={365}
                    aria-label="Máximo de dias congelado"
                    placeholder="máx. dias"
                    className="w-28"
                    value={maxCongelamento ?? ""}
                    onChange={(e) => setMaxCongelamento(e.target.value ? Number(e.target.value) : null)}
                  />
                )}
              </div>
            </div>
          </div>

          <div className="flex items-center justify-between rounded-md bg-muted px-3 py-2 text-sm">
            <span>Total do pacote</span>
            <span className="font-semibold tabular-nums">{formatCentsBRL(total)}</span>
          </div>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancelar
          </Button>
          <Button disabled={!completo || salvar.isPending} onClick={enviar}>
            {salvar.isPending ? "Salvando..." : "Salvar pacote"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
// Produtos
// ---------------------------------------------------------------------------

function ProdutosTab({ podeEditar }: { podeEditar: boolean }) {
  const [verArquivados, setVerArquivados] = useState(false);
  const { data: produtos, isLoading } = useProdutos({ incluirArquivados: verArquivados });
  const atualizar = useAtualizarProduto();
  const [editando, setEditando] = useState<Produto | "novo" | null>(null);

  return (
    <Card>
      <CardHeader className="flex flex-row items-start justify-between gap-4 space-y-0">
        <div className="space-y-1">
          <CardTitle>Produtos</CardTitle>
          <CardDescription>
            Produtos vendidos ao cliente (revenda) e insumos usados nas sessões. O estoque usa este cadastro.
          </CardDescription>
        </div>
        {podeEditar && (
          <Button size="sm" onClick={() => setEditando("novo")}>
            <Plus className="mr-1 h-4 w-4" /> Novo produto
          </Button>
        )}
      </CardHeader>
      <CardContent className="space-y-3">
        <label className="flex items-center gap-2 text-sm text-muted-foreground">
          <Switch checked={verArquivados} onCheckedChange={setVerArquivados} aria-label="Mostrar arquivados" />
          Mostrar arquivados
        </label>

        {isLoading && <Skeleton className="h-24 w-full" />}
        {produtos && produtos.length === 0 && (
          <p className="py-6 text-center text-sm text-muted-foreground">Nenhum produto ainda.</p>
        )}

        <ul className="divide-y rounded-md border">
          {produtos?.map((p) => (
            <li key={p.id} className="flex flex-wrap items-center justify-between gap-3 p-3">
              <div className="min-w-0 space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium">{p.nome}</span>
                  {p.revenda && <Badge variant="info">Revenda</Badge>}
                  {p.insumo && <Badge variant="neutral">Insumo</Badge>}
                  {p.controla_lote && <Badge variant="neutral">Lote e validade</Badge>}
                  {p.arquivado_em && <Badge variant="warning">Arquivado</Badge>}
                </div>
                <p className="text-xs text-muted-foreground">
                  {ROTULO_UNIDADE[p.unidade]}
                  {p.sku ? ` · SKU ${p.sku}` : ""}
                </p>
              </div>
              <div className="flex items-center gap-3">
                {p.preco_venda_cents !== null && (
                  <span className="text-sm font-semibold tabular-nums">{formatCentsBRL(p.preco_venda_cents)}</span>
                )}
                {podeEditar && !p.arquivado_em && (
                  <Button size="sm" variant="outline" onClick={() => setEditando(p)}>
                    Editar
                  </Button>
                )}
                {podeEditar && (
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={atualizar.isPending}
                    onClick={() =>
                      atualizar.mutate(
                        { id: p.id, arquivado: !p.arquivado_em },
                        {
                          onSuccess: () => toast.success(p.arquivado_em ? "Produto restaurado" : "Produto arquivado"),
                          onError: showApiError,
                        },
                      )
                    }
                  >
                    {p.arquivado_em ? "Restaurar" : "Arquivar"}
                  </Button>
                )}
              </div>
            </li>
          ))}
        </ul>
      </CardContent>

      {editando && (
        <EditorDeProduto produto={editando === "novo" ? null : editando} onClose={() => setEditando(null)} />
      )}
    </Card>
  );
}

function EditorDeProduto({ produto, onClose }: { produto: Produto | null; onClose: () => void }) {
  const criar = useCriarProduto();
  const atualizar = useAtualizarProduto();
  const [nome, setNome] = useState(produto?.nome ?? "");
  const [sku, setSku] = useState(produto?.sku ?? "");
  const [ean, setEan] = useState(produto?.ean ?? "");
  const [unidade, setUnidade] = useState<Unidade>(produto?.unidade ?? "un");
  const [revenda, setRevenda] = useState(produto?.revenda ?? true);
  const [insumo, setInsumo] = useState(produto?.insumo ?? false);
  const [controlaLote, setControlaLote] = useState(produto?.controla_lote ?? false);
  const [preco, setPreco] = useState<number | null>(produto?.preco_venda_cents ?? null);

  const erro = useMemo(() => {
    if (!nome.trim()) return "Informe o nome.";
    if (!revenda && !insumo) return "Marque revenda, insumo ou os dois.";
    if (revenda && preco === null) return "Produto de revenda precisa de preço.";
    if (ean && !/^[0-9]{8,14}$/.test(ean)) return "EAN deve ter de 8 a 14 dígitos.";
    return null;
  }, [nome, revenda, insumo, preco, ean]);

  const pendente = criar.isPending || atualizar.isPending;

  function enviar() {
    const dados = {
      nome: nome.trim(),
      sku: sku.trim() || null,
      ean: ean.trim() || null,
      unidade,
      revenda,
      insumo,
      controla_lote: controlaLote,
      preco_venda_cents: preco,
    };
    const opcoes = {
      onSuccess: () => {
        toast.success(produto ? "Produto atualizado" : "Produto cadastrado");
        onClose();
      },
      onError: showApiError,
    };
    if (produto) atualizar.mutate({ id: produto.id, dados }, opcoes);
    else criar.mutate(dados, opcoes);
  }

  return (
    <Dialog open onOpenChange={(aberto) => !aberto && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{produto ? "Editar produto" : "Novo produto"}</DialogTitle>
        </DialogHeader>
        <div className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="produto-nome">Nome</Label>
            <Input id="produto-nome" value={nome} maxLength={120} onChange={(e) => setNome(e.target.value)} />
          </div>
          <div className="grid gap-4 sm:grid-cols-3">
            <div className="space-y-1.5">
              <Label htmlFor="produto-unidade">Unidade</Label>
              <Select value={unidade} onValueChange={(v) => setUnidade(v as Unidade)}>
                <SelectTrigger id="produto-unidade">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {UNIDADES.map((u) => (
                    <SelectItem key={u} value={u}>
                      {ROTULO_UNIDADE[u]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="produto-sku">SKU (opcional)</Label>
              <Input id="produto-sku" value={sku} maxLength={60} onChange={(e) => setSku(e.target.value)} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="produto-ean">EAN (opcional)</Label>
              <Input
                id="produto-ean"
                inputMode="numeric"
                value={ean}
                maxLength={14}
                onChange={(e) => setEan(e.target.value.replace(/\D/g, ""))}
              />
            </div>
          </div>
          <div className="space-y-2">
            <label className="flex items-center gap-2 text-sm">
              <Switch checked={revenda} onCheckedChange={setRevenda} aria-label="Vendido ao cliente" />
              Vendido ao cliente (revenda)
            </label>
            <label className="flex items-center gap-2 text-sm">
              <Switch checked={insumo} onCheckedChange={setInsumo} aria-label="Usado nas sessões" />
              Usado nas sessões (insumo)
            </label>
            <label className="flex items-center gap-2 text-sm">
              <Switch checked={controlaLote} onCheckedChange={setControlaLote} aria-label="Controla lote e validade" />
              Controla lote e validade
            </label>
          </div>
          {revenda && (
            <div className="space-y-1.5">
              <Label htmlFor="produto-preco">Preço de venda (R$)</Label>
              <CampoReais id="produto-preco" cents={preco} onChange={setPreco} />
            </div>
          )}
          {erro && <p className="text-sm text-muted-foreground">{erro}</p>}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancelar
          </Button>
          <Button disabled={erro !== null || pendente} onClick={enviar}>
            {pendente ? "Salvando..." : "Salvar produto"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
// Avisos automáticos ao cliente (Fase 3c)
// ---------------------------------------------------------------------------

const DIAS_DE_AVISO_OPCOES = [60, 30, 15, 7, 3] as const;

/**
 * Liga os avisos de "pacote vencendo" e "saldo parado" e escolhe por qual
 * número da clínica eles saem. Desligado por padrão: mensagem automática a
 * cliente real só depois de alguém decidir aqui.
 */
function AvisosAoCliente({
  cfg,
  campo,
  podeConfigurar,
}: {
  cfg: ConfigClinica;
  campo: <K extends keyof ConfigClinica>(k: K, v: ConfigClinica[K]) => void;
  podeConfigurar: boolean;
}) {
  const canais = useCanaisDeAviso(podeConfigurar);
  const escolhido = canais.data?.find((c) => c.id === cfg.avisos_canal_id) ?? null;
  const alertas = escolhido
    ? [escolhido.bloqueio_vencendo, escolhido.bloqueio_saldo_parado].filter((b): b is string => Boolean(b))
    : [];

  function alternarDia(d: number) {
    const atual = new Set(cfg.aviso_vencimento_dias);
    if (atual.has(d)) atual.delete(d);
    else if (atual.size < 3) atual.add(d);
    campo("aviso_vencimento_dias", [...atual].sort((a, b) => b - a));
  }

  return (
    <fieldset className="space-y-4 rounded-md border p-4" disabled={!podeConfigurar}>
      <legend className="px-1 text-sm font-medium">Avisos automáticos ao cliente</legend>
      <div className="flex items-start justify-between gap-4">
        <div className="space-y-1">
          <Label htmlFor="avisos-ativos">Avisar o cliente pelo WhatsApp</Label>
          <p className="text-xs text-muted-foreground">
            Antes do pacote vencer, e quando ele tem sessões sobrando e não agenda. As mensagens saem de segunda a
            sábado, das 9h às 19h, uma vez cada. Quem pediu para não receber mensagens não recebe.
          </p>
        </div>
        <Switch
          id="avisos-ativos"
          checked={cfg.avisos_cliente_ativos}
          onCheckedChange={(v) => campo("avisos_cliente_ativos", v)}
        />
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-1.5">
          <Label htmlFor="avisos-canal">Número que envia os avisos</Label>
          <Select
            value={cfg.avisos_canal_id ?? ""}
            onValueChange={(v) => campo("avisos_canal_id", v || null)}
          >
            <SelectTrigger id="avisos-canal">
              <SelectValue placeholder={canais.isLoading ? "Carregando..." : "Escolha o número"} />
            </SelectTrigger>
            <SelectContent>
              {(canais.data ?? []).map((c) => (
                <SelectItem key={c.id} value={c.id}>
                  {c.nome}
                  {!c.conectado ? " (desconectado)" : ""}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {cfg.avisos_cliente_ativos && !cfg.avisos_canal_id && (
            <p className="text-xs text-destructive">Escolha o número para ligar os avisos.</p>
          )}
          {alertas.map((a) => (
            <p key={a} className="text-xs text-amber-700 dark:text-amber-400">
              {a} — enquanto isso, esse aviso fica registrado como não enviado.
            </p>
          ))}
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="avisos-parado">Convidar a agendar depois de (dias sem sessão)</Label>
          <Input
            id="avisos-parado"
            type="number"
            min={7}
            max={365}
            value={cfg.saldo_parado_dias}
            onChange={(e) => campo("saldo_parado_dias", Number(e.target.value))}
          />
          <p className="text-xs text-muted-foreground">Só para quem tem sessões e nenhum horário marcado.</p>
        </div>
      </div>

      <div className="space-y-1.5">
        <Label>Avisar antes de vencer (até 3)</Label>
        <div className="flex flex-wrap gap-2">
          {DIAS_DE_AVISO_OPCOES.map((d) => {
            const marcado = cfg.aviso_vencimento_dias.includes(d);
            return (
              <Button
                key={d}
                type="button"
                size="sm"
                variant={marcado ? "default" : "outline"}
                aria-pressed={marcado}
                disabled={!marcado && cfg.aviso_vencimento_dias.length >= 3}
                onClick={() => alternarDia(d)}
              >
                {d} dias
              </Button>
            );
          })}
        </div>
      </div>
    </fieldset>
  );
}

// ---------------------------------------------------------------------------
// Regras de venda
// ---------------------------------------------------------------------------

function RegrasTab({ podeConfigurar }: { podeConfigurar: boolean }) {
  const { data, isLoading } = useConfigClinica();
  if (isLoading || !data) return <Skeleton className="h-48 w-full" />;
  return <FormRegras inicial={data} podeConfigurar={podeConfigurar} />;
}

function FormRegras({ inicial, podeConfigurar }: { inicial: ConfigClinica; podeConfigurar: boolean }) {
  const salvar = useSalvarConfigClinica();
  const [cfg, setCfg] = useState<ConfigClinica>(inicial);
  const mudou = JSON.stringify(cfg) !== JSON.stringify(inicial);
  const gerenteAbaixo = cfg.desconto_max_pct_gerente < cfg.desconto_max_pct_atendente;
  const semNumero = cfg.avisos_cliente_ativos && !cfg.avisos_canal_id;

  function campo<K extends keyof ConfigClinica>(k: K, v: ConfigClinica[K]) {
    setCfg((c) => ({ ...c, [k]: v }));
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Regras de venda</CardTitle>
        <CardDescription>
          {podeConfigurar
            ? "Valem para todas as vendas desta clínica."
            : "Só o dono da conta altera estas regras."}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-5">
        <fieldset className="grid gap-4 sm:grid-cols-2" disabled={!podeConfigurar}>
          <div className="space-y-1.5">
            <Label htmlFor="regra-desc-atendente">Desconto máximo do atendente (%)</Label>
            <Input
              id="regra-desc-atendente"
              type="number"
              min={0}
              max={100}
              step="0.5"
              value={cfg.desconto_max_pct_atendente}
              onChange={(e) => campo("desconto_max_pct_atendente", Number(e.target.value))}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="regra-desc-gerente">Desconto máximo do gerente (%)</Label>
            <Input
              id="regra-desc-gerente"
              type="number"
              min={0}
              max={100}
              step="0.5"
              value={cfg.desconto_max_pct_gerente}
              onChange={(e) => campo("desconto_max_pct_gerente", Number(e.target.value))}
            />
            <p className="text-xs text-muted-foreground">Acima disso, só o dono aprova.</p>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="regra-validade">Validade padrão de pacote novo (dias)</Label>
            <Input
              id="regra-validade"
              type="number"
              min={1}
              max={3650}
              value={cfg.validade_pacote_dias_padrao}
              onChange={(e) => campo("validade_pacote_dias_padrao", Number(e.target.value))}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="regra-link">Prazo do link de assinatura (horas)</Label>
            <Input
              id="regra-link"
              type="number"
              min={1}
              max={720}
              value={cfg.contrato_link_validade_horas}
              onChange={(e) => campo("contrato_link_validade_horas", Number(e.target.value))}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="regra-inativo">Cliente vira inativo após (dias sem sessão e sem saldo)</Label>
            <Input
              id="regra-inativo"
              type="number"
              min={1}
              max={3650}
              value={cfg.inativo_apos_dias}
              onChange={(e) => campo("inativo_apos_dias", Number(e.target.value))}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="regra-noshow">Falta sem aviso consome a sessão?</Label>
            <div className="flex h-10 items-center">
              <Switch
                id="regra-noshow"
                checked={cfg.noshow_consome_sessao}
                onCheckedChange={(v) => campo("noshow_consome_sessao", v)}
              />
            </div>
          </div>
        </fieldset>
        <AvisosAoCliente cfg={cfg} campo={campo} podeConfigurar={podeConfigurar} />
        {gerenteAbaixo && (
          <p className="text-sm text-destructive">O limite do gerente não pode ser menor que o do atendente.</p>
        )}
        {podeConfigurar && (
          <div className="flex justify-end gap-2">
            <Button variant="outline" disabled={!mudou} onClick={() => setCfg(inicial)}>
              Desfazer
            </Button>
            <Button
              disabled={!mudou || gerenteAbaixo || semNumero || salvar.isPending}
              onClick={() =>
                salvar.mutate(cfg, { onSuccess: () => toast.success("Regras salvas"), onError: showApiError })
              }
            >
              {salvar.isPending ? "Salvando..." : "Salvar regras"}
            </Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
