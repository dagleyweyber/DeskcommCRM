/**
 * Rede de franquia (ADR-0004, migration 0252) — vocabulário e validação. Puro.
 *
 * A rede é uma camada OPCIONAL acima das organizações: uma franqueadora (a
 * CENTRAL) e os franqueados. Não é só do estoque — o estoque é o primeiro módulo
 * que a usa (pedidos de transferência, Fase 4f). Escrita só pelo admin da
 * plataforma.
 */
import { z } from "zod";

export const PAPEIS_NA_REDE = ["franchisor", "franchisee"] as const;
export type PapelNaRede = (typeof PAPEIS_NA_REDE)[number];

export const ROTULO_PAPEL_NA_REDE: Record<PapelNaRede, string> = {
  franchisor: "Franqueadora (central)",
  franchisee: "Franqueado",
};

const nome = z.string().trim().min(2, "Dê um nome à rede (mínimo 2 caracteres).").max(120);

const nomeDaCentral = z.string().trim().min(2, "Dê um nome à central (mínimo 2 caracteres).").max(120);

/**
 * A central nova: uma EMPRESA À PARTE para a franqueadora (prática de mercado —
 * estoque, equipe e custo próprios, separados de qualquer loja). O responsável,
 * se informado, recebe convite de administrador dessa empresa.
 */
export const novaCentralSchema = z
  .object({
    nome: nomeDaCentral,
    responsavel_email: z.email("E-mail inválido.").optional(),
  })
  .strict();
export type NovaCentralInput = z.infer<typeof novaCentralSchema>;

/** Criar a rede: com uma central NOVA (recomendado) ou com uma empresa que já existe. */
export const criarRedeSchema = z.union([
  z.object({ nome, franqueadora_id: z.uuid() }).strict(),
  z.object({ nome, nova_central: novaCentralSchema }).strict(),
]);
export type CriarRedeInput = z.infer<typeof criarRedeSchema>;

/** Trocar a central da rede: por uma empresa existente ou por uma central nova. */
export const trocarCentralSchema = z.union([
  z.object({ organization_id: z.uuid(), antiga_vira_franqueada: z.boolean().default(true) }).strict(),
  z.object({ nova_central: novaCentralSchema, antiga_vira_franqueada: z.boolean().default(true) }).strict(),
]);
export type TrocarCentralInput = z.infer<typeof trocarCentralSchema>;

export const renomearRedeSchema = z.object({ nome }).strict();

export const incluirNaRedeSchema = z
  .object({
    organization_id: z.uuid(),
    /** A org está em outra rede: tira de lá e põe aqui, numa transação só. */
    mover: z.boolean().default(false),
  })
  .strict();
export type IncluirNaRedeInput = z.infer<typeof incluirNaRedeSchema>;

export const MENSAGENS_REDE: Record<string, string> = {
  rede_nome_invalido: "Dê um nome à rede (2 a 120 caracteres).",
  rede_nome_em_uso: "Já existe uma rede com este nome.",
  rede_org_nao_encontrada: "Empresa não encontrada.",
  rede_org_inativa: "Esta empresa não está ativa (suspensa ou arquivada) e não pode entrar na rede.",
  rede_org_ja_em_rede: "Esta empresa já está em outra rede. Use \"mover\" para trazê-la para esta.",
  rede_nao_encontrada: "Rede não encontrada.",
  rede_org_fora_da_rede: "Esta empresa não está nesta rede.",
  rede_central_nao_sai: "A central não sai da própria rede. Para mudar, use \"Trocar central\".",
  rede_org_com_pendencia: "Há pedido de transferência em andamento. Conclua ou cancele antes.",
  rede_central_nome_invalido: "Dê um nome à central (2 a 120 caracteres).",
  rede_central_destino_invalido: "Escolha se a central é de uma rede nova ou de uma rede existente.",
  rede_central_slug_esgotado: "Não foi possível gerar o endereço da central. Tente outro nome.",
};

export interface MembroDaRede {
  organization_id: string;
  nome: string;
  papel: PapelNaRede;
  desde: string;
}

export interface RedeAdmin {
  id: string;
  nome: string;
  created_at: string;
  central: MembroDaRede | null;
  franqueados: MembroDaRede[];
}

export interface OrgParaRede {
  id: string;
  nome: string;
  /** Módulo de estoque ligado: sem ele a empresa não pede nem atende pedido. */
  estoque: boolean;
  /** Usuários ativos — empresa com 0 costuma ser cadastro duplicado/abandonado. */
  usuarios: number;
  /** Criada como central própria da franqueadora (em /admin/redes). */
  central_propria: boolean;
  /** Status "active". Só empresa ativa aparece para escolher e entra na rede. */
  ativa: boolean;
  /** Rede ativa em que a org está (null = nenhuma). */
  rede_id: string | null;
  papel: PapelNaRede | null;
}
