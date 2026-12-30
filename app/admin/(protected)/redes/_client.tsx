"use client";
/**
 * Redes de franquia (ADR-0004; migrations 0252 e 0254): o admin da plataforma
 * cria a rede e põe/tira franqueados a qualquer momento.
 *
 * A CENTRAL (franqueadora) é, por padrão, uma EMPRESA À PARTE — prática de
 * mercado: estoque, equipe e custo próprios, separados de qualquer loja. A tela
 * oferece "Criar central nova" como caminho recomendado e mantém "usar empresa
 * existente" para a rede pequena em que uma clínica própria abastece as outras.
 * "Trocar central" muda a franqueadora de uma rede (pedido em andamento trava).
 *
 * Tirar não apaga nada (a participação fica com data de saída). "Mover" traz uma
 * empresa de outra rede numa transação só.
 */
import { useMemo, useState } from "react";
import { toast } from "sonner";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { copyToClipboard } from "@/lib/clipboard";
import { useAcaoRede, useAdminRedes, type ConviteDaCentral, type ResultadoDaCentral } from "@/hooks/useAdminRedes";
import {
  useAcessosFinanceiroRede,
  useAlterarAcessoFinanceiroRede,
  useDarPerfilFinanceiro,
  usePerfilFinanceiroRede,
  useTirarPerfilFinanceiro,
} from "@/hooks/useAdminRedeFinanceiro";
import type { OrgParaRede, RedeAdmin } from "@/lib/rede";
import { Buildings, Copy, CurrencyDollar, Plus, ShieldCheck, Storefront, Warning } from "@/lib/ui/icons";

const erroDe = (e: unknown, padrao: string) => (e instanceof Error ? e.message : padrao);
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function RedesClient() {
  const { data, isLoading, isError, error } = useAdminRedes();
  const [criando, setCriando] = useState(false);
  const [convite, setConvite] = useState<ConviteDaCentral | null>(null);

  return (
    <div className="space-y-6">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Redes de franquia</h1>
          <p className="mt-1 max-w-2xl text-sm text-muted-foreground">
            Cada rede tem uma central (a franqueadora) e os franqueados. A central recebe os pedidos de reposição das lojas
            e envia os produtos do estoque dela. O recomendado é a central ser uma empresa própria da franqueadora, separada
            das lojas. Cada empresa continua com os próprios dados: estar na rede não dá acesso aos dados de outra loja.
          </p>
        </div>
        <Button size="sm" onClick={() => setCriando(true)} disabled={!data}>
          <Plus size={16} aria-hidden />
          Nova rede
        </Button>
      </div>

      {isError ? (
        <p className="rounded-md border border-destructive/30 bg-destructive/5 p-4 text-sm text-destructive">
          Falha ao carregar as redes{error instanceof Error ? `: ${error.message}` : "."}
        </p>
      ) : isLoading || !data ? (
        <div className="space-y-3">
          <Skeleton className="h-28 w-full" />
          <Skeleton className="h-28 w-full" />
        </div>
      ) : data.redes.length === 0 ? (
        <Card className="flex flex-col items-center gap-2 p-10 text-center">
          <Storefront size={28} className="text-muted-foreground/60" aria-hidden />
          <p className="text-sm font-medium">Nenhuma rede cadastrada</p>
          <p className="text-xs text-muted-foreground">Crie a rede junto com a central da franqueadora.</p>
        </Card>
      ) : (
        <div className="space-y-4">
          {data.redes.map((r) => (
            <CartaoDaRede key={r.id} rede={r} orgs={data.orgs} redes={data.redes} onConvite={setConvite} />
          ))}
        </div>
      )}

      {criando && data ? (
        <DialogoNovaRede orgs={data.orgs} onClose={() => setCriando(false)} onConvite={setConvite} />
      ) : null}
      {convite ? <DialogoConvite convite={convite} onClose={() => setConvite(null)} /> : null}
    </div>
  );
}

/** Sinais que evitam escolher a empresa errada (ex.: cadastro duplicado sem ninguém). */
function SinaisDaEmpresa({ org }: { org: OrgParaRede | undefined }) {
  if (!org) return null;
  return (
    <span className="inline-flex flex-wrap items-center gap-1">
      {!org.ativa ? <Badge variant="error">suspensa — tire da rede</Badge> : null}
      {org.central_propria ? <Badge variant="info">central própria</Badge> : null}
      {org.estoque ? <Badge variant="success">estoque ligado</Badge> : <Badge variant="warning">sem estoque</Badge>}
      {org.usuarios === 0 ? (
        <Badge variant="warning">sem usuários</Badge>
      ) : (
        <Badge variant="neutral">
          {org.usuarios} usuário{org.usuarios === 1 ? "" : "s"}
        </Badge>
      )}
    </span>
  );
}

function AvisosDaEscolha({ org, papel }: { org: OrgParaRede | undefined; papel: "central" | "loja" }) {
  if (!org) return null;
  const avisos: string[] = [];
  if (!org.estoque) {
    avisos.push(
      papel === "central"
        ? "Esta empresa está sem o módulo de estoque: ela não vai conseguir atender pedidos até o estoque ser ligado."
        : "Esta empresa está sem o módulo de estoque: a aba \"Pedidos da rede\" não aparece para ela até o estoque ser ligado.",
    );
  }
  if (org.usuarios === 0) {
    avisos.push("Ninguém usa esta empresa (0 usuários). Confira se não é um cadastro duplicado de outra com nome parecido.");
  }
  if (avisos.length === 0) return null;
  return (
    <div className="space-y-1 rounded-md border border-amber-500/40 bg-amber-500/10 p-3 text-sm">
      {avisos.map((a) => (
        <p key={a} className="flex gap-2">
          <Warning size={16} className="mt-0.5 shrink-0 text-amber-600" aria-hidden />
          {a}
        </p>
      ))}
    </div>
  );
}

function CartaoDaRede({
  rede,
  orgs,
  redes,
  onConvite,
}: {
  rede: RedeAdmin;
  orgs: OrgParaRede[];
  redes: RedeAdmin[];
  onConvite: (c: ConviteDaCentral) => void;
}) {
  const acao = useAcaoRede();
  const [incluindo, setIncluindo] = useState(false);
  const [renomeando, setRenomeando] = useState(false);
  const [trocando, setTrocando] = useState(false);
  const [tirando, setTirando] = useState<{ id: string; nome: string } | null>(null);
  const porId = useMemo(() => new Map(orgs.map((o) => [o.id, o])), [orgs]);
  const central = rede.central ? porId.get(rede.central.organization_id) : undefined;

  return (
    <Card className="p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <h2 className="text-lg font-semibold">{rede.nome}</h2>
          <p className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
            <span>
              Central: <span className="font-medium text-foreground">{rede.central?.nome ?? "—"}</span>
            </span>
            <SinaisDaEmpresa org={central} />
            <span>
              · {rede.franqueados.length} franqueado{rede.franqueados.length === 1 ? "" : "s"}
            </span>
          </p>
          {central && !central.central_propria ? (
            <p className="text-xs text-muted-foreground">
              A central desta rede é uma das empresas que atendem. Para separar o estoque da franqueadora, use{" "}
              <span className="font-medium">Trocar central → Criar central nova</span>.
            </p>
          ) : null}
        </div>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="ghost" onClick={() => setRenomeando(true)}>
            Renomear
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setTrocando(true)}>
            Trocar central
          </Button>
          <Button size="sm" variant="outline" onClick={() => setIncluindo(true)}>
            <Plus size={14} aria-hidden />
            Adicionar franqueado
          </Button>
        </div>
      </div>

      {rede.franqueados.length === 0 ? (
        <p className="mt-4 text-sm text-muted-foreground">Nenhum franqueado ainda.</p>
      ) : (
        <ul className="mt-4 divide-y divide-border rounded-md border border-border">
          {rede.franqueados.map((f) => (
            <li key={f.organization_id} className="flex items-center justify-between gap-3 px-4 py-2.5">
              <div className="min-w-0 space-y-1">
                <p className="truncate text-sm font-medium">{f.nome}</p>
                <p className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                  <span>na rede desde {new Date(f.desde).toLocaleDateString("pt-BR")}</span>
                  <SinaisDaEmpresa org={porId.get(f.organization_id)} />
                </p>
              </div>
              <Button
                size="sm"
                variant="ghost"
                disabled={acao.isPending}
                onClick={() => setTirando({ id: f.organization_id, nome: f.nome })}
              >
                Tirar da rede
              </Button>
            </li>
          ))}
        </ul>
      )}

      <PerfilFinanceiro rede={rede} />
      <AcessoFinanceiro rede={rede} />

      {incluindo ? <DialogoIncluir rede={rede} orgs={orgs} redes={redes} onClose={() => setIncluindo(false)} /> : null}
      {renomeando ? <DialogoRenomear rede={rede} onClose={() => setRenomeando(false)} /> : null}
      {trocando ? (
        <DialogoTrocarCentral rede={rede} orgs={orgs} onClose={() => setTrocando(false)} onConvite={onConvite} />
      ) : null}
      {tirando ? (
        <Dialog open onOpenChange={(o) => !o && setTirando(null)}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Tirar {tirando.nome} da rede?</DialogTitle>
              <DialogDescription>
                A loja deixa de pedir à central de {rede.nome}. Nada é apagado: os pedidos antigos continuam no histórico das
                duas. Se houver pedido em andamento, conclua ou cancele antes.
              </DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button variant="ghost" onClick={() => setTirando(null)}>
                Voltar
              </Button>
              <Button
                variant="destructive"
                disabled={acao.isPending}
                onClick={() =>
                  acao.mutate(
                    { tipo: "tirar", redeId: rede.id, orgId: tirando.id },
                    {
                      onSuccess: () => {
                        toast.success(`${tirando.nome} saiu da rede`);
                        setTirando(null);
                      },
                      onError: (e) => toast.error(erroDe(e, "Não foi possível tirar da rede.")),
                    },
                  )
                }
              >
                Tirar da rede
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      ) : null}
    </Card>
  );
}

function SeletorDeEmpresa({
  orgs,
  valor,
  onChange,
  filtro,
}: {
  orgs: OrgParaRede[];
  valor: string;
  onChange: (id: string) => void;
  filtro: (o: OrgParaRede) => boolean;
}) {
  const [busca, setBusca] = useState("");
  const opcoes = useMemo(() => {
    const b = busca.trim().toLowerCase();
    // Só empresas ativas: suspensa/arquivada costuma ser cadastro duplicado ou desativado.
    return orgs
      .filter((o) => o.ativa)
      .filter(filtro)
      .filter((o) => !b || o.nome.toLowerCase().includes(b))
      .slice(0, 100);
  }, [orgs, filtro, busca]);
  return (
    <div className="space-y-2">
      <Input placeholder="Buscar empresa pelo nome" value={busca} onChange={(e) => setBusca(e.target.value)} />
      <Select value={valor} onValueChange={onChange}>
        <SelectTrigger>
          <SelectValue placeholder="Escolha a empresa" />
        </SelectTrigger>
        <SelectContent>
          {opcoes.length === 0 ? (
            <div className="px-2 py-1.5 text-sm text-muted-foreground">Nenhuma empresa encontrada</div>
          ) : (
            opcoes.map((o) => (
              <SelectItem key={o.id} value={o.id}>
                {o.nome}
                <span className="ml-2 text-xs text-muted-foreground">
                  {o.estoque ? "estoque ligado" : "sem estoque"} · {o.usuarios} usuário{o.usuarios === 1 ? "" : "s"}
                </span>
              </SelectItem>
            ))
          )}
        </SelectContent>
      </Select>
    </div>
  );
}

type ModoCentral = "nova" | "existente";

/** Escolha da central: criar uma empresa nova (recomendado) ou usar uma existente. */
function EscolhaDaCentral({
  modo,
  onModo,
  nomeCentral,
  onNomeCentral,
  email,
  onEmail,
  orgs,
  org,
  onOrg,
  filtro,
}: {
  modo: ModoCentral;
  onModo: (m: ModoCentral) => void;
  nomeCentral: string;
  onNomeCentral: (v: string) => void;
  email: string;
  onEmail: (v: string) => void;
  orgs: OrgParaRede[];
  org: string;
  onOrg: (id: string) => void;
  filtro: (o: OrgParaRede) => boolean;
}) {
  const escolhida = orgs.find((o) => o.id === org);
  return (
    <div className="space-y-3">
      <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label="Central da rede">
        {(
          [
            { v: "nova", titulo: "Criar central nova", sub: "Empresa própria da franqueadora (recomendado)" },
            { v: "existente", titulo: "Usar empresa existente", sub: "Ex.: clínica própria que abastece as outras" },
          ] as const
        ).map((o) => (
          <button
            key={o.v}
            type="button"
            role="radio"
            aria-checked={modo === o.v}
            onClick={() => onModo(o.v)}
            className={`rounded-md border p-3 text-left text-sm transition-colors ${
              modo === o.v ? "border-accent bg-accent-soft" : "border-border hover:bg-surface-elevated"
            }`}
          >
            <span className="block font-medium">{o.titulo}</span>
            <span className="block text-xs text-muted-foreground">{o.sub}</span>
          </button>
        ))}
      </div>

      {modo === "nova" ? (
        <div className="space-y-3">
          <div className="space-y-1.5">
            <Label htmlFor="central-nome">Nome da central</Label>
            <Input
              id="central-nome"
              value={nomeCentral}
              onChange={(e) => onNomeCentral(e.target.value)}
              placeholder="Ex.: Central RevitaFio"
              maxLength={120}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="central-email">E-mail do responsável (opcional)</Label>
            <Input
              id="central-email"
              type="email"
              value={email}
              onChange={(e) => onEmail(e.target.value)}
              placeholder="quem vai operar a central"
            />
            <p className="text-xs text-muted-foreground">
              Recebe convite de administrador da central. A empresa nasce com o estoque ligado e sem agenda ou WhatsApp para
              configurar.
            </p>
          </div>
        </div>
      ) : (
        <div className="space-y-2">
          <SeletorDeEmpresa orgs={orgs} valor={org} onChange={onOrg} filtro={filtro} />
          <AvisosDaEscolha org={escolhida} papel="central" />
        </div>
      )}
    </div>
  );
}

function useEscolhaDaCentral(nomeInicial = "") {
  const [modo, setModo] = useState<ModoCentral>("nova");
  const [nomeCentral, setNomeCentral] = useState(nomeInicial);
  const [email, setEmail] = useState("");
  const [org, setOrg] = useState("");
  const emailOk = email.trim() === "" || EMAIL.test(email.trim());
  const pronta = modo === "nova" ? nomeCentral.trim().length >= 2 && emailOk : Boolean(org);
  const novaCentral = () => ({
    nome: nomeCentral.trim(),
    ...(email.trim() ? { responsavel_email: email.trim() } : {}),
  });
  return { modo, setModo, nomeCentral, setNomeCentral, email, setEmail, org, setOrg, emailOk, pronta, novaCentral };
}

function aoCriarCentral(r: ResultadoDaCentral | null, onConvite: (c: ConviteDaCentral) => void) {
  if (r?.convite) onConvite(r.convite);
}

function DialogoNovaRede({
  orgs,
  onClose,
  onConvite,
}: {
  orgs: OrgParaRede[];
  onClose: () => void;
  onConvite: (c: ConviteDaCentral) => void;
}) {
  const acao = useAcaoRede();
  const [nome, setNome] = useState("");
  const [nomeCentralTocado, setNomeCentralTocado] = useState(false);
  const c = useEscolhaDaCentral();
  const [erro, setErro] = useState<string | null>(null);
  const semRede = useMemo(() => (o: OrgParaRede) => o.rede_id === null, []);

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Nova rede de franquia</DialogTitle>
          <DialogDescription>A central é a franqueadora: é para ela que as lojas fazem os pedidos.</DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="rede-nome">Nome da rede</Label>
            <Input
              id="rede-nome"
              value={nome}
              onChange={(e) => {
                setNome(e.target.value);
                // Sugere o nome da central enquanto o admin não mexeu nele.
                if (!nomeCentralTocado) c.setNomeCentral(e.target.value.trim() ? `Central ${e.target.value.trim()}` : "");
              }}
              placeholder="Ex.: RevitaFio"
              maxLength={120}
            />
          </div>
          <EscolhaDaCentral
            modo={c.modo}
            onModo={c.setModo}
            nomeCentral={c.nomeCentral}
            onNomeCentral={(v) => {
              setNomeCentralTocado(true);
              c.setNomeCentral(v);
            }}
            email={c.email}
            onEmail={c.setEmail}
            orgs={orgs}
            org={c.org}
            onOrg={c.setOrg}
            filtro={semRede}
          />
          {c.modo === "existente" ? (
            <p className="text-xs text-muted-foreground">Só aparecem empresas que ainda não estão em nenhuma rede.</p>
          ) : null}
          {!c.emailOk ? <p className="text-sm text-destructive">E-mail inválido.</p> : null}
          {erro ? <p className="text-sm text-destructive">{erro}</p> : null}
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            Cancelar
          </Button>
          <Button
            disabled={acao.isPending || nome.trim().length < 2 || !c.pronta}
            onClick={() =>
              acao.mutate(
                {
                  tipo: "criar",
                  dados:
                    c.modo === "nova"
                      ? { nome: nome.trim(), nova_central: c.novaCentral() }
                      : { nome: nome.trim(), franqueadora_id: c.org },
                },
                {
                  onSuccess: (r) => {
                    toast.success(`Rede ${nome.trim()} criada`);
                    aoCriarCentral(r, onConvite);
                    onClose();
                  },
                  onError: (e) => setErro(erroDe(e, "Não foi possível criar a rede.")),
                },
              )
            }
          >
            Criar rede
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function DialogoTrocarCentral({
  rede,
  orgs,
  onClose,
  onConvite,
}: {
  rede: RedeAdmin;
  orgs: OrgParaRede[];
  onClose: () => void;
  onConvite: (c: ConviteDaCentral) => void;
}) {
  const acao = useAcaoRede();
  const c = useEscolhaDaCentral(`Central ${rede.nome.replace(/\s+franquia$/i, "")}`);
  const [antigaFica, setAntigaFica] = useState(true);
  const [erro, setErro] = useState<string | null>(null);
  // Livre, ou franqueada desta rede (promoção). Nunca a central atual.
  const elegivel = useMemo(
    () => (o: OrgParaRede) =>
      o.id !== rede.central?.organization_id && (o.rede_id === null || (o.rede_id === rede.id && o.papel === "franchisee")),
    [rede.id, rede.central?.organization_id],
  );

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Trocar a central de {rede.nome}</DialogTitle>
          <DialogDescription>
            Central atual: {rede.central?.nome ?? "—"}. A troca só é feita sem pedido de transferência em andamento.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <EscolhaDaCentral
            modo={c.modo}
            onModo={c.setModo}
            nomeCentral={c.nomeCentral}
            onNomeCentral={c.setNomeCentral}
            email={c.email}
            onEmail={c.setEmail}
            orgs={orgs}
            org={c.org}
            onOrg={c.setOrg}
            filtro={elegivel}
          />
          {rede.central ? (
            <label className="flex items-start gap-3 rounded-md border border-border p-3 text-sm">
              <Switch checked={antigaFica} onCheckedChange={setAntigaFica} aria-label="A central atual continua como franqueada" />
              <span>
                <span className="block font-medium">{rede.central.nome} continua na rede como franqueada</span>
                <span className="block text-xs text-muted-foreground">
                  Desligado, ela sai da rede (o histórico de pedidos fica).
                </span>
              </span>
            </label>
          ) : null}
          {!c.emailOk ? <p className="text-sm text-destructive">E-mail inválido.</p> : null}
          {erro ? <p className="text-sm text-destructive">{erro}</p> : null}
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            Cancelar
          </Button>
          <Button
            disabled={acao.isPending || !c.pronta}
            onClick={() =>
              acao.mutate(
                {
                  tipo: "trocar_central",
                  redeId: rede.id,
                  dados:
                    c.modo === "nova"
                      ? { nova_central: c.novaCentral(), antiga_vira_franqueada: antigaFica }
                      : { organization_id: c.org, antiga_vira_franqueada: antigaFica },
                },
                {
                  onSuccess: (r) => {
                    toast.success(`Central de ${rede.nome} trocada`);
                    aoCriarCentral(r, onConvite);
                    onClose();
                  },
                  onError: (e) => setErro(erroDe(e, "Não foi possível trocar a central.")),
                },
              )
            }
          >
            Trocar central
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function DialogoConvite({ convite, onClose }: { convite: ConviteDaCentral; onClose: () => void }) {
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Buildings size={18} aria-hidden />
            Central criada
          </DialogTitle>
          <DialogDescription>
            {convite.email_dispatched
              ? `Convite de administrador enviado para ${convite.email}.`
              : `Não foi possível enviar o e-mail para ${convite.email}. Mande o link abaixo por outro canal.`}{" "}
            O link vale até {new Date(convite.expires_at).toLocaleDateString("pt-BR")}.
          </DialogDescription>
        </DialogHeader>
        <div className="flex gap-2">
          <Input readOnly value={convite.accept_url} onFocus={(e) => e.currentTarget.select()} />
          <Button
            variant="outline"
            onClick={() =>
              void copyToClipboard(convite.accept_url).then((ok) =>
                ok ? toast.success("Link copiado") : toast.error("Não foi possível copiar. Selecione e copie o link."),
              )
            }
          >
            <Copy size={16} aria-hidden />
            Copiar
          </Button>
        </div>
        <DialogFooter>
          <Button onClick={onClose}>Pronto</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function DialogoIncluir({ rede, orgs, redes, onClose }: { rede: RedeAdmin; orgs: OrgParaRede[]; redes: RedeAdmin[]; onClose: () => void }) {
  const acao = useAcaoRede();
  const [org, setOrg] = useState("");
  const [erro, setErro] = useState<string | null>(null);
  // Fora desta rede e não central de outra (a central não sai da própria rede).
  const elegivel = useMemo(() => (o: OrgParaRede) => o.rede_id !== rede.id && o.papel !== "franchisor", [rede.id]);
  const escolhida = orgs.find((o) => o.id === org);
  const redeAtual = escolhida?.rede_id ? redes.find((r) => r.id === escolhida.rede_id) : undefined;

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Adicionar franqueado a {rede.nome}</DialogTitle>
          <DialogDescription>A loja passa a pedir produtos à central {rede.central?.nome ?? ""}.</DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <SeletorDeEmpresa orgs={orgs} valor={org} onChange={setOrg} filtro={elegivel} />
          <AvisosDaEscolha org={escolhida} papel="loja" />
          {redeAtual ? (
            <p className="rounded-md border border-amber-500/40 bg-amber-500/10 p-3 text-sm">
              Esta empresa hoje está em <Badge variant="warning">{redeAtual.nome}</Badge>. Ao confirmar, ela sai de lá e entra aqui.
            </p>
          ) : null}
          {erro ? <p className="text-sm text-destructive">{erro}</p> : null}
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            Cancelar
          </Button>
          <Button
            disabled={acao.isPending || !org}
            onClick={() =>
              acao.mutate(
                { tipo: "incluir", redeId: rede.id, orgId: org, mover: Boolean(redeAtual) },
                {
                  onSuccess: () => {
                    toast.success(`${escolhida?.nome ?? "Empresa"} agora faz parte de ${rede.nome}`);
                    onClose();
                  },
                  onError: (e) => setErro(erroDe(e, "Não foi possível adicionar.")),
                },
              )
            }
          >
            {redeAtual ? "Mover para esta rede" : "Adicionar"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function DialogoRenomear({ rede, onClose }: { rede: RedeAdmin; onClose: () => void }) {
  const acao = useAcaoRede();
  const [nome, setNome] = useState(rede.nome);
  const [erro, setErro] = useState<string | null>(null);
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Renomear rede</DialogTitle>
        </DialogHeader>
        <Input value={nome} onChange={(e) => setNome(e.target.value)} maxLength={120} />
        {erro ? <p className="text-sm text-destructive">{erro}</p> : null}
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            Cancelar
          </Button>
          <Button
            disabled={acao.isPending || nome.trim().length < 2 || nome.trim() === rede.nome}
            onClick={() =>
              acao.mutate(
                { tipo: "renomear", redeId: rede.id, nome: nome.trim() },
                { onSuccess: onClose, onError: (e) => setErro(erroDe(e, "Não foi possível renomear.")) },
              )
            }
          >
            Salvar
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Quem vê o financeiro CONSOLIDADO da rede (migration 0281). Negado por padrão:
 * estar na rede não mostra os números das outras lojas. Só usuário ativo de
 * alguma empresa da rede pode receber; se deixar de ser, o acesso para de valer.
 */
/**
 * Perfil Financeiro da rede (migration 0282): conta EXCLUSIVA de quem cuida do
 * financeiro. Vê e opera o Financeiro e a Clínica de todas as unidades, mais o
 * consolidado; conversas, leads, campanhas e configurações ficam fechados.
 */
function PerfilFinanceiro({ rede }: { rede: RedeAdmin }) {
  const [aberto, setAberto] = useState(false);
  const [email, setEmail] = useState("");
  const [nome, setNome] = useState("");
  const [tirando, setTirando] = useState<{ id: string; email: string } | null>(null);
  const { data, isLoading, isError, error } = usePerfilFinanceiroRede(rede.id, aberto);
  const dar = useDarPerfilFinanceiro(rede.id);
  const tirar = useTirarPerfilFinanceiro(rede.id);
  const emailValido = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());

  return (
    <div className="mt-4 rounded-md border border-border">
      <button
        type="button"
        className="flex w-full items-center justify-between gap-2 px-4 py-2.5 text-left text-sm"
        onClick={() => setAberto((a) => !a)}
        aria-expanded={aberto}
      >
        <span className="flex items-center gap-2 font-medium">
          <ShieldCheck size={16} aria-hidden />
          Perfil Financeiro
        </span>
        <span className="text-xs text-muted-foreground">
          {aberto ? "fechar" : "acesso exclusivo ao Financeiro e à Clínica de toda a rede"}
        </span>
      </button>
      {aberto ? (
        <div className="space-y-3 border-t border-border px-4 py-3">
          {isError ? (
            <p className="text-sm text-destructive">{erroDe(error, "Falha ao carregar.")}</p>
          ) : isLoading || !data ? (
            <Skeleton className="h-16 w-full" />
          ) : data.length === 0 ? (
            <p className="text-sm text-muted-foreground">Ninguém tem o perfil nesta rede.</p>
          ) : (
            <ul className="divide-y divide-border">
              {data.map((p) => (
                <li key={p.user_id} className="flex items-center justify-between gap-3 py-2">
                  <div className="min-w-0">
                    <p className="truncate text-sm font-medium">{p.nome || p.email}</p>
                    <p className="truncate text-xs text-muted-foreground">
                      {p.nome ? `${p.email} · ` : ""}
                      {p.unidades === 1 ? "1 unidade" : `${p.unidades} unidades`}
                    </p>
                  </div>
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={tirar.isPending}
                    onClick={() => setTirando({ id: p.user_id, email: p.email })}
                  >
                    Tirar perfil
                  </Button>
                </li>
              ))}
            </ul>
          )}

          <div className="grid gap-2 sm:grid-cols-[1fr_1fr_auto]">
            <Input
              type="email"
              placeholder="E-mail da pessoa do financeiro"
              aria-label="E-mail da pessoa do financeiro"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
            <Input
              placeholder="Nome (opcional)"
              aria-label="Nome da pessoa do financeiro"
              value={nome}
              onChange={(e) => setNome(e.target.value)}
            />
            <Button
              size="sm"
              disabled={!emailValido || dar.isPending}
              onClick={() =>
                dar.mutate(
                  { email: email.trim(), nome: nome.trim() || undefined },
                  {
                    onSuccess: (r) => {
                      toast.success(
                        r.ja_tinha
                          ? "Esta pessoa já tinha o perfil nesta rede"
                          : r.conta_criada
                            ? `Perfil dado em ${r.unidades} unidade(s). Conta criada: a pessoa define a senha em "Esqueci minha senha".`
                            : `Perfil dado em ${r.unidades} unidade(s).`,
                      );
                      setEmail("");
                      setNome("");
                    },
                    onError: (e) => toast.error(erroDe(e, "Não foi possível dar o perfil.")),
                  },
                )
              }
            >
              Dar perfil
            </Button>
          </div>
          <p className="text-xs text-muted-foreground">
            A pessoa entra em todas as unidades desta rede (e nas que entrarem depois) com gestão do Financeiro e da
            Clínica, e vê o consolidado. Conversas, leads, campanhas e configurações ficam fechados para ela. O e-mail
            precisa ser exclusivo: conta que já tem outro papel no CRM é recusada. Primeiro acesso: na tela de login,
            &quot;Esqueci minha senha&quot; com este e-mail; depois, cadastrar a verificação em duas etapas (obrigatória).
          </p>
        </div>
      ) : null}

      <Dialog open={tirando !== null} onOpenChange={(o) => (o ? null : setTirando(null))}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Tirar o perfil Financeiro</DialogTitle>
            <DialogDescription>
              {tirando?.email} perde o acesso ao Financeiro, à Clínica e ao consolidado de todas as unidades desta rede.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setTirando(null)}>
              Cancelar
            </Button>
            <Button
              variant="destructive"
              disabled={tirar.isPending}
              onClick={() =>
                tirando &&
                tirar.mutate(tirando.id, {
                  onSuccess: () => {
                    toast.success(`Perfil de ${tirando.email} retirado`);
                    setTirando(null);
                  },
                  onError: (e) => toast.error(erroDe(e, "Não foi possível tirar o perfil.")),
                })
              }
            >
              Tirar perfil
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function AcessoFinanceiro({ rede }: { rede: RedeAdmin }) {
  const [aberto, setAberto] = useState(false);
  const [escolhido, setEscolhido] = useState("");
  const { data, isLoading, isError, error } = useAcessosFinanceiroRede(rede.id, aberto);
  const alterar = useAlterarAcessoFinanceiroRede(rede.id);
  const empresas = (e: Array<{ empresa: string; papel: string }>) => e.map((x) => `${x.empresa} (${x.papel})`).join(", ");

  return (
    <div className="mt-4 rounded-md border border-border">
      <button
        type="button"
        className="flex w-full items-center justify-between gap-2 px-4 py-2.5 text-left text-sm"
        onClick={() => setAberto((a) => !a)}
        aria-expanded={aberto}
      >
        <span className="flex items-center gap-2 font-medium">
          <CurrencyDollar size={16} aria-hidden />
          Financeiro consolidado
        </span>
        <span className="text-xs text-muted-foreground">{aberto ? "fechar" : "quem vê os números de todas as lojas"}</span>
      </button>
      {aberto ? (
        <div className="space-y-3 border-t border-border px-4 py-3">
          {isError ? (
            <p className="text-sm text-destructive">{erroDe(error, "Falha ao carregar.")}</p>
          ) : isLoading || !data ? (
            <Skeleton className="h-16 w-full" />
          ) : (
            <>
              {data.com_acesso.length === 0 ? (
                <p className="text-sm text-muted-foreground">Ninguém tem acesso ainda (além do admin da plataforma).</p>
              ) : (
                <ul className="divide-y divide-border">
                  {data.com_acesso.map((p) => (
                    <li key={p.user_id} className="flex items-center justify-between gap-3 py-2">
                      <div className="min-w-0">
                        <p className="truncate text-sm font-medium">{p.email}</p>
                        <p className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                          {p.ativo ? empresas(p.empresas) : <Badge variant="warning">não é mais usuário da rede — acesso sem efeito</Badge>}
                        </p>
                      </div>
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={alterar.isPending}
                        onClick={() =>
                          alterar.mutate(
                            { tipo: "tirar", userId: p.user_id },
                            {
                              onSuccess: () => toast.success(`Acesso de ${p.email} retirado`),
                              onError: (e) => toast.error(erroDe(e, "Não foi possível tirar o acesso.")),
                            },
                          )
                        }
                      >
                        Tirar acesso
                      </Button>
                    </li>
                  ))}
                </ul>
              )}
              {data.candidatos.length > 0 ? (
                <div className="flex flex-col gap-2 sm:flex-row">
                  <Select value={escolhido} onValueChange={setEscolhido}>
                    <SelectTrigger className="sm:flex-1">
                      <SelectValue placeholder="Dar acesso a…" />
                    </SelectTrigger>
                    <SelectContent>
                      {data.candidatos.map((c) => (
                        <SelectItem key={c.user_id} value={c.user_id}>
                          {c.email}
                          <span className="ml-2 text-xs text-muted-foreground">{empresas(c.empresas)}</span>
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <Button
                    size="sm"
                    disabled={!escolhido || alterar.isPending}
                    onClick={() =>
                      alterar.mutate(
                        { tipo: "dar", userId: escolhido },
                        {
                          onSuccess: () => {
                            toast.success("Acesso liberado");
                            setEscolhido("");
                          },
                          onError: (e) => toast.error(erroDe(e, "Não foi possível dar o acesso.")),
                        },
                      )
                    }
                  >
                    Dar acesso
                  </Button>
                </div>
              ) : null}
              <p className="text-xs text-muted-foreground">
                Quem tem acesso vê receita, despesa e resultado de todas as unidades em Financeiro → Consolidado da rede.
                Só usuários das empresas desta rede aparecem na lista.
              </p>
            </>
          )}
        </div>
      ) : null}
    </div>
  );
}
