/**
 * Permissões dos módulos Clínica — `can(papel, acao)` (spec §10, ADR-0002 A7).
 *
 * Os papéis são os do CRM (`viewer < agent < manager < admin`); não há papel
 * novo. A matriz diz o papel MÍNIMO de cada ação:
 *
 *   agent    atendente/profissional: vende, gera contrato, registra sessão,
 *            recebe mercadoria
 *   manager  gerente: estorno, override, ajuste de estoque, prorrogação,
 *            desconto acima do limite, cancelamento, catálogo e preços
 *   admin    dono: publica modelo de contrato, define limites
 *
 * Regra do projeto: o código do módulo NUNCA compara nome de papel; pergunta
 * `can()`. `requireRole()` continua sendo o gate de autenticação/MFA da rota.
 * O escopo (a ação é sobre recurso da org do usuário) é garantido pela RLS.
 */
import { papelNoDominio } from "@/lib/auth/perfil-financeiro";
import { ROLE_RANK, type Role } from "@/lib/auth/types";

export const ACOES_CLINICA = {
  // Leitura
  "pacote.ver": "viewer",
  "estoque.ver": "viewer",
  // Operação do dia a dia
  "venda.criar": "agent",
  "contrato.gerar": "agent",
  "contrato.reenviar": "agent",
  "sessao.registrar": "agent",
  "produto.vender": "agent",
  "estoque.receber": "agent",
  // Pedido de transferência à central da rede (Fase 4f): a loja pede/cancela;
  // `estoque.receber` dá o recebimento conferido.
  "estoque.pedir_reposicao": "agent",
  // Central da rede: receber o pedido, separar e despachar.
  "estoque.atender_pedido": "agent",
  // Contar a prateleira no inventário (Fase 4e). Abrir/concluir é `estoque.inventario` (gerente).
  "estoque.contar": "agent",
  // Caixa do dia (migration 0260): ver, abrir, lançar movimento, fechar.
  "caixa.operar": "agent",
  // Gerência (sensíveis)
  "venda.cancelar": "manager",
  "desconto.acima_limite": "manager",
  "sessao.estornar": "manager",
  "sessao.override_confirmacao": "manager",
  "pacote.prorrogar": "manager",
  "pacote.congelar": "manager",
  "pacote.ajustar_saldo": "manager",
  // Migração de pacotes de outro sistema (migration 0266): importar, conferir,
  // gravar e desfazer o lote. Desfazer exige motivo (o banco também recusa sem).
  "migracao.importar": "manager",
  "estoque.ajustar": "manager",
  "estoque.inventario": "manager",
  "estoque.compra": "manager",
  "estoque.ficha_tecnica": "manager",
  // Estoque mínimo/máximo do produto (Fase 4d): decide quando a Central avisa.
  "estoque.niveis": "manager",
  // Central da rede recusa um pedido da loja (com motivo).
  "estoque.recusar_pedido": "manager",
  "catalogo.editar": "manager",
  // Meta de vendas do mês da unidade (painel de vendas, migration 0259).
  "venda.meta_definir": "manager",
  // Reabrir caixa fechado (só o último; exige motivo).
  "caixa.reabrir": "manager",
  // Rascunho do modelo de contrato. Publicar (o texto que vale para o cliente) é só do dono.
  "contrato_modelo.editar": "manager",
  // Dono
  "contrato_modelo.publicar": "admin",
  "clinica.configurar": "admin",
} as const satisfies Record<string, Role>;

export type AcaoClinica = keyof typeof ACOES_CLINICA;

/**
 * Ações que exigem MOTIVO escrito + registro no audit (spec §10 "ações
 * sensíveis"). A rota recusa a chamada sem motivo; o motivo vai para o audit.
 */
export const ACOES_COM_MOTIVO: ReadonlySet<AcaoClinica> = new Set<AcaoClinica>([
  "venda.cancelar",
  "desconto.acima_limite",
  "sessao.estornar",
  "sessao.override_confirmacao",
  "pacote.prorrogar",
  "pacote.ajustar_saldo",
  "estoque.ajustar",
  "caixa.reabrir",
]);

export interface AtorClinica {
  /** Papel efetivo na org do recurso (de `requireRole()`); null = sem papel. */
  role: Role | null;
}

/**
 * Falha fechada: sem papel, ou ação desconhecida, é não.
 *
 * `ai_operator` (o agente de IA) tem rank acima de `agent` no CRM para mover o
 * funil, mas aqui só LÊ: venda, contrato, baixa de sessão e estoque mexem em
 * dinheiro e em obrigação com o cliente, e a confirmação da sessão tem de vir
 * do próprio cliente (R-PAC-12). Por isso ele conta como `viewer`.
 */
export function can(ator: AtorClinica, acao: AcaoClinica): boolean {
  if (!ator.role) return false;
  const minimo: Role | undefined = ACOES_CLINICA[acao];
  if (!minimo) return false;
  // O perfil Financeiro (0282) é gestor na Clínica — mesma tradução do banco
  // (fn_clinica_exigir_acesso). `ai_operator` continua só lendo.
  const papel: Role = ator.role === "ai_operator" ? "viewer" : papelNoDominio(ator.role, "clinica");
  const rank = ROLE_RANK[papel] ?? 0;
  return rank >= ROLE_RANK[minimo];
}

export function exigeMotivo(acao: AcaoClinica): boolean {
  return ACOES_COM_MOTIVO.has(acao);
}

/** Motivo válido: texto de verdade, não "." nem espaços. */
export function motivoValido(motivo: unknown): motivo is string {
  return typeof motivo === "string" && motivo.trim().length >= 5;
}
