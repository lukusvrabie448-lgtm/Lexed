# Lexed Transactional Email Deliverability Guide

This guide covers DNS authentication, bounce suppression, and warm-up for sending Lexed transactional password resets using your configured `EMAIL_DOMAIN` and `EMAIL_FROM_ADDRESS` environment variables.

> **Important:** Platform-hosted domains (`lexedd.ai.studio`, `*.run.app`, `*.firebaseapp.com`) do not expose DNS management. Use a custom domain or dedicated sending subdomain you own (recommended: `mail.yourdomain.com`).

---

## 1. Environment Variables

Set these in your server runtime secrets (never in client-side `VITE_*` variables):

```env
EMAIL_PROVIDER_MODE=live                # preview | live
EMAIL_DOMAIN=mail.yourdomain.com        # Dedicated sending domain/subdomain
EMAIL_FROM_ADDRESS=no-reply@mail.yourdomain.com
EMAIL_FROM_NAME=Lexed
EMAIL_REPLY_TO=support@yourdomain.com
APP_BASE_URL=https://lexedd.ai.studio   # Link target inside emails

# Failover provider chain (configure one or more)
RESEND_API_KEY=
BREVO_API_KEY=
SMTP_HOST=
SMTP_PORT=587
SMTP_USER=
SMTP_PASS=
SMTP_SECURE=false
PROVIDER_DAILY_LIMITS=resend:100,brevo:300,smtp:500

# Abuse protection & operations
TURNSTILE_SECRET_KEY=                   # Optional Cloudflare Turnstile
EMAIL_WEBHOOK_SECRET=                   # Required for /api/webhooks/email-events
ENABLE_EMAIL_ADMIN=false                # Set true only for internal ops review
```

---

## 2. SPF (Sender Policy Framework)

Add a **single** TXT record on `${EMAIL_DOMAIN}` authorizing every provider configured in your failover chain. (Never publish two separate `v=spf1` records on the same hostname.)

| Type | Host / Name | Value | TTL |
| :--- | :--- | :--- | :--- |
| `TXT` | `${EMAIL_DOMAIN}` (or `mail`) | `v=spf1 include:_spf.resend.com include:spf.brevo.com ~all` | `3600` |

Notes:
- Keep total DNS lookups **under 10** (SPF hard limit).
- If adding Amazon SES, append `include:amazonses.com`.
- If adding SMTP2GO, append `include:spf.smtp2go.com`.
- Use `~all` (SoftFail) during rollout; tighten to `-all` only after all live senders are verified.

---

## 3. 2048-bit DKIM (DomainKeys Identified Mail)

Enable **2048-bit RSA DKIM** keys inside every active provider (Resend, Brevo, SES/SMTP). Avoid 1024-bit keys for modern inbox placement.

1. **Resend**: Domains → Add `${EMAIL_DOMAIN}` → publish the 2048-bit `resend._domainkey.${EMAIL_DOMAIN}` TXT/CNAME records shown in the dashboard.
2. **Brevo**: Senders & IP → Domains → Add `${EMAIL_DOMAIN}` → publish `mail._domainkey.${EMAIL_DOMAIN}` (TXT or CNAME).
3. **Generic SMTP (SES / Postmark / Self-hosted)**:
   - Publish each selector CNAME/TXT record using 2048-bit keys.
   - Verify with:
     ```bash
     dig +short TXT resend._domainkey.${EMAIL_DOMAIN}
     ```
   - Confirm DKIM alignment: the `d=` domain in the signature must match or be a subdomain of `${EMAIL_DOMAIN}` used in `EMAIL_FROM_ADDRESS`.

---

## 4. Phased DMARC Rollout

Publish one TXT record at `_dmarc.${EMAIL_DOMAIN}` (and optionally your root domain `_dmarc.yourdomain.com`):

| Phase | Duration | DNS Value (`TXT` on `_dmarc.${EMAIL_DOMAIN}`) | Goal |
| :--- | :--- | :--- | :--- |
| **Phase 1: Monitor** | Days 1–14 | `v=DMARC1; p=none; rua=mailto:dmarc@yourdomain.com; adkim=r; aspf=r; pct=100` | Collect aggregate XML reports; confirm 99%+ SPF/DKIM alignment. |
| **Phase 2: Quarantine** | Days 15–35 | `v=DMARC1; p=quarantine; pct=25; rua=mailto:dmarc@yourdomain.com; adkim=s; aspf=s` | Ramp `pct=25` → `50` → `100` once no legitimate traffic fails. |
| **Phase 3: Enforce** | Day 36+ | `v=DMARC1; p=reject; pct=100; rua=mailto:dmarc@yourdomain.com; ruf=mailto:dmarc@yourdomain.com; adkim=s; aspf=s` | Full spoofing protection and maximum Gmail/Yahoo trust. |

---

## 5. BIMI Readiness Requirements (Optional Brand Logo in Inbox)

To display the Lexed emblem in Gmail, Apple Mail, and Yahoo:

1. Root domain **and** `${EMAIL_DOMAIN}` must enforce DMARC at `p=quarantine; pct=100` or `p=reject`.
2. Host a square **SVG Tiny PS** (Tiny Portable/Secure) version of the logo over HTTPS with no scripts or embedded rasters.
3. Obtain a **VMC** (Verified Mark Certificate) or **CMC** (Common Mark Certificate) from DigiCert or Entrust for Gmail/Apple Mail display.
4. Publish:
   ```text
   Host:  default._bimi.yourdomain.com
   Type:  TXT
   Value: v=BIMI1; l=https://yourdomain.com/bimi/lexed-logo.svg; a=https://yourdomain.com/bimi/lexed.pem
   ```

---

## 6. Domain & IP Warm-Up Schedule

Because password resets are critical transactional mail, keep marketing campaigns completely separate from `${EMAIL_DOMAIN}`.

| Window | Daily Volume Target | Operational Focus |
| :--- | :--- | :--- |
| Days 1–3 | 20–50 emails/day | Internal tests + active users only; verify inbox placement & headers. |
| Days 4–7 | 100–250 emails/day | Monitor bounce rate (<2%) and spam complaints (<0.1%). |
| Week 2 | 250–750 emails/day | Configure `PROVIDER_DAILY_LIMITS` soft caps and verify failover test. |
| Week 3 | 750–2,000 emails/day | Advance DMARC from `p=none` to `p=quarantine; pct=25`. |
| Week 4+ | Scale organically | Double volume every 48–72h max; keep hard bounces suppressed automatically. |

---

## 7. Bounce & Complaint Suppression Webhook

Point your provider's webhook at:

```text
POST https://lexedd.ai.studio/api/webhooks/email-events
```

Authenticate requests using either:
- `x-webhook-secret: <EMAIL_WEBHOOK_SECRET>`, or
- `x-email-webhook-signature: sha256=<HMAC-SHA256 hex of raw JSON body>`

Hard bounces (`email.bounced` / `hard_bounce`) and spam complaints (`email.complained` / `complaint` / `spam`) are automatically stored in `suppressed_emails` and skipped before future outbound sends.

---

## 8. Post-DNS Verification Checklist

Send a test reset to a Gmail and Outlook address and inspect **Show Original / View Headers**:
- `SPF: PASS` with `${EMAIL_DOMAIN}`
- `DKIM: PASS` with `d=${EMAIL_DOMAIN}`
- `DMARC: PASS`
- `Auto-Submitted: auto-generated` present
- Total message size under **10 KB**
- Single reset CTA link points cleanly to `${APP_BASE_URL}/reset-password?token=...`
