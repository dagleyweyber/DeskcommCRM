/**
 * Pausa do Resgate, pelos mesmos motivos das campanhas (`lib/campaigns/freios.ts`). Pausado, o banco
 * não entrega reserva nenhuma (`fn_resgate_pode_enviar`): nem o que já estava agendado sai.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { MOTIVOS_DISPENSAVEIS, ehMotivoDePausa, type MotivoDePausa } from "@/lib/campaigns/motivos-de-pausa";
import { registrarAviso } from "@/lib/channels/aviso-de-canal";

import type { CategoriaDoResgate } from "./mensagens";
import { textoDaPausa, virouMarketing } from "./painel";

export type MotivoDaPausaDoResgate = MotivoDePausa | "falhas_seguidas" | "categoria_mudou";

export interface FreioDoResgate {
  motivo: MotivoDaPausaDoResgate;
  detalhe: string;
}

/** Pausa a clínica inteira. Devolve se pausou (falso = já estava pausada). */
export async function pausarResgate(
  admin: SupabaseClient,
  organizationId: string,
  freio: FreioDoResgate,
): Promise<boolean> {
  const { data, error } = await admin
    .from("resgate_config")
    .update({
      pausado_em: new Date().toISOString(),
      pausa_motivo: freio.motivo,
      pausa_detalhe: freio.detalhe.slice(0, 500),
    })
    .eq("organization_id", organizationId)
    .is("pausado_em", null)
    .select("organization_id");
  if (error) throw new Error(error.message);
  if (((data ?? []) as unknown[]).length === 0) return false;

  if (freio.motivo !== "manual") {
    const texto = textoDaPausa(freio.motivo);
    await registrarAviso(admin, organizationId, {
      kind: "channel_number_alert",
      severity: "critical",
      title: `Resgate pausado: ${texto.titulo.toLowerCase()}`,
      body: `${freio.detalhe} ${texto.acao}`,
    });
  }
  return true;
}

/** Retomar depois de a Meta mudar a categoria é aceitar a dela: sem isto pausaria de novo no minuto seguinte. */
async function aceitarCategorias(admin: SupabaseClient, org: string, canalId: string | null): Promise<void> {
  if (!canalId) return;
  const [mensagens, modelos] = await Promise.all([
    admin
      .from("resgate_mensagens")
      .select("caso, passo, categoria, template_name, template_language")
      .eq("organization_id", org),
    admin.from("meta_templates").select("name, language, category").eq("organization_id", org).eq("channel_session_id", canalId),
  ]);
  const falha = mensagens.error ?? modelos.error;
  if (falha) throw new Error(falha.message);
  const daMeta = (modelos.data ?? []) as Array<{ name: string; language: string; category: string | null }>;
  for (const m of (mensagens.data ?? []) as Array<{
    caso: string;
    passo: number;
    categoria: CategoriaDoResgate;
    template_name: string | null;
    template_language: string;
  }>) {
    const modelo = daMeta.find((t) => t.name === m.template_name && t.language === m.template_language);
    if (!virouMarketing(m.categoria, modelo?.category)) continue;
    const { error } = await admin
      .from("resgate_mensagens")
      .update({ categoria: "MARKETING" })
      .eq("organization_id", org)
      .eq("caso", m.caso)
      .eq("passo", m.passo);
    if (error) throw new Error(error.message);
  }
}

export async function retomarResgate(admin: SupabaseClient, organizationId: string): Promise<string | null> {
  const { data } = await admin
    .from("resgate_config")
    .select("channel_session_id, pausa_motivo, freios_dispensados")
    .eq("organization_id", organizationId)
    .maybeSingle();
  const atual = data as {
    channel_session_id: string | null;
    pausa_motivo: string | null;
    freios_dispensados: string[] | null;
  } | null;
  const motivo = atual?.pausa_motivo ?? null;
  if (motivo === "categoria_mudou") await aceitarCategorias(admin, organizationId, atual?.channel_session_id ?? null);
  const dispensados = new Set(atual?.freios_dispensados ?? []);
  if (ehMotivoDePausa(motivo) && MOTIVOS_DISPENSAVEIS.includes(motivo)) dispensados.add(motivo);
  const { error } = await admin
    .from("resgate_config")
    .update({
      pausado_em: null,
      pausa_motivo: null,
      pausa_detalhe: null,
      retomado_em: new Date().toISOString(),
      freios_dispensados: [...dispensados],
    })
    .eq("organization_id", organizationId);
  if (error) throw new Error(error.message);
  return motivo;
}

/** O caminho do aviso da Meta: pausa se o aviso atinge o número ou um modelo em uso. */
export async function pausarResgatePorAviso(
  admin: SupabaseClient,
  filtro: { organizationId: string; channelSessionIds: string[]; templateName?: string },
  freio: FreioDoResgate,
): Promise<boolean> {
  const { data: configs } = await admin
    .from("resgate_config")
    .select("channel_session_id, freios_dispensados")
    .eq("organization_id", filtro.organizationId);
  const config = ((configs ?? []) as Array<{ channel_session_id: string | null; freios_dispensados: string[] | null }>)[0];
  if (!config?.channel_session_id || !filtro.channelSessionIds.includes(config.channel_session_id)) return false;
  if ((config.freios_dispensados ?? []).includes(freio.motivo)) return false;

  const { data: ativos } = await admin
    .from("resgate_casos")
    .select("caso")
    .eq("organization_id", filtro.organizationId)
    .eq("ativo", true);
  const casos = ((ativos ?? []) as Array<{ caso: string }>).map((c) => c.caso);
  if (casos.length === 0) return false;

  if (filtro.templateName) {
    const { data: usados } = await admin
      .from("resgate_mensagens")
      .select("caso")
      .eq("organization_id", filtro.organizationId)
      .eq("template_name", filtro.templateName);
    if (!((usados ?? []) as Array<{ caso: string }>).some((u) => casos.includes(u.caso))) return false;
  }
  return pausarResgate(admin, filtro.organizationId, freio);
}
