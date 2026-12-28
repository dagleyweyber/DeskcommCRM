/**
 * POST /api/v1/ai/followups/resgate/modelos (administrador) — manda as mensagens de um caso para
 * aprovação da Meta. Exige `settings.resgate.modelos`, separada da chave de envio: aprovar texto e
 * mandar mensagem são duas decisões. Só cria o que ainda não tem modelo, então repetir continua.
 */
import { fail, ok } from "@/lib/api/wrappers";
import { ehRecusaDaPlataforma } from "@/lib/channels/template-error";
import { casoSchema, lerMensagens } from "@/lib/resgate/configuracao";
import { criarModelosDoNumero } from "@/lib/channels/modelos-do-numero";
import { componentesDoModelo } from "@/lib/resgate/mensagens";
import { comResgate, lerCorpo } from "@/lib/resgate/rota";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function POST(req: Request): Promise<Response> {
  return comResgate("admin", async ({ admin, org, chaves, requestId, registrar }) => {
    const lido = await lerCorpo(req, casoSchema, requestId);
    if (!lido.ok) return lido.resposta;
    const { caso } = lido.corpo;
    if (!chaves.modelos) {
      return fail("state_conflict", "O cadastro de modelos na Meta ainda não foi liberado para esta clínica.", 409, { requestId });
    }
    const { data: config } = await admin
      .from("resgate_config")
      .select("channel_session_id")
      .eq("organization_id", org)
      .maybeSingle();
    if (!config?.channel_session_id) {
      return fail("state_conflict", "Escolha o número oficial de envio.", 409, { requestId });
    }
    const mensagens = (await lerMensagens(admin, org)).filter((m) => m.caso === caso);
    if (mensagens.length !== 3) return fail("state_conflict", "Salve as mensagens deste caso.", 409, { requestId });

    const sufixo = Date.now().toString(36);
    const criados: string[] = [];
    try {
      await criarModelosDoNumero(admin, org, config.channel_session_id, mensagens
        .filter((m) => !m.template_name)
        .sort((a, b) => a.passo - b.passo)
        .map((m) => ({
          name: `resgate_${caso}_${m.passo}_${sufixo}`,
          language: m.template_language,
          category: "MARKETING" as const,
          components: componentesDoModelo(m),
          aoCriar: async (nome: string) => {
            const { error } = await admin
              .from("resgate_mensagens")
              .update({ template_name: nome })
              .eq("organization_id", org)
              .eq("caso", caso)
              .eq("passo", m.passo);
            if (error) throw new Error(error.message);
            criados.push(nome);
          },
        })));
    } catch (err) {
      const motivo = err instanceof Error ? err.message : "erro";
      if (criados.length > 0) registrar("resgate.templates_created", { caso, criados });
      // 422 e não 502/503 quando a Meta recusou: o proxy da hospedagem troca o corpo dos 5xx de gateway.
      const recusada = ehRecusaDaPlataforma(motivo);
      return fail(recusada ? "unprocessable_entity" : "upstream_unavailable", motivo, recusada ? 422 : 503, { requestId });
    }
    if (criados.length > 0) registrar("resgate.templates_created", { caso, criados });
    return ok({ criados: criados.length }, { requestId });
  });
}
