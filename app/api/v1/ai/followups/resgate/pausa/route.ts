/** POST /api/v1/ai/followups/resgate/pausa (gerente) — pausa ou retoma. Pausar segura até o já agendado. */
import { ok } from "@/lib/api/wrappers";
import { pausaSchema } from "@/lib/resgate/configuracao";
import { pausarResgate, retomarResgate } from "@/lib/resgate/pausa";
import { comResgate, lerCorpo } from "@/lib/resgate/rota";

export const dynamic = "force-dynamic";

export async function POST(req: Request): Promise<Response> {
  return comResgate("manager", async ({ admin, org, requestId, registrar }) => {
    const lido = await lerCorpo(req, pausaSchema, requestId);
    if (!lido.ok) return lido.resposta;
    if (lido.corpo.pausado) {
      if (await pausarResgate(admin, org, { motivo: "manual", detalhe: "Pausado pela equipe." })) {
        registrar("resgate.paused");
      }
    } else {
      registrar("resgate.resumed", { motivo_da_pausa: await retomarResgate(admin, org) });
    }
    return ok({ pausado: lido.corpo.pausado }, { requestId });
  });
}
