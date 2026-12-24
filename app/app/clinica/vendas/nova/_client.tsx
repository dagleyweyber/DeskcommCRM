"use client";
import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, Plus, Trash2 } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import { toast } from "sonner";

import { CampoReais } from "@/components/clinica/CampoReais";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { usePacoteModelos, useProdutos } from "@/hooks/clinica/useCatalogo";
import { usePosicaoEstoque } from "@/hooks/clinica/useEstoque";
import { useContextoNovaVenda, useCriarVenda } from "@/hooks/clinica/useVendas";
import { apiClient } from "@/lib/api/client";
import { totalDoPacoteCents } from "@/lib/clinica/catalogo";
import { avisoDeSaldo } from "@/lib/clinica/estoque";
import {
  FORMAS_PAGAMENTO,
  FORMAS_PARCELAVEIS,
  MAX_PARCELAS,
  ROTULO_FORMA_PAGAMENTO,
  ROTULO_STATUS_VENDA,
  cepValido,
  descontoEmCentavos,
  formatarCep,
  nomeCompleto,
  excedeLimite,
  parcelasDoPagamento,
  type DescontoVenda,
  type FormaPagamento,
  type TipoItemVenda,
  type VendaInput,
} from "@/lib/clinica/vendas";
import { rotuloDoContato } from "@/lib/contacts/rotulo-do-contato";
import { formatCentsBRL } from "@/lib/money";
import { randomId } from "@/lib/random-id";
import { normalizePhoneBR } from "@/lib/leads/lead-form-shared";
import { isValidCpf } from "@/lib/schemas/contacts";

export type PapelVenda = "agent" | "manager" | "admin";

interface Props {
  papel: PapelVenda;
  contatoInicial: string | null;
  /** Org com o módulo de estoque: a venda avisa quando o produto não tem saldo (R-EST-02, permitir com alerta). */
  temEstoque: boolean;
}

export function NovaVendaClient({ papel, contatoInicial, temEstoque }: Props) {
  const [contatoId, setContatoId] = useState<string | null>(contatoInicial);
  return (
    <div className="flex max-w-3xl flex-col gap-4">
      <Link
        href="/app/clinica/vendas"
        className="inline-flex w-fit items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft className="size-4" aria-hidden /> Vendas
      </Link>
      <h1 className="text-2xl font-semibold tracking-tight">Nova venda</h1>
      {contatoId ? (
        <Carrinho key={contatoId} papel={papel} contatoId={contatoId} temEstoque={temEstoque} trocarContato={() => setContatoId(null)} />
      ) : (
        <EscolherContato aoEscolher={setContatoId} />
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Escolher o cliente (quando a venda começa pela lista de Vendas)
// ---------------------------------------------------------------------------

interface ContatoBusca {
  id: string;
  name: string | null;
  display_name: string | null;
  phone_number: string | null;
  email: string | null;
}

function EscolherContato({ aoEscolher }: { aoEscolher: (id: string) => void }) {
  const [termo, setTermo] = useState("");
  const busca = termo.trim();
  const { data, isFetching } = useQuery({
    queryKey: ["clinica", "vendas", "busca-contato", busca],
    enabled: busca.length >= 2,
    queryFn: () =>
      apiClient
        .get<{ data: ContatoBusca[] }>(`/api/v1/contacts?search=${encodeURIComponent(busca)}&limit=10`)
        .then((r) => r.data),
  });

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Para quem é a venda?</CardTitle>
        <CardDescription>Busque o cliente pelo nome, telefone, e-mail ou CPF.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <Label htmlFor="busca-contato" className="sr-only">
          Buscar cliente
        </Label>
        <Input
          id="busca-contato"
          autoFocus
          placeholder="Ex.: Maria, 84 99999-0000"
          value={termo}
          onChange={(e) => setTermo(e.target.value)}
        />
        {busca.length >= 2 && (
          <ul className="divide-y rounded-md border">
            {isFetching && !data ? (
              <li className="px-3 py-2 text-sm text-muted-foreground">Buscando…</li>
            ) : !data || data.length === 0 ? (
              <li className="px-3 py-2 text-sm text-muted-foreground">
                Ninguém encontrado. Cadastre o cliente em Contatos e volte aqui.
              </li>
            ) : (
              data.map((c) => (
                <li key={c.id}>
                  <button
                    type="button"
                    onClick={() => aoEscolher(c.id)}
                    className="flex w-full flex-wrap justify-between gap-2 px-3 py-2 text-left text-sm hover:bg-muted focus-visible:bg-muted focus-visible:outline-none"
                  >
                    <span className="font-medium">{rotuloDoContato(c)}</span>
                    <span className="text-muted-foreground">{c.phone_number ?? c.email ?? ""}</span>
                  </button>
                </li>
              ))
            )}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

// ---------------------------------------------------------------------------
// Carrinho
// ---------------------------------------------------------------------------

interface Linha {
  chave: string;
  tipo: TipoItemVenda;
  ref_id: string;
  quantidade: number;
}

interface Pagamento {
  chave: string;
  forma: FormaPagamento;
  valor_cents: number | null;
  parcelas: number;
  primeiro_vencimento: string;
}

const novaChave = () => randomId();
const novoPagamento = (): Pagamento => ({
  chave: novaChave(),
  forma: "pix",
  valor_cents: null,
  parcelas: 1,
  primeiro_vencimento: "",
});

/** Máscara progressiva 000.000.000-00. */
function mascaraCpf(valor: string): string {
  const d = valor.replace(/\D/g, "").slice(0, 11);
  return d
    .replace(/^(\d{3})(\d)/, "$1.$2")
    .replace(/^(\d{3})\.(\d{3})(\d)/, "$1.$2.$3")
    .replace(/\.(\d{3})(\d{1,2})$/, ".$1-$2");
}

function Carrinho({
  papel,
  contatoId,
  temEstoque,
  trocarContato,
}: {
  papel: PapelVenda;
  contatoId: string;
  temEstoque: boolean;
  trocarContato: () => void;
}) {
  const router = useRouter();
  const ctx = useContextoNovaVenda(contatoId);
  const modelos = usePacoteModelos();
  const produtos = useProdutos();
  const criar = useCriarVenda();
  const estoque = usePosicaoEstoque(temEstoque);
  const saldoDoProduto = useMemo(
    () => new Map((estoque.data ?? []).map((p) => [p.produto_id, p.quantidade] as const)),
    [estoque.data],
  );

  // Uma chave por tela: reenviar (clique duplo, rede instável) devolve a MESMA venda.
  const [idempotencyKey] = useState(novaChave);
  const [linhas, setLinhas] = useState<Linha[]>([]);
  const [descTipo, setDescTipo] = useState<"pct" | "valor">("pct");
  const [descPct, setDescPct] = useState("");
  const [descValor, setDescValor] = useState<number | null>(null);
  const [cpf, setCpf] = useState("");
  const [nascimento, setNascimento] = useState("");
  // null = ainda não editado → mostra o que o contato já tem.
  const [nomeEditado, setNomeEditado] = useState<string | null>(null);
  const [cepEditado, setCepEditado] = useState<string | null>(null);
  const [telefone, setTelefone] = useState("");
  const [pagamentos, setPagamentos] = useState<Pagamento[]>(() => [novoPagamento()]);
  const [observacoes, setObservacoes] = useState("");
  const [erro, setErro] = useState<string | null>(null);

  const catalogo = useMemo(() => {
    const m = new Map<string, { nome: string; preco: number; detalhe: string }>();
    for (const mod of modelos.data ?? []) {
      if (mod.arquivado_em) continue;
      m.set(`pacote:${mod.id}`, {
        nome: mod.nome,
        preco: totalDoPacoteCents(mod.itens), // mesma conta do banco (soma dos itens)
        detalhe: mod.itens.map((i) => `${i.quantidade}× ${i.servico_nome}`).join(" · "),
      });
    }
    for (const p of produtos.data ?? []) {
      if (p.arquivado_em || !p.revenda || p.preco_venda_cents === null) continue;
      m.set(`produto:${p.id}`, { nome: p.nome, preco: p.preco_venda_cents, detalhe: "Produto" });
    }
    return m;
  }, [modelos.data, produtos.data]);

  if (ctx.isLoading || modelos.isLoading || produtos.isLoading) {
    return <Skeleton className="h-64 w-full" />;
  }
  if (ctx.isError || !ctx.data) {
    return (
      <Card className="p-6 text-center text-sm text-error-fg">
        Contato não encontrado (ou anonimizado).{" "}
        <button type="button" className="underline" onClick={trocarContato}>
          Escolher outro
        </button>
      </Card>
    );
  }

  const { contato, lead, config } = ctx.data;
  const nome = nomeEditado ?? contato.nome_cadastro;
  const cep = cepEditado ?? formatarCep(contato.cep ?? "");
  const telefoneE164 = contato.telefone ? null : normalizePhoneBR(telefone);
  const limite = papel === "admin" ? null : papel === "manager" ? config.desconto_max_pct_gerente : config.desconto_max_pct_atendente;

  const subtotal = linhas.reduce((s, l) => s + l.quantidade * (catalogo.get(`${l.tipo}:${l.ref_id}`)?.preco ?? 0), 0);
  const pctNum = Number(descPct.replace(",", "."));
  const pctValido = descPct.trim() === "" || (Number.isFinite(pctNum) && pctNum >= 0 && pctNum <= 100);
  const desconto: DescontoVenda | undefined =
    descTipo === "pct"
      ? descPct.trim() && pctValido
        ? { tipo: "pct", valor: Math.round(pctNum * 100) / 100 }
        : undefined
      : descValor
        ? { tipo: "valor", valor: descValor }
        : undefined;
  const descontoCents = descontoEmCentavos(subtotal, desconto);
  const total = subtotal - descontoCents;
  const excede = excedeLimite(subtotal, descontoCents, limite);

  // Um pagamento só = o total inteiro. Com mais de um, cada valor é digitado.
  const valoresPagos = pagamentos.map((p) => (pagamentos.length === 1 ? total : (p.valor_cents ?? 0)));
  const somaPaga = valoresPagos.reduce((s, v) => s + v, 0);

  const pendencias: string[] = [];
  if (linhas.length === 0) pendencias.push("Adicione um pacote ou produto.");
  if (!nomeCompleto(nome)) pendencias.push("Informe o nome completo do cliente (nome e sobrenome).");
  if (!contato.tem_cpf && !isValidCpf(cpf)) pendencias.push("Informe um CPF válido.");
  if (!contato.telefone && !telefoneE164) pendencias.push("Informe o telefone do cliente com DDD.");
  if (!cepValido(cep)) pendencias.push("Informe o CEP do cliente.");
  if (!contato.nascimento && !nascimento) pendencias.push("Informe a data de nascimento.");
  if (!pctValido) pendencias.push("Desconto em % deve ficar entre 0 e 100.");
  if (descontoCents > subtotal) pendencias.push("O desconto não pode passar do valor da venda.");
  if (total > 0 && somaPaga !== total) {
    pendencias.push(
      `A soma dos pagamentos (${formatCentsBRL(somaPaga)}) precisa ser igual ao total (${formatCentsBRL(total)}).`,
    );
  }

  function adicionar(chaveCatalogo: string) {
    const [tipo, refId] = chaveCatalogo.split(":") as [TipoItemVenda, string];
    setLinhas((ls) => {
      const existente = ls.find((l) => l.tipo === tipo && l.ref_id === refId);
      if (existente) {
        return ls.map((l) => (l === existente ? { ...l, quantidade: Math.min(l.quantidade + 1, 100) } : l));
      }
      return [...ls, { chave: novaChave(), tipo, ref_id: refId, quantidade: 1 }];
    });
  }

  function atualizarPagamento(chave: string, patch: Partial<Pagamento>) {
    setPagamentos((ps) => ps.map((p) => (p.chave === chave ? { ...p, ...patch } : p)));
  }

  function enviar() {
    setErro(null);
    const input: VendaInput = {
      idempotency_key: idempotencyKey,
      contact_id: contato.id,
      lead_id: lead?.id ?? null,
      observacoes: observacoes.trim() || null,
      documento:
        !contato.tem_cpf || !contato.nascimento
          ? {
              ...(!contato.tem_cpf ? { cpf } : {}),
              ...(!contato.nascimento ? { nascimento } : {}),
            }
          : undefined,
      cadastro: { nome, cep, ...(telefoneE164 ? { telefone: telefoneE164 } : {}) },
      itens: linhas.map((l) => ({ tipo: l.tipo, ref_id: l.ref_id, quantidade: l.quantidade })),
      desconto,
      pagamentos:
        total === 0
          ? []
          : pagamentos.map((p, i) => ({
              forma: p.forma,
              valor_cents: valoresPagos[i] ?? 0,
              parcelas: FORMAS_PARCELAVEIS.includes(p.forma) ? p.parcelas : 1,
              primeiro_vencimento: p.primeiro_vencimento || null,
            })),
    };
    criar.mutate(input, {
      onSuccess: (venda) => {
        toast.success(`Venda registrada — ${ROTULO_STATUS_VENDA[venda.status].toLowerCase()}`);
        router.push(`/app/clinica/vendas/${venda.id}`);
      },
      onError: (e) => setErro(e instanceof Error ? e.message : "Não foi possível registrar a venda."),
    });
  }

  const opcoesPacote = [...catalogo.entries()].filter(([k]) => k.startsWith("pacote:"));
  const opcoesProduto = [...catalogo.entries()].filter(([k]) => k.startsWith("produto:"));

  return (
    <div className="flex flex-col gap-4">
      {/* Cliente */}
      <Card>
        <CardContent className="flex flex-wrap items-start justify-between gap-3 pt-6">
          <div className="space-y-1 text-sm">
            <p className="text-base font-medium">{contato.nome}</p>
            {contato.telefone && <p className="text-muted-foreground">{contato.telefone}</p>}
            <p className="text-muted-foreground">
              {lead
                ? `Negócio: ${lead.titulo} (origem: ${lead.origem}) — vira ganho quando a venda for confirmada.`
                : "Sem negócio aberto no funil: a venda fica registrada só aqui."}
            </p>
          </div>
          <Button variant="ghost" size="sm" onClick={trocarContato}>
            Trocar cliente
          </Button>
        </CardContent>
      </Card>

      {/* Itens */}
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Itens</CardTitle>
          <CardDescription>Os preços vêm do catálogo da clínica.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <SeletorDeItem rotulo="Adicionar pacote" opcoes={opcoesPacote} aoEscolher={adicionar} vazio="Nenhum pacote no catálogo." />
            <SeletorDeItem rotulo="Adicionar produto" opcoes={opcoesProduto} aoEscolher={adicionar} vazio="Nenhum produto de revenda." />
          </div>
          {linhas.length > 0 && (
            <ul className="divide-y rounded-md border">
              {linhas.map((l) => {
                const item = catalogo.get(`${l.tipo}:${l.ref_id}`);
                return (
                  <li key={l.chave} className="flex flex-wrap items-center gap-3 px-3 py-2">
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-medium">{item?.nome ?? "Item indisponível"}</p>
                      <p className="truncate text-xs text-muted-foreground">{item?.detalhe}</p>
                      {l.tipo === "produto" && avisoDeSaldo(saldoDoProduto.get(l.ref_id), l.quantidade) && (
                        <p role="status" className="text-xs text-warning-fg" data-testid="aviso-sem-estoque">
                          {avisoDeSaldo(saldoDoProduto.get(l.ref_id), l.quantidade)}
                        </p>
                      )}
                    </div>
                    <Label htmlFor={`qtd-${l.chave}`} className="sr-only">
                      Quantidade de {item?.nome}
                    </Label>
                    <Input
                      id={`qtd-${l.chave}`}
                      type="number"
                      min={1}
                      max={100}
                      className="w-20"
                      value={l.quantidade}
                      onChange={(e) => {
                        const q = Math.max(1, Math.min(100, Math.trunc(Number(e.target.value) || 1)));
                        setLinhas((ls) => ls.map((x) => (x.chave === l.chave ? { ...x, quantidade: q } : x)));
                      }}
                    />
                    <span className="w-28 text-right text-sm tabular-nums">
                      {formatCentsBRL(l.quantidade * (item?.preco ?? 0))}
                    </span>
                    <Button
                      variant="ghost"
                      size="icon"
                      aria-label={`Remover ${item?.nome ?? "item"}`}
                      onClick={() => setLinhas((ls) => ls.filter((x) => x.chave !== l.chave))}
                    >
                      <Trash2 className="size-4" aria-hidden />
                    </Button>
                  </li>
                );
              })}
            </ul>
          )}
        </CardContent>
      </Card>

      {/* Desconto */}
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Desconto</CardTitle>
          <CardDescription>
            {limite === null
              ? "Seu papel não tem limite de desconto."
              : `Seu limite é ${String(limite).replace(".", ",")}%. Acima disso a venda espera aprovação.`}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-2">
          <div className="flex flex-wrap items-end gap-3">
            <div className="space-y-1">
              <Label htmlFor="desc-tipo">Tipo</Label>
              <Select value={descTipo} onValueChange={(v) => setDescTipo(v as "pct" | "valor")}>
                <SelectTrigger id="desc-tipo" className="w-36">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="pct">Percentual (%)</SelectItem>
                  <SelectItem value="valor">Valor (R$)</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1">
              <Label htmlFor="desc-valor">{descTipo === "pct" ? "Desconto (%)" : "Desconto (R$)"}</Label>
              {descTipo === "pct" ? (
                <Input
                  id="desc-valor"
                  inputMode="decimal"
                  placeholder="0"
                  className="w-32"
                  value={descPct}
                  aria-invalid={!pctValido}
                  onChange={(e) => setDescPct(e.target.value)}
                />
              ) : (
                <div className="w-32">
                  <CampoReais id="desc-valor" cents={descValor} onChange={setDescValor} />
                </div>
              )}
            </div>
          </div>
          {excede && (
            <p role="status" className="rounded-md bg-warning-bg p-2 text-sm text-warning-fg">
              Este desconto passa do seu limite: a venda vai ficar aguardando a aprovação de um gerente ou do dono.
            </p>
          )}
        </CardContent>
      </Card>

      {/* Cadastro do cliente — tudo que o contrato precisa (0229 + 0255) */}
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Dados do cliente</CardTitle>
          <CardDescription>
            Obrigatórios para o contrato sair completo. Ficam salvos no cadastro do cliente (o CPF, cifrado).
          </CardDescription>
        </CardHeader>
        <CardContent className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1 sm:col-span-2">
            <Label htmlFor="nome-completo">Nome completo</Label>
            <Input
              id="nome-completo"
              autoComplete="off"
              placeholder="Nome e sobrenome, como no documento"
              value={nome}
              aria-invalid={nome.trim() !== "" && !nomeCompleto(nome)}
              onChange={(e) => setNomeEditado(e.target.value)}
            />
            {nome.trim() !== "" && !nomeCompleto(nome) && (
              <p className="text-xs text-error-fg">Escreva nome e sobrenome.</p>
            )}
          </div>
          <div className="space-y-1">
            <Label htmlFor="cpf">CPF</Label>
            {contato.tem_cpf ? (
              <p className="py-2 text-sm text-muted-foreground">Já cadastrado</p>
            ) : (
              <>
                <Input
                  id="cpf"
                  inputMode="numeric"
                  autoComplete="off"
                  placeholder="000.000.000-00"
                  value={cpf}
                  aria-invalid={cpf.length === 14 && !isValidCpf(cpf)}
                  onChange={(e) => setCpf(mascaraCpf(e.target.value))}
                />
                {cpf.length === 14 && !isValidCpf(cpf) && <p className="text-xs text-error-fg">CPF inválido.</p>}
              </>
            )}
          </div>
          <div className="space-y-1">
            <Label htmlFor="nascimento">Data de nascimento</Label>
            {contato.nascimento ? (
              <p className="py-2 text-sm text-muted-foreground">
                {contato.nascimento.split("-").reverse().join("/")}
              </p>
            ) : (
              <Input
                id="nascimento"
                type="date"
                max={new Date().toISOString().slice(0, 10)}
                value={nascimento}
                onChange={(e) => setNascimento(e.target.value)}
              />
            )}
          </div>
          <div className="space-y-1">
            <Label htmlFor="telefone">Telefone (WhatsApp)</Label>
            {contato.telefone ? (
              <p className="py-2 text-sm text-muted-foreground">{contato.telefone}</p>
            ) : (
              <>
                <Input
                  id="telefone"
                  type="tel"
                  inputMode="tel"
                  autoComplete="off"
                  placeholder="(84) 99999-9999"
                  value={telefone}
                  aria-invalid={telefone.trim() !== "" && !telefoneE164}
                  onChange={(e) => setTelefone(e.target.value)}
                />
                {telefone.trim() !== "" && !telefoneE164 && (
                  <p className="text-xs text-error-fg">Telefone inválido — use DDD + número.</p>
                )}
              </>
            )}
          </div>
          <div className="space-y-1">
            <Label htmlFor="cep">CEP</Label>
            <Input
              id="cep"
              inputMode="numeric"
              autoComplete="off"
              placeholder="00000-000"
              value={cep}
              aria-invalid={cep.length === 9 && !cepValido(cep)}
              onChange={(e) => setCepEditado(formatarCep(e.target.value))}
            />
            {cep.length === 9 && !cepValido(cep) && <p className="text-xs text-error-fg">CEP inválido.</p>}
          </div>
        </CardContent>
      </Card>

      {/* Pagamento */}
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Pagamento</CardTitle>
          <CardDescription>Só registra como o cliente vai pagar — nada é cobrado aqui.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {pagamentos.map((p, i) => {
            const parcelavel = FORMAS_PARCELAVEIS.includes(p.forma);
            const valor = valoresPagos[i] ?? 0;
            return (
              <div key={p.chave} className="space-y-2 rounded-md border p-3">
                <div className="flex flex-wrap items-end gap-3">
                  <div className="space-y-1">
                    <Label htmlFor={`forma-${p.chave}`}>Forma</Label>
                    <Select
                      value={p.forma}
                      onValueChange={(v) =>
                        atualizarPagamento(p.chave, {
                          forma: v as FormaPagamento,
                          parcelas: FORMAS_PARCELAVEIS.includes(v as FormaPagamento) ? p.parcelas : 1,
                        })
                      }
                    >
                      <SelectTrigger id={`forma-${p.chave}`} className="w-48">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {FORMAS_PAGAMENTO.map((f) => (
                          <SelectItem key={f} value={f}>
                            {ROTULO_FORMA_PAGAMENTO[f]}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor={`valor-${p.chave}`}>Valor</Label>
                    {pagamentos.length === 1 ? (
                      <p id={`valor-${p.chave}`} className="flex h-9 items-center text-sm font-medium tabular-nums">
                        {formatCentsBRL(total)}
                      </p>
                    ) : (
                      <div className="w-36">
                        <CampoReais
                          id={`valor-${p.chave}`}
                          cents={p.valor_cents}
                          onChange={(c) => atualizarPagamento(p.chave, { valor_cents: c })}
                        />
                      </div>
                    )}
                  </div>
                  {parcelavel && (
                    <div className="space-y-1">
                      <Label htmlFor={`parcelas-${p.chave}`}>Parcelas</Label>
                      <Select
                        value={String(p.parcelas)}
                        onValueChange={(v) => atualizarPagamento(p.chave, { parcelas: Number(v) })}
                      >
                        <SelectTrigger id={`parcelas-${p.chave}`} className="w-24">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {Array.from({ length: MAX_PARCELAS }, (_, n) => n + 1).map((n) => (
                            <SelectItem key={n} value={String(n)}>
                              {n}x
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                  )}
                  {(p.forma === "boleto" || p.forma === "outro") && (
                    <div className="space-y-1">
                      <Label htmlFor={`venc-${p.chave}`}>1º vencimento</Label>
                      <Input
                        id={`venc-${p.chave}`}
                        type="date"
                        className="w-40"
                        value={p.primeiro_vencimento}
                        onChange={(e) => atualizarPagamento(p.chave, { primeiro_vencimento: e.target.value })}
                      />
                    </div>
                  )}
                  {pagamentos.length > 1 && (
                    <Button
                      variant="ghost"
                      size="icon"
                      aria-label="Remover forma de pagamento"
                      onClick={() => setPagamentos((ps) => ps.filter((x) => x.chave !== p.chave))}
                    >
                      <Trash2 className="size-4" aria-hidden />
                    </Button>
                  )}
                </div>
                {parcelavel && p.parcelas > 1 && valor > 0 && (
                  <p className="text-xs text-muted-foreground">
                    {p.parcelas}x de {formatCentsBRL(parcelasDoPagamento(valor, p.parcelas, null)[1]?.valor_cents ?? valor)}
                    {valor % p.parcelas !== 0 ? " (a 1ª leva o arredondamento)" : ""}
                  </p>
                )}
              </div>
            );
          })}
          {pagamentos.length < 10 && (
            <Button
              variant="outline"
              size="sm"
              onClick={() =>
                setPagamentos((ps) => {
                  // Ao dividir, o 1º pagamento passa a ser digitável e começa com o total.
                  const base = ps.length === 1 ? ps.map((x) => ({ ...x, valor_cents: total })) : ps;
                  return [...base, { ...novoPagamento(), valor_cents: 0 }];
                })
              }
            >
              <Plus className="size-4" aria-hidden />
              Dividir em outra forma
            </Button>
          )}
        </CardContent>
      </Card>

      {/* Observações */}
      <div className="space-y-1">
        <Label htmlFor="obs">Observações (opcional)</Label>
        <Textarea id="obs" maxLength={1000} value={observacoes} onChange={(e) => setObservacoes(e.target.value)} />
      </div>

      {/* Resumo */}
      <Card className="sticky bottom-0">
        <CardContent className="space-y-3 pt-6">
          <dl className="grid grid-cols-2 gap-y-1 text-sm">
            <dt className="text-muted-foreground">Subtotal</dt>
            <dd className="text-right tabular-nums">{formatCentsBRL(subtotal)}</dd>
            {descontoCents > 0 && (
              <>
                <dt className="text-muted-foreground">Desconto</dt>
                <dd className="text-right tabular-nums">− {formatCentsBRL(descontoCents)}</dd>
              </>
            )}
            <dt className="font-medium">Total</dt>
            <dd className="text-right text-lg font-semibold tabular-nums">{formatCentsBRL(total)}</dd>
          </dl>
          {pendencias.length > 0 && (
            <ul className="list-inside list-disc text-sm text-muted-foreground">
              {pendencias.map((p) => (
                <li key={p}>{p}</li>
              ))}
            </ul>
          )}
          {erro && (
            <p role="alert" className="rounded-md bg-error-bg p-2 text-sm text-error-fg">
              {erro}
            </p>
          )}
          <Button className="w-full" disabled={pendencias.length > 0 || criar.isPending} onClick={enviar}>
            {criar.isPending ? "Registrando…" : excede ? "Registrar e pedir aprovação" : "Registrar venda"}
          </Button>
        </CardContent>
      </Card>
    </div>
  );
}

function SeletorDeItem({
  rotulo,
  opcoes,
  aoEscolher,
  vazio,
}: {
  rotulo: string;
  opcoes: Array<[string, { nome: string; preco: number }]>;
  aoEscolher: (chave: string) => void;
  vazio: string;
}) {
  const id = `sel-${rotulo.replace(/\s+/g, "-").toLowerCase()}`;
  return (
    <div className="space-y-1">
      <Label htmlFor={id}>{rotulo}</Label>
      {/* `value=""` fixo: o Select volta ao placeholder depois de cada escolha. */}
      <Select value="" onValueChange={aoEscolher} disabled={opcoes.length === 0}>
        <SelectTrigger id={id}>
          <SelectValue placeholder={opcoes.length === 0 ? vazio : "Escolha…"} />
        </SelectTrigger>
        <SelectContent>
          {opcoes.map(([chave, o]) => (
            <SelectItem key={chave} value={chave}>
              {o.nome} — {formatCentsBRL(o.preco)}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}
