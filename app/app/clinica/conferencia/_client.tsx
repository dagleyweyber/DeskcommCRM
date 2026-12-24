"use client";
/**
 * Conferência de vendas — o extrato que substitui a planilha do financeiro.
 *
 *   período (atalhos) → resumo (total, conferido, a conferir, divergências)
 *   → filtros (situação, forma, busca) → tabela linha a linha (1 pagamento)
 *   → selecionar várias e "Conferir"; clicar numa linha abre o detalhe com a
 *     venda inteira, as ações (divergir, responder, desfazer) e o histórico.
 *
 * Toda conta de tela vem de `lib/clinica/conferencia`; regra e auditoria, do banco.
 */
import { AlertTriangle, CheckCheck, CheckCircle2, Download, Search, Users } from "lucide-react";
import { useMemo, useState } from "react";
import { toast } from "sonner";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { useAcaoConferencia, useExtrato } from "@/hooks/clinica/useConferencia";
import {
  PRESETS_PERIODO,
  ROTULO_PRESET,
  ROTULO_STATUS_CONFERENCIA,
  csvDoExtrato,
  filtrarExtrato,
  linhaValida,
  periodoDoPreset,
  resumirExtrato,
  rotuloForma,
  type LinhaExtrato,
  type PermissoesConferencia,
  type PresetPeriodo,
  type StatusConferencia,
} from "@/lib/clinica/conferencia";
import { ROTULO_FORMA_PAGAMENTO, type FormaPagamento } from "@/lib/clinica/vendas";
import { formatCentsBRL } from "@/lib/money";
import { cn } from "@/lib/utils";

import { BadgeConferencia, DetalheLinha, DialogoEquipe } from "./_detalhe";

const dataHora = (iso: string) =>
  new Intl.DateTimeFormat("pt-BR", {
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "America/Sao_Paulo",
  }).format(new Date(iso));

type FiltroStatus = StatusConferencia | "todos" | "divergencias";

export function ConferenciaClient({
  unidade,
  hoje,
  permissoes,
  pagamentoInicial,
}: {
  unidade: string;
  hoje: string;
  permissoes: PermissoesConferencia;
  pagamentoInicial: string | null;
}) {
  const [preset, setPreset] = useState<PresetPeriodo | null>("mes");
  const [periodo, setPeriodo] = useState(() => periodoDoPreset("mes", hoje));
  const [status, setStatus] = useState<FiltroStatus>(
    pagamentoInicial ? "todos" : permissoes.conferir ? "pendente" : "divergencias",
  );
  const [forma, setForma] = useState<FormaPagamento | "todas">("todas");
  const [busca, setBusca] = useState("");
  const [selecionadas, setSelecionadas] = useState<Set<string>>(new Set());
  const [aberta, setAberta] = useState<string | null>(pagamentoInicial);
  const [equipe, setEquipe] = useState(false);

  const { data: extrato, isLoading, isError, isFetching, refetch } = useExtrato(periodo.de, periodo.ate);
  const linhas = useMemo(() => extrato?.linhas ?? [], [extrato]);
  const resumo = useMemo(() => resumirExtrato(linhas), [linhas]);

  const visiveis = useMemo(() => {
    const base = filtrarExtrato(linhas, {
      status: status === "divergencias" ? "todos" : status,
      forma,
      busca,
    });
    return status === "divergencias"
      ? base.filter((l) => l.conferencia_status === "divergente" || l.conferencia_status === "respondido")
      : base;
  }, [linhas, status, forma, busca]);

  // Seleção só do que ainda pode ser conferido e está visível.
  const selecionaveis = useMemo(
    () => (permissoes.conferir ? visiveis.filter((l) => linhaValida(l) && l.conferencia_status !== "conferido") : []),
    [visiveis, permissoes.conferir],
  );
  // Seleção efetiva: só o que continua selecionável (filtro mudou, alguém conferiu).
  const selecionadasEfetivas = useMemo(
    () => new Set(selecionaveis.filter((l) => selecionadas.has(l.pagamento_id)).map((l) => l.pagamento_id)),
    [selecionaveis, selecionadas],
  );

  function escolherPreset(p: PresetPeriodo) {
    setPreset(p);
    setPeriodo(periodoDoPreset(p, hoje));
  }

  function exportar() {
    const csv = csvDoExtrato(visiveis);
    const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `conferencia-${unidade.toLowerCase().replace(/[^a-z0-9]+/gi, "-")}-${periodo.de}-a-${periodo.ate}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  const linhaAberta = aberta ? (linhas.find((l) => l.pagamento_id === aberta) ?? null) : null;

  return (
    <div className="mx-auto grid w-full max-w-7xl gap-4">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold">Conferência de vendas</h1>
          <p className="text-sm text-muted-foreground">
            Cada linha é um pagamento. Confira com o extrato do banco e da maquininha.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {permissoes.gerenciar_equipe && (
            <Button variant="outline" onClick={() => setEquipe(true)}>
              <Users className="mr-1.5 size-4" aria-hidden />
              Equipe financeira
            </Button>
          )}
          <Button variant="outline" onClick={exportar} disabled={visiveis.length === 0}>
            <Download className="mr-1.5 size-4" aria-hidden />
            Exportar planilha
          </Button>
        </div>
      </header>

      {/* Período */}
      <Card className="flex flex-wrap items-center gap-2 p-3">
        {PRESETS_PERIODO.map((p) => (
          <Button key={p} size="sm" variant={preset === p ? "default" : "outline"} onClick={() => escolherPreset(p)}>
            {ROTULO_PRESET[p]}
          </Button>
        ))}
        <div className="ml-auto flex items-center gap-2 text-sm">
          <Input
            type="date"
            aria-label="De"
            className="h-9 w-40"
            value={periodo.de}
            max={periodo.ate}
            onChange={(e) => {
              if (!e.target.value) return;
              setPreset(null);
              setPeriodo((p) => ({ ...p, de: e.target.value }));
            }}
          />
          até
          <Input
            type="date"
            aria-label="Até"
            className="h-9 w-40"
            value={periodo.ate}
            min={periodo.de}
            max={hoje}
            onChange={(e) => {
              if (!e.target.value) return;
              setPreset(null);
              setPeriodo((p) => ({ ...p, ate: e.target.value }));
            }}
          />
        </div>
      </Card>

      {isLoading ? (
        <div className="grid gap-3">
          <Skeleton className="h-24 w-full" />
          <Skeleton className="h-96 w-full" />
        </div>
      ) : isError || !extrato ? (
        <Card className="p-6 text-sm">
          Não foi possível carregar o extrato. Verifique o período (até 92 dias).{" "}
          <Button variant="link" className="h-auto p-0" onClick={() => void refetch()}>
            Tentar de novo
          </Button>
        </Card>
      ) : (
        <>
          {/* Resumo */}
          <section aria-label="Resumo do período" className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Tile
              titulo="Total do período"
              valor={formatCentsBRL(resumo.total_cents)}
              detalhe={`${resumo.vendas_validas} vendas · ${resumo.linhas_validas} pagamentos`}
              ativo={status === "todos"}
              onClick={() => setStatus("todos")}
            />
            <Tile
              titulo="Conferido"
              valor={formatCentsBRL(resumo.por_status.conferido.cents)}
              detalhe={`${Math.round(resumo.progresso * 100)}% do valor`}
              progresso={resumo.progresso}
              ativo={status === "conferido"}
              onClick={() => setStatus("conferido")}
              tom="sucesso"
            />
            <Tile
              titulo="A conferir"
              valor={formatCentsBRL(resumo.por_status.pendente.cents)}
              detalhe={`${resumo.por_status.pendente.qtd} pagamentos`}
              ativo={status === "pendente"}
              onClick={() => setStatus("pendente")}
            />
            <Tile
              titulo="Divergências"
              valor={String(resumo.por_status.divergente.qtd + resumo.por_status.respondido.qtd)}
              detalhe={`${resumo.por_status.respondido.qtd} respondidas pela unidade`}
              ativo={status === "divergencias"}
              onClick={() => setStatus("divergencias")}
              tom={resumo.por_status.divergente.qtd + resumo.por_status.respondido.qtd > 0 ? "alerta" : undefined}
            />
          </section>

          {/* Por forma */}
          {resumo.por_forma.length > 0 && (
            <div className="flex flex-wrap gap-2" role="group" aria-label="Filtrar por forma de pagamento">
              <FiltroChip ativo={forma === "todas"} onClick={() => setForma("todas")}>
                Todas as formas
              </FiltroChip>
              {resumo.por_forma.map((f) => (
                <FiltroChip key={f.forma} ativo={forma === f.forma} onClick={() => setForma(forma === f.forma ? "todas" : f.forma)}>
                  {ROTULO_FORMA_PAGAMENTO[f.forma]} <span className="tabular-nums text-muted-foreground">{formatCentsBRL(f.cents)}</span>
                </FiltroChip>
              ))}
            </div>
          )}

          {/* Tabela */}
          <Card className="overflow-hidden">
            <div className="flex flex-wrap items-center gap-2 border-b p-3">
              <div className="flex flex-wrap gap-1">
                {(["todos", "pendente", "divergencias", "conferido"] as const).map((s) => (
                  <FiltroChip key={s} ativo={status === s} onClick={() => setStatus(s)}>
                    {s === "todos" ? "Todas" : s === "divergencias" ? "Divergências" : ROTULO_STATUS_CONFERENCIA[s]}
                  </FiltroChip>
                ))}
              </div>
              <div className="relative ml-auto w-full sm:w-72">
                <Search className="absolute left-2.5 top-2.5 size-4 text-muted-foreground" aria-hidden />
                <Input
                  className="pl-8"
                  placeholder="Buscar cliente, item, vendedor..."
                  value={busca}
                  onChange={(e) => setBusca(e.target.value)}
                />
              </div>
            </div>

            {visiveis.length === 0 ? (
              <p className="p-8 text-center text-sm text-muted-foreground">
                {linhas.length === 0 ? "Nenhuma venda neste período." : "Nada com esses filtros."}
                {status === "pendente" && linhas.length > 0 && " Tudo conferido por aqui. ✅"}
              </p>
            ) : (
              <div className="overflow-x-auto">
                <table className={cn("w-full text-sm", isFetching && "opacity-70")}>
                  <thead className="bg-surface-elevated text-left text-xs text-muted-foreground">
                    <tr>
                      {permissoes.conferir && (
                        <th className="w-10 p-3">
                          <input
                            type="checkbox"
                            aria-label="Selecionar todas"
                            disabled={selecionaveis.length === 0}
                            checked={selecionaveis.length > 0 && selecionadasEfetivas.size === selecionaveis.length}
                            onChange={(e) =>
                              setSelecionadas(e.target.checked ? new Set(selecionaveis.map((l) => l.pagamento_id)) : new Set())
                            }
                          />
                        </th>
                      )}
                      <th className="p-3 font-medium">Data</th>
                      <th className="p-3 font-medium">Cliente</th>
                      <th className="p-3 font-medium">O que comprou</th>
                      <th className="p-3 font-medium">Forma</th>
                      <th className="p-3 text-right font-medium">Valor</th>
                      <th className="p-3 font-medium">Situação</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y">
                    {visiveis.map((l) => (
                      <LinhaTabela
                        key={l.pagamento_id}
                        l={l}
                        podeSelecionar={selecionaveis.includes(l)}
                        mostrarCheckbox={permissoes.conferir}
                        selecionada={selecionadasEfetivas.has(l.pagamento_id)}
                        onSelecionar={(v) =>
                          setSelecionadas((s) => {
                            const n = new Set(s);
                            if (v) n.add(l.pagamento_id);
                            else n.delete(l.pagamento_id);
                            return n;
                          })
                        }
                        onAbrir={() => setAberta(l.pagamento_id)}
                      />
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>

          {resumo.fora_da_conta > 0 && (
            <p className="text-xs text-muted-foreground">
              {resumo.fora_da_conta} pagamento(s) de vendas canceladas ou aguardando aprovação aparecem riscados e não
              entram nos totais.
            </p>
          )}
        </>
      )}

      {selecionadasEfetivas.size > 0 && (
        <BarraConferirLote
          linhas={linhas.filter((l) => selecionadasEfetivas.has(l.pagamento_id))}
          onLimpar={() => setSelecionadas(new Set())}
        />
      )}

      {aberta && (
        <DetalheLinha
          linha={linhaAberta}
          linhasDaVenda={linhaAberta ? linhas.filter((l) => l.venda_id === linhaAberta.venda_id) : []}
          permissoes={permissoes}
          onFechar={() => setAberta(null)}
        />
      )}
      {equipe && <DialogoEquipe onFechar={() => setEquipe(false)} />}
    </div>
  );
}

function Tile({
  titulo,
  valor,
  detalhe,
  progresso,
  ativo,
  onClick,
  tom,
}: {
  titulo: string;
  valor: string;
  detalhe?: string;
  progresso?: number;
  ativo: boolean;
  onClick: () => void;
  tom?: "sucesso" | "alerta";
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={ativo}
      className={cn(
        "grid gap-1 rounded-lg border bg-card p-4 text-left transition-colors hover:bg-surface-elevated",
        ativo && "border-accent ring-1 ring-accent",
      )}
    >
      <span className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
        {tom === "sucesso" && <CheckCircle2 className="size-3.5 text-success-fg" aria-hidden />}
        {tom === "alerta" && <AlertTriangle className="size-3.5 text-warning-fg" aria-hidden />}
        {titulo}
      </span>
      <span className="text-2xl font-semibold tabular-nums">{valor}</span>
      {progresso !== undefined && (
        <span className="h-1.5 overflow-hidden rounded-full bg-surface-elevated">
          <span className="block h-full bg-success-fg" style={{ width: `${Math.round(progresso * 100)}%` }} />
        </span>
      )}
      {detalhe && <span className="text-xs text-muted-foreground">{detalhe}</span>}
    </button>
  );
}

function FiltroChip({ ativo, onClick, children }: { ativo: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={ativo}
      className={cn(
        "flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs transition-colors hover:bg-surface-elevated",
        ativo && "border-accent bg-accent-soft",
      )}
    >
      {children}
    </button>
  );
}

function LinhaTabela({
  l,
  podeSelecionar,
  mostrarCheckbox,
  selecionada,
  onSelecionar,
  onAbrir,
}: {
  l: LinhaExtrato;
  podeSelecionar: boolean;
  mostrarCheckbox: boolean;
  selecionada: boolean;
  onSelecionar: (v: boolean) => void;
  onAbrir: () => void;
}) {
  const valida = linhaValida(l);
  return (
    <tr
      className={cn("cursor-pointer hover:bg-surface-elevated", selecionada && "bg-accent-soft", !valida && "text-muted-foreground")}
      onClick={onAbrir}
    >
      {mostrarCheckbox && (
        <td className="p-3" onClick={(e) => e.stopPropagation()}>
          <input
            type="checkbox"
            aria-label={`Selecionar ${l.cliente}`}
            disabled={!podeSelecionar}
            checked={selecionada}
            onChange={(e) => onSelecionar(e.target.checked)}
          />
        </td>
      )}
      <td className="whitespace-nowrap p-3 tabular-nums">{dataHora(l.criado_em)}</td>
      <td className="p-3">
        <span className={cn("block font-medium", !valida && "line-through")}>{l.cliente}</span>
        {l.vendedor && <span className="block text-xs text-muted-foreground">por {l.vendedor}</span>}
      </td>
      <td className="max-w-xs truncate p-3" title={l.itens}>
        {l.itens}
      </td>
      <td className="whitespace-nowrap p-3">{rotuloForma(l.forma, l.parcelas)}</td>
      <td className={cn("whitespace-nowrap p-3 text-right tabular-nums font-medium", !valida && "line-through")}>
        {formatCentsBRL(l.valor_cents)}
      </td>
      <td className="whitespace-nowrap p-3">
        {valida ? (
          <BadgeConferencia status={l.conferencia_status} />
        ) : (
          <Badge variant="neutral">{l.venda_status === "cancelada" ? "Venda cancelada" : "Aguardando aprovação"}</Badge>
        )}
      </td>
    </tr>
  );
}

function BarraConferirLote({ linhas, onLimpar }: { linhas: LinhaExtrato[]; onLimpar: () => void }) {
  const acao = useAcaoConferencia();
  const [referencia, setReferencia] = useState("");
  const total = linhas.reduce((s, l) => s + l.valor_cents, 0);

  function conferir() {
    acao.mutate(
      { acao: "conferir", pagamentos: linhas.map((l) => l.pagamento_id), referencia: referencia.trim() || null },
      {
        onSuccess: (r) => {
          toast.success(`${r.linhas} pagamento(s) conferido(s).`);
          setReferencia("");
          onLimpar();
        },
        onError: (e) => toast.error(e instanceof Error ? e.message : "Não foi possível conferir."),
      },
    );
  }

  return (
    <div className="sticky bottom-4 z-10 mx-auto flex w-full max-w-3xl flex-wrap items-center gap-3 rounded-lg border bg-card p-3 shadow-lg">
      <span className="text-sm">
        <strong>{linhas.length}</strong> selecionado(s) · <strong className="tabular-nums">{formatCentsBRL(total)}</strong>
      </span>
      <Input
        className="h-9 flex-1 min-w-40"
        placeholder="Referência (opcional): extrato, NSU, lote..."
        maxLength={120}
        value={referencia}
        onChange={(e) => setReferencia(e.target.value)}
      />
      <Button variant="ghost" size="sm" onClick={onLimpar}>
        Limpar
      </Button>
      <Button onClick={conferir} disabled={acao.isPending}>
        <CheckCheck className="mr-1.5 size-4" aria-hidden />
        {acao.isPending ? "Conferindo..." : "Marcar como conferido"}
      </Button>
    </div>
  );
}
