/**
 * As mensagens do Resgate: textos, variáveis e o formato que a Meta exige.
 * Sem dependência de servidor — a tela, as rotas e o despachante leem daqui.
 */
import { ehIdentificadorTecnico } from "@/lib/contacts/rotulo-do-contato";

/** Os casos que recebem mensagem. Espelha os CHECK de `resgate_*.caso` (migration 0267). */
export const CASOS_DO_RESGATE = ["avaliacao", "parou", "nunca"] as const;
export type CasoDoResgate = (typeof CASOS_DO_RESGATE)[number];

/** Por que uma entrada terminou. Espelha o CHECK de `resgate_entradas.motivo_fim`. */
export const MOTIVOS_DO_FIM = [
  "respondeu",
  "saiu",
  "marcou",
  "comprou",
  "assumida",
  "entrou_em_fluxo",
  "completou",
  "sem_mensagem",
  "falha_envio",
  "caso_desligado",
  "contato_unido",
] as const;

/** As categorias que servem ao Resgate; "autenticação" é só para código de acesso. Espelha o CHECK (0268). */
export const CATEGORIAS_DO_RESGATE = ["UTILITY", "MARKETING"] as const;
export type CategoriaDoResgate = (typeof CATEGORIAS_DO_RESGATE)[number];

export const NOME_DA_CATEGORIA: Record<CategoriaDoResgate, string> = {
  UTILITY: "Utilidade",
  MARKETING: "Marketing",
};

export const MAX_BOTOES = 3;
export const MAX_LETRAS_DO_BOTAO = 25;
export const MAX_LETRAS_DO_TEXTO = 1024;

export interface MensagemDoResgate {
  passo: 1 | 2 | 3;
  texto: string;
  botoes: string[];
  /** A categoria PEDIDA à Meta. Quem decide é ela: ver `MensagemNoPainel.modelo.categoria`. */
  categoria: CategoriaDoResgate;
  /** Passo 1: dias depois de a pessoa parar. Passos 2 e 3: dias depois da mensagem anterior. */
  esperaDias: number;
}

export type ConjuntoDeTextos = "geral" | "capilar";

type Textos = Record<CasoDoResgate, ReadonlyArray<{ texto: string; botoes: string[] }>>;

const TEXTOS: Record<ConjuntoDeTextos, Textos> = {
  capilar: {
    avaliacao: [
      {
        texto: "Oi, {nome}! Aqui é da {clinica}. Vi que sua avaliação não aconteceu. Quer que eu veja um novo horário para você?",
        botoes: ["Quero remarcar", "Agora não"],
      },
      {
        texto:
          "Oi, {nome}! Na avaliação a especialista olha seu couro cabeludo e explica as opções para o seu caso. Fica melhor de manhã ou à tarde?",
        botoes: ["Manhã", "Tarde"],
      },
      {
        texto:
          "Oi, {nome}! Não quero te incomodar, então esta é minha última mensagem. Se quiser remarcar sua avaliação, é só responder por aqui.",
        botoes: [],
      },
    ],
    parou: [
      {
        texto:
          "Oi, {nome}! Aqui é da {clinica}. A gente estava conversando sobre {assunto}. Ficou alguma dúvida que eu possa responder?",
        botoes: ["Tenho uma dúvida", "Quero agendar", "Agora não"],
      },
      {
        texto: "Oi, {nome}! O que está pesando mais na sua decisão agora? Me conta que eu te ajudo por aqui.",
        botoes: ["Valor", "Horário", "Saber se funciona"],
      },
      {
        texto:
          "Oi, {nome}! Vou encerrar nossa conversa por enquanto. Se quiser continuar de onde paramos, é só me chamar aqui.",
        botoes: [],
      },
    ],
    nunca: [
      {
        texto: "Oi, {nome}! Aqui é da {clinica}. Você pediu informações com a gente. Ainda quer ajuda com o seu cabelo?",
        botoes: ["Quero sim", "Não quero"],
      },
      {
        texto: "Oi, {nome}! Para eu te orientar melhor: o que mais te incomoda hoje?",
        botoes: ["Queda", "Falhas", "Fios finos"],
      },
      {
        texto:
          "Oi, {nome}! Como não tivemos retorno, não vou mais te escrever. Se um dia quiser conversar, estamos por aqui.",
        botoes: [],
      },
    ],
  },
  geral: {
    avaliacao: [
      {
        texto: "Oi, {nome}! Aqui é da {clinica}. Vi que sua avaliação não aconteceu. Quer que eu veja um novo horário para você?",
        botoes: ["Quero remarcar", "Agora não"],
      },
      {
        texto:
          "Oi, {nome}! Na avaliação a especialista entende o que você precisa e explica as opções para o seu caso. Fica melhor de manhã ou à tarde?",
        botoes: ["Manhã", "Tarde"],
      },
      {
        texto:
          "Oi, {nome}! Não quero te incomodar, então esta é minha última mensagem. Se quiser remarcar sua avaliação, é só responder por aqui.",
        botoes: [],
      },
    ],
    parou: [
      {
        texto:
          "Oi, {nome}! Aqui é da {clinica}. A gente estava conversando sobre {assunto}. Ficou alguma dúvida que eu possa responder?",
        botoes: ["Tenho uma dúvida", "Quero agendar", "Agora não"],
      },
      {
        texto: "Oi, {nome}! O que está pesando mais na sua decisão agora? Me conta que eu te ajudo por aqui.",
        botoes: ["Valor", "Horário", "Saber se funciona"],
      },
      {
        texto:
          "Oi, {nome}! Vou encerrar nossa conversa por enquanto. Se quiser continuar de onde paramos, é só me chamar aqui.",
        botoes: [],
      },
    ],
    nunca: [
      {
        texto: "Oi, {nome}! Aqui é da {clinica}. Você pediu informações com a gente. Ainda quer ajuda?",
        botoes: ["Quero sim", "Não quero"],
      },
      {
        texto: "Oi, {nome}! Para eu te orientar melhor: o que você gostaria de saber primeiro?",
        botoes: ["Como funciona", "Valor", "Horários"],
      },
      {
        texto:
          "Oi, {nome}! Como não tivemos retorno, não vou mais te escrever. Se um dia quiser conversar, estamos por aqui.",
        botoes: [],
      },
    ],
  },
};

/** O que `{assunto}` pode dizer em cada conjunto; a clínica edita a lista na tela. */
export const ASSUNTOS_INICIAIS: Record<ConjuntoDeTextos, { assuntos: string[]; assuntoPadrao: string }> = {
  capilar: {
    assuntos: ["queda de cabelo", "calvície", "transplante capilar", "tratamento capilar"],
    assuntoPadrao: "seu cabelo",
  },
  geral: { assuntos: [], assuntoPadrao: "seu atendimento" },
};

/**
 * Os mesmos três casos em tom de aviso, sem convite nem argumento de venda: é o que a Meta pede para
 * aceitar um modelo como utilidade. Vale para qualquer clínica.
 */
const TEXTOS_DE_AVISO: Textos = {
  avaliacao: [
    {
      texto: "Olá, {nome}. Aqui é da {clinica}. Sua avaliação marcada para {data}, às {hora}, não foi realizada. Deseja remarcar ou cancelar?",
      botoes: ["Remarcar", "Cancelar"],
    },
    {
      texto: "Olá, {nome}. Sua avaliação de {data} ainda está sem nova data. Para remarcar, escolha o período.",
      botoes: ["Manhã", "Tarde", "Cancelar"],
    },
    {
      texto: "Olá, {nome}. Sua avaliação de {data} será encerrada sem remarcação. Se ainda quiser um horário, responda a esta mensagem.",
      botoes: [],
    },
  ],
  parou: [
    {
      texto: "Olá, {nome}. Aqui é da {clinica}. Seu atendimento sobre {assunto} ficou em aberto. Deseja continuar ou encerrar?",
      botoes: ["Continuar", "Encerrar"],
    },
    {
      texto: "Olá, {nome}. Seu atendimento sobre {assunto} continua em aberto. Para continuar, escolha o período do retorno.",
      botoes: ["Manhã", "Tarde", "Encerrar"],
    },
    {
      texto: "Olá, {nome}. Seu atendimento sobre {assunto} será encerrado por falta de resposta. Se ainda precisar, responda a esta mensagem.",
      botoes: [],
    },
  ],
  nunca: [
    {
      texto: "Olá, {nome}. Aqui é da {clinica}. Recebemos seu pedido de informações e ainda não tivemos sua resposta. Deseja continuar ou encerrar?",
      botoes: ["Continuar", "Encerrar"],
    },
    {
      texto: "Olá, {nome}. Seu pedido de informações continua em aberto. Para continuar, escolha o período do retorno.",
      botoes: ["Manhã", "Tarde", "Encerrar"],
    },
    {
      texto: "Olá, {nome}. Seu pedido de informações será encerrado por falta de resposta. Se ainda precisar, responda a esta mensagem.",
      botoes: [],
    },
  ],
};

/** 1 dia depois de parar, 2 dias depois da primeira e 4 depois da segunda = dias 1, 3 e 7. */
const ESPERAS = [1, 2, 4] as const;

const montar = (textos: Textos[CasoDoResgate], clinica: string): MensagemDoResgate[] =>
  textos.map((m, i) => ({
    passo: (i + 1) as 1 | 2 | 3,
    texto: m.texto.split("{clinica}").join(clinica),
    botoes: [...m.botoes],
    categoria: "UTILITY",
    esperaDias: ESPERAS[i]!,
  }));

export function textosDeAviso(caso: CasoDoResgate, clinica: string): MensagemDoResgate[] {
  return montar(TEXTOS_DE_AVISO[caso], clinica);
}

export function textosIniciais(conjunto: ConjuntoDeTextos, clinica: string): Record<CasoDoResgate, MensagemDoResgate[]> {
  const doCaso = (caso: CasoDoResgate) => montar(TEXTOS[conjunto][caso], clinica);
  return { avaliacao: doCaso("avaliacao"), parou: doCaso("parou"), nunca: doCaso("nunca") };
}

const VARIAVEL = /\{([^{}]*)\}/g;

/** `{data}` e `{hora}` são do horário da avaliação: nos outros casos a pessoa não tem horário. */
export const VARIAVEIS_DO_CASO: Record<CasoDoResgate, readonly string[]> = {
  avaliacao: ["nome", "assunto", "data", "hora"],
  parou: ["nome", "assunto"],
  nunca: ["nome", "assunto"],
};

/** "{nome}, {data} e {hora}", para as frases da tela. */
export function variaveisPorExtenso(caso: CasoDoResgate): string {
  const nomes = VARIAVEIS_DO_CASO[caso].map((v) => `{${v}}`);
  return `${nomes.slice(0, -1).join(", ")} e ${nomes.at(-1)}`;
}

/** O primeiro problema do texto, em português, ou `null`. */
export function problemaDaMensagem(
  caso: CasoDoResgate,
  m: Pick<MensagemDoResgate, "texto" | "botoes" | "esperaDias">,
): string | null {
  const texto = m.texto.trim();
  if (texto.length < 10) return "Escreva a mensagem.";
  if (texto.length > MAX_LETRAS_DO_TEXTO) return `O texto passa de ${MAX_LETRAS_DO_TEXTO} letras.`;
  const variaveis = [...texto.matchAll(VARIAVEL)].map((v) => v[1]!);
  if (variaveis.some((v) => !VARIAVEIS_DO_CASO[caso].includes(v)) || /[{}]/.test(texto.replace(VARIAVEL, ""))) {
    return `Use só ${variaveisPorExtenso(caso)} entre chaves.`;
  }
  if (/^\{|\}$/.test(texto)) return "O texto não pode começar nem terminar com uma palavra entre chaves.";
  if (/\}\s*\{/.test(texto)) return "Coloque alguma palavra entre uma chave e outra.";
  if (/\n{3,}/.test(texto)) return "Tire as linhas em branco repetidas.";
  if (m.botoes.length > MAX_BOTOES) return `Use no máximo ${MAX_BOTOES} botões.`;
  if (m.botoes.some((b) => b.trim() === "" || b.length > MAX_LETRAS_DO_BOTAO)) {
    return `Cada botão precisa ter de 1 a ${MAX_LETRAS_DO_BOTAO} letras.`;
  }
  if (new Set(m.botoes.map((b) => b.trim().toLowerCase())).size !== m.botoes.length) return "Há botões repetidos.";
  if (!Number.isInteger(m.esperaDias) || m.esperaDias < 1 || m.esperaDias > 60) return "O prazo vai de 1 a 60 dias.";
  return null;
}

/** As variáveis distintas na ordem em que aparecem: a posição vira `{{1}}`, `{{2}}`. */
export function variaveisDoTexto(texto: string): string[] {
  return [...new Set([...texto.matchAll(VARIAVEL)].map((v) => v[1]!))];
}

export function corpoParaMeta(texto: string): string {
  const ordem = variaveisDoTexto(texto);
  return texto.replace(VARIAVEL, (_t, nome: string) => `{{${ordem.indexOf(nome) + 1}}}`);
}

const EXEMPLO: Record<string, string> = { nome: "Maria", assunto: "o seu tratamento", data: "10/01", hora: "14:00" };

/** Os valores do exemplo que a tela mostra embaixo de cada mensagem. */
export const valoresDeExemplo = (assunto: string): Record<string, string> => ({ ...EXEMPLO, assunto });

/** O conteúdo do modelo como a Meta recebe na criação. */
export function componentesDoModelo(m: Pick<MensagemDoResgate, "texto" | "botoes">): unknown[] {
  const variaveis = variaveisDoTexto(m.texto);
  return [
    {
      type: "BODY",
      text: corpoParaMeta(m.texto),
      ...(variaveis.length > 0 ? { example: { body_text: [variaveis.map((v) => EXEMPLO[v] ?? "exemplo")] } } : {}),
    },
    ...(m.botoes.length > 0
      ? [{ type: "BUTTONS", buttons: m.botoes.map((text) => ({ type: "QUICK_REPLY", text })) }]
      : []),
  ];
}

export function valoresDoModelo(texto: string, valores: Record<string, string>): Record<string, string> {
  return Object.fromEntries(variaveisDoTexto(texto).map((v, i) => [String(i + 1), valores[v] ?? ""]));
}

export function textoPreenchido(texto: string, valores: Record<string, string>): string {
  return texto.replace(VARIAVEL, (t, nome: string) => valores[nome] ?? t);
}

/** O horário da avaliação no fuso da clínica: `{ data: "10/01", hora: "14:00" }`. */
export function dataEHora(iso: string, fuso: string): { data: string; hora: string } {
  const em = new Date(iso);
  const parte = (o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("pt-BR", { timeZone: fuso, ...o }).format(em);
  return {
    data: parte({ day: "2-digit", month: "2-digit" }),
    hora: parte({ hour: "2-digit", minute: "2-digit", hour12: false }),
  };
}

/** Palavras que aparecem no lugar do nome em cadastro importado. */
const NAO_E_NOME = new Set([
  "cliente", "contato", "whatsapp", "lead", "sem", "clinica", "clínica", "dr", "dra", "sr", "sra", "teste", "paciente",
  "nome", "nao", "não", "desconhecido", "loja", "studio", "estudio", "espaco", "espaço", "salao", "salão",
]);

/** Sem um nome confiável, a saudação fica "Oi, tudo bem!". Nunca telefone, código ou apelido com símbolo. */
export const SEM_NOME_NA_SAUDACAO = "tudo bem";

export function nomeParaSaudacao(c: { display_name?: string | null; name?: string | null }): string {
  for (const bruto of [c.name, c.display_name]) {
    const valor = (bruto ?? "").trim();
    if (valor === "" || ehIdentificadorTecnico(valor)) continue;
    const primeiro = valor.split(/\s+/)[0]!;
    if (!/^\p{L}[\p{L}'’-]{1,19}$/u.test(primeiro) || NAO_E_NOME.has(primeiro.toLowerCase())) continue;
    // "ANA" e "ana" viram "Ana"; "MaBel" fica como a pessoa escreveu.
    const uniforme = primeiro === primeiro.toUpperCase() || primeiro === primeiro.toLowerCase();
    return uniforme ? primeiro[0]!.toUpperCase() + primeiro.slice(1).toLowerCase() : primeiro;
  }
  return SEM_NOME_NA_SAUDACAO;
}

const simples = (t: string) =>
  t.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

/**
 * `{assunto}`: o item da lista aprovada que a própria pessoa citou, do mais recente para o mais
 * antigo. Citou dois na mesma mensagem, ou nenhum: usa o padrão. Nunca escreve fora da lista.
 */
export function escolherAssunto(assuntos: readonly string[], falas: readonly string[], padrao: string): string {
  const itens = assuntos.map((a) => ({ a, chave: ` ${simples(a)} ` })).filter((i) => i.chave.trim() !== "");
  for (const fala of falas) {
    const dito = ` ${simples(fala)} `;
    const citados = itens.filter((i) => dito.includes(i.chave));
    // "queda de cabelo" contém "queda": fica o mais específico.
    const finais = citados.filter((i) => !citados.some((o) => o !== i && o.chave.includes(i.chave)));
    if (finais.length === 1) return finais[0]!.a;
    if (finais.length > 1) return padrao;
  }
  return padrao;
}
