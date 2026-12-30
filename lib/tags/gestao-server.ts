/**
 * Tela de Tags — leitura e troca no banco (migration 0264). Sempre com o client
 * de service role e o `organizationId` vindo da sessão já conferida pela rota.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { canonicalConversationTagsSchema } from "@/lib/schemas/settings";

import {
  montarLinhas,
  semMudanca,
  somarTotais,
  textosDoJson,
  type ConfiguracaoComTextos,
  type LinhaDeTag,
  type TagEmUso,
  type TotaisDaTroca,
} from "./gestao";

export const substituirTagSchema = z.object({
  de: z.string().min(1).max(200),
  /** null = apagar a tag de todo mundo. */
  para: z.string().max(200).nullable(),
});

/** Chave do vocabulário oficial em organizations.settings (sugestões do Inbox). */
const CHAVE_DO_VOCABULARIO = "canonical_conversation_tags";

/** Campanha que ainda vai mandar mensagem — terminada/cancelada não importa mais. */
const CAMPANHA_ENCERRADA = ["completed", "cancelled"];

type Linha = Record<string, unknown>;

async function ler<T = Linha>(p: PromiseLike<{ data: unknown; error: { message: string } | null }>): Promise<T[]> {
  const { data, error } = await p;
  if (error) throw new Error(error.message);
  return (data ?? []) as T[];
}

/** Configurações da empresa que citam tags pelo nome (automação, follow-up, campanha, Brevo). */
export async function configuracoesComTags(admin: SupabaseClient, organizationId: string): Promise<ConfiguracaoComTextos[]> {
  const [regras, fluxos, campanhas, listas] = await Promise.all([
    ler(admin.from("automation_rules").select("id, name, conditions, actions").eq("organization_id", organizationId)),
    ler(
      admin
        .from("followup_flow_pointers")
        .select("id, name, draft_graph, trigger_config, active_version_id")
        .eq("organization_id", organizationId),
    ),
    ler(
      admin
        .from("whatsapp_campaigns")
        .select("id, name, audience_filter, status")
        .eq("organization_id", organizationId)
        .not("status", "in", `(${CAMPANHA_ENCERRADA.join(",")})`),
    ),
    ler(admin.from("email_marketing_listas").select("id, nome, tag").eq("organization_id", organizationId)),
  ]);

  const versoesAtivas = fluxos.map((f) => f.active_version_id).filter((v): v is string => typeof v === "string");
  const grafos = versoesAtivas.length
    ? await ler(admin.from("followup_flow_versions").select("id, graph").eq("organization_id", organizationId).in("id", versoesAtivas))
    : [];
  const grafoPorVersao = new Map(grafos.map((g) => [g.id as string, g.graph]));

  return [
    ...regras.map((r) => ({
      uso: { tipo: "automacao" as const, id: String(r.id), nome: String(r.name ?? "Automação"), href: "/app/webhooks" },
      textos: textosDoJson([r.conditions, r.actions]),
    })),
    ...fluxos.map((f) => ({
      uso: {
        tipo: "follow_up" as const,
        id: String(f.id),
        nome: String(f.name ?? "Follow-up"),
        href: `/app/ai/followups/${String(f.id)}`,
      },
      textos: textosDoJson([f.draft_graph, f.trigger_config, grafoPorVersao.get(String(f.active_version_id))]),
    })),
    ...campanhas.map((c) => ({
      uso: { tipo: "campanha" as const, id: String(c.id), nome: String(c.name ?? "Campanha"), href: "/app/campaigns" },
      textos: textosDoJson(c.audience_filter),
    })),
    ...listas.map((l) => ({
      uso: { tipo: "brevo" as const, id: String(l.id), nome: `Lista "${String(l.nome)}"`, href: "/app/integrations/brevo" },
      textos: new Set([String(l.tag)]),
    })),
  ];
}

export async function tagsEmUso(admin: SupabaseClient, organizationId: string): Promise<TagEmUso[]> {
  const { data, error } = await admin.rpc("fn_tags_em_uso" as never, { p_org: organizationId } as never);
  if (error) throw new Error(error.message);
  return ((data ?? []) as TagEmUso[]).map((t) => ({
    tag: t.tag,
    contatos: Number(t.contatos),
    negocios: Number(t.negocios),
    conversas: Number(t.conversas),
  }));
}

export const criarTagSchema = z.object({ nome: z.string().min(1).max(200) });

async function lerSettings(admin: SupabaseClient, organizationId: string): Promise<Record<string, unknown>> {
  const { data, error } = await admin.from("organizations").select("settings").eq("id", organizationId).maybeSingle();
  if (error) throw new Error(error.message);
  return ((data?.settings as Record<string, unknown> | null) ?? {}) as Record<string, unknown>;
}

/** Tags criadas na tela = vocabulário oficial que o Inbox sugere. */
export async function lerSugeridas(admin: SupabaseClient, organizationId: string): Promise<string[]> {
  return canonicalConversationTagsSchema.parse((await lerSettings(admin, organizationId))[CHAVE_DO_VOCABULARIO] ?? []);
}

/**
 * Regrava o vocabulário oficial. Lê o `settings` inteiro e troca só esta chave
 * (mesmo padrão das outras rotas que escrevem em settings). Devolve a lista
 * salva; não escreve se nada mudou.
 */
export async function mudarSugeridas(
  admin: SupabaseClient,
  organizationId: string,
  mudar: (atuais: string[]) => string[],
): Promise<{ antes: string[]; depois: string[] }> {
  const settings = await lerSettings(admin, organizationId);
  const antes = canonicalConversationTagsSchema.parse(settings[CHAVE_DO_VOCABULARIO] ?? []);
  const depois = mudar(antes);
  if (depois.length === antes.length && depois.every((t, i) => t === antes[i])) return { antes, depois };
  const { error } = await admin
    .from("organizations")
    .update({ settings: { ...settings, [CHAVE_DO_VOCABULARIO]: depois } })
    .eq("id", organizationId);
  if (error) throw new Error(error.message);
  return { antes, depois };
}

export async function lerTagsDaTela(admin: SupabaseClient, organizationId: string): Promise<LinhaDeTag[]> {
  const [emUso, configuracoes, sugeridas] = await Promise.all([
    tagsEmUso(admin, organizationId),
    configuracoesComTags(admin, organizationId),
    lerSugeridas(admin, organizationId),
  ]);
  return montarLinhas(emUso, configuracoes, sugeridas);
}

export interface ResultadoDaTroca {
  totais: TotaisDaTroca;
  /** false = acabou o tempo desta chamada; chamar de novo continua de onde parou. */
  terminou: boolean;
}

/**
 * Troca (ou apaga) a tag em lotes de 1.000 linhas por tabela até não sobrar
 * nenhuma, ou até o orçamento de tempo. Idempotente: repetir continua o trabalho.
 */
export async function substituirTag(
  admin: SupabaseClient,
  organizationId: string,
  de: string,
  para: string | null,
  opts: { orcamentoMs: number; lote?: number },
): Promise<ResultadoDaTroca> {
  const inicio = Date.now();
  let totais: TotaisDaTroca = { contatos: 0, negocios: 0, conversas: 0 };
  for (;;) {
    const { data, error } = await admin.rpc(
      "fn_tags_substituir" as never,
      { p_org: organizationId, p_de: de, p_para: para, p_lote: opts.lote ?? 1000 } as never,
    );
    if (error) throw new Error(error.message);
    const rodada = data as unknown as TotaisDaTroca;
    totais = somarTotais(totais, rodada);
    if (semMudanca(rodada)) return { totais, terminou: true };
    if (Date.now() - inicio > opts.orcamentoMs) return { totais, terminou: false };
  }
}
