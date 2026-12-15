"use client";
/**
 * Redes de franquia (ADR-0004, migration 0252): o admin da plataforma cria a rede
 * com a franqueadora (a CENTRAL) e põe/tira franqueados a qualquer momento.
 * Tirar não apaga nada (a participação fica com data de saída); pedido de
 * transferência em andamento trava a saída. "Mover" traz uma clínica de outra
 * rede numa transação só.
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
import { useAcaoRede, useAdminRedes } from "@/hooks/useAdminRedes";
import type { OrgParaRede, RedeAdmin } from "@/lib/rede";
import { Plus, Storefront } from "@/lib/ui/icons";

const erroDe = (e: unknown, padrao: string) => (e instanceof Error ? e.message : padrao);

export function RedesClient() {
  const { data, isLoading, isError, error } = useAdminRedes();
  const [criando, setCriando] = useState(false);

  return (
    <div className="space-y-6">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Redes de franquia</h1>
          <p className="mt-1 max-w-2xl text-sm text-muted-foreground">
            Cada rede tem uma franqueadora (a central) e os franqueados. A central recebe os pedidos de reposição das lojas e
            envia os produtos do estoque dela. A clínica continua com os próprios dados: estar na rede não dá acesso aos dados
            de outra loja.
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
          <p className="text-xs text-muted-foreground">Crie a rede escolhendo a clínica que é a franqueadora.</p>
        </Card>
      ) : (
        <div className="space-y-4">
          {data.redes.map((r) => (
            <CartaoDaRede key={r.id} rede={r} orgs={data.orgs} redes={data.redes} />
          ))}
        </div>
      )}

      {criando && data ? <DialogoNovaRede orgs={data.orgs} onClose={() => setCriando(false)} /> : null}
    </div>
  );
}

function CartaoDaRede({ rede, orgs, redes }: { rede: RedeAdmin; orgs: OrgParaRede[]; redes: RedeAdmin[] }) {
  const acao = useAcaoRede();
  const [incluindo, setIncluindo] = useState(false);
  const [renomeando, setRenomeando] = useState(false);
  const [tirando, setTirando] = useState<{ id: string; nome: string } | null>(null);

  return (
    <Card className="p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold">{rede.nome}</h2>
          <p className="text-sm text-muted-foreground">
            Central: <span className="font-medium text-foreground">{rede.central?.nome ?? "—"}</span> ·{" "}
            {rede.franqueados.length} franqueado{rede.franqueados.length === 1 ? "" : "s"}
          </p>
        </div>
        <div className="flex gap-2">
          <Button size="sm" variant="ghost" onClick={() => setRenomeando(true)}>
            Renomear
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
              <div className="min-w-0">
                <p className="truncate text-sm font-medium">{f.nome}</p>
                <p className="text-xs text-muted-foreground">na rede desde {new Date(f.desde).toLocaleDateString("pt-BR")}</p>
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

      {incluindo ? <DialogoIncluir rede={rede} orgs={orgs} redes={redes} onClose={() => setIncluindo(false)} /> : null}
      {renomeando ? <DialogoRenomear rede={rede} onClose={() => setRenomeando(false)} /> : null}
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

function SeletorDeClinica({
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
    return orgs.filter(filtro).filter((o) => !b || o.nome.toLowerCase().includes(b)).slice(0, 100);
  }, [orgs, filtro, busca]);
  return (
    <div className="space-y-2">
      <Input placeholder="Buscar clínica pelo nome" value={busca} onChange={(e) => setBusca(e.target.value)} />
      <Select value={valor} onValueChange={onChange}>
        <SelectTrigger>
          <SelectValue placeholder="Escolha a clínica" />
        </SelectTrigger>
        <SelectContent>
          {opcoes.length === 0 ? (
            <div className="px-2 py-1.5 text-sm text-muted-foreground">Nenhuma clínica encontrada</div>
          ) : (
            opcoes.map((o) => (
              <SelectItem key={o.id} value={o.id}>
                {o.nome}
              </SelectItem>
            ))
          )}
        </SelectContent>
      </Select>
    </div>
  );
}

function DialogoNovaRede({ orgs, onClose }: { orgs: OrgParaRede[]; onClose: () => void }) {
  const acao = useAcaoRede();
  const [nome, setNome] = useState("");
  const [central, setCentral] = useState("");
  const [erro, setErro] = useState<string | null>(null);
  const semRede = useMemo(() => (o: OrgParaRede) => o.rede_id === null, []);

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Nova rede de franquia</DialogTitle>
          <DialogDescription>A franqueadora é a central: é para ela que as lojas fazem os pedidos.</DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="rede-nome">Nome da rede</Label>
            <Input id="rede-nome" value={nome} onChange={(e) => setNome(e.target.value)} placeholder="Ex.: B'Laser" maxLength={120} />
          </div>
          <div className="space-y-1.5">
            <Label>Franqueadora (central)</Label>
            <SeletorDeClinica orgs={orgs} valor={central} onChange={setCentral} filtro={semRede} />
            <p className="text-xs text-muted-foreground">Só aparecem clínicas que ainda não estão em nenhuma rede.</p>
          </div>
          {erro ? <p className="text-sm text-destructive">{erro}</p> : null}
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            Cancelar
          </Button>
          <Button
            disabled={acao.isPending || nome.trim().length < 2 || !central}
            onClick={() =>
              acao.mutate(
                { tipo: "criar", dados: { nome: nome.trim(), franqueadora_id: central } },
                {
                  onSuccess: () => {
                    toast.success(`Rede ${nome.trim()} criada`);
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

function DialogoIncluir({ rede, orgs, redes, onClose }: { rede: RedeAdmin; orgs: OrgParaRede[]; redes: RedeAdmin[]; onClose: () => void }) {
  const acao = useAcaoRede();
  const [org, setOrg] = useState("");
  const [erro, setErro] = useState<string | null>(null);
  // Fora desta rede e não franqueadora de outra (a central não sai da própria rede).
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
          <SeletorDeClinica orgs={orgs} valor={org} onChange={setOrg} filtro={elegivel} />
          {redeAtual ? (
            <p className="rounded-md border border-amber-500/40 bg-amber-500/10 p-3 text-sm">
              Esta clínica hoje está em <Badge variant="warning">{redeAtual.nome}</Badge>. Ao confirmar, ela sai de lá e entra aqui.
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
                    toast.success(`${escolhida?.nome ?? "Clínica"} agora faz parte de ${rede.nome}`);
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
