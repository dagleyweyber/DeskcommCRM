/**
 * POST /api/v1/ai/followups/resgate/ativacao (gerente) — liga ou desliga um caso. Ligar exige os envios
 * liberados para a clínica (`settings.resgate.envio`) e nenhuma pendência; o banco confere a chave de
 * novo a cada reserva.
 */
import { fail, ok } from "@/lib/api/wrappers";
import { ativacaoSchema, lerPainel, mudarCaso } from "@/lib/resgate/configuracao";
import { pendenciasDoCaso } from "@/lib/resgate/painel";
import { comResgate, lerCorpo } from "@/lib/resgate/rota";

export const dynamic = "force-dynamic";

export async function POST(req: Request): Promise<Response> {
  return comResgate("manager", async ({ admin, org, userId, requestId, registrar }) => {
    const lido = await lerCorpo(req, ativacaoSchema, requestId);
    if (!lido.ok) return lido.resposta;
    const { caso, ativo } = lido.corpo;
    if (ativo) {
      const painel = await lerPainel(admin, org, false);
      const pendencias = painel ? pendenciasDoCaso(painel, caso) : ["O Resgate não está ligado."];
      if (pendencias.length > 0) {
        return fail("state_conflict", pendencias[0]!, 409, { requestId, details: { pendencias } });
      }
    }
    await mudarCaso(admin, org, userId, caso, ativo);
    registrar(ativo ? "resgate.case_activated" : "resgate.case_deactivated", { caso });
    return ok({ caso, ativo }, { requestId });
  });
}
