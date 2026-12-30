/**
 * Módulos Clínica contratáveis por organização — interface pública (pura).
 *
 * Pode ser importada do cliente e do servidor. O gate de servidor mora em
 * `@/lib/clinica/modulos/server`. Decisão: docs/adr/0003-modulos-contrataveis-por-organizacao.md
 *
 * O vocabulário espelha o CHECK `organization_modules_module_check` (migration
 * 0226). Módulo novo = migration que estende o CHECK + entrada aqui.
 */
import { z } from "zod";

export const MODULOS_CLINICA = ["clinica_pacotes", "clinica_estoque", "financeiro"] as const;

export type ModuloClinica = (typeof MODULOS_CLINICA)[number];

export const moduloClinicaSchema = z.enum(MODULOS_CLINICA);

export const STATUS_MODULO = ["active", "suspended"] as const;
export type StatusModulo = (typeof STATUS_MODULO)[number];

export const MODULO_INFO: Record<ModuloClinica, { nome: string; descricao: string }> = {
  clinica_pacotes: {
    nome: "Contratos e Pacotes",
    descricao:
      "Venda de pacotes, contrato com assinatura eletrônica e baixa de sessões confirmada pelo cliente.",
  },
  clinica_estoque: {
    nome: "Estoque",
    descricao: "Produtos e insumos com lote e validade, compras, inventário e alertas de mínimo.",
  },
  financeiro: {
    nome: "Financeiro",
    descricao:
      "Lançamentos, contas bancárias, plano de contas, orçamento vs realizado, importação CSV e consolidado de rede.",
  },
};

export function isModuloClinica(valor: unknown): valor is ModuloClinica {
  return typeof valor === "string" && (MODULOS_CLINICA as readonly string[]).includes(valor);
}

/** A org tem o módulo? Lista vazia ou ausente = não tem (falha fechada). */
export function temModulo(
  ativos: readonly string[] | null | undefined,
  modulo: ModuloClinica,
): boolean {
  return Array.isArray(ativos) && ativos.includes(modulo);
}
