import type { Metadata } from "next";

import { visaoDoLink } from "@/lib/clinica/assinatura/server";
import { createAdminClient } from "@/lib/supabase/admin";

import { AssinarClient } from "./_client";

export const dynamic = "force-dynamic";

/**
 * Página PÚBLICA de assinatura do contrato (Módulos Clínica, ADR-0006).
 * Sem login: o token do link é a credencial (o banco guarda só o hash).
 * Fora de busca (`noindex`) e sem dado além do necessário. O estado inicial
 * vem do servidor (a página já chega pronta); depois, as rotas /api/v1/assinatura.
 */
export const metadata: Metadata = {
  title: "Assinar contrato",
  robots: { index: false, follow: false, nocache: true },
  referrer: "no-referrer",
};

export default async function AssinarPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const r = await visaoDoLink(createAdminClient(), token);
  return (
    <main className="mx-auto flex min-h-dvh w-full max-w-lg flex-col gap-4 px-4 py-6">
      <AssinarClient token={token} inicial={r.ok ? r.data : null} erroInicial={r.ok ? null : "Não foi possível abrir o contrato agora. Tente de novo."} />
    </main>
  );
}
