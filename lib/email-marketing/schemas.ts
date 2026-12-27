/** Entradas da tela de conexão com a Brevo (zod). Puro — usado pela rota e pela tela. */
import { z } from "zod";

/** Vocabulário do banco (CHECK de email_marketing_conexoes) — par em tests/invariants/vocabulario-banco-x-typescript.test.ts. */
export const PROVEDORES_DE_EMAIL = ["brevo"] as const;
export const STATUS_DA_CONEXAO_EMAIL = ["healthy", "error", "invalid"] as const;
export type StatusDaConexaoEmail = (typeof STATUS_DA_CONEXAO_EMAIL)[number];

export const conectarBrevoSchema = z.object({
  chave: z.string().trim().min(20, "Cole a chave de API inteira.").max(512),
});

const nomeDeAtributo = z.string().trim().min(1).max(100).nullable();

export const configurarBrevoSchema = z
  .object({
    pipeline_id: z.uuid().nullable(),
    stage_id: z.uuid().nullable(),
    campo_nome: nomeDeAtributo,
    campo_telefone: nomeDeAtributo,
    listas: z
      .array(
        z.object({
          lista_externa_id: z.number().int().positive(),
          ativa: z.boolean(),
          tag: z.string().trim().min(1, "Toda lista precisa de uma tag.").max(60),
        }),
      )
      .max(500),
  })
  .refine((v) => (v.pipeline_id === null) === (v.stage_id === null), {
    message: "Escolha o funil e a etapa juntos.",
    path: ["stage_id"],
  });
export type ConfigurarBrevo = z.infer<typeof configurarBrevoSchema>;

export const ACOES_DE_SINCRONIZACAO = ["agora", "desde_o_inicio", "atualizar_listas"] as const;
export const sincronizarBrevoSchema = z.object({ acao: z.enum(ACOES_DE_SINCRONIZACAO) });
export type AcaoDeSincronizacao = (typeof ACOES_DE_SINCRONIZACAO)[number];
