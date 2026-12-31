/**
 * Gate das rotas /api/v1/financeiro/* — sessão + módulo 'financeiro'.
 *
 * O papel mínimo de cada ação é decidido no banco (fn_fin_exigir_acesso): aqui
 * só garantimos sessão e módulo contratado (404 se não), e traduzimos os erros
 * nomeados das funções fn_fin_* em mensagem para a tela.
 */
import { requireRole } from "@/lib/auth/require-role";
import type { ActiveOrg, AuthUser } from "@/lib/auth/types";
import { requireModule } from "@/lib/clinica/modulos/server";
import { falhaDoBanco as falhaGenerica } from "@/app/api/v1/clinica/_gate";

/** O perfil Financeiro (0282) entra aqui como admin — ver lib/auth/perfil-financeiro. */
const DOMINIO = "financeiro" as const;

export type GateFinanceiro =
  | { ok: true; user: AuthUser; org: ActiveOrg }
  | { ok: false; response: Response };

export async function exigirFinanceiro(opts: {
  requestId: string;
  recurso: string;
}): Promise<GateFinanceiro> {
  const authz = await requireRole("viewer", { requestId: opts.requestId, resource: opts.recurso, dominio: DOMINIO });
  if (!authz.ok) return authz;

  const mod = await requireModule(authz.org.orgId, "financeiro", { requestId: opts.requestId });
  if (!mod.ok) return mod;

  return { ok: true, user: authz.user, org: authz.org };
}

const MENSAGENS: Record<string, string> = {
  duplicado: "Já existe um registro ativo com este nome.",
  fin_sem_permissao: "Seu papel não permite esta ação.",
  fin_canal_invalido: "Número não encontrado nesta empresa (ou já excluído).",
  fin_canal_so_qr: "O número do financeiro precisa ser conectado por QR Code.",
  fin_canal_em_uso:
    "Este número já tem conversas, campanhas, automações ou agentes. Conecte um número novo, só para o financeiro.",
  fin_agente_sem_canal: "A empresa ainda não escolheu o número do financeiro.",
  fin_agente_vinculo_nao_encontrado: "Vínculo não encontrado. Atualize a página.",
  canal_reservado_ao_financeiro: "Este é o número privado do financeiro e não pode ser usado no atendimento.",
  fin_conta_invalida: "Selecione uma conta ativa.",
  fin_categoria_invalida: "Selecione uma categoria ativa.",
  fin_categoria_tipo_diferente: "A categoria não é do mesmo tipo (receita/despesa) do lançamento.",
  fin_tipo_invalido: "Tipo inválido.",
  fin_status_invalido: "Situação inválida.",
  fin_lancamento_nao_encontrado: "Lançamento não encontrado.",
  fin_lancamento_nao_pendente: "Este lançamento não está mais pendente. Atualize a página.",
  fin_lancamento_nao_pago: "Só um lançamento pago pode ser estornado.",
  fin_lancamento_nao_estornavel: "Este lançamento não pode ser estornado.",
  fin_conta_nao_encontrada: "Conta não encontrada.",
  fin_ultima_conta: "Mantenha pelo menos uma conta ativa.",
  fin_categoria_nao_encontrada: "Categoria não encontrada.",
  fin_categoria_tem_filhas: "Desative antes as subcategorias deste grupo.",
  fin_grupo_invalido: "Grupo inválido.",
  fin_recorrencia_nao_encontrada: "Recorrência não encontrada.",
  fin_periodo_invalido: "Período inválido (máximo de 400 dias).",
  fin_regime_invalido: "Regime inválido.",
  fin_chave_obrigatoria: "Requisição inválida. Recarregue a página.",
  fin_valor_invalido: "Informe um valor maior que zero.",
  fin_descricao_curta: "A descrição precisa de pelo menos 3 caracteres.",
  fin_mesma_conta: "Escolha contas de origem e destino diferentes.",
  fin_conta_origem_invalida: "A conta de origem não está ativa.",
  fin_conta_destino_invalida: "A conta de destino não está ativa.",
  fin_motivo_curto: "Informe um motivo (mínimo 5 caracteres).",
  fin_contraparte_invalida: "A outra empresa precisa estar hoje na mesma rede que esta.",
  fin_lancamento_nao_classificavel: "Só receita ou despesa não cancelada pode ser marcada como da rede.",
  fin_sem_acesso_consolidado:
    "Você não tem acesso ao consolidado desta rede. O acesso é dado pelo administrador da plataforma.",
  fin_transferencia_nao_desfazivel:
    "Só transferências feitas aqui podem ser desfeitas. As de sangria voltam excluindo a sangria no caixa.",
  // F2b — cartões e empréstimos (0283)
  fin_conta_em_uso: "Esta conta paga a fatura de um cartão ou as parcelas de um empréstimo ativo. Troque antes de desativar.",
  fin_cartao_nao_encontrado: "Cartão não encontrado ou desativado.",
  fin_cartao_terceiro_sem_nome: "Informe de quem é o cartão (sócio ou outra pessoa).",
  fin_parcelas_invalidas: "Parcelas entre 1 e 24, e o valor precisa cobrir as parcelas.",
  fin_data_obrigatoria: "Informe a data.",
  fin_fatura_ja_paga:
    "A fatura deste mês já foi paga. Escolha a fatura seguinte ou reabra a fatura paga.",
  fin_fatura_nao_encontrada: "Fatura não encontrada.",
  fin_fatura_nao_paga: "Esta fatura ainda está aberta.",
  fin_fatura_vazia: "Nada a pagar: a fatura não tem compras nem total informado.",
  fin_fatura_menor_que_itens:
    "O valor pago é menor que a soma das compras lançadas nesta fatura. Confira as compras antes de pagar.",
  fin_cartao_sem_categoria_padrao:
    "O valor da fatura é maior que as compras lançadas. Defina a categoria padrão do cartão para a diferença, ou lance as compras que faltam.",
  fin_nao_e_compra_cartao: "Este lançamento não é uma compra no cartão.",
  fin_item_de_fatura: "Compra no cartão: pague ou cancele pela tela de Cartões, na fatura.",
  fin_credor_obrigatorio: "Informe o credor (banco ou fornecedor).",
  fin_cronograma_invalido: "Cronograma de parcelas inválido. Recalcule as parcelas.",
  fin_cronograma_nao_fecha: "A soma do principal das parcelas não fecha com o valor contratado.",
  fin_primeira_parcela_invalida: "A primeira parcela em aberto precisa estar entre 1 e o total de parcelas.",
  fin_parcela_nao_encontrada: "Parcela não encontrada.",
  fin_parcela_sem_pendencia: "Esta parcela não tem nada a pagar. Atualize a página.",
  fin_emprestimo_nao_encontrado: "Empréstimo não encontrado.",
  fin_emprestimo_encerrado: "Este contrato já foi encerrado.",
  fin_situacao_invalida: "Situação inválida.",
};

export function falhaDoBanco(error: { code?: string; message?: string }, requestId: string): Response {
  return falhaGenerica(error, requestId, MENSAGENS);
}

export { lerCorpo } from "@/app/api/v1/clinica/_gate";
