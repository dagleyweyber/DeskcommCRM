/**
 * A mensagem já está no banco? Uma consulta indexada (`unique (organization_id, external_id)`).
 * Usada pelo filtro de entrada para não gastar a ingestão inteira num reenvio de histórico
 * (`lib/waha/filtro-de-entrada.ts`).
 *
 * Em caso de erro de leitura devolve `false`: na dúvida, a mensagem segue para a ingestão
 * normal — que é idempotente. Nunca se descarta por falha de consulta.
 */
import type { createAdminClient } from "@/lib/supabase/admin";

type Admin = ReturnType<typeof createAdminClient>;

export async function jaIngerida(admin: Admin, organizationId: string, externalIds: string[]): Promise<boolean> {
  if (externalIds.length === 0) return false;
  const { data, error } = await admin
    .from("messages")
    .select("id")
    .eq("organization_id", organizationId)
    .in("external_id", externalIds)
    .limit(1);
  if (error) return false;
  return (data?.length ?? 0) > 0;
}
