import { getEmailRuntimeConfig, type EmailProviderId } from "../email/config";
import { buildPasswordResetEmail } from "../email/templates";
import { routeEmailWithFailover } from "../email/router";
import { buildMessageFromConfig } from "../email/transports";

export type MailProviderName = EmailProviderId | "sendgrid" | "none";

export type MailSendResult =
  | { sent: true; provider: Exclude<MailProviderName, "none">; messageId?: string }
  | {
      sent: false;
      reason: "not_configured" | "send_failed";
      provider: MailProviderName;
      error?: string;
    };

export function resolveMailFrom(provider?: MailProviderName): string {
  const configured = process.env.MAIL_FROM?.trim() || process.env.EMAIL_FROM_ADDRESS?.trim();
  if (configured) {
    if (configured.includes("<")) return configured;
    const name = process.env.EMAIL_FROM_NAME?.trim() || "Lexed";
    return `${name} <${configured}>`;
  }
  if (provider === "resend") {
    return "Lexed <onboarding@resend.dev>";
  }
  const smtpUser = process.env.SMTP_USER?.trim();
  if (smtpUser && smtpUser.includes("@")) return `Lexed <${smtpUser}>`;
  return "Lexed <no-reply@lexed.app>";
}

export function getMailProviderName(): MailProviderName {
  const cfg = getEmailRuntimeConfig();
  if (cfg.effectiveMode === "preview") return "preview";
  return cfg.configuredLiveProviders[0] ?? "none";
}

export function isMailerConfigured(): boolean {
  const cfg = getEmailRuntimeConfig();
  return cfg.effectiveMode === "preview" || cfg.configuredLiveProviders.length > 0;
}

export function buildPasswordResetEmailContent(params: {
  recipientName?: string | null;
  resetUrl: string;
  expiresMinutes: number;
}): { subject: string; text: string; html: string } {
  const cfg = getEmailRuntimeConfig();
  const built = buildPasswordResetEmail({
    recipientName: params.recipientName,
    resetUrl: params.resetUrl,
    expiresMinutes: params.expiresMinutes,
    senderDomain: cfg.domain,
  });
  return { subject: built.subject, text: built.text, html: built.html };
}

export async function sendPasswordResetEmailViaProvider(params: {
  toEmail: string;
  recipientName?: string | null;
  resetUrl: string;
  expiresMinutes?: number;
}): Promise<MailSendResult> {
  const cfg = getEmailRuntimeConfig();
  const built = buildPasswordResetEmail({
    recipientName: params.recipientName,
    resetUrl: params.resetUrl,
    expiresMinutes: params.expiresMinutes ?? 15,
    senderDomain: cfg.domain,
  });
  const msg = buildMessageFromConfig(cfg, {
    to: params.toEmail,
    subject: built.subject,
    html: built.html,
    text: built.text,
    headers: built.headers,
  });
  const res = await routeEmailWithFailover(msg, { config: cfg });
  if (res.ok) {
    return { sent: true, provider: res.provider, messageId: res.messageId };
  }
  return {
    sent: false,
    reason: "send_failed",
    provider: res.provider,
    error: res.error,
  };
}
