import nodemailer from "nodemailer";
import type { EmailProviderId, EmailRuntimeConfig } from "./config";

export type OutboundEmailMessage = {
  fromAddress: string;
  fromName: string;
  fromHeader: string;
  replyTo?: string | null;
  to: string;
  subject: string;
  html: string;
  text: string;
  headers?: Record<string, string>;
};

export type EmailSendOutcome =
  | {
      ok: true;
      provider: EmailProviderId;
      messageId?: string;
    }
  | {
      ok: false;
      provider: EmailProviderId;
      statusCode?: number;
      retryable: boolean;
      error: string;
    };

export interface EmailTransport {
  readonly id: EmailProviderId;
  isConfigured(): boolean;
  send(message: OutboundEmailMessage): Promise<EmailSendOutcome>;
}

function isRetryableHttpStatus(status: number): boolean {
  return status === 408 || status === 429 || status >= 500;
}

export class ResendTransport implements EmailTransport {
  readonly id: EmailProviderId = "resend";

  constructor(private readonly env: NodeJS.ProcessEnv = process.env) {}

  isConfigured(): boolean {
    return Boolean(this.env.RESEND_API_KEY?.trim());
  }

  async send(message: OutboundEmailMessage): Promise<EmailSendOutcome> {
    const apiKey = this.env.RESEND_API_KEY?.trim();
    if (!apiKey) {
      return {
        ok: false,
        provider: this.id,
        retryable: true,
        error: "RESEND_API_KEY is not configured.",
      };
    }

    try {
      const response = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: {
          authorization: `Bearer ${apiKey}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          from: message.fromHeader,
          to: [message.to],
          subject: message.subject,
          html: message.html,
          text: message.text,
          ...(message.replyTo ? { reply_to: message.replyTo } : {}),
          ...(message.headers ? { headers: message.headers } : {}),
        }),
        signal: AbortSignal.timeout(12_000),
      });

      if (!response.ok) {
        const body = await response.text().catch(() => "");
        if (response.status === 403) {
          return {
            ok: false,
            provider: this.id,
            statusCode: 403,
            retryable: true, // allow failover to next configured provider (e.g. Brevo/SMTP)
            error:
              "Resend rejected sender/recipient (403). Verify your custom domain in Resend (https://resend.com/domains) or switch to another provider.",
          };
        }
        return {
          ok: false,
          provider: this.id,
          statusCode: response.status,
          retryable: isRetryableHttpStatus(response.status),
          error: `Resend API error (${response.status}): ${body.slice(0, 180)}`,
        };
      }

      const data = (await response.json().catch(() => ({}))) as { id?: string };
      return { ok: true, provider: this.id, messageId: data.id };
    } catch (err) {
      return {
        ok: false,
        provider: this.id,
        retryable: true,
        error:
          err instanceof Error
            ? `Resend transport error: ${err.message}`
            : "Resend transport timed out.",
      };
    }
  }
}

export class BrevoTransport implements EmailTransport {
  readonly id: EmailProviderId = "brevo";

  constructor(private readonly env: NodeJS.ProcessEnv = process.env) {}

  isConfigured(): boolean {
    return Boolean(this.env.BREVO_API_KEY?.trim());
  }

  async send(message: OutboundEmailMessage): Promise<EmailSendOutcome> {
    const apiKey = this.env.BREVO_API_KEY?.trim();
    if (!apiKey) {
      return {
        ok: false,
        provider: this.id,
        retryable: true,
        error: "BREVO_API_KEY is not configured.",
      };
    }

    try {
      const response = await fetch("https://api.brevo.com/v3/smtp/email", {
        method: "POST",
        headers: {
          "api-key": apiKey,
          "content-type": "application/json",
          accept: "application/json",
        },
        body: JSON.stringify({
          sender: { name: message.fromName, email: message.fromAddress },
          to: [{ email: message.to }],
          subject: message.subject,
          htmlContent: message.html,
          textContent: message.text,
          ...(message.replyTo ? { replyTo: { email: message.replyTo } } : {}),
          ...(message.headers ? { headers: message.headers } : {}),
        }),
        signal: AbortSignal.timeout(12_000),
      });

      if (!response.ok) {
        const body = await response.text().catch(() => "");
        return {
          ok: false,
          provider: this.id,
          statusCode: response.status,
          retryable: isRetryableHttpStatus(response.status),
          error: `Brevo API error (${response.status}): ${body.slice(0, 180)}`,
        };
      }

      const data = (await response.json().catch(() => ({}))) as { messageId?: string };
      return { ok: true, provider: this.id, messageId: data.messageId };
    } catch (err) {
      return {
        ok: false,
        provider: this.id,
        retryable: true,
        error:
          err instanceof Error
            ? `Brevo transport error: ${err.message}`
            : "Brevo transport timed out.",
      };
    }
  }
}

export class SmtpTransport implements EmailTransport {
  readonly id: EmailProviderId = "smtp";

  constructor(private readonly env: NodeJS.ProcessEnv = process.env) {}

  isConfigured(): boolean {
    return Boolean(
      this.env.SMTP_HOST?.trim() &&
        this.env.SMTP_USER?.trim() &&
        this.env.SMTP_PASS?.trim()
    );
  }

  async send(message: OutboundEmailMessage): Promise<EmailSendOutcome> {
    if (!this.isConfigured()) {
      return {
        ok: false,
        provider: this.id,
        retryable: true,
        error: "SMTP credentials are not fully configured.",
      };
    }

    const host = this.env.SMTP_HOST!.trim();
    const port = Number(this.env.SMTP_PORT || 587) || 587;
    const secure =
      this.env.SMTP_SECURE === "true" ||
      this.env.SMTP_SECURE === "1" ||
      port === 465;

    try {
      const transporter = nodemailer.createTransport({
        host,
        port,
        secure,
        auth: {
          user: this.env.SMTP_USER!.trim(),
          pass: this.env.SMTP_PASS!.trim(),
        },
        connectionTimeout: 10_000,
        greetingTimeout: 10_000,
        socketTimeout: 12_000,
      });

      const info = await transporter.sendMail({
        from: message.fromHeader,
        to: message.to,
        subject: message.subject,
        html: message.html,
        text: message.text,
        ...(message.replyTo ? { replyTo: message.replyTo } : {}),
        ...(message.headers ? { headers: message.headers } : {}),
      });

      return { ok: true, provider: this.id, messageId: info.messageId };
    } catch (err) {
      return {
        ok: false,
        provider: this.id,
        retryable: true,
        error:
          err instanceof Error
            ? `SMTP transport error: ${err.message}`
            : "SMTP send failed.",
      };
    }
  }
}

export class PreviewTransport implements EmailTransport {
  readonly id: EmailProviderId = "preview";

  isConfigured(): boolean {
    return true;
  }

  async send(message: OutboundEmailMessage): Promise<EmailSendOutcome> {
    // Never log raw reset URLs/tokens to stdout; full email stays in the gated preview outbox inspector.
    const masked = message.to.replace(/^(.{1,2})[^@]*(@.*)$/, "$1***$2");
    console.info(`[Email:preview] Captured outbound email "${message.subject}" -> ${masked}`);
    return {
      ok: true,
      provider: this.id,
      messageId: `preview-${Date.now()}`,
    };
  }
}

export function buildMessageFromConfig(
  config: EmailRuntimeConfig,
  params: {
    to: string;
    subject: string;
    html: string;
    text: string;
    headers?: Record<string, string>;
  }
): OutboundEmailMessage {
  return {
    fromAddress: config.fromAddress,
    fromName: config.fromName,
    fromHeader: config.fromHeader,
    replyTo: config.replyTo,
    to: params.to,
    subject: params.subject,
    html: params.html,
    text: params.text,
    headers: params.headers,
  };
}
