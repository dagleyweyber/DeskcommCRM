"use client";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useState } from "react";
import { toast } from "sonner";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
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
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { apiClient } from "@/lib/api/client";
import {
  ROTULO_SISTEMA,
  ROTULO_STATUS_LOTE,
  TEXTO_AVISO,
  saldoDoItem,
  saldoDoServico,
  textoDoBloqueio,
  type ItemMigracao,
  type LoteMigracao,
} from "@/lib/clinica/migracao";
import { rotuloDoContato } from "@/lib/contacts/rotulo-do-contato";

import { CHAVE_MIGRACAO } from "../_client";

type Detalhe = { lote: LoteMigracao; itens: ItemMigracao[] };

function data(iso: string | null | undefined): string {
  if (!iso) return "—";
  return new Date(iso).toLocaleDateString("pt-BR");
}
function dataHora(iso: string | null | undefined): string {
  if (!iso) return "—";
  return new Date(iso).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" });
}
function mensagem(e: unknown): string {
  return e instanceof Error ? e.message : "Não foi possível concluir.";
}

export function LoteClient({ id }: { id: string }) {
  const qc = useQueryClient();
  const chave = [...CHAVE_MIGRACAO, "lote", id] as const;
  const { data: d, isLoading, isError } = useQuery({
    queryKey: chave,
    queryFn: () => apiClient.get<{ data: Detalhe }>(`/api/v1/clinica/migracao/lotes/${encodeURIComponent(id)}`).then((r) => r.data),
  });
  const [confirmarGravar, setConfirmarGravar] = useState(false);
  const [desfazendo, setDesfazendo] = useState(false);
  const [contatoDe, setContatoDe] = useState<ItemMigracao | null>(null);

  const gravar = useMutation({
    mutationFn: () =>
      apiClient.post<{ data: { gravados: number; pulados: number; sessoes: number } }>(
        `/api/v1/clinica/migracao/lotes/${encodeURIComponent(id)}/gravar`,
        {},
      ),
    onSuccess: (r) => {
      toast.success(`${r.data.gravados} pacotes gravados (${r.data.sessoes} sessões a realizar).`);
      setConfirmarGravar(false);
      void qc.invalidateQueries({ queryKey: CHAVE_MIGRACAO });
      void qc.invalidateQueries({ queryKey: ["clinica", "pacotes-cliente"] });
    },
    onError: (e) => toast.error(mensagem(e)),
  });

  if (isLoading) return <Skeleton className="h-64 max-w-5xl" />;
  if (isError || !d) return <Card className="max-w-5xl p-6 text-center text-sm text-error-fg">Migração não encontrada.</Card>;

  const { lote, itens } = d;
  const sistema = ROTULO_SISTEMA[lote.sistema];
  const prontos = itens.filter((i) => !i.pacote_id && i.bloqueios.length === 0);
  const sessoesProntas = prontos.reduce((t, i) => t + saldoDoItem(i), 0);
  const sessoesArquivo = itens.reduce((t, i) => t + saldoDoItem(i), 0);

  return (
    <div className="flex max-w-5xl flex-col gap-4">
      <header className="space-y-1">
        <Link href="/app/clinica/migracao" className="text-sm text-muted-foreground underline underline-offset-2">
          ← Migrações
        </Link>
        <h1 className="text-2xl font-semibold tracking-tight">
          Migração do {sistema} · {ROTULO_STATUS_LOTE[lote.status]}
        </h1>
        <p className="text-sm text-muted-foreground">
          {lote.arquivo_nome} · capturado no {sistema} em {dataHora(lote.capturado_em)} · validade dos pacotes:{" "}
          {lote.validade_meses} meses a partir da gravação
        </p>
      </header>

      <Card className="grid gap-3 p-4 text-sm sm:grid-cols-4">
        <Numero rotulo="Pacotes no arquivo" valor={itens.length} />
        <Numero rotulo="Sessões a realizar" valor={sessoesArquivo} />
        <Numero rotulo={lote.status === "conferencia" ? "Prontos para gravar" : "Gravados"} valor={lote.status === "conferencia" ? prontos.length : lote.itens_gravados} />
        <Numero rotulo="Com pendência" valor={lote.itens_bloqueados} destaque={lote.itens_bloqueados > 0} />
      </Card>

      {lote.status === "conferencia" && (
        <Card className="flex flex-wrap items-center justify-between gap-3 p-4 text-sm">
          <p className="text-muted-foreground">
            Resolva as pendências (contato e serviço) e grave. Itens com pendência ficam de fora e podem ir numa próxima
            migração.
          </p>
          <Button disabled={prontos.length === 0 || gravar.isPending} onClick={() => setConfirmarGravar(true)}>
            Gravar {prontos.length} pacotes
          </Button>
        </Card>
      )}
      {lote.status === "gravado" && (
        <Card className="flex flex-wrap items-center justify-between gap-3 p-4 text-sm">
          <p className="text-muted-foreground">Gravado em {dataHora(lote.gravado_em)}. Os pacotes já aparecem em Pacotes dos clientes.</p>
          <Button variant="outline" onClick={() => setDesfazendo(true)}>
            Desfazer migração
          </Button>
        </Card>
      )}
      {lote.status === "desfeito" && (
        <Card className="p-4 text-sm text-muted-foreground">
          Desfeita em {dataHora(lote.desfeito_em)}: {lote.desfeito_motivo}. Os pacotes foram cancelados (o histórico fica).
        </Card>
      )}

      <div className="flex flex-col gap-3">
        {itens.map((i) => (
          <CartaoItem key={i.id} item={i} sistema={sistema} editavel={lote.status === "conferencia"} escolherContato={() => setContatoDe(i)} />
        ))}
      </div>

      <Dialog open={confirmarGravar} onOpenChange={setConfirmarGravar}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Gravar a migração?</DialogTitle>
            <DialogDescription>
              Vão ser criados {prontos.length} pacotes com {sessoesProntas} sessões a realizar, válidos por{" "}
              {lote.validade_meses} meses. Daqui em diante o saldo passa a ser baixado no CRM — se a clínica continuar
              atendendo pelo {sistema}, os dois vão se afastar.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setConfirmarGravar(false)}>
              Voltar
            </Button>
            <Button disabled={gravar.isPending} onClick={() => gravar.mutate()}>
              {gravar.isPending ? "Gravando…" : "Gravar"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <DialogoDesfazer id={id} aberto={desfazendo} aoFechar={() => setDesfazendo(false)} />
      <DialogoContato item={contatoDe} sistema={lote.sistema} aoFechar={() => setContatoDe(null)} />
    </div>
  );
}

function Numero({ rotulo, valor, destaque }: { rotulo: string; valor: number; destaque?: boolean }) {
  return (
    <div>
      <div className="text-muted-foreground">{rotulo}</div>
      <div className={`text-xl font-semibold ${destaque ? "text-error-fg" : ""}`}>{valor}</div>
    </div>
  );
}

function CartaoItem({
  item,
  sistema,
  editavel,
  escolherContato,
}: {
  item: ItemMigracao;
  sistema: string;
  editavel: boolean;
  escolherContato: () => void;
}) {
  const c = item.contrato;
  const precisaContato = item.bloqueios.some((b) => b === "sem_contato" || b === "contato_ambiguo");
  return (
    <Card className="space-y-3 p-4 text-sm">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <div className="font-medium">{item.cliente.nome}</div>
          <div className="text-muted-foreground">
            {item.cliente.telefone} · {item.pacote.nome} · comprado em {data(item.pacote.compra_em)}
          </div>
        </div>
        {item.pacote_id ? (
          <Link href={`/app/clinica/pacotes/${item.pacote_id}`} className="underline underline-offset-2">
            Ver pacote
          </Link>
        ) : item.bloqueios.length > 0 ? (
          <Badge variant="destructive">Pendência</Badge>
        ) : (
          <Badge>Pronto</Badge>
        )}
      </div>

      <div className="text-muted-foreground">
        Contato no CRM:{" "}
        {item.contact_id ? (
          <Link href={`/app/contacts/${item.contact_id}`} className="text-foreground underline underline-offset-2">
            {item.contato_nome} {item.contato_telefone ? `· ${item.contato_telefone}` : ""}
          </Link>
        ) : (
          <span className="text-error-fg">nenhum</span>
        )}
        {item.contato_por === "manual" ? " (escolhido à mão)" : item.contato_por === "telefone" ? " (pelo celular)" : ""}
        {editavel && !item.pacote_id && (
          <Button size="sm" variant={precisaContato ? "default" : "ghost"} className="ml-2 h-7" onClick={escolherContato}>
            {item.contact_id ? "Trocar" : "Escolher ou criar"}
          </Button>
        )}
      </div>

      <table className="w-full text-left">
        <thead className="text-xs text-muted-foreground">
          <tr>
            <th className="py-1 font-medium">Serviço</th>
            <th className="py-1 text-right font-medium">Comprado</th>
            <th className="py-1 text-right font-medium">Ajustes</th>
            <th className="py-1 text-right font-medium">Já usado</th>
            <th className="py-1 text-right font-medium">Agendado</th>
            <th className="py-1 text-right font-medium">A agendar</th>
            <th className="py-1 text-right font-medium">Entra no CRM</th>
          </tr>
        </thead>
        <tbody>
          {item.pacote.servicos.map((s, k) => (
            <tr key={k} className="border-t">
              <td className="py-1">{s.servico}</td>
              <td className="py-1 text-right">{s.comprado}</td>
              <td className="py-1 text-right">{s.ajustes ?? 0}</td>
              <td className="py-1 text-right">{s.consumido ?? 0}</td>
              <td className="py-1 text-right">{s.agendado ?? 0}</td>
              <td className="py-1 text-right">{s.a_agendar ?? 0}</td>
              <td className="py-1 text-right font-medium">{saldoDoServico(s)}</td>
            </tr>
          ))}
        </tbody>
      </table>

      <div className="text-muted-foreground">
        Contrato no {sistema}:{" "}
        {c
          ? `${c.titulo}${c.criado_em ? ` de ${data(c.criado_em)}` : ""} — ${
              c.assinatura?.assinado_em ? `assinado em ${dataHora(c.assinatura.assinado_em)}` : "não assinado"
            }`
          : "nenhum"}
        {c?.arquivos?.assinado ? " · PDF original assinado guardado no CRM" : ""}
        {c?.arquivos?.relatorio ? " · relatório da assinatura guardado" : ""}
      </div>

      {(item.bloqueios.length > 0 || item.avisos.length > 0) && !item.pacote_id && (
        <ul className="space-y-1">
          {item.bloqueios.map((b) => (
            <li key={b} className="text-error-fg">
              • {textoDoBloqueio(b)}
            </li>
          ))}
          {item.avisos.map((a) => (
            <li key={a} className="text-warning-fg">
              • {TEXTO_AVISO[a] ?? a}
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

function DialogoDesfazer({ id, aberto, aoFechar }: { id: string; aberto: boolean; aoFechar: () => void }) {
  const qc = useQueryClient();
  const [motivo, setMotivo] = useState("");
  const [erro, setErro] = useState<string | null>(null);
  const desfazer = useMutation({
    mutationFn: () => apiClient.post(`/api/v1/clinica/migracao/lotes/${encodeURIComponent(id)}/desfazer`, { motivo: motivo.trim() }),
    onSuccess: () => {
      toast.success("Migração desfeita.");
      setMotivo("");
      aoFechar();
      void qc.invalidateQueries({ queryKey: CHAVE_MIGRACAO });
      void qc.invalidateQueries({ queryKey: ["clinica", "pacotes-cliente"] });
    },
    onError: (e) => setErro(mensagem(e)),
  });
  return (
    <Dialog open={aberto} onOpenChange={(a) => !a && aoFechar()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Desfazer a migração?</DialogTitle>
          <DialogDescription>
            Os pacotes desta migração são cancelados (nada é apagado; o histórico fica). Só é possível enquanto nenhum
            deles tiver sido usado no CRM.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-2">
          <Label htmlFor="motivo-desfazer">Motivo</Label>
          <Textarea id="motivo-desfazer" value={motivo} onChange={(e) => setMotivo(e.target.value)} rows={3} />
          {erro && <p className="text-sm text-error-fg">{erro}</p>}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={aoFechar}>
            Voltar
          </Button>
          <Button variant="destructive" disabled={motivo.trim().length < 5 || desfazer.isPending} onClick={() => desfazer.mutate()}>
            Desfazer
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

interface ContatoBusca {
  id: string;
  name: string | null;
  display_name: string | null;
  phone_number: string | null;
}

function DialogoContato({ item, sistema, aoFechar }: { item: ItemMigracao | null; sistema: string; aoFechar: () => void }) {
  const qc = useQueryClient();
  const [termo, setTermo] = useState("");
  const [erro, setErro] = useState<string | null>(null);
  const busca = termo.trim();
  const { data: achados, isFetching } = useQuery({
    queryKey: ["clinica", "migracao", "busca-contato", busca],
    enabled: !!item && busca.length >= 2,
    queryFn: () =>
      apiClient.get<{ data: ContatoBusca[] }>(`/api/v1/contacts?search=${encodeURIComponent(busca)}&limit=10`).then((r) => r.data),
  });

  const ligar = useMutation({
    mutationFn: async (a: { contactId?: string; criar?: boolean }) => {
      if (!item) return;
      let contactId = a.contactId;
      if (a.criar) {
        const novo = await apiClient.post<{ data?: { id: string }; id?: string }>("/api/v1/contacts", {
          name: item.cliente.nome,
          display_name: item.cliente.nome,
          phone_number: item.cliente.telefone,
          source: `migracao_${sistema}`,
          source_metadata: { [`${sistema}_ref`]: item.cliente.origem_ref ?? item.origem_ref },
        });
        contactId = novo.data?.id ?? novo.id;
      }
      if (!contactId) throw new Error("Contato não criado.");
      await apiClient.post(`/api/v1/clinica/migracao/itens/${encodeURIComponent(item.id)}/contato`, { contact_id: contactId });
    },
    onSuccess: () => {
      toast.success("Contato ligado.");
      fechar();
      void qc.invalidateQueries({ queryKey: CHAVE_MIGRACAO });
    },
    onError: (e) => setErro(mensagem(e)),
  });

  function fechar() {
    setTermo("");
    setErro(null);
    aoFechar();
  }

  return (
    <Dialog open={!!item} onOpenChange={(a) => !a && fechar()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Contato de {item?.cliente.nome}</DialogTitle>
          <DialogDescription>
            Celular no sistema de origem: {item?.cliente.telefone}. Escolha o contato certo no CRM ou crie um com o nome e
            o celular de lá.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-2">
          <Label htmlFor="busca-contato-migracao">Buscar no CRM</Label>
          <Input
            id="busca-contato-migracao"
            autoFocus
            placeholder="Nome, telefone ou e-mail"
            value={termo}
            onChange={(e) => setTermo(e.target.value)}
          />
          {busca.length >= 2 && (
            <ul className="max-h-60 divide-y overflow-y-auto rounded-md border">
              {isFetching && !achados ? (
                <li className="px-3 py-2 text-sm text-muted-foreground">Buscando…</li>
              ) : !achados || achados.length === 0 ? (
                <li className="px-3 py-2 text-sm text-muted-foreground">Ninguém encontrado.</li>
              ) : (
                achados.map((c) => (
                  <li key={c.id}>
                    <button
                      type="button"
                      disabled={ligar.isPending}
                      onClick={() => ligar.mutate({ contactId: c.id })}
                      className="flex w-full flex-wrap justify-between gap-2 px-3 py-2 text-left text-sm hover:bg-muted focus-visible:bg-muted focus-visible:outline-none"
                    >
                      <span className="font-medium">{rotuloDoContato(c)}</span>
                      <span className="text-muted-foreground">{c.phone_number ?? ""}</span>
                    </button>
                  </li>
                ))
              )}
            </ul>
          )}
          {erro && <p className="text-sm text-error-fg">{erro}</p>}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={fechar}>
            Voltar
          </Button>
          <Button disabled={ligar.isPending} onClick={() => ligar.mutate({ criar: true })}>
            Criar contato novo
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
