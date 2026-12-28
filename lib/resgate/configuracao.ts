/** Leitura e gravação do que a clínica configura no Resgate (tabelas `resgate_*`, migration 0267). */
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { VELOCIDADES_DA_CAMPANHA } from "@/lib/campaigns/velocidade";

import {
  CASOS_DO_RESGATE,
  CATEGORIAS_DO_RESGATE,
  MAX_BOTOES,
  MAX_LETRAS_DO_BOTAO,
  MAX_LETRAS_DO_TEXTO,
  problemaDaMensagem,
  textosIniciais,
  type CasoDoResgate,
  type CategoriaDoResgate,
} from "./mensagens";
import type { CapacidadeDoResgate, ConfigDoResgate, PainelDoResgate } from "./painel";

/** Dias parado para o atendimento humano voltar a contar, quando a clínica liga a opção. */
const DIAS_DE_HUMANO_PARADO = 7;

export const configSchema = z
  .object({
    canalId: z.string().uuid(),
    velocidade: z.enum(VELOCIDADES_DA_CAMPANHA),
    volumeManual: z.number().int().min(1).max(1_000_000).nullable(),
    limiteInformado: z.number().int().min(1).max(1_000_000).nullable(),
    custoCentavos: z.number().min(0).max(10_000).nullable(),
    custoUtilidadeCentavos: z.number().min(0).max(10_000).nullable(),
    incluirHumanoParado: z.boolean(),
    assuntos: z.array(z.string().trim().min(2).max(40)).max(20),
    assuntoPadrao: z.string().trim().min(2).max(40),
  })
  .partial()
  .refine((c) => Object.keys(c).length > 0, "Nada para salvar.");

export const mensagensSchema = z.object({
  caso: z.enum(CASOS_DO_RESGATE),
  mensagens: z
    .array(
      z.object({
        passo: z.union([z.literal(1), z.literal(2), z.literal(3)]),
        texto: z.string().trim().max(MAX_LETRAS_DO_TEXTO),
        botoes: z.array(z.string().trim().max(MAX_LETRAS_DO_BOTAO)).max(MAX_BOTOES),
        categoria: z.enum(CATEGORIAS_DO_RESGATE),
        esperaDias: z.number().int().min(1).max(60),
      }),
    )
    .length(3)
    .refine((ms) => new Set(ms.map((m) => m.passo)).size === 3, "São 3 mensagens, uma de cada passo."),
}).superRefine(({ caso, mensagens }, ctx) => {
  for (const m of mensagens) {
    const problema = problemaDaMensagem(caso, m);
    if (problema) ctx.addIssue({ code: "custom", message: `Mensagem ${m.passo}: ${problema}` });
  }
});

export const casoSchema = z.object({ caso: z.enum(CASOS_DO_RESGATE) });
export const ativacaoSchema = casoSchema.extend({ ativo: z.boolean() });
export const pausaSchema = z.object({ pausado: z.boolean() });

export interface ChavesDoResgate {
  habilitado: boolean;
  modelos: boolean;
  envio: boolean;
}

/** `organizations.settings.resgate`: só o valor `true` liga; ausente ou torto = desligado. */
export function chavesDoResgate(settings: unknown): ChavesDoResgate {
  const r = z.object({ resgate: z.record(z.string(), z.unknown()) }).safeParse(settings);
  const c = r.success ? r.data.resgate : {};
  return { habilitado: c.habilitado === true, modelos: c.modelos === true, envio: c.envio === true };
}

interface LinhaDeConfig {
  channel_session_id: string | null;
  velocidade: ConfigDoResgate["velocidade"];
  volume_manual: number | null;
  limite_informado: number | null;
  custo_mensagem_centavos: number | string | null;
  custo_utilidade_centavos: number | string | null;
  humano_parado_dias: number | null;
  assuntos: string[];
  assunto_padrao: string;
  pausado_em: string | null;
  pausa_motivo: string | null;
  pausa_detalhe: string | null;
}

interface LinhaDeMensagem {
  caso: CasoDoResgate;
  passo: 1 | 2 | 3;
  texto: string;
  botoes: string[];
  categoria: CategoriaDoResgate;
  espera_dias: number;
  template_name: string | null;
  template_language: string;
}

/** Erro que a tela pode mostrar como está. */
export class RecusaDoResgate extends Error {}

async function lido<T>(consulta: PromiseLike<{ data: unknown; error: { message: string } | null }>): Promise<T> {
  const { data, error } = await consulta;
  if (error) throw new Error(error.message);
  return data as T;
}

/** `null` = o Resgate não está ligado nesta clínica. */
export async function lerPainel(
  admin: SupabaseClient,
  org: string,
  podeCriarModelos: boolean,
): Promise<PainelDoResgate | null> {
  const empresa = await lido<{ display_name: string; settings: unknown } | null>(
    admin.from("organizations").select("display_name, settings").eq("id", org).maybeSingle(),
  );
  const chaves = chavesDoResgate(empresa?.settings);
  if (!empresa || !chaves.habilitado) return null;

  const [config, casos, mensagens, numeros, capacidade, fila] = await Promise.all([
    lido<LinhaDeConfig | null>(
      admin
        .from("resgate_config")
        .select(
          "channel_session_id, velocidade, volume_manual, limite_informado, custo_mensagem_centavos, custo_utilidade_centavos, humano_parado_dias, assuntos, assunto_padrao, pausado_em, pausa_motivo, pausa_detalhe",
        )
        .eq("organization_id", org)
        .maybeSingle(),
    ),
    lido<Array<{ caso: string; ativo: boolean }>>(
      admin.from("resgate_casos").select("caso, ativo").eq("organization_id", org),
    ),
    lerMensagens(admin, org),
    lido<
      Array<{
        id: string;
        display_name: string | null;
        phone_number: string | null;
        status: string;
        meta_quality_rating: string | null;
        meta_messaging_limit: string | null;
      }>
    >(
      admin
        .from("channel_sessions")
        .select("id, display_name, phone_number, status, meta_quality_rating, meta_messaging_limit")
        .eq("organization_id", org)
        .not("meta_phone_number_id", "is", null)
        .is("archived_at", null)
        .order("display_name", { ascending: true }),
    ),
    lido<CapacidadeDoResgate | null>(admin.rpc("fn_resgate_capacidade", { p_org: org })),
    lido<PainelDoResgate["fila"]>(admin.rpc("fn_resgate_fila", { p_org: org })),
  ]);

  const nomes = mensagens.map((m) => m.template_name).filter((n): n is string => Boolean(n));
  const modelos =
    config?.channel_session_id && nomes.length > 0
      ? await lido<Array<{ name: string; language: string; status: string; category: string | null; rejected_reason: string | null }>>(
          admin
            .from("meta_templates")
            .select("name, language, status, category, rejected_reason")
            .eq("organization_id", org)
            .eq("channel_session_id", config.channel_session_id)
            .in("name", nomes),
        )
      : [];

  const iniciais = textosIniciais("geral", empresa.display_name);
  const doCaso = (caso: CasoDoResgate): PainelDoResgate["casos"][CasoDoResgate] => {
    const salvas = mensagens.filter((m) => m.caso === caso).sort((a, b) => a.passo - b.passo);
    const salvo = salvas.length === 3;
    return {
      ativo: casos.some((c) => c.caso === caso && c.ativo),
      salvo,
      mensagens: salvo
        ? salvas.map((m) => {
            const modelo = modelos.find((t) => t.name === m.template_name && t.language === m.template_language);
            return {
              passo: m.passo,
              texto: m.texto,
              botoes: m.botoes,
              categoria: m.categoria,
              esperaDias: m.espera_dias,
              modelo: m.template_name
                ? {
                    nome: m.template_name,
                    situacao: modelo?.status ?? "PENDING",
                    motivo: modelo?.rejected_reason ?? null,
                    categoria: modelo?.category ?? null,
                  }
                : null,
            };
          })
        : iniciais[caso].map((m) => ({ ...m, modelo: null })),
    };
  };

  return {
    clinica: empresa.display_name,
    liberado: { modelos: chaves.modelos, envio: chaves.envio },
    podeCriarModelos,
    numeros: numeros.map((n) => ({
      id: n.id,
      nome: n.display_name ?? n.phone_number ?? "Sem nome",
      conectado: n.status === "WORKING",
      qualidade: n.meta_quality_rating,
      limite: n.meta_messaging_limit,
    })),
    config: {
      canalId: config?.channel_session_id ?? null,
      velocidade: config?.velocidade ?? "normal",
      volumeManual: config?.volume_manual ?? null,
      limiteInformado: config?.limite_informado ?? null,
      custoCentavos: config?.custo_mensagem_centavos == null ? null : Number(config.custo_mensagem_centavos),
      custoUtilidadeCentavos: config?.custo_utilidade_centavos == null ? null : Number(config.custo_utilidade_centavos),
      incluirHumanoParado: config?.humano_parado_dias != null,
      assuntos: config?.assuntos ?? [],
      assuntoPadrao: config?.assunto_padrao ?? "seu atendimento",
    },
    capacidade,
    fila,
    pausa: config?.pausado_em
      ? { motivo: config.pausa_motivo, detalhe: config.pausa_detalhe, em: config.pausado_em }
      : null,
    casos: { avaliacao: doCaso("avaliacao"), parou: doCaso("parou"), nunca: doCaso("nunca") },
  };
}

export function lerMensagens(admin: SupabaseClient, org: string): Promise<LinhaDeMensagem[]> {
  return lido(
    admin
      .from("resgate_mensagens")
      .select("caso, passo, texto, botoes, categoria, espera_dias, template_name, template_language")
      .eq("organization_id", org),
  );
}

async function casosAtivos(admin: SupabaseClient, org: string): Promise<string[]> {
  const linhas = await lido<Array<{ caso: string }>>(
    admin.from("resgate_casos").select("caso").eq("organization_id", org).eq("ativo", true),
  );
  return linhas.map((l) => l.caso);
}

export async function salvarConfig(
  admin: SupabaseClient,
  org: string,
  mudanca: z.infer<typeof configSchema>,
): Promise<void> {
  if (mudanca.canalId) {
    const numero = await lido<{ id: string } | null>(
      admin
        .from("channel_sessions")
        .select("id")
        .eq("id", mudanca.canalId)
        .eq("organization_id", org)
        .not("meta_phone_number_id", "is", null)
        .is("archived_at", null)
        .maybeSingle(),
    );
    if (!numero) throw new RecusaDoResgate("Escolha um número oficial desta clínica.");
    const atual = await lido<{ channel_session_id: string | null } | null>(
      admin.from("resgate_config").select("channel_session_id").eq("organization_id", org).maybeSingle(),
    );
    if (atual?.channel_session_id && atual.channel_session_id !== mudanca.canalId) {
      if ((await casosAtivos(admin, org)).length > 0) {
        throw new RecusaDoResgate("Desligue os casos ativos antes de trocar o número.");
      }
      // Modelo aprovado vale para um número só: no novo, precisa ser criado de novo.
      await lido(admin.from("resgate_mensagens").update({ template_name: null }).eq("organization_id", org));
    }
  }
  const linha: Record<string, unknown> = { organization_id: org, updated_at: new Date().toISOString() };
  if (mudanca.canalId !== undefined) linha.channel_session_id = mudanca.canalId;
  if (mudanca.velocidade !== undefined) linha.velocidade = mudanca.velocidade;
  if (mudanca.volumeManual !== undefined) linha.volume_manual = mudanca.volumeManual;
  if (mudanca.limiteInformado !== undefined) linha.limite_informado = mudanca.limiteInformado;
  if (mudanca.custoCentavos !== undefined) linha.custo_mensagem_centavos = mudanca.custoCentavos;
  if (mudanca.custoUtilidadeCentavos !== undefined) linha.custo_utilidade_centavos = mudanca.custoUtilidadeCentavos;
  if (mudanca.incluirHumanoParado !== undefined) {
    linha.humano_parado_dias = mudanca.incluirHumanoParado ? DIAS_DE_HUMANO_PARADO : null;
  }
  if (mudanca.assuntos !== undefined) linha.assuntos = mudanca.assuntos;
  if (mudanca.assuntoPadrao !== undefined) linha.assunto_padrao = mudanca.assuntoPadrao;
  await lido(admin.from("resgate_config").upsert(linha, { onConflict: "organization_id" }));
}

/** A categoria com que o modelo em uso foi APROVADO; recusado ou em análise não conta. */
async function categoriaNaMeta(admin: SupabaseClient, org: string, m: LinhaDeMensagem): Promise<string | null> {
  if (!m.template_name) return null;
  const config = await lido<{ channel_session_id: string | null } | null>(
    admin.from("resgate_config").select("channel_session_id").eq("organization_id", org).maybeSingle(),
  );
  if (!config?.channel_session_id) return null;
  const modelo = await lido<{ category: string | null; status: string } | null>(
    admin
      .from("meta_templates")
      .select("category, status")
      .eq("organization_id", org)
      .eq("channel_session_id", config.channel_session_id)
      .eq("name", m.template_name)
      .eq("language", m.template_language)
      .maybeSingle(),
  );
  return modelo?.status === "APPROVED" ? modelo.category : null;
}

export async function salvarMensagens(
  admin: SupabaseClient,
  org: string,
  pedido: z.infer<typeof mensagensSchema>,
): Promise<void> {
  if ((await casosAtivos(admin, org)).includes(pedido.caso)) {
    throw new RecusaDoResgate("Desligue este caso antes de mudar as mensagens.");
  }
  const atuais = (await lerMensagens(admin, org)).filter((m) => m.caso === pedido.caso);
  for (const m of pedido.mensagens) {
    const antes = atuais.find((a) => a.passo === m.passo);
    // Texto ou botão diferente do que a Meta aprovou: o modelo antigo não serve mais. Categoria
    // diferente também, a menos que seja a que a Meta já deu a ele: aí a clínica está aceitando.
    const mesmoModelo =
      antes?.texto === m.texto &&
      JSON.stringify(antes?.botoes ?? null) === JSON.stringify(m.botoes) &&
      (antes.categoria === m.categoria || (await categoriaNaMeta(admin, org, antes)) === m.categoria);
    await lido(
      admin.from("resgate_mensagens").upsert(
        {
          organization_id: org,
          caso: pedido.caso,
          passo: m.passo,
          texto: m.texto,
          botoes: m.botoes,
          categoria: m.categoria,
          espera_dias: m.esperaDias,
          template_name: mesmoModelo ? (antes?.template_name ?? null) : null,
          updated_at: new Date().toISOString(),
        },
        { onConflict: "organization_id,caso,passo" },
      ),
    );
  }
}

export async function mudarCaso(
  admin: SupabaseClient,
  org: string,
  userId: string,
  caso: CasoDoResgate,
  ativo: boolean,
): Promise<void> {
  const agora = new Date().toISOString();
  await lido(
    admin.from("resgate_casos").upsert(
      {
        organization_id: org,
        caso,
        ativo,
        updated_at: agora,
        // Religar não muda quem já era antigo: conta da ativação mais recente.
        ...(ativo ? { ativado_em: agora, ativado_por: userId } : {}),
      },
      { onConflict: "organization_id,caso" },
    ),
  );
  // Desligar encerra quem estava no meio: ninguém fica esperando uma mensagem que não vem.
  if (!ativo) await lido(admin.rpc("fn_resgate_encerrar", { p_org: org }));
}
