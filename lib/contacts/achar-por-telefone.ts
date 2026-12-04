/**
 * O contato vivo da organização que já tem ESTE celular — em qualquer forma
 * (com ou sem o nono dígito).
 *
 * Por que existe: quem cria contato (cadastro manual, landing, integrações)
 * procurava o telefone EXATO. A mesma pessoa gravada como 55 84 99646-6335 e
 * chegando como 55 84 9646-6335 virava dois cadastros — em 2026-12-04 eram 206
 * pares em 6 clínicas, e uma assinatura de contrato não concluía porque a
 * resposta caiu no gêmeo. O banco ganhou a mesma regra na migration 0236
 * (`fn_telefone_variantes`, espelho de `phoneLookupVariants`).
 *
 * A forma exata tem preferência; entre variantes, o mais antigo.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { phoneLookupVariants } from "@/lib/channels/phone-variants";

export type ContatoPorTelefone = {
  id: string;
  phone_number: string;
  name: string | null;
  display_name: string | null;
};

export async function acharContatoPorTelefone(
  db: SupabaseClient,
  organizationId: string,
  telefone: string | null | undefined,
  excetoId?: string,
): Promise<ContatoPorTelefone | null> {
  if (!telefone) return null;
  const variantes = phoneLookupVariants(telefone);
  if (variantes.length === 0) return null;

  let q = db
    .from("contacts")
    .select("id, phone_number, name, display_name, created_at")
    .eq("organization_id", organizationId)
    .is("is_merged_into", null)
    .in("phone_number", variantes);
  if (excetoId) q = q.neq("id", excetoId);
  const { data, error } = await q;
  if (error || !data || data.length === 0) return null;

  const linhas = data as Array<ContatoPorTelefone & { created_at: string }>;
  const exato = linhas.find((c) => c.phone_number === variantes[0]);
  const escolhido = exato ?? [...linhas].sort((a, b) => a.created_at.localeCompare(b.created_at))[0];
  if (!escolhido) return null;
  return {
    id: escolhido.id,
    phone_number: escolhido.phone_number,
    name: escolhido.name,
    display_name: escolhido.display_name,
  };
}
