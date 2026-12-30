import { redirect } from "next/navigation";

import { exigirPaginaFinanceiro } from "@/lib/financeiro/pagina";

import { ImportarClient } from "./_client";

export const dynamic = "force-dynamic";

export default async function ImportarPage() {
  const pode = await exigirPaginaFinanceiro();
  if (!pode.importar) redirect("/app/financeiro");
  return (
    <div className="flex h-full min-h-0 flex-col gap-4 p-4 md:p-6">
      <ImportarClient />
    </div>
  );
}
