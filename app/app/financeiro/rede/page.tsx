import { exigirPaginaFinanceiro } from "@/lib/financeiro/pagina";

import { ConsolidadoRedeClient } from "./_client";

export const dynamic = "force-dynamic";

/**
 * Consolidado da rede (F5). A página exige o módulo financeiro na org ativa;
 * quem pode ver QUAL rede é decidido no banco (fn_fin_redes_visiveis), e a tela
 * explica quando a pessoa não tem acesso a nenhuma.
 */
export default async function ConsolidadoRedePage() {
  await exigirPaginaFinanceiro();
  return (
    <div className="flex h-full min-h-0 flex-col gap-4 overflow-auto p-4 md:p-6">
      <ConsolidadoRedeClient />
    </div>
  );
}
