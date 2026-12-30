/**
 * POST /api/v1/financeiro/importar — importa a planilha inteira (admin, checado no banco).
 *
 * A chave de idempotência de cada linha nasce aqui (sha256 do conteúdo + ordem
 * de repetição), então importar o mesmo arquivo duas vezes não duplica nada. O
 * banco recebe em lotes de 500; os índices de erro voltam na numeração da planilha.
 */
import { randomUUID } from "node:crypto";

import { ok } from "@/lib/api/wrappers";
import { importarSchema } from "@/lib/financeiro";
import { chavesDeImportacao, importarLote } from "@/lib/financeiro/server";
import { createClient } from "@/lib/supabase/server";

import { exigirFinanceiro, falhaDoBanco, lerCorpo } from "../_gate";

export const dynamic = "force-dynamic";

const LOTE = 500;

export async function POST(req: Request): Promise<Response> {
  const requestId = randomUUID();
  const gate = await exigirFinanceiro({ requestId, recurso: "fin_importacao" });
  if (!gate.ok) return gate.response;

  const corpo = await lerCorpo(importarSchema, req, requestId);
  if (!corpo.ok) return corpo.response;

  const { linhas } = corpo.data;
  const chaves = chavesDeImportacao(gate.org.orgId, linhas, new Map());
  const supabase = await createClient();

  let importados = 0;
  let duplicados = 0;
  const erros: Array<{ linha: number; motivo: string }> = [];

  for (let i = 0; i < linhas.length; i += LOTE) {
    const lote = linhas.slice(i, i + LOTE).map((l, j) => ({ ...l, idempotency_key: chaves[i + j]! }));
    const r = await importarLote(supabase, gate.org.orgId, lote);
    if (!r.ok) {
      if (importados === 0 && duplicados === 0) return falhaDoBanco(r.error, requestId);
      erros.push({ linha: i + 1, motivo: `Lote a partir da linha ${i + 1} não gravou.` });
      break;
    }
    importados += r.data.importados;
    duplicados += r.data.duplicados;
    for (const e of r.data.erros) erros.push({ linha: i + e.indice, motivo: e.motivo });
  }

  return ok({ importados, duplicados, erros }, { requestId });
}
