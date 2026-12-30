"use client";
import { format } from "date-fns";
import { ptBR } from "date-fns/locale";

import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type { Categoria } from "@/lib/financeiro";

export const MESES_CURTOS = ["Jan", "Fev", "Mar", "Abr", "Mai", "Jun", "Jul", "Ago", "Set", "Out", "Nov", "Dez"];

export const dataFmt = (iso: string | null | undefined) =>
  iso ? format(new Date(`${iso.slice(0, 10)}T12:00:00`), "dd/MM/yyyy", { locale: ptBR }) : "—";

/** "AAAA-MM-DD" de hoje no fuso do navegador (o usuário está no Brasil). */
export function hojeIso(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export const mesAtual = () => hojeIso().slice(0, 7);

/** Subcategorias agrupadas pelo grupo do plano de contas (só o tipo pedido). */
export function agruparCategorias(categorias: Categoria[], tipo: "receita" | "despesa") {
  const grupos = categorias.filter((c) => c.parent_id === null && c.tipo === tipo);
  return grupos
    .map((g) => ({ grupo: g, filhas: categorias.filter((c) => c.parent_id === g.id) }))
    .filter((g) => g.filhas.length > 0);
}

export function SeletorCategoria({
  categorias,
  tipo,
  value,
  onChange,
}: {
  categorias: Categoria[];
  tipo: "receita" | "despesa";
  value: string;
  onChange: (id: string) => void;
}) {
  const grupos = agruparCategorias(categorias, tipo);
  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger>
        <SelectValue placeholder={grupos.length ? "Selecione" : "Nenhuma categoria — cadastre em Contas e categorias"} />
      </SelectTrigger>
      <SelectContent>
        {grupos.map(({ grupo, filhas }) => (
          <SelectGroup key={grupo.id}>
            <SelectLabel>{grupo.codigo} — {grupo.nome}</SelectLabel>
            {filhas.map((c) => (
              <SelectItem key={c.id} value={c.id}>
                {c.codigo} — {c.nome}
              </SelectItem>
            ))}
          </SelectGroup>
        ))}
      </SelectContent>
    </Select>
  );
}

export function CardValor({ titulo, valor, cor, detalhe }: { titulo: string; valor: string; cor?: string; detalhe?: string }) {
  return (
    <div className="rounded-lg border bg-card p-4">
      <p className="text-xs text-muted-foreground">{titulo}</p>
      <p className={`text-lg font-semibold font-mono ${cor ?? ""}`}>{valor}</p>
      {detalhe && <p className="mt-1 text-xs text-muted-foreground">{detalhe}</p>}
    </div>
  );
}
