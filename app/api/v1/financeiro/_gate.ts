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
};

export function falhaDoBanco(error: { code?: string; message?: string }, requestId: string): Response {
  return falhaGenerica(error, requestId, MENSAGENS);
}

export { lerCorpo } from "@/app/api/v1/clinica/_gate";
