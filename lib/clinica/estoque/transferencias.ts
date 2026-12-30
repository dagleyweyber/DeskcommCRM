/**
 * Pedidos de transferência da rede (Fase 4f — migrations 0252/0253) — servidor.
 *
 * Leitura com o client da SESSÃO: a RLS deixa a loja e a central do pedido lerem
 * (as duas com o módulo de estoque). Escrita só pelas funções da 0253, que
 * conferem de novo papel, módulo, lado (loja/central), estado e idempotência.
 * Re-exportado por `./server` (interface pública do módulo).
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import type {
  DespacharTransferenciaInput,
  EnvioDaTransferencia,
  EventoDaTransferencia,
  ItemDaTransferencia,
  LadoTransferencia,
  MinhaRede,
  ProdutoDaCentral,
  ReceberTransferenciaInput,
  SolicitarTransferenciaInput,
  StatusTransferencia,
  Transferencia,
  TransferenciaDetalhada,
} from "./index";

type Erro = { code?: string; message?: string; details?: string };
type Resultado<T> = { ok: true; data: T } | { ok: false; error: Erro };

async function rpc<T>(sb: SupabaseClient, fn: string, args: Record<string, unknown>): Promise<Resultado<T>> {
  const { data, error } = await sb.rpc(fn, args);
  if (error) return { ok: false, error };
  return { ok: true, data: data as T };
}

export const MENSAGENS_TRANSFERENCIA: Record<string, string> = {
  estoque_transferencia_nao_encontrada: "Pedido não encontrado.",
  estoque_transferencia_estado_invalido: "O pedido mudou de situação. Atualize a página.",
  estoque_transferencia_sem_rede: "Esta clínica não faz parte de uma rede. Fale com o suporte para ligar a central.",
  estoque_transferencia_central_nao_pede: "A central da rede não faz pedido para si mesma.",
  estoque_transferencia_central_sem_estoque: "A central da rede ainda não usa o módulo de estoque.",
  estoque_transferencia_sem_itens: "Adicione ao menos um produto ao pedido.",
  estoque_transferencia_item_repetido: "O mesmo produto aparece duas vezes no pedido.",
  estoque_transferencia_sem_saldo: "A central não tem saldo suficiente (fora de lote vencido) deste produto",
  estoque_transferencia_nada_a_enviar: "Informe ao menos um item com quantidade para despachar.",
  estoque_transferencia_conferencia_incompleta: "Confira todas as linhas do pedido antes de dar o recebimento.",
  estoque_transferencia_recebida_invalida: "A quantidade recebida não pode passar do que foi enviado.",
  estoque_transferencia_produto_incompativel:
    "Um produto da loja controla lote e o da central não (ou o contrário). Ajuste o cadastro do produto",
  estoque_frete_invalido: "Valor de frete inválido.",
  estoque_observacao_longa: "Observação longa demais.",
};

/**
 * Para erros que trazem o nome do produto no `details` do banco, a mensagem diz
 * qual é: "…deste produto: Ácido X". Devolve o mapa a passar para `falhaDoBanco`.
 */
export function mensagensComDetalhe(error: Erro, base: Record<string, string>): Record<string, string> {
  const chave = error.message?.trim();
  if (!chave || !error.details || !MENSAGENS_TRANSFERENCIA[chave]) return base;
  return { ...base, [chave]: `${MENSAGENS_TRANSFERENCIA[chave]}: ${error.details}.` };
}

// ---------------------------------------------------------------------------
// Rede e catálogo da central
// ---------------------------------------------------------------------------

export const minhaRede = (sb: SupabaseClient, orgId: string) => rpc<MinhaRede>(sb, "fn_rede_minha", { p_org: orgId });

export const catalogoDaCentral = (sb: SupabaseClient, orgId: string) =>
  rpc<{ central: { id: string; nome: string } | null; produtos: ProdutoDaCentral[]; motivo?: string }>(
    sb,
    "fn_estoque_rede_catalogo",
    { p_org: orgId },
  );

// ---------------------------------------------------------------------------
// Leitura
// ---------------------------------------------------------------------------

const COLUNAS =
  "id, numero, status, origem_org_id, destino_org_id, origem_nome, destino_nome, observacao, frete_cents, previsao_entrega, divergente, solicitado_por_nome, solicitado_em, aceito_em, separacao_em, despachado_em, recebido_em, encerrado_motivo, encerrado_em, atualizado_em";

type LinhaTransferencia = Omit<Transferencia, "lado" | "total_itens">;

function ladoDe(t: Pick<LinhaTransferencia, "origem_org_id">, orgId: string): LadoTransferencia {
  return t.origem_org_id === orgId ? "central" : "loja";
}

function normalizar(t: LinhaTransferencia, orgId: string, totalItens: number): Transferencia {
  return { ...t, frete_cents: Number(t.frete_cents), status: t.status as StatusTransferencia, lado: ladoDe(t, orgId), total_itens: totalItens };
}

/**
 * Os pedidos em que a org está, dos dois lados (a central vê os que recebeu; a
 * loja, os que fez): todos os EM ANDAMENTO + os 50 encerrados mais recentes.
 */
export async function listarTransferencias(sb: SupabaseClient, orgId: string): Promise<Resultado<Transferencia[]>> {
  const daOrg = `origem_org_id.eq.${orgId},destino_org_id.eq.${orgId}`;
  const [abertas, encerradas] = await Promise.all([
    sb.from("estoque_transferencias").select(COLUNAS).or(daOrg).in("status", ["solicitado", "aceito", "em_separacao", "despachado"]).order("solicitado_em", { ascending: false }).limit(500),
    sb.from("estoque_transferencias").select(COLUNAS).or(daOrg).in("status", ["recebido", "recusado", "cancelado"]).order("atualizado_em", { ascending: false }).limit(50),
  ]);
  if (abertas.error) return { ok: false, error: abertas.error };
  if (encerradas.error) return { ok: false, error: encerradas.error };
  const linhas = [...(abertas.data ?? []), ...(encerradas.data ?? [])] as LinhaTransferencia[];
  if (linhas.length === 0) return { ok: true, data: [] };

  const contagem = new Map<string, number>();
  const ids = linhas.map((l) => l.id);
  for (let k = 0; k < ids.length; k += 200) {
    const it = await sb.from("estoque_transferencia_itens").select("transferencia_id").in("transferencia_id", ids.slice(k, k + 200));
    if (it.error) return { ok: false, error: it.error };
    for (const r of (it.data ?? []) as Array<{ transferencia_id: string }>) {
      contagem.set(r.transferencia_id, (contagem.get(r.transferencia_id) ?? 0) + 1);
    }
  }
  return { ok: true, data: linhas.map((l) => normalizar(l, orgId, contagem.get(l.id) ?? 0)) };
}

export async function obterTransferencia(
  sb: SupabaseClient,
  orgId: string,
  id: string,
): Promise<Resultado<TransferenciaDetalhada | null>> {
  const cab = await sb
    .from("estoque_transferencias")
    .select(COLUNAS)
    .eq("id", id)
    .or(`origem_org_id.eq.${orgId},destino_org_id.eq.${orgId}`)
    .maybeSingle();
  if (cab.error) return { ok: false, error: cab.error };
  if (!cab.data) return { ok: true, data: null };
  const t = cab.data as LinhaTransferencia;

  const [itens, envios, eventos] = await Promise.all([
    sb.from("estoque_transferencia_itens").select("id, produto_central_id, nome, unidade, quantidade_solicitada, quantidade_enviada, posicao").eq("transferencia_id", id).order("posicao"),
    sb
      .from("estoque_transferencia_envios")
      .select("id, item_id, lote_codigo, validade, quantidade_enviada, custo_unitario_cents, frete_unitario_cents, quantidade_recebida, observacao")
      .eq("transferencia_id", id)
      .order("validade", { ascending: true, nullsFirst: false }),
    sb.from("estoque_transferencia_eventos").select("id, status, organization_id, ator_nome, nota, em").eq("transferencia_id", id).order("em"),
  ]);
  if (itens.error) return { ok: false, error: itens.error };
  if (envios.error) return { ok: false, error: envios.error };
  if (eventos.error) return { ok: false, error: eventos.error };

  const porItem = new Map<string, EnvioDaTransferencia[]>();
  for (const e of (envios.data ?? []) as Array<Record<string, unknown>>) {
    const envio: EnvioDaTransferencia = {
      id: String(e.id),
      item_id: String(e.item_id),
      lote_codigo: (e.lote_codigo as string | null) ?? null,
      validade: (e.validade as string | null) ?? null,
      quantidade_enviada: Number(e.quantidade_enviada),
      custo_unitario_cents: Number(e.custo_unitario_cents),
      frete_unitario_cents: Number(e.frete_unitario_cents),
      quantidade_recebida: e.quantidade_recebida === null ? null : Number(e.quantidade_recebida),
      observacao: (e.observacao as string | null) ?? null,
    };
    const lista = porItem.get(envio.item_id) ?? [];
    lista.push(envio);
    porItem.set(envio.item_id, lista);
  }

  const linhasItens: ItemDaTransferencia[] = ((itens.data ?? []) as Array<Record<string, unknown>>).map((i) => ({
    id: String(i.id),
    produto_central_id: String(i.produto_central_id),
    nome: String(i.nome),
    unidade: String(i.unidade),
    quantidade_solicitada: Number(i.quantidade_solicitada),
    quantidade_enviada: i.quantidade_enviada === null ? null : Number(i.quantidade_enviada),
    envios: porItem.get(String(i.id)) ?? [],
  }));

  const linhaDoTempo: EventoDaTransferencia[] = ((eventos.data ?? []) as Array<Record<string, unknown>>).map((e) => ({
    id: String(e.id),
    status: e.status as StatusTransferencia,
    lado: e.organization_id === t.origem_org_id ? "central" : "loja",
    ator_nome: (e.ator_nome as string | null) ?? null,
    nota: (e.nota as string | null) ?? null,
    em: String(e.em),
  }));

  return { ok: true, data: { ...normalizar(t, orgId, linhasItens.length), itens: linhasItens, eventos: linhaDoTempo } };
}

/**
 * O que pede atenção desta org agora — o número no topo da aba:
 * central → pedidos novos (ainda não recebidos); loja → pedidos a caminho (conferir).
 */
export async function pendenciasDaRede(sb: SupabaseClient, orgId: string): Promise<Resultado<{ novos: number; a_caminho: number }>> {
  const [novos, caminho] = await Promise.all([
    sb.from("estoque_transferencias").select("id", { count: "exact", head: true }).eq("origem_org_id", orgId).eq("status", "solicitado"),
    sb.from("estoque_transferencias").select("id", { count: "exact", head: true }).eq("destino_org_id", orgId).eq("status", "despachado"),
  ]);
  if (novos.error) return { ok: false, error: novos.error };
  if (caminho.error) return { ok: false, error: caminho.error };
  return { ok: true, data: { novos: novos.count ?? 0, a_caminho: caminho.count ?? 0 } };
}

// ---------------------------------------------------------------------------
// Escrita
// ---------------------------------------------------------------------------

type Passo = { id: string; status: StatusTransferencia; ja_estava: boolean };

export const solicitarTransferencia = (sb: SupabaseClient, orgId: string, input: SolicitarTransferenciaInput) =>
  rpc<{ id: string; numero: number; itens?: number; ja_existia: boolean }>(sb, "fn_estoque_transferencia_solicitar", { p_org: orgId, p_dados: input });

export const aceitarTransferencia = (sb: SupabaseClient, orgId: string, id: string) =>
  rpc<Passo>(sb, "fn_estoque_transferencia_aceitar", { p_org: orgId, p_transf: id });

export const separarTransferencia = (sb: SupabaseClient, orgId: string, id: string) =>
  rpc<Passo>(sb, "fn_estoque_transferencia_separar", { p_org: orgId, p_transf: id });

export const despacharTransferencia = (sb: SupabaseClient, orgId: string, id: string, input: DespacharTransferenciaInput) =>
  rpc<Passo & { linhas?: number }>(sb, "fn_estoque_transferencia_despachar", { p_org: orgId, p_transf: id, p_dados: input });

export const receberTransferencia = (sb: SupabaseClient, orgId: string, id: string, input: ReceberTransferenciaInput) =>
  rpc<Passo & { divergente?: boolean; faltou?: number }>(sb, "fn_estoque_transferencia_receber", { p_org: orgId, p_transf: id, p_dados: input });

export const cancelarTransferencia = (sb: SupabaseClient, orgId: string, id: string, motivo: string) =>
  rpc<Passo>(sb, "fn_estoque_transferencia_cancelar", { p_org: orgId, p_transf: id, p_motivo: motivo });

export const recusarTransferencia = (sb: SupabaseClient, orgId: string, id: string, motivo: string) =>
  rpc<Passo>(sb, "fn_estoque_transferencia_recusar", { p_org: orgId, p_transf: id, p_motivo: motivo });
