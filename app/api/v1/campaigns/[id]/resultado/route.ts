/**
 * GET /api/v1/campaigns/[id]/resultado — o painel de UMA campanha: aceitas pela Meta,
 * entregues, lidas, respostas e saídas (até 72 h depois do envio), cliques de pessoas no
 * botão e falhas por código, com a explicação em português de cada código conhecido.
 *
 * A contagem é do banco (`fn_resultado_da_campanha`, migration 0218), numa ida só: ler os
 * destinatários aqui passaria pelo corte de 1.000 linhas do PostgREST.
 *
 * "Cliques no botão" soma o clique no link do CRM e o toque em botão de resposta rápida (migration
 * 0244). Os números do lado do CRM — atendimentos realizados, vendas e valor vendido — também vêm
 * de lá, sem limite de tempo.
 */
import { randomUUID } from "node:crypto";

import { fail, ok } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import { resultadoDaCampanha } from "@/lib/campaigns/freios";
import {
  resultadoComplementarDaCampanha,
  temBotaoDeResposta,
  totalDeCliques,
} from "@/lib/campaigns/resultado-complementar";
import { explicacaoDoCodigo } from "@/lib/messaging/motivo-da-falha";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

/** Códigos que não são da Meta, gravados pelo próprio CRM. */
const ROTULO_LOCAL: Record<string, string> = {
  modelo_nao_aprovado: "O modelo não estava aprovado na hora do envio.",
  outro: "Outro motivo (veja a conversa do contato).",
};

export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }): Promise<Response> {
  const requestId = randomUUID();
  const authz = await requireRole("manager", { requestId, resource: "whatsapp_campaigns" });
  if (!authz.ok) return authz.response;

  const { id } = await ctx.params;
  const admin = createAdminClient();

  const { data: campanha } = await admin
    .from("whatsapp_campaigns")
    .select("id, channel_session_id, template_name, template_language")
    .eq("id", id)
    .eq("organization_id", authz.org.orgId)
    .maybeSingle();
  if (!campanha) return fail("not_found", "Campanha não encontrada.", 404, { requestId });

  const resultado = await resultadoDaCampanha(admin, authz.org.orgId, id);
  if (!resultado) return fail("internal_error", "Não foi possível calcular o resultado agora.", 500, { requestId });

  // Cliques no botão (link do CRM + toque em botão de resposta) e o resultado do lado do CRM
  // (agendamentos realizados, vendas e valor vendido): o que a Meta não informa.
  // Se só esta parte falhar, o painel ainda mostra o que a Meta informou e "—" nos números do CRM:
  // zero aqui seria uma informação falsa.
  const complementar = await resultadoComplementarDaCampanha(admin, authz.org.orgId, id);

  const { data: links } = await admin
    .from("whatsapp_campaign_links")
    .select("cliques")
    .eq("organization_id", authz.org.orgId)
    .eq("campaign_id", id);
  const cliquesNosLinks = (links ?? []).length
    ? ((links ?? []) as Array<{ cliques: number }>).reduce((t, l) => t + l.cliques, 0)
    : null;

  const { data: modelo } = await admin
    .from("meta_templates")
    .select("components")
    .eq("organization_id", authz.org.orgId)
    .eq("channel_session_id", campanha.channel_session_id)
    .eq("name", campanha.template_name)
    .eq("language", campanha.template_language)
    .maybeSingle();
  const cliques = complementar
    ? totalDeCliques({
        cliquesNosLinks,
        cliquesNosBotoes: complementar.cliques_botao,
        modeloTemBotaoDeResposta: temBotaoDeResposta(modelo?.components),
      })
    : cliquesNosLinks;
  const cliquesPorBotao = Object.entries(complementar?.cliques_por_botao ?? {})
    .map(([botao, pessoas]) => ({ botao, pessoas }))
    .sort((a, b) => b.pessoas - a.pessoas);

  const falhas = Object.entries(resultado.falhas_por_codigo)
    .map(([codigo, quantidade]) => ({
      codigo,
      quantidade,
      explicacao: ROTULO_LOCAL[codigo] ?? explicacaoDoCodigo(codigo) ?? `Código ${codigo} da Meta.`,
    }))
    .sort((a, b) => b.quantidade - a.quantidade);

  return ok(
    {
      ...resultado,
      falhas_por_codigo: falhas,
      cliques,
      cliques_por_botao: cliquesPorBotao,
      agendamentos_realizados: complementar?.agendamentos_realizados ?? null,
      vendas: complementar?.vendas ?? null,
      valor_vendido_cents: complementar?.valor_vendido_cents ?? null,
    },
    { requestId },
  );
}
