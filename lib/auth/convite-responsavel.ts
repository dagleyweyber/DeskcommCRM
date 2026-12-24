/**
 * Convite do RESPONSÁVEL (admin) de uma organização que o admin da plataforma
 * acabou de criar — o cliente novo (/admin/tenants) ou a central de uma rede
 * (/admin/redes). Mesma peça que /api/v1/team/invite usa: token HMAC assinado +
 * e-mail pelo Resend.
 *
 * O link volta SEMPRE, mesmo com o e-mail enviado: se o Resend falhar (chave
 * ausente, domínio não verificado), quem criou tem como mandar o link por outro
 * canal em vez de o responsável ficar sem jeito de entrar.
 */
import { randomUUID } from "node:crypto";

import { INVITE_TTL_SECONDS, signInviteToken } from "@/lib/auth/invite-token";
import { buildInviteEmail } from "@/lib/email/templates/invite";
import { sendEmail } from "@/lib/email/resend";
import { env } from "@/lib/env";

export interface ConviteDoResponsavel {
  invite_id: string;
  email: string;
  email_dispatched: boolean;
  email_error: string | null;
  expires_at: string;
  accept_url: string;
}

export async function convidarResponsavel(input: {
  organizationId: string;
  orgName: string;
  email: string;
  inviterName: string;
  /** Tag do e-mail no Resend (ex.: "tenant_owner_invite"). */
  kind: string;
}): Promise<ConviteDoResponsavel> {
  const email = input.email.trim().toLowerCase();
  const inviteId = randomUUID();
  const exp = Math.floor(Date.now() / 1000) + INVITE_TTL_SECONDS;
  const token = signInviteToken({
    invite_id: inviteId,
    email,
    organization_id: input.organizationId,
    role: "admin",
    exp,
  });
  const acceptUrl = `${env.NEXT_PUBLIC_APP_URL.replace(/\/$/, "")}/team/accept-invite/${token}`;
  const expiresAt = new Date(exp * 1000);

  const { subject, html, text } = buildInviteEmail({
    inviterName: input.inviterName,
    orgName: input.orgName,
    acceptUrl,
    role: "admin",
    expiresAt,
  });
  const enviado = await sendEmail({
    to: email,
    subject,
    html,
    text,
    tags: [
      { name: "kind", value: input.kind },
      { name: "org", value: input.organizationId },
    ],
  });

  return {
    invite_id: inviteId,
    email,
    email_dispatched: enviado.ok,
    email_error: enviado.ok ? null : (enviado.error ?? null),
    expires_at: expiresAt.toISOString(),
    accept_url: acceptUrl,
  };
}
