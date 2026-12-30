"use client";
/**
 * Tela da Brevo: conectar com a chave de API, escolher onde o lead entra no funil,
 * quais listas trazem lead (e a tag de cada uma) e quais campos são nome e WhatsApp.
 * A Brevo continua sendo onde se fazem formulários, e-mails e automações.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";

import { showApiError } from "@/components/feedback/ApiErrorToast";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { usePipelineStages, usePipelines } from "@/hooks/webhooks/useWebhookSources";
import { apiClient } from "@/lib/api/client";
import type { ConexaoDaTela, ListaDaTela } from "@/lib/email-marketing/conexao-server";
import type { AcaoDeSincronizacao } from "@/lib/email-marketing/schemas";

const ROTA = "/api/v1/integrations/email-marketing/brevo";
const CHAVE = ["integrations", "brevo"] as const;
const AUTO = "__auto__";

const STATUS: Record<ConexaoDaTela["status"], { rotulo: string; classe: string }> = {
  healthy: { rotulo: "Conectado", classe: "text-emerald-600 dark:text-emerald-400" },
  error: { rotulo: "A última consulta falhou — o CRM tenta de novo sozinho", classe: "text-amber-600 dark:text-amber-400" },
  invalid: { rotulo: "Chave recusada pela Brevo — conecte de novo", classe: "text-destructive" },
};

function quando(iso: string | null, vazio: string): string {
  if (!iso) return vazio;
  return new Date(iso).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
}

function Conectar({ trocando, onCancelar }: { trocando: boolean; onCancelar?: () => void }) {
  const qc = useQueryClient();
  const [chave, setChave] = useState("");
  const conectar = useMutation({
    mutationFn: async () =>
      (await apiClient.post<{ data: { conexao: ConexaoDaTela; motivo_sem_aviso: string | null } }>(ROTA, { chave: chave.trim() })).data,
    onSuccess: (r) => {
      qc.setQueryData(CHAVE, r.conexao);
      setChave("");
      onCancelar?.();
      toast.success("Brevo conectada. Agora escolha as listas e onde o lead entra.");
      if (r.motivo_sem_aviso) {
        toast.warning(`O aviso em tempo real não foi criado (${r.motivo_sem_aviso}). O CRM consulta a Brevo a cada 10 minutos.`);
      }
    },
    onError: showApiError,
  });

  return (
    <Card className="flex flex-col gap-4 p-5">
      <div>
        <h2 className="font-medium">{trocando ? "Trocar a chave de API" : "Conectar a Brevo"}</h2>
        <ol className="mt-2 list-decimal space-y-1 pl-5 text-sm text-muted-foreground">
          <li>Na Brevo, clique no seu nome (canto superior direito) e abra <strong>SMTP e API</strong>.</li>
          <li>Na aba <strong>Chaves de API</strong>, clique em <strong>Gerar nova chave</strong> e dê o nome &ldquo;CRM&rdquo;.</li>
          <li>Copie a chave (a Brevo só mostra uma vez) e cole abaixo.</li>
        </ol>
      </div>
      <form
        className="flex flex-col gap-2 sm:flex-row"
        onSubmit={(e) => {
          e.preventDefault();
          if (chave.trim().length >= 20) conectar.mutate();
        }}
      >
        <Input
          type="password"
          autoComplete="off"
          aria-label="Chave de API da Brevo"
          placeholder="xkeysib-…"
          value={chave}
          onChange={(e) => setChave(e.target.value)}
          className="font-mono"
        />
        <Button type="submit" disabled={chave.trim().length < 20 || conectar.isPending}>
          {conectar.isPending ? "Conferindo na Brevo…" : trocando ? "Trocar chave" : "Conectar"}
        </Button>
        {onCancelar && (
          <Button type="button" variant="ghost" onClick={onCancelar}>
            Cancelar
          </Button>
        )}
      </form>
      <p className="text-xs text-muted-foreground">
        A chave é conferida na Brevo antes de ser guardada, e fica cifrada. Depois de salva, ninguém a vê de novo, nem nesta tela.
      </p>
    </Card>
  );
}

interface Rascunho {
  pipeline_id: string | null;
  stage_id: string | null;
  campo_nome: string | null;
  campo_telefone: string | null;
  listas: ListaDaTela[];
}

const rascunhoDe = (c: ConexaoDaTela): Rascunho => ({
  pipeline_id: c.pipeline_id,
  stage_id: c.stage_id,
  campo_nome: c.campo_nome,
  campo_telefone: c.campo_telefone,
  listas: c.listas,
});

function Configuracao({ conexao, canWrite }: { conexao: ConexaoDaTela; canWrite: boolean }) {
  const qc = useQueryClient();
  const [r, setR] = useState<Rascunho>(() => rascunhoDe(conexao));
  const mudou = JSON.stringify(r) !== JSON.stringify(rascunhoDe(conexao));

  const pipelines = usePipelines();
  const etapas = usePipelineStages(r.pipeline_id);
  const atributos = useQuery({
    queryKey: [...CHAVE, "atributos"],
    queryFn: async () => (await apiClient.get<{ data: { nome: string; tipo: string | null }[] }>(`${ROTA}/atributos`)).data,
    enabled: canWrite && conexao.status !== "invalid",
    staleTime: 5 * 60_000,
  });

  const salvar = useMutation({
    mutationFn: async () =>
      (
        await apiClient.put<{ data: ConexaoDaTela }>(ROTA, {
          ...r,
          listas: r.listas.map((l) => ({ lista_externa_id: l.lista_externa_id, ativa: l.ativa, tag: l.tag.trim() })),
        })
      ).data,
    onSuccess: (c) => {
      qc.setQueryData(CHAVE, c);
      setR(rascunhoDe(c));
      toast.success("Configuração salva. Quem entrar nas listas ligadas vira lead.");
    },
    onError: showApiError,
  });
  const atualizarListas = useMutation({
    mutationFn: async () =>
      (await apiClient.post<{ data: { conexao: ConexaoDaTela } }>(`${ROTA}/sincronizar`, { acao: "atualizar_listas" satisfies AcaoDeSincronizacao })).data,
    onSuccess: (d) => {
      qc.setQueryData(CHAVE, d.conexao);
      toast.success("Listas atualizadas.");
    },
    onError: showApiError,
  });

  const ativas = r.listas.filter((l) => l.ativa).length;
  const tagVazia = r.listas.some((l) => !l.tag.trim());
  const faltaFunil = ativas > 0 && !r.stage_id;
  const nomes = atributos.data ?? [];

  const setLista = (id: number, patch: Partial<ListaDaTela>) =>
    setR((v) => ({ ...v, listas: v.listas.map((l) => (l.lista_externa_id === id ? { ...l, ...patch } : l)) }));

  return (
    <div className="flex flex-col gap-4">
      <Card className="flex flex-col gap-4 p-5">
        <div>
          <h2 className="font-medium">Onde o lead entra</h2>
          <p className="text-sm text-muted-foreground">
            Quem entrar numa lista ligada vira lead neste funil e etapa. Se a pessoa já é lead aberto neste funil, ela só ganha a tag.
          </p>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="grid gap-1.5">
            <Label>Funil</Label>
            <Select
              disabled={!canWrite}
              value={r.pipeline_id ?? undefined}
              onValueChange={(v) => setR((x) => ({ ...x, pipeline_id: v, stage_id: null }))}
            >
              <SelectTrigger>
                <SelectValue placeholder="Escolha o funil" />
              </SelectTrigger>
              <SelectContent>
                {(pipelines.data?.data ?? []).map((p) => (
                  <SelectItem key={p.id} value={p.id}>
                    {p.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="grid gap-1.5">
            <Label>Etapa</Label>
            <Select
              disabled={!canWrite || !r.pipeline_id}
              value={r.stage_id ?? undefined}
              onValueChange={(v) => setR((x) => ({ ...x, stage_id: v }))}
            >
              <SelectTrigger>
                <SelectValue placeholder={r.pipeline_id ? "Escolha a etapa" : "Escolha o funil antes"} />
              </SelectTrigger>
              <SelectContent>
                {[...(etapas.data?.data.stages ?? [])]
                  .sort((a, b) => a.position - b.position)
                  .map((s) => (
                    <SelectItem key={s.id} value={s.id}>
                      {s.name}
                    </SelectItem>
                  ))}
              </SelectContent>
            </Select>
          </div>
        </div>
      </Card>

      <Card className="flex flex-col gap-4 p-5">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <h2 className="font-medium">Listas que trazem lead</h2>
            <p className="text-sm text-muted-foreground">
              Ligue as listas dos seus formulários. Cada lista dá uma tag ao lead, e ela aparece no filtro de tags do funil.
            </p>
          </div>
          {canWrite && (
            <Button variant="outline" size="sm" disabled={atualizarListas.isPending} onClick={() => atualizarListas.mutate()}>
              {atualizarListas.isPending ? "Lendo…" : "Atualizar listas"}
            </Button>
          )}
        </div>
        {r.listas.length === 0 ? (
          <p className="text-sm text-muted-foreground">Nenhuma lista na conta. Crie a lista na Brevo e clique em &ldquo;Atualizar listas&rdquo;.</p>
        ) : (
          <ul className="divide-y rounded-md border">
            {r.listas.map((l) => (
              <li key={l.lista_externa_id} className="grid items-center gap-3 p-3 sm:grid-cols-[auto_1fr_minmax(0,16rem)]">
                <Switch
                  checked={l.ativa}
                  disabled={!canWrite}
                  aria-label={`Trazer lead da lista ${l.nome}`}
                  onCheckedChange={(v) => setLista(l.lista_externa_id, { ativa: v })}
                />
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium">{l.nome}</p>
                  <p className="text-xs text-muted-foreground">
                    {l.inscritos === null ? "" : `${l.inscritos} contato${l.inscritos === 1 ? "" : "s"} · `}nº {l.lista_externa_id}
                  </p>
                </div>
                <Input
                  aria-label={`Tag da lista ${l.nome}`}
                  disabled={!canWrite}
                  maxLength={60}
                  value={l.tag}
                  onChange={(e) => setLista(l.lista_externa_id, { tag: e.target.value })}
                  placeholder="Tag no CRM"
                />
              </li>
            ))}
          </ul>
        )}
      </Card>

      <Card className="flex flex-col gap-4 p-5">
        <div>
          <h2 className="font-medium">Campos do formulário</h2>
          <p className="text-sm text-muted-foreground">
            Qual campo da Brevo guarda o nome e qual guarda o WhatsApp. Com WhatsApp, o lead aparece também no atendimento; sem ele, o lead entra só com e-mail.
          </p>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          {(
            [
              ["campo_nome", "Nome", "Automático (NOME ou FIRSTNAME + SOBRENOME)"],
              ["campo_telefone", "WhatsApp", "Automático (WHATSAPP ou SMS)"],
            ] as const
          ).map(([campo, rotulo, auto]) => (
            <div key={campo} className="grid gap-1.5">
              <Label>{rotulo}</Label>
              <Select
                disabled={!canWrite}
                value={r[campo] ?? AUTO}
                onValueChange={(v) => setR((x) => ({ ...x, [campo]: v === AUTO ? null : v }))}
              >
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={AUTO}>{auto}</SelectItem>
                  {r[campo] && !nomes.some((a) => a.nome === r[campo]) && <SelectItem value={r[campo]!}>{r[campo]}</SelectItem>}
                  {nomes.map((a) => (
                    <SelectItem key={a.nome} value={a.nome}>
                      {a.nome}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          ))}
        </div>
        <p className="text-xs text-muted-foreground">
          Para medir o tráfego pago, crie na Brevo os campos UTM_SOURCE, UTM_CAMPAIGN, UTM_CONTENT e FBCLID e grave-os pelo formulário (campos ocultos). O CRM lê sozinho.
        </p>
      </Card>

      {canWrite && (
        <div className="sticky bottom-0 flex flex-wrap items-center justify-end gap-3 rounded-md border bg-background/95 p-3 backdrop-blur">
          {faltaFunil && <span className="text-sm text-destructive">Escolha o funil e a etapa para ligar uma lista.</span>}
          {tagVazia && <span className="text-sm text-destructive">Toda lista precisa de uma tag.</span>}
          <Button variant="ghost" disabled={!mudou || salvar.isPending} onClick={() => setR(rascunhoDe(conexao))}>
            Descartar
          </Button>
          <Button disabled={!mudou || faltaFunil || tagVazia || salvar.isPending} onClick={() => salvar.mutate()}>
            {salvar.isPending ? "Salvando…" : "Salvar configuração"}
          </Button>
        </div>
      )}
    </div>
  );
}

function Situacao({ conexao, canWrite, onTrocar }: { conexao: ConexaoDaTela; canWrite: boolean; onTrocar: () => void }) {
  const qc = useQueryClient();
  const [confirmar, setConfirmar] = useState<"sair" | "inicio" | null>(null);
  const s = STATUS[conexao.status];
  const st = conexao.last_sync_stats ?? {};
  const algumaAtiva = conexao.listas.some((l) => l.ativa);

  const sincronizar = useMutation({
    mutationFn: async (acao: AcaoDeSincronizacao) =>
      (await apiClient.post<{ data: { rodada: { ok: boolean; terminou: boolean; erro?: string; contagem: Record<string, number> }; conexao: ConexaoDaTela } }>(`${ROTA}/sincronizar`, { acao })).data,
    onSuccess: (d) => {
      qc.setQueryData(CHAVE, d.conexao);
      setConfirmar(null);
      if (!d.rodada.ok) toast.error(`A Brevo não respondeu: ${d.rodada.erro ?? "erro"}`);
      else
        toast.success(
          `${d.rodada.contagem.leads_criados ?? 0} lead(s) novo(s), ${d.rodada.contagem.tags_aplicadas ?? 0} tag(s) aplicada(s).` +
            (d.rodada.terminou ? "" : " Ainda há contatos: o CRM continua sozinho a cada minuto."),
        );
    },
    onError: showApiError,
  });
  const sair = useMutation({
    mutationFn: async () => apiClient.delete(ROTA),
    onSuccess: () => {
      qc.setQueryData(CHAVE, null);
      setConfirmar(null);
      toast.success("Brevo desconectada. Os leads que já entraram continuam no CRM.");
    },
    onError: showApiError,
  });

  return (
    <Card className="flex flex-col gap-4 p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className={`font-medium ${s.classe}`}>{s.rotulo}</p>
          <p className="text-sm text-muted-foreground">
            {conexao.conta_nome ?? "Conta Brevo"}
            {conexao.conta_email && ` · ${conexao.conta_email}`}
            {conexao.credential_last4 && ` · chave ••••${conexao.credential_last4}`}
          </p>
          {conexao.last_error && conexao.status !== "healthy" && <p className="mt-1 text-sm text-destructive">{conexao.last_error}</p>}
        </div>
        {canWrite && (
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" size="sm" disabled={!algumaAtiva || sincronizar.isPending} onClick={() => sincronizar.mutate("agora")}>
              {sincronizar.isPending ? "Buscando…" : "Buscar agora"}
            </Button>
            <Button variant="outline" size="sm" onClick={onTrocar}>
              Trocar chave
            </Button>
            <Button variant="ghost" size="sm" className="text-destructive" onClick={() => setConfirmar("sair")}>
              Desconectar
            </Button>
          </div>
        )}
      </div>

      <dl className="grid gap-3 text-sm sm:grid-cols-4">
        <div>
          <dt className="text-muted-foreground">Última busca</dt>
          <dd>{quando(conexao.last_sync_at, "ainda não")}</dd>
        </div>
        <div>
          <dt className="text-muted-foreground">Na última busca</dt>
          <dd>
            {st.leads_criados ?? 0} lead(s) novo(s) · {st.tags_aplicadas ?? 0} tag(s)
          </dd>
        </div>
        <div>
          <dt className="text-muted-foreground">Contatos da Brevo no CRM</dt>
          <dd>{conexao.contatos_vinculados}</dd>
        </div>
        <div>
          <dt className="text-muted-foreground">Aviso em tempo real</dt>
          <dd>{conexao.aviso_em_tempo_real ? "Ligado (lead entra em até 1 minuto)" : "Desligado (o CRM busca a cada 10 minutos)"}</dd>
        </div>
      </dl>

      {canWrite && algumaAtiva && (
        <p className="text-sm text-muted-foreground">
          O CRM traz quem entrar nas listas a partir da conexão ({quando(conexao.cursor_em, "início")}).{" "}
          <button type="button" className="font-medium text-foreground underline underline-offset-2" onClick={() => setConfirmar("inicio")}>
            Importar também quem já estava nas listas
          </button>
        </p>
      )}

      <AlertDialog open={confirmar !== null} onOpenChange={(o) => !o && setConfirmar(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{confirmar === "sair" ? "Desconectar a Brevo?" : "Importar quem já estava nas listas?"}</AlertDialogTitle>
            <AlertDialogDescription>
              {confirmar === "sair"
                ? "Os leads deixam de entrar pela Brevo e o aviso em tempo real é apagado lá. Os contatos e leads que já entraram continuam no CRM."
                : "Todo contato que já está nas listas ligadas vira lead no funil escolhido, com a tag da lista. Quem já é lead aberto só ganha a tag. Listas grandes entram aos poucos, a cada minuto."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancelar</AlertDialogCancel>
            <AlertDialogAction
              onClick={(e) => {
                e.preventDefault();
                if (confirmar === "sair") sair.mutate();
                else sincronizar.mutate("desde_o_inicio");
              }}
              disabled={sair.isPending || sincronizar.isPending}
            >
              {confirmar === "sair" ? "Desconectar" : "Importar"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Card>
  );
}

export function ConexaoBrevo({ initialData, canWrite }: { initialData: ConexaoDaTela | null; canWrite: boolean }) {
  const { data: conexao } = useQuery({
    queryKey: CHAVE,
    queryFn: async () => (await apiClient.get<{ data: ConexaoDaTela | null }>(ROTA)).data,
    initialData,
    refetchInterval: 30_000,
  });
  const [trocando, setTrocando] = useState(false);
  // Listas novas ("Atualizar listas") recomeçam o rascunho da configuração.
  const chaveDaConfig = conexao ? `${conexao.id}:${conexao.listas.map((l) => l.lista_externa_id).join(",")}` : "nenhuma";

  if (!conexao) {
    return canWrite ? (
      <Conectar trocando={false} />
    ) : (
      <Card className="p-5 text-sm text-muted-foreground">A Brevo ainda não está conectada. Peça ao dono da conta para conectar.</Card>
    );
  }
  return (
    <div className="flex flex-col gap-4">
      {trocando || conexao.status === "invalid" ? (
        canWrite && <Conectar trocando onCancelar={conexao.status === "invalid" ? undefined : () => setTrocando(false)} />
      ) : null}
      <Situacao conexao={conexao} canWrite={canWrite} onTrocar={() => setTrocando(true)} />
      <Configuracao key={chaveDaConfig} conexao={conexao} canWrite={canWrite} />
    </div>
  );
}
