/**
 * Configurações → Tags (migration 0264).
 *
 * Tag nasce digitada em vários lugares e não havia onde VER quais existem nem
 * consertar grafia. Aqui: todas as tags em uso, quantos contatos/negócios/conversas
 * têm cada uma, as que parecem repetidas e onde aparecem em configurações.
 * Gerente vê; só dono/admin renomeia, junta e apaga (mexe em milhares de registros).
 */
import { redirect } from "next/navigation";

import { requireAuth, resolveActiveOrg } from "@/lib/auth/server";
import { ROLE_RANK } from "@/lib/auth/types";
import { createAdminClient } from "@/lib/supabase/admin";
import { lerTagsDaTela } from "@/lib/tags/gestao-server";

import { TagsClient } from "./_client";

export const dynamic = "force-dynamic";

export default async function TagsPage() {
  const user = await requireAuth();
  const activeOrg = await resolveActiveOrg(user);
  if (!activeOrg) redirect("/app");
  if (!user.is_platform_admin && ROLE_RANK[activeOrg.role] < ROLE_RANK.manager) redirect("/403");
  const podeMudar = user.is_platform_admin || ROLE_RANK[activeOrg.role] >= ROLE_RANK.admin;

  // Service role com filtro de org manual: as funções 0264 não abrem para o navegador.
  const inicial = await lerTagsDaTela(createAdminClient(), activeOrg.orgId).catch(() => null);

  return (
    <div className="flex h-full flex-col gap-6 overflow-y-auto p-6">
      <header>
        <h1 className="text-2xl font-semibold tracking-tight">Tags</h1>
        <p className="max-w-3xl text-sm text-muted-foreground">
          Todas as tags usadas na empresa e em quantos contatos, negócios e conversas cada uma está. Uma tag nova nasce quando
          alguém a escreve (no atendimento, no card do funil, na importação ou pela Brevo), ou quando você a cria aqui — aí ela
          vira sugestão de um clique no atendimento. Aqui você também arruma a grafia: renomeia, junta as repetidas e apaga as
          que não servem mais.
        </p>
      </header>
      <TagsClient inicial={inicial} podeMudar={podeMudar} />
    </div>
  );
}
