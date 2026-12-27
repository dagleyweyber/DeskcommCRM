/**
 * Resgate — quem parou e em que caso (migration 0265).
 *
 * SÓ LEITURA: nada aqui inscreve em fluxo, enfileira ou envia. A regra de quem
 * entra em cada grupo mora no banco (`fn_resgate_classificar`); este arquivo só
 * lê, valida e dá nome.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { rotuloDoContato } from "@/lib/contacts/rotulo-do-contato";

import type { GrupoListado, PessoaDoResgate, ResumoDoResgate } from "./grupos";
import { GRUPOS_LISTADOS } from "./grupos";

export const TAMANHO_DA_PAGINA = 50;

/** Chave por clínica: `organizations.settings.resgate.habilitado`. Desligada quando falta. */
export function resgateHabilitado(settings: unknown): boolean {
  const lido = z.object({ resgate: z.object({ habilitado: z.boolean() }) }).safeParse(settings);
  return lido.success && lido.data.resgate.habilitado;
}

export async function lerResgateHabilitado(db: SupabaseClient, organizationId: string): Promise<boolean> {
  const { data, error } = await db.from("organizations").select("settings").eq("id", organizationId).maybeSingle();
  if (error) throw new Error(error.message);
  return resgateHabilitado(data?.settings);
}

const cursorSchema = z.object({ antes: z.string().datetime({ offset: true }), id: z.string().uuid() });
export type CursorDoResgate = z.infer<typeof cursorSchema>;

export function codificarCursor(c: CursorDoResgate): string {
  return Buffer.from(JSON.stringify(c), "utf8").toString("base64url");
}

export function lerCursor(bruto: string): CursorDoResgate | null {
  try {
    const lido = cursorSchema.safeParse(JSON.parse(Buffer.from(bruto, "base64url").toString("utf8")));
    return lido.success ? lido.data : null;
  } catch {
    return null;
  }
}

export const pedidoDePessoasSchema = z.object({
  grupo: z.enum(GRUPOS_LISTADOS),
  cursor: z.string().max(400).optional(),
});

interface LinhaDoResumo {
  grupo: string;
  pessoas: number;
  ultimos_30_dias: number;
  sem_negocio: number;
}

export async function lerResumo(admin: SupabaseClient, organizationId: string): Promise<ResumoDoResgate> {
  const [resumo, agenda] = await Promise.all([
    admin.rpc("fn_resgate_resumo" as never, { p_org: organizationId } as never),
    admin
      .from("calendar_appointments")
      .select("id")
      .eq("organization_id", organizationId)
      .not("external_provider", "is", null)
      .limit(1),
  ]);
  if (resumo.error) throw new Error(resumo.error.message);
  if (agenda.error) throw new Error(agenda.error.message);

  const grupos: ResumoDoResgate["grupos"] = {};
  for (const l of (resumo.data ?? []) as LinhaDoResumo[]) {
    grupos[l.grupo] = { pessoas: l.pessoas, ultimos30Dias: l.ultimos_30_dias, semNegocio: l.sem_negocio };
  }
  return { grupos, agendaIntegrada: (agenda.data ?? []).length > 0 };
}

interface LinhaDePessoa {
  contact_id: string;
  display_name: string | null;
  name: string | null;
  phone_number: string | null;
  conversation_id: string | null;
  referencia: string;
  ultima_da_pessoa: string | null;
  ultima_da_clinica: string | null;
  negocio: PessoaDoResgate["negocio"];
}

export async function lerPessoas(
  admin: SupabaseClient,
  organizationId: string,
  grupo: GrupoListado,
  cursor: CursorDoResgate | null,
): Promise<{ pessoas: PessoaDoResgate[]; proximo: string | null }> {
  const { data, error } = await admin.rpc(
    "fn_resgate_pessoas" as never,
    {
      p_org: organizationId,
      p_grupo: grupo,
      // Uma a mais só para saber se existe próxima página.
      p_limite: TAMANHO_DA_PAGINA + 1,
      p_antes_de: cursor?.antes ?? null,
      p_antes_id: cursor?.id ?? null,
    } as never,
  );
  if (error) throw new Error(error.message);
  const linhas = (data ?? []) as LinhaDePessoa[];
  const pagina = linhas.slice(0, TAMANHO_DA_PAGINA);
  const ultima = pagina[pagina.length - 1];
  return {
    pessoas: pagina.map((l) => ({
      id: l.contact_id,
      nome: rotuloDoContato(l),
      telefone: l.phone_number,
      conversaId: l.conversation_id,
      referencia: l.referencia,
      ultimaDaPessoa: l.ultima_da_pessoa,
      ultimaDaClinica: l.ultima_da_clinica,
      negocio: l.negocio,
    })),
    proximo:
      linhas.length > TAMANHO_DA_PAGINA && ultima
        ? codificarCursor({ antes: ultima.referencia, id: ultima.contact_id })
        : null,
  };
}
