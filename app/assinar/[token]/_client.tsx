"use client";
import { useCallback, useEffect, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { VisaoDoLink } from "@/lib/clinica/assinatura";
import { copyToClipboard } from "@/lib/clipboard";

/**
 * As quatro etapas, nesta ordem (o banco exige a mesma ordem):
 *  1. ler o contrato (PDF);
 *  2. confirmar CPF e nascimento;
 *  3. confirmar pelo PRÓPRIO WhatsApp — o cliente RESPONDE com um código na
 *     conversa em que recebeu o link (sem link wa.me: ele abre o app padrão do
 *     celular, que pode ser OUTRO WhatsApp — caso Mossoró 2026-12-16); a página
 *     espera o banco encontrar a mensagem;
 *  4. marcar o aceite (texto exato da cláusula) e assinar.
 */

type Resposta<T> = { data?: T; error?: { message?: string } };

async function chamar<T>(url: string, init?: RequestInit): Promise<{ ok: boolean; data?: T; erro?: string }> {
  try {
    const res = await fetch(url, { ...init, cache: "no-store", headers: { "Content-Type": "application/json" } });
    const corpo = (await res.json().catch(() => ({}))) as Resposta<T>;
    if (!res.ok) return { ok: false, erro: corpo.error?.message ?? "Não foi possível concluir. Tente de novo." };
    return { ok: true, data: corpo.data };
  } catch {
    return { ok: false, erro: "Sem conexão. Confira a internet e tente de novo." };
  }
}

const dataHora = (iso: string) =>
  new Intl.DateTimeFormat("pt-BR", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" }).format(
    new Date(iso),
  );

function mascaraCpf(v: string): string {
  const d = v.replace(/\D/g, "").slice(0, 11);
  return d
    .replace(/^(\d{3})(\d)/, "$1.$2")
    .replace(/^(\d{3})\.(\d{3})(\d)/, "$1.$2.$3")
    .replace(/\.(\d{3})(\d{1,2})$/, ".$1-$2");
}

export function AssinarClient({
  token,
  inicial,
  erroInicial,
}: {
  token: string;
  inicial: VisaoDoLink | null;
  erroInicial: string | null;
}) {
  const base = `/api/v1/assinatura/${encodeURIComponent(token)}`;
  const [visao, setVisao] = useState<VisaoDoLink | null>(inicial);
  const [erroGeral, setErroGeral] = useState<string | null>(erroInicial);

  // Recarrega depois de assinar (evento, não efeito).
  const carregar = useCallback(async () => {
    const r = await chamar<VisaoDoLink>(base);
    if (r.ok && r.data) setVisao(r.data);
    else setErroGeral(r.erro ?? "Este link não existe ou foi digitado errado.");
  }, [base]);

  if (!visao) return <Aviso titulo="Link inválido" texto={erroGeral ?? "Este link não existe ou foi digitado errado."} />;

  return (
    <>
      <header className="space-y-1">
        <p className="text-sm text-muted-foreground">{visao.clinica}</p>
        <h1 className="text-xl font-semibold tracking-tight">Contrato nº {visao.codigo_contrato}</h1>
      </header>

      {visao.estado === "assinado" ? (
        <Assinado base={base} visao={visao} />
      ) : visao.estado === "expirado" ? (
        <Aviso titulo="Este link venceu" texto="Peça à clínica que envie um novo link para assinar." />
      ) : visao.estado === "substituido" ? (
        <Aviso titulo="Este link foi substituído" texto="A clínica enviou um link mais novo. Use a última mensagem que você recebeu." />
      ) : (
        <Etapas base={base} visao={visao} aoAssinar={carregar} />
      )}

      <p className="mt-auto pt-6 text-center text-xs text-muted-foreground">
        Link pessoal. Não compartilhe. Assinatura eletrônica conforme a MP 2.200-2/2001.
      </p>
    </>
  );
}

function Aviso({ titulo, texto }: { titulo: string; texto: string }) {
  return (
    <Card>
      <CardContent className="space-y-1 pt-6">
        <h2 className="font-semibold">{titulo}</h2>
        <p className="text-sm text-muted-foreground">{texto}</p>
      </CardContent>
    </Card>
  );
}

function Assinado({ base, visao }: { base: string; visao: VisaoDoLink }) {
  return (
    <Card>
      <CardContent className="space-y-3 pt-6">
        <h2 className="text-lg font-semibold">Contrato assinado ✓</h2>
        {visao.assinado_em && <p className="text-sm text-muted-foreground">Assinado em {dataHora(visao.assinado_em)}.</p>}
        <Button asChild className="w-full">
          <a href={`${base}/pdf-assinado`}>Baixar contrato assinado</a>
        </Button>
        {visao.codigo_verificacao && (
          <p className="text-xs text-muted-foreground">
            Código de verificação: <code>{visao.codigo_verificacao}</code>. Uma cópia também foi enviada no seu WhatsApp.
          </p>
        )}
      </CardContent>
    </Card>
  );
}

function Passo({ n, titulo, feito, ativo, children }: { n: number; titulo: string; feito: boolean; ativo: boolean; children?: React.ReactNode }) {
  return (
    <Card className={ativo ? "border-border-strong" : feito ? "" : "opacity-60"}>
      <CardContent className="space-y-3 pt-5">
        <h2 className="flex items-center gap-2 font-medium">
          <span
            aria-hidden
            className={`flex size-6 items-center justify-center rounded-full text-xs ${feito ? "bg-success-bg text-success-fg" : "bg-muted text-muted-foreground"}`}
          >
            {feito ? "✓" : n}
          </span>
          {titulo}
        </h2>
        {ativo && children}
      </CardContent>
    </Card>
  );
}

function Etapas({ base, visao, aoAssinar }: { base: string; visao: VisaoDoLink; aoAssinar: () => Promise<void> }) {
  const [leu, setLeu] = useState(false);
  const [documentoOk, setDocumentoOk] = useState(visao.documento_conferido);
  const [telefoneOk, setTelefoneOk] = useState(visao.telefone_confirmado);

  const passoAtual = !leu && !documentoOk ? 1 : !documentoOk ? 2 : !telefoneOk ? 3 : 4;

  return (
    <div className="space-y-3">
      <p className="text-sm">
        Olá, {visao.primeiro_nome}! Leia o contrato e siga os passos abaixo para assinar. O link vale até {dataHora(visao.expira_em)}.
      </p>

      <Passo n={1} titulo="Leia o contrato" feito={leu || documentoOk} ativo={passoAtual === 1}>
        <Button asChild className="w-full" onClick={() => setLeu(true)}>
          <a href={`${base}/pdf`} target="_blank" rel="noopener noreferrer">
            Abrir o contrato (PDF)
          </a>
        </Button>
        <button type="button" className="text-xs text-muted-foreground underline" onClick={() => setLeu(true)}>
          Já li, continuar
        </button>
      </Passo>

      <Passo n={2} titulo="Confirme seus dados" feito={documentoOk} ativo={passoAtual === 2}>
        <ConferirDocumento base={base} bloqueado={visao.documento_bloqueado} aoConfirmar={() => setDocumentoOk(true)} />
      </Passo>

      <Passo n={3} titulo="Confirme pelo seu WhatsApp" feito={telefoneOk} ativo={passoAtual === 3}>
        <ConfirmarWhatsApp base={base} aoConfirmar={() => setTelefoneOk(true)} />
      </Passo>

      <Passo n={4} titulo="Aceite e assine" feito={false} ativo={passoAtual === 4}>
        <Assinar base={base} visao={visao} aoAssinar={aoAssinar} />
      </Passo>
    </div>
  );
}

function ConferirDocumento({ base, bloqueado, aoConfirmar }: { base: string; bloqueado: boolean; aoConfirmar: () => void }) {
  const [cpf, setCpf] = useState("");
  const [nascimento, setNascimento] = useState("");
  const [enviando, setEnviando] = useState(false);
  const [erro, setErro] = useState<string | null>(bloqueado ? "Tentativas esgotadas. Peça um novo link à clínica." : null);
  const [travado, setTravado] = useState(bloqueado);

  async function enviar() {
    setEnviando(true);
    setErro(null);
    const r = await chamar<{ ok: boolean; motivo?: string; restantes?: number }>(`${base}/documento`, {
      method: "POST",
      body: JSON.stringify({ cpf, nascimento }),
    });
    setEnviando(false);
    if (!r.ok || !r.data) return setErro(r.erro ?? "Não foi possível conferir.");
    if (r.data.ok) return aoConfirmar();
    if (r.data.motivo === "bloqueado" || r.data.restantes === 0) {
      setTravado(true);
      return setErro("Tentativas esgotadas. Peça um novo link à clínica.");
    }
    setErro(`CPF ou data de nascimento não conferem com o cadastro.${r.data.restantes !== undefined ? ` Restam ${r.data.restantes} tentativa(s).` : ""}`);
  }

  return (
    <div className="space-y-3">
      <div className="space-y-1">
        <Label htmlFor="cpf">CPF</Label>
        <Input
          id="cpf"
          inputMode="numeric"
          autoComplete="off"
          placeholder="000.000.000-00"
          value={cpf}
          disabled={travado}
          onChange={(e) => setCpf(mascaraCpf(e.target.value))}
        />
      </div>
      <div className="space-y-1">
        <Label htmlFor="nascimento">Data de nascimento</Label>
        <Input id="nascimento" type="date" value={nascimento} disabled={travado} onChange={(e) => setNascimento(e.target.value)} />
      </div>
      {erro && (
        <p role="alert" className="text-sm text-error-fg">
          {erro}
        </p>
      )}
      <Button className="w-full" onClick={enviar} disabled={travado || enviando || cpf.length < 14 || !nascimento}>
        {enviando ? "Conferindo…" : "Confirmar dados"}
      </Button>
    </div>
  );
}

function ConfirmarWhatsApp({ base, aoConfirmar }: { base: string; aoConfirmar: () => void }) {
  const [pedido, setPedido] = useState<{ codigo: string; texto: string; numero: string | null } | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [demorando, setDemorando] = useState(false);
  const [copiado, setCopiado] = useState(false);
  const confirmou = useRef(false);

  useEffect(() => {
    let vivo = true;
    void (async () => {
      const r = await chamar<{ ok: boolean; codigo?: string; texto?: string; numero?: string | null }>(`${base}/confirmacao`, {
        method: "POST",
      });
      if (!vivo) return;
      if (r.ok && r.data?.ok && r.data.codigo && r.data.texto) {
        setPedido({ codigo: r.data.codigo, texto: r.data.texto, numero: r.data.numero ?? null });
      } else setErro(r.erro ?? "Não foi possível gerar o código. Recarregue a página.");
    })();
    return () => {
      vivo = false;
    };
  }, [base]);

  // Espera a mensagem chegar: o BANCO procura a mensagem recebida do seu número.
  useEffect(() => {
    if (!pedido) return;
    const id = setInterval(async () => {
      if (confirmou.current) return;
      const r = await chamar<{ confirmado: boolean }>(`${base}/confirmacao`);
      if (r.ok && r.data?.confirmado) {
        confirmou.current = true;
        clearInterval(id);
        aoConfirmar();
      }
    }, 3000);
    // Passou 1 minuto sem chegar: mostra o que conferir (o erro mais comum é mandar de outro número).
    const aviso = setTimeout(() => setDemorando(true), 60_000);
    return () => {
      clearInterval(id);
      clearTimeout(aviso);
    };
  }, [pedido, base, aoConfirmar]);

  async function copiar() {
    if (!pedido) return;
    setCopiado(await copyToClipboard(pedido.texto));
  }

  if (erro) return <p className="text-sm text-error-fg">{erro}</p>;
  if (!pedido) return <p className="text-sm text-muted-foreground">Gerando seu código…</p>;

  return (
    <div className="space-y-3">
      <p className="text-sm">
        Para provar que é você, <strong>responda com este código na conversa do WhatsApp em que você recebeu o link</strong>
        {pedido.numero ? (
          <>
            {" "}
            (número da clínica: <strong>{pedido.numero}</strong>)
          </>
        ) : null}
        :
      </p>
      <p className="text-center font-mono text-3xl font-semibold tracking-[0.3em]">{pedido.codigo}</p>
      <Button className="w-full" onClick={() => void copiar()}>
        {copiado ? "Mensagem copiada ✓" : "Copiar mensagem com o código"}
      </Button>
      <ol className="list-decimal space-y-1 pl-5 text-sm text-muted-foreground">
        <li>Toque em “Copiar mensagem com o código”.</li>
        <li>Volte ao WhatsApp, na conversa em que recebeu este link.</li>
        <li>Cole a mensagem e envie. Esta tela avança sozinha.</li>
      </ol>
      <p className="text-center text-xs text-muted-foreground" role="status">
        Aguardando a sua mensagem…
      </p>
      {demorando && (
        <p className="rounded-md bg-warning-bg p-3 text-sm text-warning-fg">
          Ainda não recebemos. Confira se você respondeu <strong>na mesma conversa</strong> em que recebeu o link
          {pedido.numero ? ` (número ${pedido.numero})` : ""}, a partir do <strong>seu</strong> WhatsApp, e se o código
          está igual ao de cima.
        </p>
      )}
    </div>
  );
}

function Assinar({ base, visao, aoAssinar }: { base: string; visao: VisaoDoLink; aoAssinar: () => Promise<void> }) {
  const [concordo, setConcordo] = useState(false);
  const [enviando, setEnviando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);

  async function assinar() {
    setEnviando(true);
    setErro(null);
    const r = await chamar<{ codigo_verificacao: string }>(`${base}/assinar`, {
      method: "POST",
      body: JSON.stringify({ aceite_texto: visao.clausula, documento_sha256: visao.documento_sha256, concordo: true }),
    });
    setEnviando(false);
    if (!r.ok) return setErro(r.erro ?? "Não foi possível assinar.");
    await aoAssinar();
  }

  return (
    <div className="space-y-3">
      <blockquote className="rounded-md border bg-muted p-3 text-sm">{visao.clausula}</blockquote>
      <label className="flex items-start gap-2 text-sm">
        <input type="checkbox" className="mt-1 size-4" checked={concordo} onChange={(e) => setConcordo(e.target.checked)} />
        <span>Li o contrato e concordo com o texto acima e com a assinatura por meio eletrônico.</span>
      </label>
      {erro && (
        <p role="alert" className="text-sm text-error-fg">
          {erro}
        </p>
      )}
      <Button className="w-full" onClick={assinar} disabled={!concordo || enviando}>
        {enviando ? "Assinando…" : "Assinar contrato"}
      </Button>
    </div>
  );
}
