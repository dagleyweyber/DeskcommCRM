"use client";
import { CalendarDays, Plus, X } from "lucide-react";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { showApiError } from "@/components/feedback/ApiErrorToast";
import { apiClient } from "@/lib/api/client";
import { dataNoFuso, hhmmParaMinutos, minutosNoDia, minutosParaHhmm } from "@/lib/agenda/grade";
import { dataLocalDe, instanteDoMomentoLocal } from "@/lib/agenda/fuso";
import {
  ajustarDuracoesAoTotal,
  DURACAO_MAXIMA_DO_ITEM,
  DURACAO_MINIMA_DO_ITEM,
  MAX_SERVICOS_POR_AGENDAMENTO,
  rotuloDaDuracao,
  salasEmComum,
} from "@/lib/agenda/servicos-combinados";
import type { SituacaoDoHorario } from "@/lib/agenda/horario-personalizado";
import type { HorarioLivre, TipoDeCompromisso } from "@/lib/agenda/tipos";
import { useAttendants } from "@/hooks/team/useAttendants";
import { useEventTypes } from "@/hooks/agenda/useEventTypes";
import { useHorarioPersonalizado, useHorariosLivres, type ServicoDaConsulta } from "@/hooks/agenda/useHorariosLivres";
import { useSalas } from "@/hooks/agenda/useSalas";
import { useAlterarAgendamento, useMarcarAgendamento, type CompromissoDaLista } from "@/hooks/agenda/useAgendamentos";
import { usePacotes } from "@/hooks/clinica/usePacotes";
import { randomId } from "@/lib/random-id";
import { cn } from "@/lib/utils";

import { MiniCalendario } from "./MiniCalendario";

interface ContatoEncontrado {
  id: string;
  display_name: string | null;
  phone_number: string | null;
}

const QUALQUER_SALA = "__qualquer__";
const NINGUEM = "__ninguem__";

/** Um serviço do formulário. `duracao` começa na do cadastro e a recepção pode ajustar. */
interface ItemDoForm {
  chave: string;
  eventTypeId: string;
  duracao: number;
  /** Saldo do pacote do cliente a que este serviço pertence (opcional). */
  saldoId: string | null;
  /** Nome do pacote, só para mostrar. */
  pacoteNome: string | null;
}

interface MarcarCompromissoDialogProps {
  onMarcado?: () => void;
  /**
   * Modo "contato travado" (Kanban → Agenda): quando o compromisso nasce de um
   * negócio específico, o contato não é escolhido — já é o do lead.
   */
  contatoFixo?: ContatoEncontrado;
  /** Pré-preenchimento ao clicar num horário vazio da grade. */
  inicial?: { roomId?: string | null; data?: string | null; hhmm?: string | null };
  /** Modo EDIÇÃO: muda dia/hora/serviços (remarca), sala, profissional, observação. */
  compromisso?: CompromissoDaLista | null;
  /** Customiza o botão que abre o diálogo — default é "Agendar". */
  trigger?: ReactNode;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}

function itemNovo(tipo: TipoDeCompromisso, extra: Partial<ItemDoForm> = {}): ItemDoForm {
  return { chave: randomId(), eventTypeId: tipo.id, duracao: tipo.duration_minutes, saldoId: null, pacoteNome: null, ...extra };
}

/**
 * Agendar e editar compromisso — um diálogo só (cliente → serviços → dia no calendário → sala →
 * horário → profissional opcional).
 *
 * VÁRIOS SERVIÇOS no mesmo agendamento (0256): o cliente de clínica costuma ter mais de um pacote e
 * fazer mais de um serviço na mesma visita. O agendamento continua sendo UM horário em UMA sala; a
 * duração é a soma dos serviços (cada duração pode ser ajustada) e só aparecem salas que atendem a
 * todos. Se o cliente tem pacote ativo, os serviços dele aparecem para um clique e o item fica
 * ligado ao saldo (o saldo só é descontado no atendimento, como sempre).
 *
 * HORÁRIO PERSONALIZADO: além dos botões da grade, a recepção digita a hora exata. A tela pergunta
 * ao servidor se cabe ANTES de confirmar (`/agenda/horario-personalizado`) — conflito de sala é
 * recusa; fora do expediente é aviso com confirmação do encaixe. O servidor refaz a conta ao marcar.
 *
 * Os horários da grade vêm de `GET /agenda/horarios-livres` com o DIA escolhido — o mesmo
 * `lib/agenda/consulta.ts` que o servidor reconfere e que a IA usa: só aparece o que está livre de
 * verdade.
 *
 * Reaproveitado pelo Kanban (`ScheduleMeetingDialog`) via `contatoFixo` — marcar pelo negócio cria o
 * mesmo `calendar_appointments` que a Agenda.
 */
export function MarcarCompromissoDialog({
  onMarcado,
  contatoFixo,
  inicial,
  compromisso,
  trigger,
  open: openControlado,
  onOpenChange: onOpenChangeControlado,
}: MarcarCompromissoDialogProps) {
  const editando = Boolean(compromisso);
  const [abertoInterno, setAbertoInterno] = useState(false);
  const aberto = openControlado ?? abertoInterno;
  const setAberto = onOpenChangeControlado ?? setAbertoInterno;

  const { data: tipos } = useEventTypes();
  const { data: dadosDasSalas } = useSalas();
  const { data: atendentes } = useAttendants();
  const marcar = useMarcarAgendamento();
  const alterar = useAlterarAgendamento();

  const tz = dadosDasSalas?.horario_padrao.timezone ?? "America/Sao_Paulo";
  // Relógio lido UMA vez (inicializador de estado), não a cada render.
  const [montadoEm] = useState(() => new Date());
  const hoje = dataLocalDe(montadoEm, tz);

  const [itens, setItens] = useState<ItemDoForm[]>([]);
  const [contato, setContato] = useState<ContatoEncontrado | null>(contatoFixo ?? null);
  const [termoBusca, setTermoBusca] = useState("");
  const [contatos, setContatos] = useState<ContatoEncontrado[]>([]);
  const [buscando, setBuscando] = useState(false);
  const [data, setData] = useState(hoje);
  const [salaEscolhida, setSalaEscolhida] = useState(QUALQUER_SALA);
  const [horario, setHorario] = useState<HorarioLivre | null>(null);
  const [horaDesejada, setHoraDesejada] = useState<string | null>(null);
  const [modoHorario, setModoHorario] = useState<"grade" | "digitado">("grade");
  const [horaDigitada, setHoraDigitada] = useState("");
  const [encaixeConfirmado, setEncaixeConfirmado] = useState(false);
  // O que está sendo digitado no término (só vira duração quando o valor é válido ou ao sair do campo).
  const [terminoRascunho, setTerminoRascunho] = useState<string | null>(null);
  const [profissional, setProfissional] = useState(NINGUEM);
  const [observacao, setObservacao] = useState("");
  const [calendarioAberto, setCalendarioAberto] = useState(false);

  // Cada abertura começa do estado certo: o compromisso em edição, o horário
  // clicado na grade, ou vazio.
  useEffect(() => {
    if (!aberto) return;
    if (compromisso) {
      const gravados = compromisso.servicos ?? [];
      setItens(
        gravados.length > 0
          ? gravados.map((s) => ({
              chave: randomId(),
              eventTypeId: s.event_type_id ?? "",
              duracao: s.duration_minutes,
              saldoId: s.saldo_id,
              pacoteNome: null,
            }))
          : compromisso.event_type_id
            ? [
                {
                  chave: randomId(),
                  eventTypeId: compromisso.event_type_id,
                  duracao: Math.round((new Date(compromisso.ends_at).getTime() - new Date(compromisso.starts_at).getTime()) / 60_000),
                  saldoId: null,
                  pacoteNome: null,
                },
              ]
            : [],
      );
      setContato({
        id: compromisso.contact_id,
        display_name: compromisso.contacts?.display_name ?? null,
        phone_number: compromisso.contacts?.phone_number ?? null,
      });
      setData(dataNoFuso(compromisso.starts_at, tz));
      setSalaEscolhida(compromisso.room_id ?? QUALQUER_SALA);
      setHoraDesejada(minutosParaHhmm(minutosNoDia(compromisso.starts_at, tz)));
      setProfissional(compromisso.owner_user_id ?? NINGUEM);
      setObservacao(compromisso.notes ?? "");
    } else {
      setItens([]);
      setContato(contatoFixo ?? null);
      setData(inicial?.data ?? hoje);
      setSalaEscolhida(inicial?.roomId ?? QUALQUER_SALA);
      setHoraDesejada(inicial?.hhmm ?? null);
      setProfissional(NINGUEM);
      setObservacao("");
    }
    setHorario(null);
    // Veio de um clique na agenda (ou é uma edição): o horário já entra preenchido nos campos de
    // início e fim, editáveis. Sem horário de partida, começa pela lista de horários livres.
    const partida = compromisso ? minutosParaHhmm(minutosNoDia(compromisso.starts_at, tz)) : (inicial?.hhmm ?? null);
    setModoHorario(partida ? "digitado" : "grade");
    setHoraDigitada(partida ?? "");
    setHoraDesejada(null);
    setEncaixeConfirmado(false);
    setTermoBusca("");
    setContatos([]);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- reinicia só ao ABRIR
  }, [aberto]);

  const tipoPorId = useMemo(() => new Map((tipos ?? []).map((t) => [t.id, t] as const)), [tipos]);
  const itensPreenchidos =
    itens.length > 0 &&
    itens.every((i) => i.eventTypeId && Number.isFinite(i.duracao) && i.duracao >= DURACAO_MINIMA_DO_ITEM && i.duracao <= DURACAO_MAXIMA_DO_ITEM);
  const duracaoTotal = itens.reduce((soma, i) => soma + (Number.isFinite(i.duracao) ? i.duracao : 0), 0);

  // A consulta de horários: a sequência inteira (ids + durações), só quando todos os itens estão válidos.
  const servicosDaConsulta = useMemo<ServicoDaConsulta[] | null>(
    () => (itensPreenchidos ? itens.map((i) => ({ eventTypeId: i.eventTypeId, duracao: i.duracao })) : null),
    [itens, itensPreenchidos],
  );

  // Salas que atendem a TODOS os serviços (interseção das restrições de cada um).
  const salasDosServicos = useMemo(() => {
    const todas = dadosDasSalas?.salas ?? [];
    const permitidas = salasEmComum(itens.map((i) => tipoPorId.get(i.eventTypeId)?.room_ids ?? null));
    return permitidas === null ? todas : todas.filter((s) => permitidas.includes(s.id));
  }, [dadosDasSalas, itens, tipoPorId]);
  const nenhumaSalaAtende = itensPreenchidos && itens.length > 1 && salasDosServicos.length === 0;

  // Sala pré-escolhida que não atende os serviços volta para "qualquer sala".
  useEffect(() => {
    if (salaEscolhida !== QUALQUER_SALA && itens.length > 0 && !salasDosServicos.some((s) => s.id === salaEscolhida)) {
      setSalaEscolhida(QUALQUER_SALA);
    }
  }, [salaEscolhida, salasDosServicos, itens.length]);

  const filtroDeSala = { roomId: salaEscolhida === QUALQUER_SALA ? null : salaEscolhida, ignorarId: compromisso?.id ?? null };
  const { data: horarios, isLoading: carregandoHorarios } = useHorariosLivres(nenhumaSalaAtende ? null : servicosDaConsulta, {
    ...filtroDeSala,
    data,
  });

  // O horário clicado na grade (ou o do compromisso em edição) vira a escolha assim que a lista
  // chega — se ainda estiver livre. Se a hora NÃO está na grade (encaixe antigo, ou clique numa
  // célula do meio do intervalo), passa para o modo "digitar" já com a hora preenchida.
  useEffect(() => {
    if (!horarios || modoHorario !== "grade") return;
    if (horario && horarios.some((h) => h.starts_at === horario.starts_at && h.room_id === horario.room_id)) return;
    const desejado = horaDesejada ? horarios.find((h) => minutosParaHhmm(minutosNoDia(h.starts_at, tz)) === horaDesejada) : undefined;
    if (desejado) {
      setHorario(desejado);
    } else {
      setHorario(null);
      if (horaDesejada) {
        setModoHorario("digitado");
        setHoraDigitada(horaDesejada);
        setHoraDesejada(null);
      }
    }
  }, [horarios, horaDesejada, horario, tz, modoHorario]);

  const horaDigitadaValida = /^\d{2}:\d{2}$/.test(horaDigitada);
  const inicioDigitado = useMemo(
    () => (modoHorario === "digitado" && horaDigitadaValida ? instanteDoMomentoLocal(data, horaDigitada, tz).toISOString() : null),
    [modoHorario, horaDigitadaValida, data, horaDigitada, tz],
  );
  const { data: avaliacao, isFetching: avaliando } = useHorarioPersonalizado(
    nenhumaSalaAtende ? null : servicosDaConsulta,
    inicioDigitado,
    filtroDeSala,
  );
  const situacao: SituacaoDoHorario | null = inicioDigitado ? (avaliacao?.situacao ?? null) : null;

  // O horário que vai ser gravado: o botão da grade, ou o digitado que o servidor disse que cabe.
  const horarioFinal: HorarioLivre | null =
    modoHorario === "grade"
      ? horario
      : avaliacao?.horario && (situacao === "livre" || (situacao === "fora_do_expediente" && encaixeConfirmado))
        ? avaliacao.horario
        : null;

  const porPeriodo = useMemo(() => {
    const grupos: { titulo: string; itens: HorarioLivre[] }[] = [
      { titulo: "Manhã", itens: [] },
      { titulo: "Tarde", itens: [] },
      { titulo: "Noite", itens: [] },
    ];
    for (const h of horarios ?? []) {
      const min = minutosNoDia(h.starts_at, tz);
      grupos[min < 12 * 60 ? 0 : min < 18 * 60 ? 1 : 2]!.itens.push(h);
    }
    return grupos.filter((g) => g.itens.length > 0);
  }, [horarios, tz]);

  // Pacotes do cliente: só se o módulo Clínica existe para a empresa (sem ele a rota responde 404/403
  // e a seção simplesmente não aparece).
  const pacotes = usePacotes({ contactId: contato?.id }, { enabled: Boolean(contato?.id), semRetentativa: true });
  const saldosOferecidos = useMemo(
    () =>
      (pacotes.data ?? [])
        .filter((p) => p.situacao === "ativo" || p.situacao === "vencendo")
        .flatMap((p) =>
          p.saldos
            .filter((s) => s.event_type_id && tipoPorId.has(s.event_type_id) && s.saldo > 0)
            .map((s) => ({
              saldoId: s.saldo_id,
              eventTypeId: s.event_type_id!,
              servico: s.servico_nome,
              pacote: p.nome,
              restantes: s.saldo - itens.filter((i) => i.saldoId === s.saldo_id).length,
            })),
        )
        .filter((s) => s.restantes > 0),
    [pacotes.data, tipoPorId, itens],
  );

  function adicionarServicoVazio() {
    if (itens.length >= MAX_SERVICOS_POR_AGENDAMENTO) return;
    setItens((atual) => [...atual, { chave: randomId(), eventTypeId: "", duracao: 30, saldoId: null, pacoteNome: null }]);
    setHorario(null);
  }

  function adicionarDoPacote(s: { saldoId: string; eventTypeId: string; pacote: string }) {
    const tipo = tipoPorId.get(s.eventTypeId);
    if (!tipo || itens.length >= MAX_SERVICOS_POR_AGENDAMENTO) return;
    setItens((atual) => [...atual, itemNovo(tipo, { saldoId: s.saldoId, pacoteNome: s.pacote })]);
    setHorario(null);
  }

  function atualizarItem(chave: string, parcial: Partial<ItemDoForm>) {
    setItens((atual) => atual.map((i) => (i.chave === chave ? { ...i, ...parcial } : i)));
    setHorario(null);
  }

  // O término digitado muda o TOTAL: o último serviço absorve a diferença; se ele não aguenta
  // (ficaria menor que 5 min), os de trás encolhem. Devolve a mensagem de erro, ou null se aplicou.
  function aplicarTermino(hhmm: string): string | null {
    if (!/^\d{2}:\d{2}$/.test(hhmm) || !horaDigitadaValida || itens.length === 0) return "Digite o horário de término completo.";
    const total = hhmmParaMinutos(hhmm) - hhmmParaMinutos(horaDigitada);
    if (total <= 0) return "O término precisa ser depois do início.";
    const novas = ajustarDuracoesAoTotal(itens.map((i) => (Number.isFinite(i.duracao) ? i.duracao : DURACAO_MINIMA_DO_ITEM)), total);
    if (!novas) {
      return total < itens.length * DURACAO_MINIMA_DO_ITEM
        ? `Tempo curto demais: cada serviço precisa de pelo menos ${DURACAO_MINIMA_DO_ITEM} min.`
        : "Tempo longo demais para os serviços escolhidos.";
    }
    setItens((atual) => atual.map((it, k) => ({ ...it, duracao: novas[k]! })));
    setHorario(null);
    setEncaixeConfirmado(false);
    return null;
  }

  function aoDigitarTermino(hhmm: string) {
    setTerminoRascunho(hhmm);
    // Aplica na hora se já é um término válido; se está incompleto/provisório, espera sair do campo.
    if (aplicarTermino(hhmm) === null) setTerminoRascunho(null);
  }

  function aoSairDoTermino() {
    if (terminoRascunho === null) return;
    const erro = aplicarTermino(terminoRascunho);
    if (erro) toast.error(erro);
    setTerminoRascunho(null);
  }

  function removerItem(chave: string) {
    setItens((atual) => atual.filter((i) => i.chave !== chave));
    setHorario(null);
  }

  async function buscarContatos(termo: string) {
    setTermoBusca(termo);
    if (termo.trim().length < 2) {
      setContatos([]);
      return;
    }
    setBuscando(true);
    try {
      const r = await apiClient.get<{ data: ContatoEncontrado[] }>(
        `/api/v1/contacts?search=${encodeURIComponent(termo)}&limit=8`,
      );
      setContatos(r.data);
    } catch {
      setContatos([]);
    } finally {
      setBuscando(false);
    }
  }

  async function confirmar() {
    if (!itensPreenchidos || !contato || !horarioFinal) return;
    const ownerUserId = profissional === NINGUEM ? null : profissional;
    const notes = observacao.trim() ? observacao.trim() : null;
    const itensPedidos = itens.map((i) => ({ event_type_id: i.eventTypeId, duration_minutes: i.duracao, saldo_id: i.saldoId }));
    const personalizado =
      modoHorario === "digitado"
        ? { horario_personalizado: true, fora_do_expediente_ok: situacao === "fora_do_expediente" && encaixeConfirmado }
        : {};
    try {
      if (compromisso) {
        const mesmoHorario = new Date(horarioFinal.starts_at).getTime() === new Date(compromisso.starts_at).getTime();
        await alterar.mutateAsync({
          id: compromisso.id,
          input: {
            revision: compromisso.revision,
            itens: itensPedidos,
            ...(mesmoHorario ? {} : { starts_at: horarioFinal.starts_at }),
            ...(horarioFinal.room_id !== compromisso.room_id ? { room_id: horarioFinal.room_id } : {}),
            owner_user_id: ownerUserId,
            notes,
            ...personalizado,
          },
        });
        toast.success("Compromisso atualizado.");
      } else {
        await marcar.mutateAsync({
          itens: itensPedidos,
          contact_id: contato.id,
          starts_at: horarioFinal.starts_at,
          room_id: horarioFinal.room_id,
          owner_user_id: ownerUserId,
          notes,
          ...personalizado,
        });
        toast.success("Agendado!");
      }
      setAberto(false);
      onMarcado?.();
    } catch (err) {
      showApiError(err);
    }
  }

  const salvando = marcar.isPending || alterar.isPending;
  const rotuloDoDia = new Date(`${data}T12:00:00Z`).toLocaleDateString("pt-BR", {
    weekday: "long",
    day: "2-digit",
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });

  return (
    <Dialog open={aberto} onOpenChange={setAberto}>
      {openControlado === undefined && <DialogTrigger asChild>{trigger ?? <Button>Agendar</Button>}</DialogTrigger>}
      <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{editando ? "Editar compromisso" : "Agendar"}</DialogTitle>
          <DialogDescription>
            {editando
              ? "Mudar o dia, a hora ou os serviços remarca o compromisso (o anterior fica no histórico)."
              : "Só aparecem horários realmente livres."}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <div className="space-y-1.5">
            <Label>Cliente</Label>
            {contato ? (
              <div className="flex items-center justify-between rounded-md border px-3 py-2 text-sm">
                <span>
                  {contato.display_name ?? contato.phone_number ?? "Sem nome"}
                  {contato.phone_number && contato.display_name ? (
                    <span className="text-muted-foreground"> · {contato.phone_number}</span>
                  ) : null}
                </span>
                {!contatoFixo && !editando && (
                  <Button variant="ghost" size="sm" onClick={() => setContato(null)}>
                    Trocar
                  </Button>
                )}
              </div>
            ) : (
              <>
                <Input
                  autoFocus
                  placeholder="Buscar por nome ou telefone…"
                  value={termoBusca}
                  onChange={(e) => void buscarContatos(e.target.value)}
                />
                {buscando && <p className="text-xs text-muted-foreground">Buscando…</p>}
                {contatos.length > 0 && (
                  <ul className="max-h-40 overflow-y-auto rounded-md border">
                    {contatos.map((c) => (
                      <li key={c.id}>
                        <button
                          type="button"
                          className="w-full px-3 py-2 text-left text-sm hover:bg-accent"
                          onClick={() => {
                            setContato(c);
                            setContatos([]);
                          }}
                        >
                          {c.display_name ?? "Sem nome"}
                          {c.phone_number ? <span className="text-muted-foreground"> · {c.phone_number}</span> : null}
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </>
            )}
          </div>

          <div className="space-y-2" data-testid="servicos-do-agendamento">
            <Label>{itens.length > 1 ? "Serviços" : "Serviço"}</Label>

            {saldosOferecidos.length > 0 && (
              <div className="space-y-1.5 rounded-md border border-dashed bg-muted/30 p-2.5" data-testid="pacotes-do-cliente">
                <p className="text-xs font-medium text-muted-foreground">Do pacote do cliente — clique para adicionar</p>
                <div className="flex flex-wrap gap-1.5">
                  {saldosOferecidos.map((s) => (
                    <Button
                      key={s.saldoId}
                      type="button"
                      size="sm"
                      variant="outline"
                      className="h-auto gap-1.5 py-1 text-left"
                      disabled={itens.length >= MAX_SERVICOS_POR_AGENDAMENTO}
                      onClick={() => adicionarDoPacote(s)}
                    >
                      <Plus className="h-3 w-3 shrink-0" />
                      <span>
                        {s.servico}
                        <span className="block text-[10px] font-normal text-muted-foreground">
                          {s.pacote} · restam {s.restantes}
                        </span>
                      </span>
                    </Button>
                  ))}
                </div>
              </div>
            )}

            {itens.map((item) => (
              <div key={item.chave} className="space-y-1 rounded-md border p-2" data-testid="item-de-servico">
                <div className="flex items-center gap-2">
                  <Select
                    value={item.eventTypeId}
                    onValueChange={(v) => {
                      const tipo = tipoPorId.get(v);
                      // Trocar o serviço desliga o pacote (era de outro serviço) e volta à duração do cadastro.
                      atualizarItem(item.chave, { eventTypeId: v, duracao: tipo?.duration_minutes ?? item.duracao, saldoId: null, pacoteNome: null });
                    }}
                  >
                    <SelectTrigger className="min-w-0 flex-1">
                      <SelectValue placeholder="Escolha o serviço" />
                    </SelectTrigger>
                    <SelectContent>
                      {(tipos ?? []).map((t) => (
                        <SelectItem key={t.id} value={t.id}>
                          {t.name} ({t.duration_minutes}min)
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <div className="flex shrink-0 items-center gap-1">
                    <Input
                      type="number"
                      inputMode="numeric"
                      aria-label="Duração em minutos"
                      className="h-9 w-16 px-2 text-center tabular-nums"
                      min={DURACAO_MINIMA_DO_ITEM}
                      max={DURACAO_MAXIMA_DO_ITEM}
                      step={5}
                      value={Number.isFinite(item.duracao) ? item.duracao : ""}
                      onChange={(e) => atualizarItem(item.chave, { duracao: e.target.value === "" ? Number.NaN : Number(e.target.value) })}
                    />
                    <span className="text-xs text-muted-foreground">min</span>
                  </div>
                  {itens.length > 1 && (
                    <Button type="button" variant="ghost" size="icon" aria-label="Remover serviço" onClick={() => removerItem(item.chave)}>
                      <X className="h-4 w-4" />
                    </Button>
                  )}
                </div>
                {item.saldoId && (
                  <p className="px-1 text-[11px] text-muted-foreground">
                    Do pacote{item.pacoteNome ? ` ${item.pacoteNome}` : ""} — o saldo é descontado ao registrar a sessão.
                  </p>
                )}
                {item.eventTypeId &&
                  (!Number.isFinite(item.duracao) || item.duracao < DURACAO_MINIMA_DO_ITEM || item.duracao > DURACAO_MAXIMA_DO_ITEM) && (
                    <p className="px-1 text-[11px] text-error-fg">
                      Duração entre {DURACAO_MINIMA_DO_ITEM} e {DURACAO_MAXIMA_DO_ITEM} minutos.
                    </p>
                  )}
              </div>
            ))}

            <div className="flex flex-wrap items-center justify-between gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={itens.length >= MAX_SERVICOS_POR_AGENDAMENTO}
                onClick={adicionarServicoVazio}
              >
                <Plus className="mr-1 h-3.5 w-3.5" />
                {itens.length === 0 ? "Escolher serviço" : "Adicionar serviço"}
              </Button>
              {itens.length > 0 && itensPreenchidos && (
                <p className="text-xs text-muted-foreground" data-testid="duracao-total">
                  {itens.length > 1 ? "Duração total: " : "Duração: "}
                  <span className="font-medium text-foreground">{rotuloDaDuracao(duracaoTotal)}</span>
                </p>
              )}
            </div>
            {(tipos ?? []).length === 0 && (
              <p className="text-xs text-muted-foreground">Nenhum serviço cadastrado — crie em Configurações → Agenda.</p>
            )}
            {nenhumaSalaAtende && (
              <p className="rounded-md border border-error/40 px-3 py-2 text-xs text-error-fg" role="alert">
                Nenhuma sala atende a todos estes serviços ao mesmo tempo. Tire um serviço ou ajuste as salas de cada serviço em
                Configurações → Agenda.
              </p>
            )}
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label>Dia</Label>
              <Popover open={calendarioAberto} onOpenChange={setCalendarioAberto}>
                <PopoverTrigger asChild>
                  <Button variant="outline" className="w-full justify-start font-normal capitalize">
                    <CalendarDays className="mr-2 h-4 w-4 shrink-0" />
                    <span className="truncate">{rotuloDoDia}</span>
                  </Button>
                </PopoverTrigger>
                <PopoverContent className="w-72 p-3" align="start">
                  <MiniCalendario
                    valor={data}
                    hoje={hoje}
                    minimo={hoje}
                    onSelecionar={(d) => {
                      setData(d);
                      setHorario(null);
                      setCalendarioAberto(false);
                    }}
                  />
                </PopoverContent>
              </Popover>
            </div>

            <div className="space-y-1.5">
              <Label>Sala</Label>
              <Select
                value={salaEscolhida}
                onValueChange={(v) => {
                  setSalaEscolhida(v);
                  setHorario(null);
                }}
              >
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={QUALQUER_SALA}>Qualquer sala livre</SelectItem>
                  {salasDosServicos.map((s) => (
                    <SelectItem key={s.id} value={s.id}>
                      {s.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>

          {itensPreenchidos && !nenhumaSalaAtende && (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <Label>Horário</Label>
                <Button
                  type="button"
                  variant="link"
                  size="sm"
                  className="h-auto p-0 text-xs"
                  data-testid="alternar-horario-digitado"
                  onClick={() => {
                    setHorario(null);
                    setEncaixeConfirmado(false);
                    setModoHorario((m) => (m === "grade" ? "digitado" : "grade"));
                  }}
                >
                  {modoHorario === "grade" ? "Digitar outro horário" : "Escolher da lista"}
                </Button>
              </div>

              {modoHorario === "grade" ? (
                carregandoHorarios ? (
                  <p className="text-xs text-muted-foreground">Calculando horários livres…</p>
                ) : porPeriodo.length === 0 ? (
                  <p className="rounded-md border border-dashed px-3 py-4 text-center text-sm text-muted-foreground">
                    Nenhum horário livre neste dia. Escolha outro dia{salaEscolhida !== QUALQUER_SALA ? " ou outra sala" : ""}, ou digite um
                    horário.
                  </p>
                ) : (
                  <div className="max-h-56 space-y-3 overflow-y-auto pr-1">
                    {porPeriodo.map((grupo) => (
                      <div key={grupo.titulo}>
                        <p className="mb-1 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">{grupo.titulo}</p>
                        <div className="grid grid-cols-3 gap-2 sm:grid-cols-4">
                          {grupo.itens.map((h) => {
                            const escolhido = horario?.starts_at === h.starts_at && horario.room_id === h.room_id;
                            return (
                              <Button
                                key={`${h.starts_at}-${h.room_id}`}
                                type="button"
                                size="sm"
                                variant={escolhido ? "default" : "outline"}
                                className={cn("h-auto flex-col py-1.5", escolhido && "ring-2 ring-primary/40")}
                                onClick={() => setHorario(h)}
                              >
                                <span className="tabular-nums">{minutosParaHhmm(minutosNoDia(h.starts_at, tz))}</span>
                                {salaEscolhida === QUALQUER_SALA && (
                                  <span className="max-w-full truncate text-[10px] font-normal opacity-80">{h.room_name}</span>
                                )}
                              </Button>
                            );
                          })}
                        </div>
                      </div>
                    ))}
                  </div>
                )
              ) : (
                <div className="space-y-2" data-testid="horario-digitado">
                  <div className="flex items-center gap-2">
                    <Input
                      type="time"
                      aria-label="Horário de início"
                      className="w-32 tabular-nums"
                      value={horaDigitada}
                      onChange={(e) => {
                        setHoraDigitada(e.target.value);
                        setEncaixeConfirmado(false);
                      }}
                    />
                    <span className="text-xs text-muted-foreground">até</span>
                    <Input
                      type="time"
                      aria-label="Horário de término"
                      data-testid="hora-de-termino"
                      className="w-32 tabular-nums"
                      disabled={!horaDigitadaValida}
                      value={terminoRascunho ?? (horaDigitadaValida ? minutosParaHhmm(Math.min(24 * 60 - 1, hhmmParaMinutos(horaDigitada) + duracaoTotal)) : "")}
                      onChange={(e) => aoDigitarTermino(e.target.value)}
                      onBlur={aoSairDoTermino}
                    />
                    {[-15, 15].map((passo) => (
                      <Button
                        key={passo}
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={!horaDigitadaValida}
                        aria-label={`${passo > 0 ? "Aumentar" : "Diminuir"} 15 minutos no término`}
                        onClick={() => {
                          const erro = aplicarTermino(minutosParaHhmm(Math.min(24 * 60 - 1, hhmmParaMinutos(horaDigitada) + duracaoTotal + passo)));
                          if (erro) toast.error(erro);
                        }}
                      >
                        {passo > 0 ? "+15" : "−15"}
                      </Button>
                    ))}
                  </div>
                  <p className="text-xs text-muted-foreground">
                    Mudar o término ajusta a duração dos serviços, começando pelo último (total {rotuloDaDuracao(duracaoTotal)}).
                  </p>
                  {horaDigitadaValida && avaliando && <p className="text-xs text-muted-foreground">Conferindo a agenda…</p>}
                  {horaDigitadaValida && !avaliando && situacao && (
                    <MensagemDoHorario
                      situacao={situacao}
                      sala={avaliacao?.horario?.room_name ?? null}
                      encaixeConfirmado={encaixeConfirmado}
                      aoConfirmarEncaixe={setEncaixeConfirmado}
                    />
                  )}
                </div>
              )}
            </div>
          )}

          <div className="space-y-1.5">
            <Label>
              Profissional <span className="font-normal text-muted-foreground">(opcional)</span>
            </Label>
            <Select value={profissional} onValueChange={setProfissional}>
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={NINGUEM}>Não definir</SelectItem>
                {(atendentes?.data ?? []).map((a) => (
                  <SelectItem key={a.user_id} value={a.user_id}>
                    {a.name ?? a.email ?? "Sem nome"}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="space-y-1.5">
            <Label>
              Observação <span className="font-normal text-muted-foreground">(opcional)</span>
            </Label>
            <Textarea rows={2} value={observacao} maxLength={2000} onChange={(e) => setObservacao(e.target.value)} />
          </div>
        </div>

        <DialogFooter className="gap-2 sm:gap-0">
          {horarioFinal && (
            <p className="mr-auto self-center text-xs text-muted-foreground">
              {minutosParaHhmm(minutosNoDia(horarioFinal.starts_at, tz))} · {horarioFinal.room_name} · {rotuloDaDuracao(duracaoTotal)}
            </p>
          )}
          <Button disabled={!itensPreenchidos || !contato || !horarioFinal || salvando} onClick={() => void confirmar()}>
            {salvando ? "Salvando…" : editando ? "Salvar" : "Confirmar agendamento"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** O que a recepção lê sobre o horário que digitou — e, fora do expediente, onde confirma o encaixe. */
function MensagemDoHorario({
  situacao,
  sala,
  encaixeConfirmado,
  aoConfirmarEncaixe,
}: {
  situacao: SituacaoDoHorario;
  sala: string | null;
  encaixeConfirmado: boolean;
  aoConfirmarEncaixe: (v: boolean) => void;
}) {
  if (situacao === "livre") {
    return (
      <p className="text-xs text-success-fg" data-testid="situacao-livre">
        Livre{sala ? ` · ${sala}` : ""}.
      </p>
    );
  }
  if (situacao === "fora_do_expediente") {
    return (
      <div className="space-y-1.5 rounded-md border border-warning/40 px-3 py-2" data-testid="situacao-fora-do-expediente">
        <p className="text-xs">
          Este horário é <strong>fora do expediente</strong>
          {sala ? ` (${sala})` : ""}, mas está livre.
        </p>
        <label className="flex items-center gap-2 text-xs">
          <input type="checkbox" checked={encaixeConfirmado} onChange={(e) => aoConfirmarEncaixe(e.target.checked)} />
          Confirmo o encaixe fora do horário
        </label>
      </div>
    );
  }
  const texto: Record<string, string> = {
    ocupado: "Já tem agendamento neste horário. Escolha outra hora ou outra sala.",
    bloqueado: "Este horário está bloqueado na agenda (feriado ou bloqueio).",
    passado: "Este horário já passou.",
    atravessa_o_dia: "O atendimento passaria da meia-noite. Reduza a duração ou escolha uma hora mais cedo.",
  };
  return (
    <p className="text-xs text-error-fg" role="alert" data-testid={`situacao-${situacao}`}>
      {texto[situacao] ?? "Horário indisponível."}
    </p>
  );
}
