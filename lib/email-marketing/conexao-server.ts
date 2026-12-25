/**
 * Leitura e montagem da conexão com a Brevo para as rotas da tela. Service role com
 * filtro de org manual: a chave cifrada nunca sai daqui.
 */
import { randomBytes } from "node:crypto";

import type { SupabaseClient } from "@supabase/supabase-js";

import { hashDoToken } from "./aviso";
import type { ClienteBrevo, ListaBrevo } from "./brevo/api";
import type { StatusDaConexaoEmail } from "./schemas";
import { tagSugerida } from "./traduzir";

export interface ListaDaTela {
  lista_externa_id: number;
  nome: string;
  tag: string;
  ativa: boolean;
  inscritos: number | null;
}

export interface ConexaoDaTela {
  id: string;
  credential_last4: string | null;
  conta_email: string | null;
  conta_nome: string | null;
  status: StatusDaConexaoEmail;
  last_error: string | null;
  last_sync_at: string | null;
  last_sync_stats: Record<string, number>;
  pipeline_id: string | null;
  stage_id: string | null;
  campo_nome: string | null;
  campo_telefone: string | null;
  cursor_em: string | null;
  sync_pedido_em: string | null;
  aviso_em_tempo_real: boolean;
  listas: ListaDaTela[];
  contatos_vinculados: number;
}

const COLUNAS =
  "id, credential_last4, conta_email, conta_nome, status, last_error, last_sync_at, last_sync_stats, pipeline_id, stage_id, campo_nome, campo_telefone, cursor_em, sync_pedido_em, webhook_id";

export async function lerConexaoDaTela(db: SupabaseClient, orgId: string): Promise<ConexaoDaTela | null> {
  const { data, error } = await db
    .from("email_marketing_conexoes")
    .select(COLUNAS)
    .eq("organization_id", orgId)
    .eq("provider", "brevo")
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) return null;
  const { webhook_id, ...resto } = data as Record<string, unknown> & { id: string; webhook_id: string | null };
  const [{ data: listas }, { count }] = await Promise.all([
    db
      .from("email_marketing_listas")
      .select("lista_externa_id, nome, tag, ativa, inscritos")
      .eq("conexao_id", resto.id)
      .order("ativa", { ascending: false })
      .order("nome"),
    db.from("email_marketing_contatos").select("contato_externo_id", { count: "exact", head: true }).eq("conexao_id", resto.id),
  ]);
  return {
    ...(resto as unknown as Omit<ConexaoDaTela, "aviso_em_tempo_real" | "listas" | "contatos_vinculados">),
    aviso_em_tempo_real: Boolean(webhook_id),
    listas: ((listas ?? []) as (ListaDaTela & { lista_externa_id: number | string })[]).map((l) => ({
      ...l,
      lista_externa_id: Number(l.lista_externa_id),
    })),
    contatos_vinculados: count ?? 0,
  };
}

/** Grava as listas da conta: as novas entram DESLIGADAS, com a tag sugerida; as que já existiam mantêm tag e escolha. */
export async function gravarListas(db: SupabaseClient, orgId: string, conexaoId: string, listas: ListaBrevo[]): Promise<void> {
  const { data: atuais } = await db.from("email_marketing_listas").select("lista_externa_id").eq("conexao_id", conexaoId);
  const ja = new Set(((atuais ?? []) as { lista_externa_id: number | string }[]).map((l) => Number(l.lista_externa_id)));
  const agora = new Date().toISOString();
  const novas = listas.filter((l) => !ja.has(l.id));
  const existentes = listas.filter((l) => ja.has(l.id));
  if (novas.length) {
    const { error } = await db.from("email_marketing_listas").insert(
      novas.map((l) => ({
        organization_id: orgId,
        conexao_id: conexaoId,
        lista_externa_id: l.id,
        nome: l.nome.slice(0, 200) || `Lista ${l.id}`,
        tag: tagSugerida(l.nome),
        ativa: false,
        inscritos: l.inscritos,
        atualizado_em: agora,
      })),
    );
    if (error) throw new Error(`listas: ${error.message}`);
  }
  for (const l of existentes) {
    await db
      .from("email_marketing_listas")
      .update({ nome: l.nome.slice(0, 200) || `Lista ${l.id}`, inscritos: l.inscritos, atualizado_em: agora })
      .eq("conexao_id", conexaoId)
      .eq("lista_externa_id", l.id);
  }
}

const segredo = (bytes: number) => randomBytes(bytes).toString("base64url");

/**
 * Cria o aviso em tempo real na Brevo. Não derruba a conexão se falhar (plano sem
 * webhook, endereço local): a consulta periódica faz o trabalho sozinha.
 */
export async function criarAvisoNaBrevo(
  cliente: ClienteBrevo,
  origem: string,
): Promise<{ webhook_id: string | null; webhook_path_token: string | null; webhook_token_hash: string | null; motivo: string | null }> {
  if (!/^https:\/\//.test(origem) || /localhost|127\.0\.0\.1/.test(origem)) {
    return { webhook_id: null, webhook_path_token: null, webhook_token_hash: null, motivo: "endereço do CRM não é público" };
  }
  const caminho = segredo(24);
  const token = segredo(32);
  try {
    const id = await cliente.criarWebhook({ url: `${origem}/api/v1/webhooks/email/${caminho}`, token });
    return { webhook_id: id, webhook_path_token: caminho, webhook_token_hash: hashDoToken(token), motivo: null };
  } catch (err) {
    return {
      webhook_id: null,
      webhook_path_token: null,
      webhook_token_hash: null,
      motivo: err instanceof Error ? err.message : "a Brevo não aceitou criar o aviso",
    };
  }
}
