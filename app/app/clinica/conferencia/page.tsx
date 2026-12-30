import { notFound, redirect } from "next/navigation";

import { requireAuth, resolveActiveOrg } from "@/lib/auth/server";
import { minhasPermissoes } from "@/lib/clinica/conferencia/server";
import { temModulo } from "@/lib/clinica/modulos";
import { modulosAtivosDaOrg } from "@/lib/clinica/modulos/server";
import { createClient } from "@/lib/supabase/server";

import { ConferenciaClient } from "./_client";

export const dynamic = "force-dynamic";

/**
 * Conferência de vendas (Financeiro, migration 0261). Quem entra: equipe
 * financeira da unidade, gerente e dono — decidido no banco. Os demais voltam
 * para Vendas. A tela só esconde botões; quem decide é a API e o banco.
 */
export default async function ConferenciaPage({
  searchParams,
}: {
  searchParams: Promise<{ pagamento?: string }>;
}) {
  const user = await requireAuth();
  const org = await resolveActiveOrg(user);
  if (!org) redirect("/app");
  if (!temModulo(await modulosAtivosDaOrg(org.orgId), "clinica_pacotes")) notFound();

  const permissoes = await minhasPermissoes(await createClient(), org.orgId);
  if (!permissoes.ver) redirect("/app/clinica/vendas");

  const { pagamento } = await searchParams;
  const hoje = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(new Date());

  return (
    <div className="flex h-full min-h-0 flex-col gap-4 overflow-y-auto p-4 md:p-6">
      <ConferenciaClient unidade={org.name} hoje={hoje} permissoes={permissoes} pagamentoInicial={pagamento ?? null} />
    </div>
  );
}
