/**
 * O que o aviso (webhook de marketing da Brevo) faz — e por que faz pouco.
 *
 * Entrada em lista e contato atualizado só PEDEM uma sincronização: o aviso traz o
 * e-mail e o número da lista, não os atributos (nome, WhatsApp, UTM). Quem lê o
 * contato inteiro é a rodada do cron, um minuto depois no máximo — um caminho só
 * para criar lead, o mesmo da consulta periódica.
 *
 * Descadastro, bounce e spam valem na hora, pelo e-mail: o consentimento de
 * marketing do contato passa a revogado.
 */
import { createHash, timingSafeEqual } from "node:crypto";

import type { SupabaseClient } from "@supabase/supabase-js";

export const hashDoToken = (token: string) => createHash("sha256").update(token).digest("hex");

export function tokenConfere(cabecalho: string | null, hashGuardado: string | null): boolean {
  if (!cabecalho || !hashGuardado) return false;
  const token = cabecalho.startsWith("Bearer ") ? cabecalho.slice("Bearer ".length).trim() : cabecalho.trim();
  if (!token) return false;
  const a = Buffer.from(hashDoToken(token), "utf8");
  const b = Buffer.from(hashGuardado, "utf8");
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Marca sem permissão de e-mail os contatos da unidade com este e-mail. Devolve quantos mudaram. */
export async function marcarSemPermissao(db: SupabaseClient, orgId: string, email: string, motivo: string): Promise<number> {
  const alvo = email.trim().toLowerCase();
  if (!alvo) return 0;
  const { data } = await db
    .from("contacts")
    .select("id, consent")
    .eq("organization_id", orgId)
    .eq("email_normalized", alvo)
    .is("is_merged_into", null);
  let n = 0;
  for (const c of (data ?? []) as { id: string; consent: unknown }[]) {
    const base = (c.consent && typeof c.consent === "object" && !Array.isArray(c.consent) ? c.consent : {}) as Record<string, unknown>;
    const m = (base.marketing && typeof base.marketing === "object" ? base.marketing : {}) as Record<string, unknown>;
    if (m.revoked_at) continue;
    const { error } = await db
      .from("contacts")
      .update({ consent: { ...base, marketing: { ...m, revoked_at: new Date().toISOString(), source: "brevo", motivo } } })
      .eq("id", c.id)
      .eq("organization_id", orgId);
    if (!error) n += 1;
  }
  return n;
}
