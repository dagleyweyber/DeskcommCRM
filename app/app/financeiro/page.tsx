import { notFound, redirect } from "next/navigation";

import { requireAuth, resolveActiveOrg } from "@/lib/auth/server";
import { temModulo } from "@/lib/clinica/modulos";
import { modulosAtivosDaOrg } from "@/lib/clinica/modulos/server";

import { FinanceiroClient } from "./_client";

export const dynamic = "force-dynamic";

export default async function FinanceiroPage() {
  const user = await requireAuth();
  const org = await resolveActiveOrg(user);
  if (!org) redirect("/app");
  if (!temModulo(await modulosAtivosDaOrg(org.orgId), "financeiro")) notFound();

  return (
    <div className="flex h-full min-h-0 flex-col gap-4 p-4 md:p-6">
      <FinanceiroClient
        pode={{
          criar: org.role !== "viewer",
          pagar: org.role !== "viewer",
          estornar: org.role === "manager" || org.role === "admin" || user.is_platform_admin,
          importar: org.role === "admin" || user.is_platform_admin,
        }}
      />
    </div>
  );
}
