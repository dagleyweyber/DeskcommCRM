/** O que a tela das mensagens mostra e o que falta para ativar. Sem dependência de servidor. */
import { TEXTO_DO_MOTIVO, ehMotivoDePausa, type TextoDoMotivo } from "@/lib/campaigns/motivos-de-pausa";

import { CATEGORIAS_DO_RESGATE, NOME_DA_CATEGORIA, type CasoDoResgate, type CategoriaDoResgate, type MensagemDoResgate } from "./mensagens";

export interface NumeroDoResgate {
  id: string;
  nome: string;
  conectado: boolean;
  qualidade: string | null;
  limite: string | null;
}

export interface CapacidadeDoResgate {
  limite: number;
  sem_limite: boolean;
  origem_do_limite: "meta" | "informado" | "padrao";
  usados_por_outros: number;
  reservado_campanhas: number;
  livre: number;
  percentual: number;
  nota: string | null;
  teto: number;
  usados_pelo_resgate: number;
  disponivel: number;
  lote_inicial: boolean;
}

export interface ConfigDoResgate {
  canalId: string | null;
  velocidade: "cuidadosa" | "normal" | "rapida";
  volumeManual: number | null;
  limiteInformado: number | null;
  /** Preço de uma mensagem de marketing e de uma de utilidade: a Meta cobra diferente. */
  custoCentavos: number | null;
  custoUtilidadeCentavos: number | null;
  incluirHumanoParado: boolean;
  assuntos: string[];
  assuntoPadrao: string;
}

export interface MensagemNoPainel extends MensagemDoResgate {
  /** `categoria` é a que a Meta DECIDIU; `null` enquanto ela não informou. */
  modelo: { nome: string; situacao: string; motivo: string | null; categoria: string | null } | null;
}

export interface CasoNoPainel {
  ativo: boolean;
  salvo: boolean;
  mensagens: MensagemNoPainel[];
}

export interface PainelDoResgate {
  clinica: string;
  /** Chaves da clínica: criar modelo na Meta e enviar. As duas nascem desligadas. */
  liberado: { modelos: boolean; envio: boolean };
  /** Criar modelo na Meta é de administrador, como em Conexões. */
  podeCriarModelos: boolean;
  numeros: NumeroDoResgate[];
  config: ConfigDoResgate;
  capacidade: CapacidadeDoResgate | null;
  fila: { prontos: Record<string, number>; andando: Record<string, number>; humano_parado: number };
  pausa: { motivo: string | null; detalhe: string | null; em: string } | null;
  casos: Record<CasoDoResgate, CasoNoPainel>;
}

/** A Meta passou para marketing um modelo pedido como utilidade: custa mais e a clínica não aceitou isso. */
export function virouMarketing(pedida: CategoriaDoResgate, decidida: string | null | undefined): boolean {
  return pedida === "UTILITY" && decidida?.toUpperCase() === "MARKETING";
}

export function textoDaPausa(motivo: string | null): TextoDoMotivo {
  if (motivo === "categoria_mudou") {
    return {
      titulo: "A Meta mudou uma mensagem para marketing",
      acao: "Retomar aceita o preço de marketing. Para tentar utilidade de novo, desligue o caso, mude o texto e peça outra aprovação.",
    };
  }
  if (motivo === "falhas_seguidas") {
    return { titulo: "Envios falhando em sequência", acao: "Confira a conexão do número em Conexões e retome." };
  }
  return TEXTO_DO_MOTIVO[ehMotivoDePausa(motivo) ? motivo : "manual"];
}

/** O que ainda impede ativar um caso, em frases que dizem o que fazer. Vazio = pode ativar. */
export function pendenciasDoCaso(p: PainelDoResgate, caso: CasoDoResgate): string[] {
  const faltam: string[] = [];
  const numero = p.numeros.find((n) => n.id === p.config.canalId);
  if (!p.liberado.envio) faltam.push("Os envios do Resgate ainda não foram liberados para esta clínica.");
  if (!numero) faltam.push("Escolha o número oficial de envio.");
  else if (!numero.conectado) faltam.push("O número escolhido está desconectado.");
  else if (numero.qualidade?.toUpperCase() === "RED") faltam.push("O número está com nota vermelha na Meta.");
  const c = p.casos[caso];
  if (!c.salvo) faltam.push("Salve as mensagens deste caso.");
  else if (c.mensagens.some((m) => m.modelo?.situacao !== "APPROVED")) {
    faltam.push("As 3 mensagens precisam estar aprovadas na Meta.");
  }
  if (c.mensagens.some((m) => virouMarketing(m.categoria, m.modelo?.categoria))) {
    faltam.push("A Meta aprovou uma mensagem como marketing. Aceite a categoria ou mude o texto.");
  }
  for (const categoria of CATEGORIAS_DO_RESGATE) {
    if (precoDa(p.config, categoria) === null && c.mensagens.some((m) => categoriaCobrada(m) === categoria)) {
      faltam.push(`Informe o preço de ${NOME_DA_CATEGORIA[categoria].toLowerCase()} para ver o custo.`);
    }
  }
  return faltam;
}

const precoDa = (config: ConfigDoResgate, categoria: CategoriaDoResgate): number | null =>
  categoria === "MARKETING" ? config.custoCentavos : config.custoUtilidadeCentavos;

const categoriaCobrada = (m: MensagemNoPainel): CategoriaDoResgate =>
  virouMarketing(m.categoria, m.modelo?.categoria) ? "MARKETING" : m.categoria;

/**
 * Custo máximo em centavos: todos os prontos recebendo as 3 mensagens, menos o grupo sem mensagem.
 * `null` enquanto falta o preço de alguma categoria usada.
 */
export function custoMaximo(p: PainelDoResgate, caso: CasoDoResgate): { pessoas: number; centavos: number } | null {
  const precos = p.casos[caso].mensagens.map((m) => precoDa(p.config, categoriaCobrada(m)));
  if (precos.some((c) => c === null)) return null;
  const pessoas = Math.ceil((p.fila.prontos[caso] ?? 0) * 0.9);
  return { pessoas, centavos: Math.round(pessoas * precos.reduce<number>((soma, c) => soma + c!, 0)) };
}
