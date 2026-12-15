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

export const criarRedeSchema = z.object({ nome, franqueadora_id: z.uuid() }).strict();
export type CriarRedeInput = z.infer<typeof criarRedeSchema>;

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
  rede_org_nao_encontrada: "Clínica não encontrada.",
  rede_org_ja_em_rede: "Esta clínica já está em outra rede. Use \"mover\" para trazê-la para esta.",
  rede_nao_encontrada: "Rede não encontrada.",
  rede_org_fora_da_rede: "Esta clínica não está nesta rede.",
  rede_central_nao_sai: "A franqueadora não sai da própria rede.",
  rede_org_com_pendencia: "Esta clínica tem pedido de transferência em andamento. Conclua ou cancele antes de tirá-la da rede.",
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
  /** Rede ativa em que a org está (null = nenhuma). */
  rede_id: string | null;
  papel: PapelNaRede | null;
}
