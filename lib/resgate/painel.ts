/** O que a tela das mensagens mostra e o que falta para ativar. Sem dependência de servidor. */
import { TEXTO_DO_MOTIVO, ehMotivoDePausa, type TextoDoMotivo } from "@/lib/campaigns/motivos-de-pausa";

import type { CasoDoResgate, MensagemDoResgate } from "./mensagens";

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
  custoCentavos: number | null;
  incluirHumanoParado: boolean;
  assuntos: string[];
  assuntoPadrao: string;
}

export interface MensagemNoPainel extends MensagemDoResgate {
  modelo: { nome: string; situacao: string; motivo: string | null } | null;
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

export function textoDaPausa(motivo: string | null): TextoDoMotivo {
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
  if (p.config.custoCentavos === null) faltam.push("Informe o preço por mensagem para ver o custo.");
  return faltam;
}

/** Custo máximo em centavos: todos os prontos recebendo as 3 mensagens, menos o grupo sem mensagem. */
export function custoMaximo(prontos: number, custoCentavos: number): { pessoas: number; centavos: number } {
  const pessoas = Math.ceil(prontos * 0.9);
  return { pessoas, centavos: Math.round(pessoas * 3 * custoCentavos) };
}
