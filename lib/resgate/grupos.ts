/** Vocabulário do Resgate, sem dependência de servidor — a tela e a rota leem daqui. */

/** Os grupos que a tela lista pessoa por pessoa. Os demais só aparecem como contagem. */
export const GRUPOS_LISTADOS = ["avaliacao", "parou", "nunca", "esperando", "confirmar"] as const;
export type GrupoListado = (typeof GRUPOS_LISTADOS)[number];

export const TEXTO_DO_GRUPO: Record<GrupoListado, { titulo: string; explicacao: string; colunaData: string }> = {
  avaliacao: {
    titulo: "Agendou avaliação e não veio",
    explicacao: "Faltou ou cancelou a avaliação e não tem nova data.",
    colunaData: "Data da avaliação",
  },
  parou: {
    titulo: "Parou no meio da conversa",
    explicacao: "Já falou com a clínica e não respondeu à última mensagem há 1 dia ou mais.",
    colunaData: "Última fala da pessoa",
  },
  nunca: {
    titulo: "Nunca respondeu",
    explicacao: "A clínica escreveu há 1 dia ou mais e a pessoa nunca falou.",
    colunaData: "Última mensagem da clínica",
  },
  esperando: {
    titulo: "Esperando resposta da clínica",
    explicacao: "A última mensagem foi da pessoa. Quem precisa responder é a clínica.",
    colunaData: "Última fala da pessoa",
  },
  confirmar: {
    titulo: "Confirmar presença",
    explicacao: "O horário já passou e a agenda não diz se a pessoa veio.",
    colunaData: "Data do horário",
  },
};

/** Quem fica de fora, na ordem em que a tela explica. */
export const FORA_DO_RESGATE: ReadonlyArray<{ grupo: string; rotulo: string }> = [
  { grupo: "cliente", rotulo: "Já é cliente" },
  { grupo: "horario_futuro", rotulo: "Tem horário marcado" },
  { grupo: "atendimento_humano", rotulo: "Em atendimento humano" },
  { grupo: "em_fluxo", rotulo: "Já está em um Fluxo" },
  { grupo: "em_resgate", rotulo: "Recebendo o Resgate agora" },
  { grupo: "resgatado_recente", rotulo: "Passou pelo Resgate há menos de 90 dias" },
  { grupo: "recente", rotulo: "Conversou nas últimas 24 horas" },
  { grupo: "bloqueado", rotulo: "Bloqueado ou pediu para sair" },
  { grupo: "so_campanha", rotulo: "Só recebeu campanha e nunca falou" },
  { grupo: "sem_conversa", rotulo: "Sem conversa no WhatsApp" },
];

export interface ContagemDoGrupo {
  pessoas: number;
  ultimos30Dias: number;
  semNegocio: number;
}

export interface ResumoDoResgate {
  grupos: Record<string, ContagemDoGrupo>;
  agendaIntegrada: boolean;
}

export interface PessoaDoResgate {
  id: string;
  nome: string;
  telefone: string | null;
  conversaId: string | null;
  referencia: string;
  ultimaDaPessoa: string | null;
  ultimaDaClinica: string | null;
  negocio: "aberto" | "fechado" | "sem_negocio";
}
