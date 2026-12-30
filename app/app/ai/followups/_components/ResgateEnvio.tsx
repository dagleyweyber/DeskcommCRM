"use client";
import { useState } from "react";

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
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import {
  useComecarComTextos,
  useCriarModelos,
  useMudarCaso,
  usePausarResgate,
  useSalvarConfig,
  useSalvarMensagens,
} from "@/hooks/followup/useResgateEnvio";
import { rotuloDoNumero } from "@/lib/campaigns/numero-de-envio";
import { RITMOS, VELOCIDADES_DA_CAMPANHA } from "@/lib/campaigns/velocidade";
import { TEXTO_DO_GRUPO } from "@/lib/resgate/grupos";
import {
  ASSUNTOS_INICIAIS,
  CASOS_DO_RESGATE,
  CATEGORIAS_DO_RESGATE,
  MAX_BOTOES,
  MAX_LETRAS_DO_BOTAO,
  NOME_DA_CATEGORIA,
  problemaDaMensagem,
  textoPreenchido,
  textosDeAviso,
  textosIniciais,
  valoresDeExemplo,
  variaveisPorExtenso,
  type CasoDoResgate,
  type CategoriaDoResgate,
  type ConjuntoDeTextos,
  type MensagemDoResgate,
} from "@/lib/resgate/mensagens";
import { custoMaximo, pendenciasDoCaso, textoDaPausa, virouMarketing, type PainelDoResgate } from "@/lib/resgate/painel";

const numero = (n: number) => n.toLocaleString("pt-BR");
const reais = (centavos: number) => (centavos / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const CAIXA = "flex flex-col gap-3 rounded-md border border-border p-4";
const SELETOR = "h-9 w-full min-w-0 rounded-md border border-input bg-background px-3 text-sm";

const SITUACAO: Record<string, string> = {
  APPROVED: "Aprovada na Meta",
  PENDING: "Em análise na Meta",
  REJECTED: "Recusada pela Meta",
  PAUSED: "Pausada pela Meta",
  DISABLED: "Desativada pela Meta",
};

function Volume({ painel }: { painel: PainelDoResgate }) {
  const c = painel.capacidade;
  if (!c) return <p className="text-sm text-text-muted">Escolha o número para ver quantas pessoas cabem por dia.</p>;
  const usados = c.usados_por_outros + c.reservado_campanhas;
  return (
    <div className="flex flex-col gap-1 text-sm">
      <p>
        {c.sem_limite ? "A Meta não limita este número." : `A Meta permite ${numero(c.limite)} pessoas em 24 horas.`}
        {c.origem_do_limite === "padrao" && " (menor limite possível: a Meta ainda não informou o deste número)"}
        {c.origem_do_limite === "informado" && " (valor informado por vocês)"}
      </p>
      {!c.sem_limite && (
        <p className="text-text-muted">
          {numero(usados)} já usadas por campanhas e outros envios. Sobram {numero(c.livre)}.
        </p>
      )}
      <p>
        <strong>
          {c.sem_limite && c.teto >= 1_000_000 ? "O Resgate pode usar sem limite." : `O Resgate pode usar ${numero(c.teto)}.`}
        </strong>{" "}
        {c.usados_pelo_resgate > 0 && `Já usou ${numero(c.usados_pelo_resgate)}. `}
        {c.lote_inicial && c.teto > 0 && "No primeiro dia são no máximo 100, para conferir como o número reage. "}
        {c.percentual === 0 && "O número está com nota vermelha, então nada sai."}
        {c.percentual === 40 && "O número está com nota amarela, por isso o volume é menor."}
      </p>
    </div>
  );
}

/** Texto que grava ao sair do campo: uma tecla não vira um pedido ao servidor. */
function Campo({
  id,
  rotulo,
  valor,
  ajuda,
  aoGravar,
}: {
  id: string;
  rotulo: string;
  valor: string;
  ajuda?: string;
  aoGravar: (v: string) => void;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <Label htmlFor={id}>{rotulo}</Label>
      <Input
        key={valor}
        id={id}
        defaultValue={valor}
        onBlur={(e) => {
          if (e.target.value.trim() !== valor) aoGravar(e.target.value.trim());
        }}
      />
      {ajuda && <p className="text-xs text-text-muted">{ajuda}</p>}
    </div>
  );
}

/** "0,35" ou "0.35" → 35 centavos; vazio → null; texto que não é número → undefined. */
function centavosDe(texto: string): number | null | undefined {
  if (texto === "") return null;
  const n = Number(texto.replace(/^R\$\s*/, "").replace(",", "."));
  return Number.isFinite(n) && n >= 0 ? Math.round(n * 10_000) / 100 : undefined;
}

const precoEscrito = (centavos: number | null) => (centavos === null ? "" : (centavos / 100).toString().replace(".", ","));

function inteiroDe(texto: string): number | null | undefined {
  if (texto === "") return null;
  const n = Number(texto.replace(/\./g, ""));
  return Number.isInteger(n) && n > 0 ? n : undefined;
}

function Configuracao({ painel }: { painel: PainelDoResgate }) {
  const salvar = useSalvarConfig();
  const [erro, setErro] = useState<string | null>(null);
  const { config } = painel;
  const gravar = (mudanca: Parameters<typeof salvar.mutate>[0]) => {
    setErro(null);
    salvar.mutate(mudanca);
  };

  return (
    <section aria-label="Número e volume" className={CAIXA}>
      <h2 className="font-medium">Número e volume</h2>
      <div className="grid gap-4 md:grid-cols-2">
        <div className="flex min-w-0 flex-col gap-1">
          <Label htmlFor="resgate-numero">Número oficial de envio</Label>
          <select
            id="resgate-numero"
            className={SELETOR}
            value={config.canalId ?? ""}
            disabled={salvar.isPending}
            onChange={(e) => e.target.value && gravar({ canalId: e.target.value })}
          >
            <option value="">Escolha…</option>
            {painel.numeros.map((n) => (
              <option key={n.id} value={n.id}>
                {rotuloDoNumero(n)}
              </option>
            ))}
          </select>
          {painel.numeros.length === 0 && (
            <p className="text-xs text-text-muted">Esta clínica não tem número oficial conectado.</p>
          )}
        </div>
        <div className="flex min-w-0 flex-col gap-1">
          <Label htmlFor="resgate-ritmo">Ritmo</Label>
          <select
            id="resgate-ritmo"
            className={SELETOR}
            value={config.velocidade}
            disabled={salvar.isPending}
            onChange={(e) => gravar({ velocidade: e.target.value as typeof config.velocidade })}
          >
            {VELOCIDADES_DA_CAMPANHA.map((v) => (
              <option key={v} value={v}>
                {RITMOS[v].rotulo}: até {numero(RITMOS[v].porHora)} por hora
              </option>
            ))}
          </select>
        </div>
      </div>
      <Volume painel={painel} />
      <div className="grid gap-4 md:grid-cols-2">
        <Campo
          id="resgate-volume"
          rotulo="Máximo de pessoas em 24 horas"
          valor={config.volumeManual ? String(config.volumeManual) : ""}
          ajuda="Vazio: automático, pelo limite e pela nota do número."
          aoGravar={(v) => {
            const n = inteiroDe(v);
            if (n === undefined) setErro("O máximo precisa ser um número inteiro.");
            else gravar({ volumeManual: n });
          }}
        />
        {(
          [
            ["custoUtilidadeCentavos", "Preço de utilidade (R$)"],
            ["custoCentavos", "Preço de marketing (R$)"],
          ] as const
        ).map(([campo, rotulo]) => (
          <Campo
            key={campo}
            id={`resgate-${campo}`}
            rotulo={rotulo}
            valor={precoEscrito(config[campo])}
            ajuda="Preço por mensagem na sua conta da Meta."
            aoGravar={(v) => {
              const n = centavosDe(v);
              if (n === undefined) setErro("Escreva o preço assim: 0,35.");
              else gravar({ [campo]: n });
            }}
          />
        ))}
        {painel.capacidade && painel.capacidade.origem_do_limite !== "meta" && (
          <Campo
            id="resgate-limite"
            rotulo="Limite do número na Meta"
            valor={config.limiteInformado ? String(config.limiteInformado) : ""}
            ajuda="Preencha se você vê o limite no painel da Meta."
            aoGravar={(v) => {
              const n = inteiroDe(v);
              if (n === undefined) setErro("O limite precisa ser um número inteiro.");
              else gravar({ limiteInformado: n });
            }}
          />
        )}
      </div>
      {erro && (
        <p role="alert" className="text-sm text-error">
          {erro}
        </p>
      )}
      <div className="flex items-start gap-3">
        <Switch
          id="resgate-humano"
          checked={config.incluirHumanoParado}
          disabled={salvar.isPending}
          onCheckedChange={(v) => gravar({ incluirHumanoParado: v })}
        />
        <Label htmlFor="resgate-humano" className="font-normal">
          Incluir quem está em atendimento humano, mas parado há 7 dias ou mais (
          {numero(painel.fila.humano_parado)} {painel.fila.humano_parado === 1 ? "pessoa" : "pessoas"})
        </Label>
      </div>
      <p className="text-xs text-text-muted">
        De cada 10 pessoas, 1 fica sem mensagem. É a comparação que mostra se o Resgate trouxe resultado.
      </p>
    </section>
  );
}

function Mensagem({
  m,
  caso,
  assunto,
  travada,
  modelo,
  aoMudar,
}: {
  m: MensagemDoResgate;
  caso: CasoDoResgate;
  assunto: string;
  travada: boolean;
  modelo: PainelDoResgate["casos"][CasoDoResgate]["mensagens"][number]["modelo"];
  aoMudar: (m: MensagemDoResgate) => void;
}) {
  const id = `resgate-${caso}-${m.passo}`;
  const problema = problemaDaMensagem(caso, m);
  const decidida = modelo?.categoria?.toUpperCase() ?? "";
  return (
    <div className="flex flex-col gap-2 border-t border-border pt-3">
      <div className="flex flex-wrap items-center gap-2">
        <Label htmlFor={id}>Mensagem {m.passo}</Label>
        {modelo && (
          <Badge variant="outline">
            {SITUACAO[modelo.situacao] ?? modelo.situacao}
            {modelo.situacao === "APPROVED" &&
              decidida in NOME_DA_CATEGORIA &&
              ` como ${NOME_DA_CATEGORIA[decidida as CategoriaDoResgate].toLowerCase()}`}
          </Badge>
        )}
        <span className="ml-auto flex items-center gap-2 text-sm">
          <Input
            aria-label={`Dias de espera da mensagem ${m.passo}`}
            type="number"
            min={1}
            max={60}
            className="w-16"
            value={m.esperaDias}
            disabled={travada}
            onChange={(e) => aoMudar({ ...m, esperaDias: Number(e.target.value) })}
          />
          {m.esperaDias === 1 ? "dia" : "dias"} {m.passo === 1 ? "depois de parar" : "depois da anterior"}
        </span>
      </div>
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <Label htmlFor={`${id}-categoria`} className="font-normal">
          Pedir à Meta como
        </Label>
        <select
          id={`${id}-categoria`}
          className="h-9 min-w-0 rounded-md border border-input bg-background px-3 text-sm"
          value={m.categoria}
          disabled={travada}
          onChange={(e) => aoMudar({ ...m, categoria: e.target.value as CategoriaDoResgate })}
        >
          {CATEGORIAS_DO_RESGATE.map((c) => (
            <option key={c} value={c}>
              {NOME_DA_CATEGORIA[c]}
            </option>
          ))}
        </select>
      </div>
      <Textarea
        id={id}
        rows={3}
        value={m.texto}
        disabled={travada}
        onChange={(e) => aoMudar({ ...m, texto: e.target.value })}
      />
      <div className="grid gap-2 sm:grid-cols-3">
        {Array.from({ length: MAX_BOTOES }, (_, i) => (
          <Input
            key={i}
            aria-label={`Botão ${i + 1} da mensagem ${m.passo}`}
            placeholder={`Botão ${i + 1} (opcional)`}
            maxLength={MAX_LETRAS_DO_BOTAO}
            value={m.botoes[i] ?? ""}
            disabled={travada || i > m.botoes.length}
            onChange={(e) => {
              const botoes = [...m.botoes];
              botoes[i] = e.target.value;
              aoMudar({ ...m, botoes: botoes.filter((b) => b !== "") });
            }}
          />
        ))}
      </div>
      {modelo?.motivo && modelo.situacao === "REJECTED" && (
        <p className="text-sm text-error">Motivo da recusa: {modelo.motivo}. Mude o texto ou a categoria, salve e peça aprovação de novo.</p>
      )}
      {modelo && virouMarketing(m.categoria, modelo.categoria) && (
        <p className="text-sm text-error">
          Você pediu utilidade e a Meta definiu marketing. Para aceitar, troque a categoria para Marketing e salve. Para
          tentar de novo, mude o texto, salve e peça outra aprovação.
        </p>
      )}
      {problema ? (
        <p role="alert" className="text-sm text-error">
          {problema}
        </p>
      ) : (
        <p className="text-xs text-text-muted">
          Exemplo: {textoPreenchido(m.texto, valoresDeExemplo(assunto))}
        </p>
      )}
    </div>
  );
}

const soTexto = (ms: readonly MensagemDoResgate[]): MensagemDoResgate[] =>
  ms.map(({ passo, texto, botoes, categoria, esperaDias }) => ({ passo, texto, botoes, categoria, esperaDias }));

function Caso({ painel, caso }: { painel: PainelDoResgate; caso: CasoDoResgate }) {
  const atual = painel.casos[caso];
  const [mensagens, setMensagens] = useState(() => soTexto(atual.mensagens));
  const [confirmando, setConfirmando] = useState(false);
  const salvar = useSalvarMensagens();
  const criar = useCriarModelos();
  const mudar = useMudarCaso();

  const mudou = JSON.stringify(mensagens) !== JSON.stringify(soTexto(atual.mensagens));
  const temProblema = mensagens.some((m) => problemaDaMensagem(caso, m) !== null);
  const aviso = textosDeAviso(caso, painel.clinica);
  const jaEmAviso = aviso.every((a, i) => a.texto === mensagens[i]?.texto);
  const pendencias = pendenciasDoCaso(painel, caso);
  const faltaModelo = atual.mensagens.some((m) => !m.modelo);
  const prontos = painel.fila.prontos[caso] ?? 0;
  const andando = painel.fila.andando[caso] ?? 0;
  const custo = custoMaximo(painel, caso);
  const ocupado = salvar.isPending || criar.isPending || mudar.isPending;
  const titulo = TEXTO_DO_GRUPO[caso].titulo;

  return (
    <section aria-label={`Mensagens: ${titulo}`} className={CAIXA}>
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="font-medium">{titulo}</h2>
        <Badge variant="outline">{atual.ativo ? "Ligado" : "Desligado"}</Badge>
        <span className="text-sm text-text-muted">
          {numero(prontos)} {prontos === 1 ? "pessoa pronta" : "pessoas prontas"}
          {andando > 0 && ` · ${numero(andando)} recebendo`}
        </span>
      </div>
      {custo && prontos > 0 && (
        <p className="text-sm">
          Custo máximo se todos receberem tudo: {reais(custo.centavos)} ({numero(custo.pessoas)}{" "}
          {custo.pessoas === 1 ? "pessoa" : "pessoas"} × 3 mensagens). Quem responde para de receber.
        </p>
      )}
      {mensagens.map((m, i) => (
        <Mensagem
          key={m.passo}
          m={m}
          caso={caso}
          assunto={painel.config.assuntoPadrao}
          travada={atual.ativo || ocupado}
          modelo={mudou ? null : (atual.mensagens[i]?.modelo ?? null)}
          aoMudar={(nova) => setMensagens((ms) => ms.map((x) => (x.passo === nova.passo ? nova : x)))}
        />
      ))}
      <p className="text-xs text-text-muted">
        Use {variaveisPorExtenso(caso)}. Mudar o texto, os botões ou a categoria exige nova aprovação da Meta.
      </p>
      <p className="text-xs text-text-muted">
        A categoria é um pedido: quem decide é a Meta. Se ela mudar de utilidade para marketing, nada é enviado até você
        aceitar.
      </p>
      {!atual.ativo && !jaEmAviso && (
        <div className="flex flex-col items-start gap-1">
          <Button
            variant="outline"
            disabled={ocupado}
            onClick={() => setMensagens(aviso.map((a, i) => ({ ...a, esperaDias: mensagens[i]?.esperaDias ?? a.esperaDias })))}
          >
            Usar textos em tom de aviso
          </Button>
          <p className="text-xs text-text-muted">
            São textos sem convite nem argumento de venda, com mais chance de passar como utilidade. Você revisa antes de
            salvar.
          </p>
        </div>
      )}
      {!atual.ativo && pendencias.length > 0 && (
        <div className="text-sm">
          <p className="font-medium">Falta para ligar:</p>
          <ul className="list-disc pl-5 text-text-muted">
            {pendencias.map((p) => (
              <li key={p}>{p}</li>
            ))}
          </ul>
        </div>
      )}
      <div className="flex flex-wrap gap-2">
        {atual.ativo ? (
          <Button variant="outline" disabled={ocupado} onClick={() => mudar.mutate({ caso, ativo: false })}>
            Desligar este caso
          </Button>
        ) : (
          <>
            <Button
              variant="outline"
              disabled={ocupado || temProblema || (!mudou && atual.salvo)}
              onClick={() => salvar.mutate({ caso, mensagens })}
            >
              Salvar mensagens
            </Button>
            {painel.podeCriarModelos && atual.salvo && faltaModelo && (
              <Button
                variant="outline"
                disabled={ocupado || mudou || !painel.liberado.modelos || !painel.config.canalId}
                title={painel.liberado.modelos ? undefined : "O cadastro na Meta ainda não foi liberado para esta clínica."}
                onClick={() => criar.mutate(caso)}
              >
                {criar.isPending ? "Enviando para a Meta…" : "Pedir aprovação da Meta"}
              </Button>
            )}
            <Button disabled={ocupado || mudou || pendencias.length > 0} onClick={() => setConfirmando(true)}>
              Ligar envios
            </Button>
          </>
        )}
      </div>
      <AlertDialog open={confirmando} onOpenChange={setConfirmando}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Ligar envios para “{titulo}”?</AlertDialogTitle>
            <AlertDialogDescription>
              {numero(prontos)} {prontos === 1 ? "pessoa está pronta" : "pessoas estão prontas"} para receber.
              {custo && ` O custo máximo é ${reais(custo.centavos)}, cobrado pela Meta.`} As mensagens começam a sair no
              próximo horário permitido, e quem parar daqui para frente também entra.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Voltar</AlertDialogCancel>
            <AlertDialogAction onClick={() => mudar.mutate({ caso, ativo: true })}>Ligar envios</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}

function Assuntos({ painel }: { painel: PainelDoResgate }) {
  const salvar = useSalvarConfig();
  const { assuntos, assuntoPadrao } = painel.config;
  return (
    <section aria-label="Assunto da conversa" className={CAIXA}>
      <h2 className="font-medium">O que entra no lugar de {"{assunto}"}</h2>
      <div className="grid gap-4 md:grid-cols-2">
        <Campo
          id="resgate-assuntos"
          rotulo="Assuntos, separados por vírgula"
          valor={assuntos.join(", ")}
          ajuda="Só entra o assunto que a própria pessoa escreveu na conversa."
          aoGravar={(v) => salvar.mutate({ assuntos: v.split(",").map((a) => a.trim()).filter(Boolean) })}
        />
        <Campo
          id="resgate-assunto-padrao"
          rotulo="Quando não der para saber"
          valor={assuntoPadrao}
          aoGravar={(v) => v && salvar.mutate({ assuntoPadrao: v })}
        />
      </div>
    </section>
  );
}

export function ResgateEnvio({ painel }: { painel: PainelDoResgate }) {
  const pausar = usePausarResgate();
  const comecar = useComecarComTextos();
  const algumLigado = CASOS_DO_RESGATE.some((c) => painel.casos[c].ativo);
  const nadaSalvo = CASOS_DO_RESGATE.every((c) => !painel.casos[c].salvo);
  const usar = (conjunto: ConjuntoDeTextos) =>
    comecar.mutate({ textos: textosIniciais(conjunto, painel.clinica), assuntos: ASSUNTOS_INICIAIS[conjunto] });

  return (
    <div className="flex flex-col gap-5">
      {painel.pausa ? (
        <section aria-label="Resgate pausado" className={CAIXA}>
          <p className="text-sm">
            <strong>{textoDaPausa(painel.pausa.motivo).titulo}.</strong> {painel.pausa.detalhe}{" "}
            {textoDaPausa(painel.pausa.motivo).acao}
          </p>
          <div>
            <Button disabled={pausar.isPending} onClick={() => pausar.mutate(false)}>
              Retomar o Resgate
            </Button>
          </div>
        </section>
      ) : (
        algumLigado && (
          <section aria-label="Pausar o Resgate" className={CAIXA}>
            <p className="text-sm">Pausar segura tudo, inclusive as mensagens que já estavam agendadas.</p>
            <div>
              <Button variant="outline" disabled={pausar.isPending} onClick={() => pausar.mutate(true)}>
                Pausar o Resgate
              </Button>
            </div>
          </section>
        )
      )}

      {nadaSalvo && (
        <section aria-label="Textos iniciais" className={CAIXA}>
          <h2 className="font-medium">Comece com textos prontos</h2>
          <p className="text-sm text-text-muted">São 9 mensagens, 3 para cada caso. Depois você muda o que quiser.</p>
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" disabled={comecar.isPending} onClick={() => usar("capilar")}>
              Clínica capilar
            </Button>
            <Button variant="outline" disabled={comecar.isPending} onClick={() => usar("geral")}>
              Outras clínicas
            </Button>
          </div>
        </section>
      )}

      <Configuracao painel={painel} />
      {CASOS_DO_RESGATE.map((c) => (
        // O texto salvo faz parte da chave: quando ele muda no servidor, o rascunho recomeça dele.
        <Caso key={`${c}:${JSON.stringify(soTexto(painel.casos[c].mensagens))}`} painel={painel} caso={c} />
      ))}
      <Assuntos painel={painel} />
    </div>
  );
}
