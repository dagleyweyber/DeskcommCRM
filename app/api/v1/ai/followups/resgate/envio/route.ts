/**
 * GET   /api/v1/ai/followups/resgate/envio (gerente) — mensagens, volume, fila e situação dos modelos.
 * PATCH /api/v1/ai/followups/resgate/envio (gerente) — número, volume, ritmo, preço e assuntos.
 */
import { ok } from "@/lib/api/wrappers";
import { ROLE_RANK, type Role } from "@/lib/auth/types";
import { configSchema, lerPainel, salvarConfig } from "@/lib/resgate/configuracao";
import { comResgate, lerCorpo } from "@/lib/resgate/rota";

export const dynamic = "force-dynamic";

export async function GET(): Promise<Response> {
  return comResgate("manager", async ({ admin, org, role, requestId }) =>
    ok(await lerPainel(admin, org, ROLE_RANK[role as Role] >= ROLE_RANK.admin), { requestId }),
  );
}

export async function PATCH(req: Request): Promise<Response> {
  return comResgate("manager", async ({ admin, org, requestId, registrar }) => {
    const lido = await lerCorpo(req, configSchema, requestId);
    if (!lido.ok) return lido.resposta;
    await salvarConfig(admin, org, lido.corpo);
    registrar("resgate.config_updated", lido.corpo);
    return ok({ salvo: true }, { requestId });
  });
}
