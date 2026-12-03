import type { Metadata } from "next";

import { VerificarClient } from "./_client";

export const metadata: Metadata = { title: "Verificar contrato", robots: { index: false, follow: false } };

export default function VerificarPage() {
  return (
    <main className="mx-auto w-full max-w-lg px-4 py-8">
      <VerificarClient codigoInicial={null} resultadoInicial={null} />
    </main>
  );
}
