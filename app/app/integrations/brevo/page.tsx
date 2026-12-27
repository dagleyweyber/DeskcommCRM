/**
 * /app/integrations/brevo — Brevo (e-mail marketing): o lead do formulário entra no
 * CRM com a tag da lista. Gerente vê; só o dono conecta e configura.
 */
import Link from "next/link";
import { redirect } from "next/navigation";

import { requireAuth, resolveActiveOrg } from "@/lib/auth/server";
import { ROLE_RANK } from "@/lib/auth/types";
import { lerConexaoDaTela } from "@/lib/email-marketing/conexao-server";
import { createAdminClient } from "@/lib/supabase/admin";

import { ConexaoBrevo } from "./_conexao";

export const dynamic = "force-dynamic";

export default async function BrevoPage() {
  const user = await requireAuth();
  const activeOrg = await resolveActiveOrg(user);
  if (!activeOrg) redirect("/app");
  if (ROLE_RANK[activeOrg.role] < ROLE_RANK.manager) redirect("/403");
  const ehAdmin = ROLE_RANK[activeOrg.role] >= ROLE_RANK.admin;

  // Service role com filtro de org manual: a tabela não tem leitura pelo navegador.
  const inicial = await lerConexaoDaTela(createAdminClient(), activeOrg.orgId).catch(() => null);

  return (
    <div className="flex h-full flex-col gap-6 overflow-y-auto p-6">
      <header>
        <Link href="/app/integrations" className="text-sm text-muted-foreground hover:underline">
          ← Integrações
        </Link>
        <h1 className="text-2xl font-semibold tracking-tight">Brevo</h1>
        <p className="text-sm text-muted-foreground">
          Quem preenche um formulário da Brevo entra no CRM como lead, no funil escolhido e com a tag da lista. Os e-mails,
          as sequências e as automações continuam sendo feitos na Brevo. Descadastro e e-mail que volta marcam o contato como
          &ldquo;sem permissão de e-mail&rdquo;.
        </p>
      </header>
      <ConexaoBrevo initialData={inicial} canWrite={ehAdmin} />
    </div>
  );
}
