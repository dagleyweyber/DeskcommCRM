"use client";
import { useState } from "react";

import { Input } from "@/components/ui/input";
import { parseReaisToCents } from "@/lib/money";

const formatar = (cents: number | null) => (cents === null ? "" : (cents / 100).toFixed(2).replace(".", ","));

/**
 * Campo de valor em reais (aceita "249,90", "249.90", "1.234,56"); devolve
 * centavos no `onBlur`. Se o pai trocar o valor (ex.: "preencher com o total"),
 * o texto acompanha — estado derivado no render, não `useEffect`.
 */
export function CampoReais({
  id,
  cents,
  onChange,
  disabled,
  "aria-label": ariaLabel,
}: {
  id: string;
  cents: number | null;
  onChange: (cents: number | null) => void;
  disabled?: boolean;
  "aria-label"?: string;
}) {
  const [texto, setTexto] = useState(formatar(cents));
  const [visto, setVisto] = useState(cents);
  const [invalido, setInvalido] = useState(false);
  if (cents !== visto) {
    setVisto(cents);
    setTexto(formatar(cents));
    setInvalido(false);
  }
  return (
    <Input
      id={id}
      inputMode="decimal"
      placeholder="0,00"
      value={texto}
      disabled={disabled}
      aria-label={ariaLabel}
      aria-invalid={invalido}
      className={invalido ? "border-destructive" : undefined}
      onChange={(e) => setTexto(e.target.value)}
      onBlur={() => {
        if (texto.trim() === "") {
          setInvalido(false);
          onChange(null);
          return;
        }
        const c = parseReaisToCents(texto);
        setInvalido(c === null);
        if (c !== null) {
          onChange(c);
          setTexto(formatar(c));
        }
      }}
    />
  );
}
