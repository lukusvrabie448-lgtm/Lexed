import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import * as db from "./db";
import {
  getEmailRuntimeConfig,
  parseDailyLimits,
} from "./email/config";
import { computeBackoffDelayMs } from "./email/queue";
import { routeEmailWithFailover } from "./email/router";
import {
  parseSuppressionWebhookEvent,
  SlidingWindowLimiter,
  verifyEmailWebhookSignature,
} from "./email/security";
import {
  buildPasswordResetEmail,
  MAX_TRANSACTIONAL_EMAIL_BYTES,
} from "./email/templates";
import type { EmailTransport } from "./email/transports";

test("parseDailyLimits supports CSV, equals, JSON, and safe defaults", () => {
  assert.deepEqual(parseDailyLimits(undefined), {
    resend: 100,
    brevo: 300,
    smtp: 500,
  });
  assert.deepEqual(parseDailyLimits("resend:50,brevo=200,smtp:1000"), {
    resend: 50,
    brevo: 200,
    smtp: 1000,
  });
  assert.deepEqual(parseDailyLimits('{"resend":40,"brevo":120}'), {
    resend: 40,
    brevo: 120,
    smtp: 500,
  });
});

test("getEmailRuntimeConfig falls back cleanly to preview when keys are missing", () => {
  const cfg = getEmailRuntimeConfig({
    NODE_ENV: "development",
    EMAIL_PROVIDER_MODE: "live",
  });
  assert.equal(cfg.mode, "live");
  assert.equal(cfg.effectiveMode, "preview");
  assert.equal(cfg.configuredLiveProviders.length, 0);

  const previewCfg = getEmailRuntimeConfig({
    RESEND_API_KEY: "re_test_key",
    EMAIL_PROVIDER_MODE: "preview",
  });
  assert.equal(previewCfg.effectiveMode, "preview");
  assert.deepEqual(previewCfg.configuredLiveProviders, ["resend"]);
});

test("buildPasswordResetEmail produces <10KB multipart email with transactional headers", () => {
  const built = buildPasswordResetEmail({
    recipientName: "Ion <Admin>",
    resetUrl: "https://lexedd.ai.studio/reset-password?token=abc_DEF-123",
    expiresMinutes: 15,
    senderDomain: "mail.lexedtest.com",
  });

  assert.equal(built.subject, "Reset your Lexed password");
  assert.ok(built.totalBytes < MAX_TRANSACTIONAL_EMAIL_BYTES, `email exceeded 10KB: ${built.totalBytes}`);
  assert.ok(built.text.includes("15 minutes"));
  assert.ok(built.text.includes("https://lexedd.ai.studio/reset-password?token=abc_DEF-123"));
  assert.ok(built.html.includes("Ion &lt;Admin&gt;"));
  assert.ok(!built.html.includes("<img "));
  assert.equal(built.headers["Auto-Submitted"], "auto-generated");
  assert.match(built.headers["Message-ID"] || "", /@mail\.lexedtest\.com>$/);
});

test("computeBackoffDelayMs scales 5s -> 30s -> 2m -> 10m with bounded jitter", () => {
  const d1 = computeBackoffDelayMs(1, 0.5);
  const d2 = computeBackoffDelayMs(2, 0.5);
  const d3 = computeBackoffDelayMs(3, 0.5);
  const d4 = computeBackoffDelayMs(4, 0.5);
  assert.equal(d1, 5_000);
  assert.equal(d2, 30_000);
  assert.equal(d3, 120_000);
  assert.equal(d4, 600_000);
  assert.ok(computeBackoffDelayMs(1, 0) >= 4_250);
  assert.ok(computeBackoffDelayMs(1, 1) <= 5_750);
});

test("routeEmailWithFailover skips capped provider and fails over on retryable 429/5xx", async () => {
  const usage: Record<string, number> = { resend: 100 }; // resend already at cap
  const calls: string[] = [];

  const mockResend: EmailTransport = {
    id: "resend",
    isConfigured: () => true,
    async send() {
      calls.push("resend");
      return { ok: true, provider: "resend" };
    },
  };
  const mockBrevo: EmailTransport = {
    id: "brevo",
    isConfigured: () => true,
    async send() {
      calls.push("brevo");
      return { ok: false, provider: "brevo", statusCode: 429, retryable: true, error: "rate limited" };
    },
  };
  const mockSmtp: EmailTransport = {
    id: "smtp",
    isConfigured: () => true,
    async send() {
      calls.push("smtp");
      return { ok: true, provider: "smtp", messageId: "smtp-1" };
    },
  };

  const config = getEmailRuntimeConfig({
    EMAIL_PROVIDER_MODE: "live",
    RESEND_API_KEY: "x",
    BREVO_API_KEY: "y",
    SMTP_HOST: "smtp.example.com",
    SMTP_USER: "u",
    SMTP_PASS: "p",
    PROVIDER_DAILY_LIMITS: "resend:100,brevo:300,smtp:500",
  });

  const result = await routeEmailWithFailover(
    {
      fromAddress: "no-reply@example.com",
      fromName: "Lexed",
      fromHeader: "Lexed <no-reply@example.com>",
      to: "user@example.com",
      subject: "Reset",
      html: "<p>hi</p>",
      text: "hi",
    },
    {
      config,
      transports: [mockResend, mockBrevo, mockSmtp],
      getUsage: async () => usage,
      incrementUsage: async provider => {
        usage[provider] = (usage[provider] ?? 0) + 1;
        return usage[provider]!;
      },
    }
  );

  assert.equal(result.ok, true);
  assert.equal(result.provider, "smtp");
  assert.deepEqual(calls, ["brevo", "smtp"]);
  assert.equal(usage.smtp, 1);

  // Non-retryable permanent error must halt failover immediately
  const permanentCalls: string[] = [];
  const permanentStop = await routeEmailWithFailover(
    {
      fromAddress: "no-reply@example.com",
      fromName: "Lexed",
      fromHeader: "Lexed <no-reply@example.com>",
      to: "bad@invalid",
      subject: "Reset",
      html: "<p>hi</p>",
      text: "hi",
    },
    {
      config,
      transports: [
        {
          id: "brevo",
          isConfigured: () => true,
          async send() {
            permanentCalls.push("brevo");
            return { ok: false, provider: "brevo", statusCode: 400, retryable: false, error: "bad address" };
          },
        },
        {
          id: "smtp",
          isConfigured: () => true,
          async send() {
            permanentCalls.push("smtp");
            return { ok: true, provider: "smtp" };
          },
        },
      ],
      getUsage: async () => ({}),
      incrementUsage: async () => 1,
    }
  );
  assert.equal(permanentStop.ok, false);
  assert.deepEqual(permanentCalls, ["brevo"]);
});

test("SlidingWindowLimiter enforces 60s cooldown, hourly caps, and Retry-After", () => {
  const limiter = new SlidingWindowLimiter();
  const t0 = 1_700_000_000_000;

  assert.equal(limiter.checkCooldown("user@a.com", 60_000, t0).allowed, true);
  const blocked = limiter.checkCooldown("user@a.com", 60_000, t0 + 15_000);
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.retryAfterSeconds, 45);
  assert.equal(limiter.checkCooldown("user@a.com", 60_000, t0 + 61_000).allowed, true);

  for (let i = 0; i < 5; i += 1) {
    assert.equal(limiter.consume("hourly:u@a.com", 5, 3_600_000, t0 + i * 1000).allowed, true);
  }
  const over = limiter.consume("hourly:u@a.com", 5, 3_600_000, t0 + 10_000);
  assert.equal(over.allowed, false);
  assert.ok(over.retryAfterSeconds > 3500);
});

test("verifyEmailWebhookSignature and parseSuppressionWebhookEvent validate events safely", () => {
  const secret = "super-webhook-secret-123";
  const body = JSON.stringify({
    type: "email.bounced",
    provider: "resend",
    id: "evt_1",
    data: { to: ["Bounced@Example.COM"], bounce: { type: "hard" } },
  });
  const sig = createHmac("sha256", secret).update(body, "utf8").digest("hex");

  assert.equal(
    verifyEmailWebhookSignature({ secret, rawBody: body, headerSecret: secret }).ok,
    true
  );
  assert.equal(
    verifyEmailWebhookSignature({ secret, rawBody: body, hmacSignature: `sha256=${sig}` }).ok,
    true
  );
  assert.equal(
    verifyEmailWebhookSignature({ secret, rawBody: body, hmacSignature: "sha256=deadbeef" }).ok,
    false
  );
  assert.equal(
    verifyEmailWebhookSignature({ secret: "", rawBody: body, headerSecret: "x" }).ok,
    false
  );

  const parsed = parseSuppressionWebhookEvent(JSON.parse(body));
  assert.deepEqual(parsed, {
    email: "bounced@example.com",
    reason: "hard_bounce",
    provider: "resend",
    sourceEventId: "evt_1",
  });

  // Soft bounces must be ignored
  assert.equal(
    parseSuppressionWebhookEvent({
      type: "email.bounced",
      data: { to: ["temp@example.com"], bounce: { type: "soft" } },
    }),
    null
  );

  assert.equal(
    parseSuppressionWebhookEvent({
      type: "email.complained",
      email: "spam@example.com",
    })?.reason,
    "complaint"
  );
});

test("outbox queue supports idempotency dedupe, stale-lock recovery, suppression, and tokenVersion bump", async () => {
  const idempKey = `unit-idemp-${Date.now()}`;
  const testEmail = `pipe-unit-${Date.now()}@example.test`;
  const testOpenId = `email:pipe-${Date.now()}`;
  const storePath = path.resolve(process.cwd(), ".lexed-data", "store.json");
  const hadStore = fs.existsSync(storePath);

  try {
    const first = await db.enqueueEmailOutbox({
      idempotencyKey: idempKey,
      recipientEmail: testEmail,
      subject: "Reset your Lexed password",
      htmlBody: "<p>Test</p>",
      textBody: "Test",
      templateType: "password_reset",
    });
    const dup = await db.enqueueEmailOutbox({
      idempotencyKey: idempKey,
      recipientEmail: testEmail,
      subject: "Reset your Lexed password",
      htmlBody: "<p>Test</p>",
      textBody: "Test",
      templateType: "password_reset",
    });
    assert.equal(first.created, true);
    assert.equal(dup.created, false);
    assert.equal(dup.record.id, first.record.id);

    const claimed = await db.claimDueEmailOutboxJobs({ limit: 5, staleLockMs: 60_000 });
    assert.ok(claimed.some(j => j.id === first.record.id));

    // Advance clock past staleLockMs to verify recovery
    const recovered = await db.claimDueEmailOutboxJobs({
      limit: 5,
      staleLockMs: 60_000,
      now: new Date(Date.now() + 120_000),
    });
    assert.ok(recovered.some(j => j.id === first.record.id));

    await db.markEmailOutboxSent(first.record.id, "preview");

    await db.suppressEmail({
      email: testEmail,
      reason: "hard_bounce",
      provider: "resend",
    });
    assert.equal(await db.isEmailSuppressed(testEmail), true);
    await db.removeSuppressedEmail(testEmail);
    assert.equal(await db.isEmailSuppressed(testEmail), false);

    await db.upsertUser({
      openId: testOpenId,
      name: "Pipe User",
      email: testEmail,
      loginMethod: "email",
      role: "user",
      lastSignedIn: new Date(),
    });
    const u = await db.getUserByOpenId(testOpenId);
    assert.ok(u);
    const v2 = await db.bumpUserTokenVersion(u.id);
    assert.ok(v2 >= 2);
  } finally {
    if (fs.existsSync(storePath)) {
      if (!hadStore) {
        fs.unlinkSync(storePath);
      } else {
        const raw = JSON.parse(fs.readFileSync(storePath, "utf8")) as {
          users?: Array<{ openId?: string; email?: string | null }>;
          emailOutbox?: Array<{ idempotencyKey: string }>;
          suppressedEmails?: Array<{ email: string }>;
        };
        raw.users = (raw.users ?? []).filter(u => u.openId !== testOpenId && u.email !== testEmail);
        raw.emailOutbox = (raw.emailOutbox ?? []).filter(j => j.idempotencyKey !== idempKey);
        raw.suppressedEmails = (raw.suppressedEmails ?? []).filter(s => s.email !== testEmail);
        fs.writeFileSync(storePath, JSON.stringify(raw, null, 2), "utf8");
      }
    }
  }
});
