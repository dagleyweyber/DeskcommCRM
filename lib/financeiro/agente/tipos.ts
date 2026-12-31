/** Tipos da tela do Agente Financeiro (sem dependência de servidor). */
import { z } from "zod";

export interface CanalDoAgente {
  id: string;
  nome: string | null;
  telefone: string | null;
  status: string;
}

export interface PainelDoAgente {
  papel: "agent" | "manager" | "admin";
  canal: CanalDoAgente | null;
  /** Só para admin: números por QR da empresa que podem virar o do financeiro. */
  opcoes: Array<CanalDoAgente & { em_uso: boolean }>;
  meu_vinculo: { id: string; verificado_em: string | null; codigo_expira_em: string | null } | null;
  /** Só para admin: quem está vinculado (nomes, nunca mensagens). */
  vinculos: Array<{ id: string; user_id: string; nome: string; verificado_em: string | null; aguardando_codigo: boolean }>;
}

export const definirCanalSchema = z.object({ canal_id: z.string().uuid().nullable() });

/** Link que abre o WhatsApp da pessoa já com o código digitado para o número do financeiro. */
export function linkDoCodigo(telefone: string | null, codigo: string): string | null {
  const digitos = (telefone ?? "").replace(/\D/g, "");
  if (digitos.length < 10) return null;
  return `https://wa.me/${digitos}?text=${encodeURIComponent(codigo)}`;
}
