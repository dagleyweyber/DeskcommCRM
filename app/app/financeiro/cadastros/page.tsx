import { exigirPaginaFinanceiro } from "@/lib/financeiro/pagina";

import { CadastrosClient } from "./_client";

export const dynamic = "force-dynamic";

export default async function CadastrosFinanceiroPage() {
  const pode = await exigirPaginaFinanceiro();
  return (
    <div className="flex h-full min-h-0 flex-col gap-4 p-4 md:p-6">
      <CadastrosClient pode={pode} />
    </div>
  );
}
