/**
 * Venda — acesso ao banco (servidor).
 *
 * Toda função recebe o client da SESSÃO de quem chama e o `orgId` do gate
 * (`exigirClinica`), nunca do body. A escrita é só por função do banco
 * (migration 0229): ela confere sessão, módulo, papel e org de novo — a rota
 * é a primeira trava, o banco a última.
 *
 * O CPF chega em claro só até aqui: vira HMAC + AES-256-GCM antes de sair do
 * processo (lib/contacts/cpf). Nunca vai para log, audit ou resposta.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { cifrarCpfBytes, hashCpf } from "@/lib/contacts/cpf";
import { rotuloDoContato } from "@/lib/contacts/rotulo-do-contato";

import type { StatusVenda, Venda, VendaCriada, VendaInput, VendaResumo } from "./index";
import { derivarPainel, normalizarPainel, type MetaInput, type PainelVendas } from "./painel";

type Resultado<T> = { ok: true; data: T } | { ok: false; error: { code?: string; message?: string } };

/** Mensagem para cada erro nomeado das funções da 0229 (lida por `falhaDoBanco`). */
export const MENSAGENS_VENDA: Record<string, string> = {
  duplicado: "Este CPF já está cadastrado em outro contato desta clínica.",
  clinica_venda_sem_documento: "Informe o CPF e a data de nascimento do cliente.",
  clinica_venda_documento_incompleto: "Informe o CPF e a data de nascimento do cliente.",
  clinica_venda_cpf_divergente:
    "Este contato já tem outro CPF cadastrado. Confira o número ou corrija pela ficha do contato.",
  clinica_venda_nascimento_divergente:
    "Este contato já tem outra data de nascimento. Confira ou corrija pela ficha do contato.",
  clinica_venda_nascimento_invalido: "Data de nascimento inválida.",
  clinica_venda_contato_invalido: "Contato não encontrado (ou anonimizado).",
  clinica_venda_lead_invalido: "O negócio informado não é deste contato.",
  clinica_venda_sem_itens: "Adicione ao menos um pacote ou produto.",
  clinica_venda_itens_demais: "Itens demais numa venda só (máximo 50).",
  clinica_venda_quantidade_invalida: "Quantidade inválida.",
  clinica_venda_item_indisponivel: "Algum item foi arquivado ou não está à venda. Atualize a página.",
  clinica_venda_item_tipo_invalido: "Item inválido.",
  clinica_venda_desconto_invalido: "Desconto inválido.",
  clinica_venda_desconto_maior_que_total: "O desconto não pode ser maior que o valor da venda.",
  clinica_venda_sem_pagamento: "Informe a forma de pagamento.",
  clinica_venda_pagamentos_demais: "No máximo 10 formas de pagamento por venda.",
  clinica_venda_pagamento_nao_fecha: "A soma dos pagamentos precisa ser igual ao total da venda.",
  clinica_venda_sem_chave: "Pedido sem chave de idempotência.",
  clinica_venda_nao_encontrada: "Venda não encontrada.",
  clinica_venda_estado_invalido: "Esta venda já mudou de situação. Atualize a página.",
  clinica_motivo_obrigatorio: "Escreva o motivo (mínimo 5 caracteres).",
  clinica_desconto_acima_do_seu_limite: "Este desconto passa do seu limite. Peça ao dono da clínica para aprovar.",
  clinica_sem_permissao: "Seu papel não permite esta ação.",
  clinica_modulo_inativo: "Módulo não contratado.",
  clinica_cliente_nome_incompleto: "Informe o nome completo do cliente (nome e sobrenome).",
  clinica_cliente_cep_invalido: "Informe um CEP válido (8 números).",
  clinica_cliente_telefone_invalido: "Informe o telefone do cliente com DDD.",
  clinica_cliente_telefone_em_uso: "Este telefone já é de outro contato desta clínica. Confira o número ou use aquele contato.",
};

// ---------------------------------------------------------------------------
// Criar
// ---------------------------------------------------------------------------

export async function criarVenda(
  sb: SupabaseClient,
  orgId: string,
  input: VendaInput,
): Promise<Resultado<VendaCriada>> {
  // 1º o cadastro do cliente (0255): o contrato sai com nome completo, CEP e
  // telefone. Fica gravado mesmo se a venda falhar depois — é dado correto do
  // cliente, e a venda reenviada (mesma chave) não repete nada.
  const cadastro = await sb.rpc("fn_clinica_completar_cadastro_cliente", {
    p_org: orgId,
    p_contato: input.contact_id,
    p_dados: input.cadastro,
  });
  if (cadastro.error) return { ok: false, error: cadastro.error };

  const documento: Record<string, string> = {};
  if (input.documento?.cpf) {
    documento.cpf_hash = hashCpf(input.documento.cpf);
    documento.cpf_cifrado_hex = cifrarCpfBytes(input.documento.cpf).toString("hex");
  }
  if (input.documento?.nascimento) documento.nascimento = input.documento.nascimento;

  const dados = {
    idempotency_key: input.idempotency_key,
    contact_id: input.contact_id,
    lead_id: input.lead_id ?? null,
    observacoes: input.observacoes ?? null,
    documento,
    itens: input.itens,
    desconto: input.desconto ?? { tipo: "valor", valor: 0 },
    pagamentos: input.pagamentos,
  };

  const { data, error } = await sb.rpc("fn_clinica_criar_venda", { p_org: orgId, p_dados: dados });
  if (error) return { ok: false, error };
  return { ok: true, data: data as VendaCriada };
}

// ---------------------------------------------------------------------------
// Aprovar / cancelar
// ---------------------------------------------------------------------------

export async function aprovarDesconto(
  sb: SupabaseClient,
  orgId: string,
  vendaId: string,
  motivo: string,
): Promise<Resultado<{ id: string; status: StatusVenda }>> {
  const { data, error } = await sb.rpc("fn_clinica_aprovar_desconto_venda", {
    p_org: orgId,
    p_venda: vendaId,
    p_motivo: motivo,
  });
  if (error) return { ok: false, error };
  return { ok: true, data: data as { id: string; status: StatusVenda } };
}

export async function cancelarVenda(
  sb: SupabaseClient,
  orgId: string,
  vendaId: string,
  motivo: string,
): Promise<Resultado<{ id: string; status: StatusVenda }>> {
  const { data, error } = await sb.rpc("fn_clinica_cancelar_venda", {
    p_org: orgId,
    p_venda: vendaId,
    p_motivo: motivo,
  });
  if (error) return { ok: false, error };
  return { ok: true, data: data as { id: string; status: StatusVenda } };
}

// ---------------------------------------------------------------------------
// Leitura
// ---------------------------------------------------------------------------

const COLUNAS_RESUMO =
  "id, contact_id, lead_id, vendedor_user_id, status, subtotal_cents, desconto_cents, total_cents, currency, created_at, confirmada_em, cancelada_em, contacts(name, display_name, phone_number)";

type ContatoEmbutido = { name: string | null; display_name: string | null; phone_number: string | null } | null;

function paraResumo(r: Record<string, unknown>): VendaResumo {
  const { contacts, ...resto } = r as Record<string, unknown> & { contacts: ContatoEmbutido };
  return { ...(resto as unknown as VendaResumo), contato_nome: rotuloDoContato(contacts) };
}

export async function listarVendas(
  sb: SupabaseClient,
  orgId: string,
  filtro: { status?: StatusVenda; contactId?: string; limite?: number },
): Promise<Resultado<VendaResumo[]>> {
  let q = sb
    .from("clinica_vendas")
    .select(COLUNAS_RESUMO)
    .eq("organization_id", orgId)
    .order("created_at", { ascending: false })
    .limit(Math.min(filtro.limite ?? 100, 200));
  if (filtro.status) q = q.eq("status", filtro.status);
  if (filtro.contactId) q = q.eq("contact_id", filtro.contactId);
  const { data, error } = await q;
  if (error) return { ok: false, error };
  return { ok: true, data: (data ?? []).map((r) => paraResumo(r as Record<string, unknown>)) };
}

export async function lerVenda(sb: SupabaseClient, orgId: string, id: string): Promise<Resultado<Venda | null>> {
  const { data, error } = await sb
    .from("clinica_vendas")
    .select(
      `${COLUNAS_RESUMO}, origem, observacoes, desconto_aprovado_por, desconto_aprovado_em, desconto_motivo,
       cancelada_por, cancelamento_motivo,
       itens:clinica_venda_itens(id, tipo, pacote_modelo_id, produto_id, descricao, quantidade, preco_unitario_cents, subtotal_cents, desconto_cents, total_cents, snapshot, posicao),
       pagamentos:clinica_venda_pagamentos(id, forma, valor_cents, parcelas, primeiro_vencimento, observacao, posicao)`,
    )
    .eq("organization_id", orgId)
    .eq("id", id)
    .maybeSingle();
  if (error) return { ok: false, error };
  if (!data) return { ok: true, data: null };
  const bruto = data as unknown as Record<string, unknown> & {
    itens: Venda["itens"];
    pagamentos: Venda["pagamentos"];
  };
  const venda = {
    ...paraResumo(bruto),
    itens: [...(bruto.itens ?? [])].sort((a, b) => a.posicao - b.posicao),
    pagamentos: [...(bruto.pagamentos ?? [])].sort((a, b) => a.posicao - b.posicao),
  } as Venda;
  return { ok: true, data: venda };
}

// ---------------------------------------------------------------------------
// Contexto da tela "Nova venda"
// ---------------------------------------------------------------------------

export interface ContextoNovaVenda {
  contato: {
    id: string;
    nome: string;
    /** Nome gravado no cadastro (pode estar incompleto — a tela pede o completo). */
    nome_cadastro: string;
    tem_cpf: boolean;
    nascimento: string | null;
    telefone: string | null;
    cep: string | null;
  };
  lead: { id: string; titulo: string; origem: string } | null;
}

/** O que a tela precisa saber do contato antes de vender (sem o CPF em si). */
export async function contextoNovaVenda(
  sb: SupabaseClient,
  orgId: string,
  contactId: string,
  /**
   * Perfil Financeiro (0282): não lê crm_leads. O negócio aberto do paciente vem
   * da fn_clinica_lead_aberto_do_contato (só aquele contato).
   */
  opcoes: { perfilFinanceiro?: boolean } = {},
): Promise<Resultado<ContextoNovaVenda | null>> {
  const { data: c, error } = await sb
    .from("contacts")
    .select("id, name, display_name, cpf_hash, birthdate, phone_number, postal_code, is_anonymized, is_merged_into")
    .eq("organization_id", orgId)
    .eq("id", contactId)
    .maybeSingle();
  if (error) return { ok: false, error };
  const contato = c as
    | {
        id: string;
        name: string | null;
        display_name: string | null;
        cpf_hash: string | null;
        birthdate: string | null;
        phone_number: string | null;
        postal_code: string | null;
        is_anonymized: boolean;
        is_merged_into: string | null;
      }
    | null;
  if (!contato || contato.is_anonymized || contato.is_merged_into) return { ok: true, data: null };

  const { data: l, error: errLead } = opcoes.perfilFinanceiro
    ? await sb
        .rpc("fn_clinica_lead_aberto_do_contato", { p_org: orgId, p_contact: contactId })
        .maybeSingle()
    : await sb
        .from("crm_leads")
        .select("id, title, source")
        .eq("organization_id", orgId)
        .eq("contact_id", contactId)
        .eq("status", "open")
        .order("updated_at", { ascending: false })
        .limit(1)
        .maybeSingle();
  if (errLead) return { ok: false, error: errLead };
  const lead = l as { id: string; title: string; source: string } | null;

  return {
    ok: true,
    data: {
      contato: {
        id: contato.id,
        nome: rotuloDoContato(contato),
        nome_cadastro: (contato.name ?? contato.display_name ?? "").trim(),
        tem_cpf: !!contato.cpf_hash,
        nascimento: contato.birthdate,
        telefone: contato.phone_number,
        cep: contato.postal_code,
      },
      lead: lead ? { id: lead.id, titulo: lead.title, origem: lead.source } : null,
    },
  };
}

// Consumidor do event_log: exposto por aqui porque fora do módulo só se importa
// `index` ou `server` (fronteira do ADR-0002, regra do ESLint).
export { clinicaVendaLeadGanhoHandler } from "./lead-ganho.handler";

// ---------------------------------------------------------------------------
// Painel + meta do mês (migration 0259)
// ---------------------------------------------------------------------------

export const MENSAGENS_META: Record<string, string> = {
  clinica_meta_mes_invalido: "Mês inválido.",
  clinica_meta_valor_invalido: "Informe uma meta maior que zero.",
  clinica_meta_ticket_invalido: "A meta de ticket médio precisa ser maior que zero.",
  clinica_sem_permissao: "Só o gerente pode definir a meta.",
  clinica_modulo_inativo: "Módulo não contratado.",
};

/** O painel inteiro numa chamada; a RLS da sessão limita o que entra na conta. */
export async function lerPainelVendas(
  sb: SupabaseClient,
  orgId: string,
): Promise<Resultado<PainelVendas | null>> {
  const { data, error } = await sb.rpc("fn_clinica_painel_vendas", { p_org: orgId });
  if (error) return { ok: false, error };
  const bruto = normalizarPainel(data);
  return { ok: true, data: bruto ? derivarPainel(bruto) : null };
}

export async function definirMeta(
  sb: SupabaseClient,
  orgId: string,
  input: MetaInput,
): Promise<Resultado<{ mes: string; meta_vendas_cents: number; meta_ticket_cents: number | null }>> {
  const { data, error } = await sb.rpc("fn_clinica_meta_definir", {
    p_org: orgId,
    p_mes: input.mes,
    p_meta_vendas_cents: input.meta_vendas_cents,
    p_meta_ticket_cents: input.meta_ticket_cents ?? null,
  });
  if (error) return { ok: false, error };
  return { ok: true, data: data as { mes: string; meta_vendas_cents: number; meta_ticket_cents: number | null } };
}
