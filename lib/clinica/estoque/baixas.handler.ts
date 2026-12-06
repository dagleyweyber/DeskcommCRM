/**
 * Saídas automáticas do estoque (Fase 4b — migration 0241).
 *
 * Venda e sessão não chamam o estoque (ADR-0005, regra 3): elas PUBLICAM fatos
 * no `event_log` e estes consumidores dão a baixa pelas funções do banco, que
 * fazem FEFO, gravam o livro-razão e são idempotentes pela chave derivada do
 * documento — o dreno pode entregar o mesmo evento de novo sem baixar em dobro.
 *
 *   clinica_venda.produtos_confirmados  → `venda` por item de produto
 *   clinica_sessao.confirmada           → `consumo` dos insumos da ficha técnica
 *   clinica_sessao.estornada            → estorno dos consumos daquela sessão
 *
 * Sem saldo NÃO é erro: a venda já foi feita (R-EST-02, "permitir com alerta" —
 * o alerta é dado antes, na tela da venda); a posição fica negativa e aparece em
 * vermelho no Estoque. Erro de banco → `error`, e o dreno tenta de novo.
 */
import type { EventHandler, EventRow, HandlerResult } from "@/lib/event-log/dispatcher";
import { createAdminClient } from "@/lib/supabase/admin";

export const ESTOQUE_VENDA_BAIXA_KEY = "estoque-venda-baixa";
export const ESTOQUE_SESSAO_INSUMOS_KEY = "estoque-sessao-insumos";

type Admin = ReturnType<typeof createAdminClient>;

type Baixa = { ja_existia?: boolean; pulado?: string; sem_lote?: number; saldo_depois?: number };

function resultado(key: string) {
  return (status: HandlerResult["status"], detail?: string): HandlerResult => ({ consumer_key: key, status, detail });
}

async function baixar(
  admin: Admin,
  org: string,
  args: { produto: string; quantidade: number; tipo: "venda" | "consumo"; refTipo: string; refId: string; chave: string },
): Promise<{ ok: true; data: Baixa } | { ok: false; erro: string }> {
  const { data, error } = await admin.rpc("fn_estoque_baixar", {
    p_org: org,
    p_produto: args.produto,
    p_quantidade: args.quantidade,
    p_tipo: args.tipo,
    p_ref_tipo: args.refTipo,
    p_ref_id: args.refId,
    p_chave: args.chave,
  });
  if (error) return { ok: false, erro: error.message };
  return { ok: true, data: (data ?? {}) as Baixa };
}

/** Resumo para `event_log.consumed_by`/detalhe: quantas baixas, quantas negativas. */
function resumo(baixas: Baixa[]): string {
  const novas = baixas.filter((b) => b.ja_existia === false).length;
  const repetidas = baixas.filter((b) => b.ja_existia === true).length;
  const negativas = baixas.filter((b) => typeof b.saldo_depois === "number" && b.saldo_depois < 0).length;
  return `baixas=${novas} repetidas=${repetidas} saldo_negativo=${negativas}`;
}

// ---------------------------------------------------------------------------
// Venda de produto
// ---------------------------------------------------------------------------

type ItemVendido = { item_id?: string; produto_id?: string; quantidade?: number };

export async function baixarVenda(row: EventRow, admin: Admin): Promise<HandlerResult> {
  const r = resultado(ESTOQUE_VENDA_BAIXA_KEY);
  const itens = (row.payload as { itens?: ItemVendido[] }).itens ?? [];
  const validos = itens.filter(
    (i): i is Required<ItemVendido> => !!i.item_id && !!i.produto_id && typeof i.quantidade === "number" && i.quantidade > 0,
  );
  if (validos.length === 0) return r("skipped", "venda_sem_produto");

  const feitas: Baixa[] = [];
  for (const item of validos) {
    const b = await baixar(admin, row.organization_id, {
      produto: item.produto_id,
      quantidade: item.quantidade,
      tipo: "venda",
      refTipo: "clinica_venda_item",
      refId: item.item_id,
      chave: `venda:${item.item_id}`,
    });
    if (!b.ok) return r("error", b.erro);
    if (b.data.pulado === "modulo_inativo") return r("skipped", "modulo_inativo");
    feitas.push(b.data);
  }
  return r("ok", resumo(feitas));
}

export const estoqueVendaBaixaHandler: EventHandler = {
  key: ESTOQUE_VENDA_BAIXA_KEY,
  events: ["clinica_venda.produtos_confirmados"],
  async handle(row) {
    return baixarVenda(row, createAdminClient());
  },
};

// ---------------------------------------------------------------------------
// Insumos da sessão (ficha técnica)
// ---------------------------------------------------------------------------

export async function baixarInsumosDaSessao(row: EventRow, admin: Admin): Promise<HandlerResult> {
  const r = resultado(ESTOQUE_SESSAO_INSUMOS_KEY);
  const p = row.payload as { sessao_id?: string; event_type_id?: string | null };
  if (!p.sessao_id) return r("skipped", "sem_sessao");

  if (row.event_type === "clinica_sessao.estornada") {
    const { data, error } = await admin.rpc("fn_estoque_estornar_referencia", {
      p_org: row.organization_id,
      p_ref_tipo: "clinica_sessao",
      p_ref_id: p.sessao_id,
      p_motivo: "Sessão estornada",
    });
    if (error) return r("error", error.message);
    return r("ok", `estornos=${Number(data ?? 0)}`);
  }

  if (!p.event_type_id) return r("skipped", "sessao_sem_servico");

  // A confirmação pode ser reprocessada DEPOIS do estorno (falhou e o dreno
  // tentou de novo). Se a sessão já foi estornada, consumir agora deixaria o
  // insumo baixado para sempre.
  const estornada = await admin
    .from("event_log")
    .select("id")
    .eq("organization_id", row.organization_id)
    .eq("event_type", "clinica_sessao.estornada")
    .eq("entity_id", p.sessao_id)
    .limit(1);
  if (estornada.error) return r("error", estornada.error.message);
  if ((estornada.data ?? []).length > 0) return r("skipped", "sessao_estornada");

  const ficha = await admin
    .from("estoque_fichas_tecnicas")
    .select("produto_id, quantidade")
    .eq("organization_id", row.organization_id)
    .eq("event_type_id", p.event_type_id)
    .order("posicao");
  if (ficha.error) return r("error", ficha.error.message);
  const itens = (ficha.data ?? []) as Array<{ produto_id: string; quantidade: number }>;
  if (itens.length === 0) return r("skipped", "servico_sem_ficha");

  const feitas: Baixa[] = [];
  for (const item of itens) {
    const b = await baixar(admin, row.organization_id, {
      produto: item.produto_id,
      quantidade: Number(item.quantidade),
      tipo: "consumo",
      refTipo: "clinica_sessao",
      refId: p.sessao_id,
      chave: `consumo:${p.sessao_id}:${item.produto_id}`,
    });
    if (!b.ok) return r("error", b.erro);
    if (b.data.pulado === "modulo_inativo") return r("skipped", "modulo_inativo");
    feitas.push(b.data);
  }
  return r("ok", resumo(feitas));
}

export const estoqueSessaoInsumosHandler: EventHandler = {
  key: ESTOQUE_SESSAO_INSUMOS_KEY,
  events: ["clinica_sessao.confirmada", "clinica_sessao.estornada"],
  async handle(row) {
    return baixarInsumosDaSessao(row, createAdminClient());
  },
};
