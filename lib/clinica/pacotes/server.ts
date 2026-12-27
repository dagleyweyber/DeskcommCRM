/**
 * Pacote do cliente — acesso ao banco (servidor).
 *
 * Leitura com o client da SESSÃO (RLS); escrita só pelas funções da 0232, que
 * conferem papel, módulo, org e motivo de novo. Saldo vem da view
 * `clinica_pacote_saldos_atuais` (soma do livro-razão) — nunca de coluna.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { rotuloDoContato } from "@/lib/contacts/rotulo-do-contato";

import {
  situacaoDoPacote,
  type AvisoDoPacote,
  type EventoDoPacote,
  type MovimentoDoPacote,
  type PacoteDetalhe,
  type PacoteDoCliente,
  type SaldoDoPacote,
  type SituacaoPacote,
  type StatusPacote,
} from "./index";

type Erro = { code?: string; message?: string };
type Resultado<T> = { ok: true; data: T } | { ok: false; error: Erro };

export const MENSAGENS_PACOTE: Record<string, string> = {
  clinica_pacote_nao_encontrado: "Pacote não encontrado.",
  clinica_pacote_nao_congelavel: "Este pacote não permite congelamento.",
  clinica_pacote_estado_invalido: "O pacote não está numa situação que permita esta ação. Atualize a página.",
  clinica_pacote_congelamento_esgotado: "O pacote já usou todos os dias de congelamento permitidos.",
  clinica_pacote_dias_invalidos: "Informe de 1 a 3650 dias.",
  clinica_pacote_quantidade_invalida: "Quantidade inválida.",
  clinica_pacote_saldo_insuficiente: "O ajuste deixaria o saldo negativo.",
  clinica_motivo_obrigatorio: "Escreva o motivo (mínimo 5 caracteres).",
  clinica_sem_permissao: "Seu papel não permite esta ação.",
  clinica_modulo_inativo: "Módulo não contratado.",
};

const COLUNAS =
  "id, contact_id, venda_id, contrato_id, origem, origem_sistema, originais_migracao:snapshot->contrato->arquivos, nome, status, ativado_em, expira_em, congelavel, max_congelamento_dias, congelado_desde, dias_congelados, contacts(name, display_name, phone_number)";

type LinhaPacote = Omit<PacoteDoCliente, "contato_nome" | "situacao" | "saldos" | "saldo_total" | "contratado_total"> & {
  contacts: { name: string | null; display_name: string | null; phone_number: string | null } | null;
};

async function saldosDe(sb: SupabaseClient, orgId: string, pacoteIds: string[]): Promise<Resultado<Map<string, SaldoDoPacote[]>>> {
  const mapa = new Map<string, SaldoDoPacote[]>();
  if (pacoteIds.length === 0) return { ok: true, data: mapa };
  const { data, error } = await sb
    .from("clinica_pacote_saldos_atuais")
    .select("saldo_id, pacote_id, event_type_id, servico_nome, quantidade_contratada, valor_unitario_cents, saldo, usadas, posicao")
    .eq("organization_id", orgId)
    .in("pacote_id", pacoteIds)
    .order("posicao");
  if (error) return { ok: false, error };
  for (const r of (data ?? []) as Array<SaldoDoPacote & { pacote_id: string }>) {
    const { pacote_id, ...saldo } = r;
    mapa.set(pacote_id, [...(mapa.get(pacote_id) ?? []), saldo]);
  }
  return { ok: true, data: mapa };
}

function montar(l: LinhaPacote, saldos: SaldoDoPacote[]): PacoteDoCliente {
  const { contacts, ...resto } = l;
  const saldoTotal = saldos.reduce((s, x) => s + x.saldo, 0);
  return {
    ...resto,
    status: resto.status as StatusPacote,
    contato_nome: rotuloDoContato(contacts),
    saldos,
    saldo_total: saldoTotal,
    contratado_total: saldos.reduce((s, x) => s + x.quantidade_contratada, 0),
    situacao: situacaoDoPacote({ status: resto.status as StatusPacote, expira_em: resto.expira_em, saldo_total: saldoTotal }),
  };
}

export async function listarPacotes(
  sb: SupabaseClient,
  orgId: string,
  filtro: { contactId?: string; situacao?: SituacaoPacote },
): Promise<Resultado<PacoteDoCliente[]>> {
  let q = sb.from("clinica_pacotes_cliente").select(COLUNAS).eq("organization_id", orgId).order("expira_em", { ascending: true }).limit(500);
  if (filtro.contactId) q = q.eq("contact_id", filtro.contactId);
  const { data, error } = await q;
  if (error) return { ok: false, error };
  const linhas = (data ?? []) as unknown as LinhaPacote[];
  const saldos = await saldosDe(sb, orgId, linhas.map((l) => l.id));
  if (!saldos.ok) return saldos;
  const pacotes = linhas.map((l) => montar(l, saldos.data.get(l.id) ?? []));
  return { ok: true, data: filtro.situacao ? pacotes.filter((p) => p.situacao === filtro.situacao) : pacotes };
}

export async function lerPacote(sb: SupabaseClient, orgId: string, id: string): Promise<Resultado<PacoteDetalhe | null>> {
  const { data, error } = await sb.from("clinica_pacotes_cliente").select(COLUNAS).eq("organization_id", orgId).eq("id", id).maybeSingle();
  if (error) return { ok: false, error };
  if (!data) return { ok: true, data: null };
  const linha = data as unknown as LinhaPacote;

  const [saldos, movs, evs, avs] = await Promise.all([
    saldosDe(sb, orgId, [id]),
    sb
      .from("clinica_pacote_movimentos")
      .select("id, saldo_id, tipo, quantidade, motivo, created_at")
      .eq("organization_id", orgId)
      .eq("pacote_id", id)
      .order("created_at", { ascending: false })
      .limit(500),
    sb
      .from("clinica_pacote_eventos")
      .select("id, tipo, motivo, payload, ocorrido_em")
      .eq("organization_id", orgId)
      .eq("pacote_id", id)
      .order("ocorrido_em", { ascending: false })
      .limit(200),
    sb
      .from("clinica_pacote_avisos")
      .select("id, tipo, status, motivo, created_at")
      .eq("organization_id", orgId)
      .eq("pacote_id", id)
      .order("created_at", { ascending: false })
      .limit(100),
  ]);
  if (!saldos.ok) return saldos;
  if (movs.error) return { ok: false, error: movs.error };
  if (evs.error) return { ok: false, error: evs.error };
  if (avs.error) return { ok: false, error: avs.error };

  return {
    ok: true,
    data: {
      ...montar(linha, saldos.data.get(id) ?? []),
      movimentos: (movs.data ?? []) as MovimentoDoPacote[],
      eventos: (evs.data ?? []) as EventoDoPacote[],
      avisos: (avs.data ?? []) as AvisoDoPacote[],
    },
  };
}

// ---------------------------------------------------------------------------
// Ações do gerente (funções da 0232)
// ---------------------------------------------------------------------------

async function rpc<T>(sb: SupabaseClient, fn: string, args: Record<string, unknown>): Promise<Resultado<T>> {
  const { data, error } = await sb.rpc(fn, args);
  if (error) return { ok: false, error };
  return { ok: true, data: data as T };
}

export const congelarPacote = (sb: SupabaseClient, orgId: string, id: string, motivo: string) =>
  rpc<{ id: string; status: string }>(sb, "fn_clinica_pacote_congelar", { p_org: orgId, p_pacote: id, p_motivo: motivo });

export const descongelarPacote = (sb: SupabaseClient, orgId: string, id: string, motivo: string) =>
  rpc<{ id: string; status: string; dias_somados: number }>(sb, "fn_clinica_pacote_descongelar", {
    p_org: orgId,
    p_pacote: id,
    p_motivo: motivo,
  });

export const prorrogarPacote = (sb: SupabaseClient, orgId: string, id: string, dias: number, motivo: string) =>
  rpc<{ id: string; expira_em: string }>(sb, "fn_clinica_pacote_prorrogar", {
    p_org: orgId,
    p_pacote: id,
    p_dias: dias,
    p_motivo: motivo,
  });

export const ajustarSaldo = (sb: SupabaseClient, orgId: string, saldoId: string, quantidade: number, motivo: string) =>
  rpc<{ saldo_id: string; saldo: number }>(sb, "fn_clinica_pacote_ajustar", {
    p_org: orgId,
    p_saldo: saldoId,
    p_quantidade: quantidade,
    p_motivo: motivo,
  });

// Sessões (Fase 3b): fora do módulo só se importa `index` ou `server` (ADR-0002).
export {
  CLINICA_SESSAO_RESPOSTA_KEY,
  MENSAGENS_SESSAO,
  TEMPLATE_CONFIRMAR_SESSAO,
  canaisParaConfirmacao,
  clinicaSessaoRespostaHandler,
  confirmarPresencial,
  decidirSessao,
  listarSessoes,
  registrarSessao,
} from "./sessoes";
export { CLINICA_SESSAO_AGENDA_KEY, clinicaSessaoAgendaHandler } from "./agenda.handler";

export { passadaDeVencimento, type ResultadoDaPassada } from "./avisos";
