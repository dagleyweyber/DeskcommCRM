/**
 * GET /api/v1/financeiro/rede/[id]?ano=AAAA&regime=caixa|competencia —
 * números de cada loja da rede por código do plano e mês, com a parte
 * intercompany separada. A soma e a eliminação são feitas na tela
 * (lib/financeiro/consolidado.ts). Acesso checado no banco.
 */
import { randomUUID } from "node:crypto";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { REGIMES } from "@/lib/financeiro";
import { consolidadoRede } from "@/lib/financeiro/server";
import { createClient } from "@/lib/supabase/server";

import { exigirFinanceiro, falhaDoBanco } from "../../_gate";

export const dynamic = "force-dynamic";

const consultaSchema = z.object({
  ano: z.coerce.number().int().min(2000).max(2100),
  regime: z.enum(REGIMES).default("caixa"),
});

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const requestId = randomUUID();
  const gate = await exigirFinanceiro({ requestId, recurso: "fin_consolidado_rede" });
  if (!gate.ok) return gate.response;

  const { id } = await params;
  if (!z.string().uuid().safeParse(id).success) {
    return fail("not_found", "Rede não encontrada.", 404, { requestId });
  }
  const sp = new URL(req.url).searchParams;
  const consulta = consultaSchema.safeParse({ ano: sp.get("ano"), regime: sp.get("regime") ?? undefined });
  if (!consulta.success) return fail("validation_failed", "Ano ou regime inválido.", 422, { requestId });

  const supabase = await createClient();
  const r = await consolidadoRede(supabase, id, consulta.data.ano, consulta.data.regime);
  if (!r.ok) return falhaDoBanco(r.error, requestId);
  return ok(r.data, { requestId });
}
