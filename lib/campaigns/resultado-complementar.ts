/**
 * O que o painel da campanha mostra ALÉM do que a Meta informa (migration 0244):
 *
 *  - cliques nos botões de RESPOSTA RÁPIDA do modelo. O painel só contava o clique no link do
 *    CRM (`whatsapp_campaign_links`), que não existe num modelo de resposta rápida: o toque
 *    chega como mensagem recebida `type = 'button'`. Conta pessoas (cada uma uma vez), até 72 h
 *    depois do envio — a mesma régua de "Responderam";
 *  - o resultado do lado do CRM, SEM limite de tempo: atendimentos realizados, vendas e valor
 *    vendido de quem recebeu a campanha, registrados no CRM depois do envio.
 *
 * A conta é do banco (`fn_resultado_complementar_da_campanha`), numa ida só: ler os
 * destinatários aqui passaria pelo corte de 1.000 linhas do PostgREST.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

export interface ResultadoComplementar {
  /** Pessoas que tocaram em algum botão de resposta rápida (cada uma conta uma vez). */
  cliques_botao: number;
  /** Quantas pessoas tocaram em cada botão, pelo texto do botão. */
  cliques_por_botao: Record<string, number>;
  agendamentos_realizados: number;
  vendas: number;
  valor_vendido_cents: number;
}

export async function resultadoComplementarDaCampanha(
  admin: SupabaseClient,
  organizationId: string,
  campaignId: string,
): Promise<ResultadoComplementar | null> {
  const { data, error } = await admin.rpc("fn_resultado_complementar_da_campanha", {
    p_org: organizationId,
    p_campaign: campaignId,
  });
  if (error || !data) return null;
  const bruto = data as Partial<ResultadoComplementar>;
  return {
    cliques_botao: Number(bruto.cliques_botao ?? 0),
    cliques_por_botao: bruto.cliques_por_botao ?? {},
    agendamentos_realizados: Number(bruto.agendamentos_realizados ?? 0),
    vendas: Number(bruto.vendas ?? 0),
    valor_vendido_cents: Number(bruto.valor_vendido_cents ?? 0),
  };
}

/** O modelo tem botão de resposta rápida ("Quero meu presente", "Não tenho interesse")? */
export function temBotaoDeResposta(components: unknown): boolean {
  if (!Array.isArray(components)) return false;
  return components.some((c) => {
    const bloco = c as { type?: unknown; buttons?: unknown } | null;
    if (String(bloco?.type ?? "").toUpperCase() !== "BUTTONS" || !Array.isArray(bloco?.buttons)) return false;
    return bloco.buttons.some((b) => String((b as { type?: unknown } | null)?.type ?? "").toUpperCase() === "QUICK_REPLY");
  });
}

/**
 * O número do cartão "Cliques no botão": cliques no link do CRM + pessoas que tocaram num botão
 * de resposta. `null` (o painel mostra "—") só quando a campanha não tem como medir clique: sem
 * link, sem botão de resposta no modelo e ninguém tocou. Com botão e ninguém tocando é 0.
 */
export function totalDeCliques(opcoes: {
  /** Soma de `whatsapp_campaign_links.cliques`; `null` quando a campanha não tem link. */
  cliquesNosLinks: number | null;
  cliquesNosBotoes: number;
  modeloTemBotaoDeResposta: boolean;
}): number | null {
  const { cliquesNosLinks, cliquesNosBotoes, modeloTemBotaoDeResposta } = opcoes;
  if (cliquesNosLinks === null && !modeloTemBotaoDeResposta && cliquesNosBotoes === 0) return null;
  return (cliquesNosLinks ?? 0) + cliquesNosBotoes;
}
