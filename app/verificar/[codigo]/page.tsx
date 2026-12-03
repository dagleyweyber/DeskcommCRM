import type { Metadata } from "next";

import { verificarDocumento } from "@/lib/clinica/assinatura/server";
import { createAdminClient } from "@/lib/supabase/admin";

import { VerificarClient } from "../_client";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Verificar contrato", robots: { index: false, follow: false } };

/** Destino do QR impresso no relatório de assinatura: já abre com o resultado. */
export default async function VerificarCodigoPage({ params }: { params: Promise<{ codigo: string }> }) {
  const { codigo } = await params;
  const valido = /^[0-9A-F]{12}$/.test(codigo);
  const resultado = valido ? await verificarDocumento(createAdminClient(), { codigo }) : null;
  return (
    <main className="mx-auto w-full max-w-lg px-4 py-8">
      <VerificarClient codigoInicial={valido ? codigo : null} resultadoInicial={resultado} />
    </main>
  );
}
