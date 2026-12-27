/**
 * GET /api/v1/integrations/email-marketing/brevo/atributos (admin) — os atributos de
 * contato da conta, para a tela escolher qual é o nome e qual é o WhatsApp.
 */
import { randomUUID } from "node:crypto";

import { fail, ok } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import { ChaveBrevoInvalida, FalhaNaBrevo } from "@/lib/email-marketing/brevo/api";
import { clienteDaConexao } from "@/lib/email-marketing/sincronizar";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

export async function GET(): Promise<Response> {
  const requestId = randomUUID();
  const authz = await requireRole("admin", { requestId, resource: "email_marketing_conexoes" });
  if (!authz.ok) return authz.response;

  const admin = createAdminClient();
  const { data } = await admin
    .from("email_marketing_conexoes")
    .select("credential_encrypted")
    .eq("organization_id", authz.org.orgId)
    .eq("provider", "brevo")
    .maybeSingle();
  if (!data) return fail("not_found", "Conecte a Brevo primeiro.", 404, { requestId });

  const cliente = await clienteDaConexao(admin, data as { credential_encrypted: string });
  if (!cliente) return fail("internal_error", "Não foi possível abrir a chave guardada.", 500, { requestId });
  try {
    const atributos = await cliente.atributos();
    // Só os que guardam um valor por contato (categoria "normal"); calculados/transacionais não servem.
    const uteis = atributos.filter((a) => !a.categoria || a.categoria === "normal").map((a) => ({ nome: a.nome, tipo: a.tipo }));
    return ok(uteis, { requestId });
  } catch (err) {
    if (err instanceof ChaveBrevoInvalida) return fail("validation_failed", "A Brevo recusou a chave guardada.", 422, { requestId });
    const motivo = err instanceof FalhaNaBrevo ? err.message : "erro inesperado";
    return fail("upstream_unavailable", `Não foi possível ler os campos da Brevo (${motivo}).`, 502, { requestId });
  }
}
