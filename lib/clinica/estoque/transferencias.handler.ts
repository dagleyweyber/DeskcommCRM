/**
 * E-mail dos pedidos de transferência da rede (Fase 4f — migration 0253).
 *
 * Cada passo do pedido grava, NA MESMA TRANSAÇÃO, o aviso na Central de avisos e
 * o evento `estoque_transferencia.status` no event_log (outbox). Este consumidor
 * manda o e-mail para a org avisada:
 *   central (pedido novo, cancelado, recebido com divergência) → gerentes e donos;
 *   loja (recebido pela central, em separação, a caminho, recusado) → gerentes,
 *   donos e quem fez o pedido.
 * Um envio só, com todos os destinatários (colegas da mesma clínica): o dreno pode
 * repetir o evento em caso de erro, e um envio único não manda metade duas vezes.
 * E-mail não configurado (RESEND_API_KEY ausente) = `skipped`: o aviso na Central
 * já foi dado; e-mail é um canal a mais, não o único.
 */
import type { EventHandler, EventRow, HandlerResult } from "@/lib/event-log/dispatcher";
import { sendEmail } from "@/lib/email/resend";
import { env } from "@/lib/env";
import { createAdminClient } from "@/lib/supabase/admin";

import { ROTULO_STATUS_TRANSFERENCIA, numeroDoPedido, type StatusTransferencia } from "./index";

export const ESTOQUE_TRANSFERENCIA_EMAIL_KEY = "estoque-transferencia-email";

type Admin = ReturnType<typeof createAdminClient>;

const r = (status: HandlerResult["status"], detail?: string): HandlerResult => ({
  consumer_key: ESTOQUE_TRANSFERENCIA_EMAIL_KEY,
  status,
  detail,
});

const LIMITE_DESTINATARIOS = 20;

export function escaparHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

export function linkDoPedido(base: string, orgId: string, transferenciaId: string): string {
  const raiz = base.replace(/\/+$/, "");
  return `${raiz}/app/clinica/estoque?aba=pedidos&pedido=${encodeURIComponent(transferenciaId)}&org=${encodeURIComponent(orgId)}`;
}

function baseDoApp(): string | null {
  const url = env.NEXT_PUBLIC_APP_URL;
  return url && !url.includes("placeholder.invalid") ? url : null;
}

/** Corpo do e-mail (puro — testável). */
export function montarEmail(args: {
  status: StatusTransferencia;
  numero: number;
  titulo: string;
  corpo: string;
  clinica: string;
  link: string | null;
}): { subject: string; html: string; text: string } {
  const etapa = ROTULO_STATUS_TRANSFERENCIA[args.status] ?? args.status;
  const subject = `${args.titulo} · ${args.clinica}`;
  const botao = args.link
    ? `<p style="margin:24px 0"><a href="${escaparHtml(args.link)}" style="background:#111827;color:#fff;padding:10px 18px;border-radius:6px;text-decoration:none;font-weight:600">Abrir o pedido</a></p>`
    : "";
  const html = `<!doctype html><html><body style="font-family:-apple-system,Segoe UI,Roboto,sans-serif;color:#111827;max-width:560px;margin:0 auto;padding:24px">
<p style="font-size:12px;color:#6b7280;margin:0 0 4px">${escaparHtml(args.clinica)} · Pedido ${escaparHtml(numeroDoPedido(args.numero))}</p>
<h1 style="font-size:20px;margin:0 0 12px">${escaparHtml(args.titulo)}</h1>
<p style="font-size:14px;line-height:1.5;margin:0 0 8px">${escaparHtml(args.corpo)}</p>
<p style="font-size:13px;color:#374151;margin:0">Situação: <strong>${escaparHtml(etapa)}</strong></p>
${botao}
<p style="font-size:12px;color:#9ca3af;margin-top:32px">Você recebe este e-mail porque participa da conta ${escaparHtml(args.clinica)} no CRM. O mesmo aviso está na Central de avisos (o sino no topo da tela).</p>
</body></html>`;
  const text = `${args.titulo}\n\n${args.corpo}\nSituação: ${etapa}\n${args.link ? `\nAbrir o pedido: ${args.link}\n` : ""}`;
  return { subject, html, text };
}

async function destinatarios(admin: Admin, orgId: string, incluir: string | null): Promise<string[]> {
  const { data, error } = await admin
    .from("user_organizations")
    .select("user_id, role")
    .eq("organization_id", orgId)
    .is("revoked_at", null)
    .in("role", ["admin", "manager"]);
  if (error) throw new Error(`destinatarios: ${error.message}`);
  const ids = new Set(((data ?? []) as Array<{ user_id: string }>).map((d) => d.user_id));
  if (incluir) {
    // Quem fez o pedido só recebe se ainda é membro da loja.
    const { data: m } = await admin
      .from("user_organizations")
      .select("user_id")
      .eq("organization_id", orgId)
      .eq("user_id", incluir)
      .is("revoked_at", null)
      .maybeSingle();
    if (m) ids.add(incluir);
  }
  const emails: string[] = [];
  for (const id of [...ids].slice(0, LIMITE_DESTINATARIOS)) {
    const { data: u } = await admin.auth.admin.getUserById(id);
    const email = u?.user?.email;
    if (email && !emails.includes(email)) emails.push(email);
  }
  return emails;
}

export async function avisarPorEmail(row: EventRow, admin: Admin): Promise<HandlerResult> {
  const p = row.payload as {
    transferencia_id?: string;
    status?: StatusTransferencia;
    numero?: number;
    destino_org_id?: string;
    titulo?: string;
    corpo?: string;
  };
  if (!p.transferencia_id || !p.status || !p.titulo) return r("skipped", "payload_incompleto");

  const orgId = row.organization_id;
  const ladoLoja = orgId === p.destino_org_id;

  let solicitante: string | null = null;
  if (ladoLoja) {
    const { data: t, error } = await admin
      .from("estoque_transferencias")
      .select("solicitado_por")
      .eq("id", p.transferencia_id)
      .maybeSingle();
    if (error) return r("error", error.message);
    solicitante = (t as { solicitado_por: string | null } | null)?.solicitado_por ?? null;
  }

  let emails: string[];
  try {
    emails = await destinatarios(admin, orgId, solicitante);
  } catch (e) {
    return r("error", e instanceof Error ? e.message : String(e));
  }
  if (emails.length === 0) return r("skipped", "sem_destinatario");

  const { data: org } = await admin.from("organizations").select("display_name").eq("id", orgId).maybeSingle();
  const clinica = (org as { display_name: string } | null)?.display_name ?? "sua clínica";
  const base = baseDoApp();

  const email = montarEmail({
    status: p.status,
    numero: Number(p.numero ?? 0),
    titulo: p.titulo,
    corpo: p.corpo ?? "",
    clinica,
    link: base ? linkDoPedido(base, orgId, p.transferencia_id) : null,
  });

  const res = await sendEmail({
    to: emails,
    subject: email.subject,
    html: email.html,
    text: email.text,
    tags: [
      { name: "tipo", value: "estoque_transferencia" },
      { name: "status", value: p.status },
    ],
  });
  if (res.ok) return r("ok", `enviados=${emails.length}`);
  if (res.error === "not_configured") return r("skipped", "email_nao_configurado");
  return r("error", `${res.error ?? "send_failed"}${res.details ? `: ${res.details}` : ""}`);
}

export const estoqueTransferenciaEmailHandler: EventHandler = {
  key: ESTOQUE_TRANSFERENCIA_EMAIL_KEY,
  events: ["estoque_transferencia.status"],
  async handle(row) {
    return avisarPorEmail(row, createAdminClient());
  },
};
