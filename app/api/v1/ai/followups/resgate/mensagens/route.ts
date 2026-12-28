/** PUT /api/v1/ai/followups/resgate/mensagens (gerente) — salva as 3 mensagens de um caso desligado. */
import { ok } from "@/lib/api/wrappers";
import { mensagensSchema, salvarMensagens } from "@/lib/resgate/configuracao";
import { comResgate, lerCorpo } from "@/lib/resgate/rota";

export const dynamic = "force-dynamic";

export async function PUT(req: Request): Promise<Response> {
  return comResgate("manager", async ({ admin, org, requestId, registrar }) => {
    const lido = await lerCorpo(req, mensagensSchema, requestId);
    if (!lido.ok) return lido.resposta;
    await salvarMensagens(admin, org, lido.corpo);
    registrar("resgate.messages_updated", { caso: lido.corpo.caso });
    return ok({ salvo: true }, { requestId });
  });
}
