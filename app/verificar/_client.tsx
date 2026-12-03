"use client";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

/**
 * Verificação pública de contrato assinado: pelo código impresso no relatório
 * ou pelo próprio arquivo. O arquivo NUNCA sai do aparelho — o SHA-256 é
 * calculado aqui no navegador e só o hash vai ao servidor.
 */

export interface Resultado {
  valido: boolean;
  documento?: "assinado" | "original";
  clinica?: string;
  codigo_contrato?: string;
  assinado_em?: string | null;
  codigo_verificacao?: string;
}

async function consultar(q: string): Promise<{ r?: Resultado; erro?: string }> {
  try {
    const res = await fetch(`/api/v1/verificar?${q}`, { cache: "no-store" });
    const corpo = (await res.json().catch(() => ({}))) as { data?: Resultado; error?: { message?: string } };
    if (!res.ok || !corpo.data) return { erro: corpo.error?.message ?? "Não foi possível verificar agora." };
    return { r: corpo.data };
  } catch {
    return { erro: "Sem conexão. Tente de novo." };
  }
}

export function VerificarClient({
  codigoInicial,
  resultadoInicial,
}: {
  codigoInicial: string | null;
  /** Vindo do servidor quando a página abre pelo QR (/verificar/<código>). */
  resultadoInicial: Resultado | null;
}) {
  const [codigo, setCodigo] = useState(codigoInicial ?? "");
  const [resultado, setResultado] = useState<Resultado | null>(resultadoInicial);
  const [erro, setErro] = useState<string | null>(null);
  const [ocupado, setOcupado] = useState(false);

  async function porCodigo(c: string) {
    setOcupado(true);
    setErro(null);
    const { r, erro: e } = await consultar(`codigo=${encodeURIComponent(c.trim().toUpperCase())}`);
    setOcupado(false);
    setResultado(r ?? null);
    setErro(e ?? null);
  }

  async function porArquivo(f: File | undefined) {
    if (!f) return;
    if (!globalThis.crypto?.subtle) return setErro("Este navegador não calcula a verificação. Use o código de verificação.");
    setOcupado(true);
    setErro(null);
    const digest = await crypto.subtle.digest("SHA-256", await f.arrayBuffer());
    const hex = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
    const { r, erro: e } = await consultar(`sha256=${hex}`);
    setOcupado(false);
    setResultado(r ?? null);
    setErro(e ?? null);
  }

  return (
    <div className="space-y-4">
      <h1 className="text-xl font-semibold tracking-tight">Verificar contrato assinado</h1>
      <Card>
        <CardContent className="space-y-3 pt-6">
          <div className="space-y-1">
            <Label htmlFor="codigo">Código de verificação</Label>
            <div className="flex gap-2">
              <Input id="codigo" value={codigo} maxLength={12} placeholder="Ex.: 3F9A12BC45DE" onChange={(e) => setCodigo(e.target.value.toUpperCase())} />
              <Button onClick={() => porCodigo(codigo)} disabled={ocupado || codigo.trim().length !== 12}>
                Verificar
              </Button>
            </div>
          </div>
          <div className="space-y-1">
            <Label htmlFor="arquivo">Ou escolha o PDF</Label>
            <Input id="arquivo" type="file" accept="application/pdf" onChange={(e) => porArquivo(e.target.files?.[0])} />
            <p className="text-xs text-muted-foreground">O arquivo não é enviado: a conferência é feita no seu aparelho.</p>
          </div>
        </CardContent>
      </Card>

      {erro && <p role="alert" className="text-sm text-error-fg">{erro}</p>}
      {resultado && (
        <Card className={resultado.valido ? "border-success-fg/40" : "border-error-fg/40"}>
          <CardContent className="space-y-1 pt-6 text-sm" role="status">
            {resultado.valido ? (
              <>
                <p className="font-semibold text-success-fg">Documento autêntico ✓</p>
                <p>
                  Contrato nº {resultado.codigo_contrato} · {resultado.clinica}
                </p>
                {resultado.assinado_em && <p>Assinado em {new Date(resultado.assinado_em).toLocaleString("pt-BR")}</p>}
                {resultado.documento === "original" && (
                  <p className="text-muted-foreground">Este é o contrato original (sem a página de assinatura), o mesmo que foi aceito.</p>
                )}
              </>
            ) : (
              <p className="font-semibold text-error-fg">Não encontramos contrato assinado com estes dados. O arquivo pode ter sido alterado.</p>
            )}
          </CardContent>
        </Card>
      )}
    </div>
  );
}
