import { randomBytes } from "node:crypto";

export const MAX_TRANSACTIONAL_EMAIL_BYTES = 10 * 1024; // 10 KB budget

export function escapeHtml(raw: string): string {
  return raw
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export function buildTransactionalHeaders(senderDomain: string): Record<string, string> {
  const safeDomain =
    senderDomain.trim().toLowerCase().replace(/[^a-z0-9.-]/g, "") || "lexed.app";
  const msgId = `<${Date.now()}.${randomBytes(8).toString("hex")}@${safeDomain}>`;
  return {
    "Message-ID": msgId,
    "Auto-Submitted": "auto-generated",
    "X-Auto-Response-Suppress": "All",
    "X-Entity-Ref-ID": randomBytes(8).toString("hex"),
  };
}

export type BuiltTransactionalEmail = {
  subject: string;
  text: string;
  html: string;
  headers: Record<string, string>;
  totalBytes: number;
};

export function buildPasswordResetEmail(params: {
  recipientName?: string | null;
  resetUrl: string;
  expiresMinutes?: number;
  senderDomain?: string;
}): BuiltTransactionalEmail {
  const expiresMinutes = params.expiresMinutes ?? 15;
  const greetingName = (params.recipientName?.trim() || "there").slice(0, 80);
  const safeName = escapeHtml(greetingName);
  const safeUrl = escapeHtml(params.resetUrl);
  const subject = "Reset your Lexed password";

  const text = [
    `Hi ${greetingName},`,
    "",
    "We received a request to reset your Lexed password.",
    "",
    `Reset your password (expires in ${expiresMinutes} minutes, single use):`,
    params.resetUrl,
    "",
    "Didn't request this? You can safely ignore this email — your password will stay unchanged.",
    "",
    "— Lexed",
  ].join("\n");

  // Minimal matte-black monochrome transactional layout (<10 KB, zero external images)
  // Uses explicit color attributes so light-mode email clients degrade cleanly.
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="dark light">
<meta name="supported-color-schemes" content="dark light">
<title>${escapeHtml(subject)}</title>
</head>
<body style="margin:0;padding:28px 16px;background-color:#09090b;color:#f4f4f5;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="max-width:460px;margin:0 auto;background-color:#111114;border:1px solid #27272a;border-radius:16px;">
<tr>
<td style="padding:28px 26px;">
<p style="margin:0 0 18px;font-size:12px;letter-spacing:0.14em;text-transform:uppercase;color:#a1a1aa;font-weight:600;">LEXED</p>
<h1 style="margin:0 0 10px;font-size:20px;line-height:1.3;font-weight:600;color:#ffffff;">Reset your password</h1>
<p style="margin:0 0 20px;font-size:14px;line-height:1.6;color:#d4d4d8;">Hi ${safeName}, we received a request to reset the password for your Lexed account. This link expires in <strong>${expiresMinutes} minutes</strong> and can only be used once.</p>
<table role="presentation" cellspacing="0" cellpadding="0" border="0" style="margin:0 0 22px;">
<tr>
<td style="border-radius:10px;background-color:#ffffff;">
<a href="${safeUrl}" style="display:inline-block;padding:12px 22px;font-size:14px;font-weight:600;color:#09090b;text-decoration:none;border-radius:10px;">Reset password</a>
</td>
</tr>
</table>
<p style="margin:0 0 6px;font-size:12px;color:#a1a1aa;">If the button doesn't open, copy this link into your browser:</p>
<p style="margin:0 0 22px;font-size:12px;line-height:1.5;word-break:break-all;color:#e4e4e7;">${safeUrl}</p>
<hr style="border:none;border-top:1px solid #27272a;margin:0 0 16px;">
<p style="margin:0;font-size:12px;line-height:1.5;color:#71717a;">Didn't request this? You can safely ignore this email. Your password won't change until you create a new one.</p>
</td>
</tr>
</table>
</body>
</html>`;

  const headers = buildTransactionalHeaders(params.senderDomain || "lexed.app");
  const totalBytes = Buffer.byteLength(text, "utf8") + Buffer.byteLength(html, "utf8");

  return { subject, text, html, headers, totalBytes };
}
