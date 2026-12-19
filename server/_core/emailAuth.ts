import { COOKIE_NAME, ONE_YEAR_MS } from "@shared/const";
import type { Express, Request, Response } from "express";
import {
  createHash,
  randomBytes,
  scrypt as scryptCallback,
  timingSafeEqual,
} from "node:crypto";
import { promisify } from "node:util";
import { z } from "zod";
import * as db from "../db";
import { getEmailRuntimeConfig, getUtcDateKey } from "../email/config";
import { drainEmailOutboxOnce, triggerEmailQueueDrain } from "../email/queue";
import {
  parseSuppressionWebhookEvent,
  safeEqualHexDigest,
  SlidingWindowLimiter,
  verifyEmailWebhookSignature,
  verifyTurnstileToken,
} from "../email/security";
import { buildPasswordResetEmail } from "../email/templates";
import { getSessionCookieOptions } from "./cookies";
import { resolveAppBaseUrl } from "./oauthHelpers";
import { isOwnerEmail } from "./owner";
import { sdk } from "./sdk";

const scrypt = promisify(scryptCallback);

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export const RESET_TOKEN_TTL_MS = 15 * 60 * 1000; // 15 minutes
export const RESET_COOLDOWN_SECONDS = 60;
const RESET_EMAIL_MAX_PER_HOUR = 5;
const RESET_IP_MAX_PER_HOUR = 15;
const HOUR_MS = 60 * 60 * 1000;
const RESET_TOKEN_PATTERN = /^[A-Za-z0-9_-]{32,128}$/;

const NEUTRAL_FORGOT_PASSWORD_MESSAGE =
  "If an account exists for that email, a password reset link is on its way. The link expires in 15 minutes.";

// Dummy hash used to keep timing consistent when checking non-existent email accounts
const DUMMY_PASSWORD_HASH =
  "scrypt$00000000000000000000000000000000$000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000";

const authRateLimiter = new SlidingWindowLimiter();
const forgotEmailCooldownLimiter = new SlidingWindowLimiter();
const forgotEmailHourlyLimiter = new SlidingWindowLimiter();
const forgotIpHourlyLimiter = new SlidingWindowLimiter();

const forgotPasswordSchema = z.object({
  email: z.string().trim().min(4).max(320),
  turnstileToken: z.string().max(4096).optional().nullable(),
  idempotencyKey: z.string().max(120).optional(),
});

const resetConfirmSchema = z.object({
  token: z.string().trim().min(32).max(128),
  password: z.string().min(6).max(200),
});

function getClientIp(req: Request): string {
  const xff = req.headers["x-forwarded-for"];
  if (typeof xff === "string" && xff.trim()) {
    return xff.split(",")[0]!.trim();
  }
  return req.socket.remoteAddress || "unknown";
}

export function normalizeEmail(raw: unknown): string {
  if (typeof raw !== "string") return "";
  return raw.trim().toLowerCase();
}

export function isValidEmail(email: string): boolean {
  return email.length > 3 && email.length <= 320 && EMAIL_PATTERN.test(email);
}

export function createEmailOpenId(email: string): string {
  const digest = createHash("sha256")
    .update(`lexed-email-user:${email.trim().toLowerCase()}`)
    .digest("hex")
    .slice(0, 32);
  return `email:${digest}`;
}

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16).toString("hex");
  const derived = (await scrypt(password, salt, 64)) as Buffer;
  return `scrypt$${salt}$${derived.toString("hex")}`;
}

export async function verifyPassword(
  password: string,
  storedHash: string
): Promise<boolean> {
  const parts = storedHash.split("$");
  if (parts.length !== 3 || parts[0] !== "scrypt") return false;
  const [, salt, expectedHex] = parts;
  if (!salt || !expectedHex || !/^[0-9a-f]+$/i.test(expectedHex)) return false;
  try {
    const expectedBuf = Buffer.from(expectedHex, "hex");
    const actualBuf = (await scrypt(password, salt, expectedBuf.length)) as Buffer;
    if (expectedBuf.length !== actualBuf.length) return false;
    return timingSafeEqual(expectedBuf, actualBuf);
  } catch {
    return false;
  }
}

export function generateResetToken(): string {
  return randomBytes(32).toString("base64url");
}

export function hashResetToken(rawToken: string): string {
  return createHash("sha256").update(rawToken).digest("hex");
}

export function maskEmail(email: string): string {
  const [local, domain] = email.split("@");
  if (!local || !domain) return "***";
  const prefix = local.slice(0, Math.min(2, local.length));
  return `${prefix}${"*".repeat(Math.max(2, local.length - prefix.length))}@${domain}`;
}

export function isAllowedAuthOrigin(req: Pick<Request, "headers">): boolean {
  const secFetchSite = String(req.headers["sec-fetch-site"] ?? "").toLowerCase();
  if (secFetchSite === "cross-site") return false;
  const origin = req.headers.origin;
  if (!origin || typeof origin !== "string") return true;
  try {
    const originHost = new URL(origin).host.toLowerCase();
    const rawHost = String(
      req.headers["x-forwarded-host"] ?? req.headers.host ?? ""
    )
      .split(",")[0]!
      .trim()
      .toLowerCase();
    if (!rawHost) return true;
    return originHost === rawHost;
  } catch {
    return false;
  }
}

export function validateResetPasswordInput(input: {
  token: unknown;
  password: unknown;
}):
  | { ok: true; token: string; password: string }
  | { ok: false; code: string; message: string } {
  const token = typeof input.token === "string" ? input.token.trim() : "";
  if (!RESET_TOKEN_PATTERN.test(token)) {
    return {
      ok: false,
      code: "auth/invalid-reset-token",
      message: "This password reset link is invalid or malformed.",
    };
  }
  const password = typeof input.password === "string" ? input.password : "";
  if (password.length < 6) {
    return {
      ok: false,
      code: "auth/weak-password",
      message: "New password must be at least 6 characters long.",
    };
  }
  if (password.length > 200) {
    return {
      ok: false,
      code: "auth/weak-password",
      message: "Password is too long (max 200 characters).",
    };
  }
  return { ok: true, token, password };
}

function getRequestBaseUrl(req: Request): string {
  const cfg = getEmailRuntimeConfig();
  if (cfg.appBaseUrl) return cfg.appBaseUrl;
  const host = String(req.headers["x-forwarded-host"] ?? req.headers.host ?? "")
    .split(",")[0]!
    .trim();
  const proto = String(req.headers["x-forwarded-proto"] ?? req.protocol ?? "https")
    .split(",")[0]!
    .trim();
  return resolveAppBaseUrl(process.env.APP_URL, proto, host);
}

function extractPreviewResetUrl(textBody: string): string | null {
  const match = textBody.match(/https?:\/\/[^\s"'<>]+\/reset-password\?token=[A-Za-z0-9_-]+/);
  return match ? match[0] : null;
}

async function handleForgotPasswordRequest(req: Request, res: Response): Promise<void> {
  if (!isAllowedAuthOrigin(req)) {
    res.status(403).json({
      code: "auth/invalid-origin",
      error: "Cross-origin password reset requests are not permitted.",
    });
    return;
  }

  const parsed = forgotPasswordSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({
      code: "auth/invalid-email",
      error: "Enter a valid email address.",
    });
    return;
  }

  const email = normalizeEmail(parsed.data.email);
  if (!isValidEmail(email)) {
    res.status(400).json({
      code: "auth/invalid-email",
      error: "Enter a valid email address.",
    });
    return;
  }

  const ip = getClientIp(req);
  const ipLimit = forgotIpHourlyLimiter.consume(
    `forgot-ip:${ip}`,
    RESET_IP_MAX_PER_HOUR,
    HOUR_MS
  );
  if (!ipLimit.allowed) {
    res.setHeader("Retry-After", String(ipLimit.retryAfterSeconds));
    res.status(429).json({
      code: "auth/too-many-requests",
      retryAfterSeconds: ipLimit.retryAfterSeconds,
      error: `Too many reset requests from this network. Try again in ${ipLimit.retryAfterSeconds}s.`,
    });
    return;
  }

  const cfg = getEmailRuntimeConfig();
  const turnstile = await verifyTurnstileToken({
    secretKey: cfg.turnstileSecretKey,
    token: parsed.data.turnstileToken,
    remoteIp: ip,
  });
  if (!turnstile.ok) {
    res.status(400).json({
      code: "auth/bot-verification-failed",
      error: turnstile.error || "Bot verification failed.",
    });
    return;
  }

  // Per-email cooldown (60s) and hourly cap (5/hr) preserve anti-enumeration by returning identical 202
  const cooldownCheck = forgotEmailCooldownLimiter.checkCooldown(
    `forgot-cooldown:${email}`,
    RESET_COOLDOWN_SECONDS * 1000
  );
  const hourlyCheck = cooldownCheck.allowed
    ? forgotEmailHourlyLimiter.consume(
        `forgot-email:${email}`,
        RESET_EMAIL_MAX_PER_HOUR,
        HOUR_MS
      )
    : { allowed: false, retryAfterSeconds: cooldownCheck.retryAfterSeconds, remaining: 0 };

  if (cooldownCheck.allowed && hourlyCheck.allowed) {
    try {
      const suppressed = await db.isEmailSuppressed(email);
      if (!suppressed) {
        const user = await db.getUserByEmail(email);
        const cred = user ? null : await db.getEmailCredentialByEmail(email);
        const savedUser =
          user ?? (cred ? await db.getUserById(cred.userId) : undefined);
        const savedEmail =
          savedUser?.email?.trim().toLowerCase() ||
          cred?.email?.trim().toLowerCase() ||
          "";

        if (savedUser && savedEmail) {
          const rawToken = generateResetToken();
          const tokenHash = hashResetToken(rawToken);
          const expiresAt = new Date(Date.now() + RESET_TOKEN_TTL_MS);

          await db.createPasswordResetToken({
            userId: savedUser.id,
            email: savedEmail,
            tokenHash,
            expiresAt,
          });

          const baseUrl = getRequestBaseUrl(req);
          const resetUrl = `${baseUrl}/reset-password?token=${encodeURIComponent(rawToken)}`;
          const emailContent = buildPasswordResetEmail({
            recipientName: savedUser.name,
            resetUrl,
            expiresMinutes: 15,
            senderDomain: cfg.domain,
          });

          // Bucketed idempotency key prevents accidental double-clicks from enqueueing duplicates
          const minuteBucket = Math.floor(Date.now() / 60_000);
          const idempotencyKey = parsed.data.idempotencyKey
            ? `pwreset:${savedUser.id}:${parsed.data.idempotencyKey.trim().slice(0, 80)}`
            : `pwreset:${savedUser.id}:${minuteBucket}`;

          await db.enqueueEmailOutbox({
            idempotencyKey,
            recipientEmail: savedEmail,
            subject: emailContent.subject,
            htmlBody: emailContent.html,
            textBody: emailContent.text,
            templateType: "password_reset",
            maxAttempts: 5,
          });

          // Decoupled background dispatch — never block HTTP response on external API/SMTP
          triggerEmailQueueDrain();
        }
      }
    } catch (err) {
      console.warn(
        "[Auth] Password reset enqueue warning:",
        err instanceof Error ? err.message : "unexpected_error"
      );
    }
  }

  // Always return identical generic 202 Accepted response regardless of account existence or suppression
  res.status(202).json({
    ok: true,
    delivery: cfg.effectiveMode === "preview" ? "preview" : "queued",
    cooldownSeconds: RESET_COOLDOWN_SECONDS,
    message: NEUTRAL_FORGOT_PASSWORD_MESSAGE,
  });
}

async function handleResetPasswordConfirm(req: Request, res: Response): Promise<void> {
  if (!isAllowedAuthOrigin(req)) {
    res.status(403).json({
      code: "auth/invalid-origin",
      error: "Cross-origin password reset requests are not permitted.",
    });
    return;
  }

  const ip = getClientIp(req);
  const rate = authRateLimiter.consume(`reset-confirm:${ip}`, 20, 15 * 60_000);
  if (!rate.allowed) {
    res.setHeader("Retry-After", String(rate.retryAfterSeconds));
    res.status(429).json({
      code: "auth/too-many-requests",
      error: "Too many attempts. Please wait a few minutes and try again.",
    });
    return;
  }

  const parsed = resetConfirmSchema.safeParse(req.body ?? {});
  const validated = parsed.success
    ? validateResetPasswordInput(parsed.data)
    : validateResetPasswordInput(req.body ?? {});
  if (!validated.ok) {
    res.status(400).json({
      code: validated.code,
      error: validated.message,
    });
    return;
  }

  try {
    const tokenHash = hashResetToken(validated.token);
    const candidate = await db.findActivePasswordResetToken(tokenHash);
    if (!candidate || !safeEqualHexDigest(candidate.tokenHash, tokenHash)) {
      res.status(400).json({
        code: "auth/expired-action-code",
        error: "This password reset link has expired or has already been used.",
      });
      return;
    }

    const consumed = await db.consumePasswordResetToken(tokenHash);
    if (!consumed) {
      res.status(400).json({
        code: "auth/expired-action-code",
        error: "This password reset link has expired or has already been used.",
      });
      return;
    }

    const passwordHash = await hashPassword(validated.password);
    await db.upsertEmailCredential({
      userId: consumed.userId,
      email: consumed.email,
      passwordHash,
    });

    // Invalidate all other pending reset tokens & bump tokenVersion to revoke old sessions
    await db.invalidateAllPendingResetTokensForUser(consumed.userId);
    await db.bumpUserTokenVersion(consumed.userId);

    const cookieOptions = getSessionCookieOptions(req);
    res.clearCookie(COOKIE_NAME, { ...cookieOptions, maxAge: -1 });

    res.json({
      ok: true,
      maskedEmail: maskEmail(consumed.email),
      message:
        "Password updated and previous sessions revoked. You can now sign in with your new password.",
    });
  } catch (error) {
    res.status(500).json({
      code: "auth/error",
      error:
        error instanceof Error
          ? error.message
          : "Could not update password right now.",
    });
  }
}

async function requireEmailAdmin(req: Request, res: Response): Promise<boolean> {
  const cfg = getEmailRuntimeConfig();
  if (!cfg.enableAdminPanel) {
    res.status(404).json({ error: "Email admin health view is disabled." });
    return false;
  }
  const user = await sdk.authenticateRequest(req).catch(() => null);
  if (!user) {
    res.status(401).json({ error: "Sign in required." });
    return false;
  }
  if (user.role !== "admin" && !isOwnerEmail(user.email)) {
    res.status(403).json({ error: "Admin access required." });
    return false;
  }
  return true;
}

export function registerEmailAuthRoutes(app: Express) {
  app.post("/api/auth/email/register", async (req: Request, res: Response) => {
    if (!isAllowedAuthOrigin(req)) {
      res.status(403).json({
        code: "auth/invalid-origin",
        error: "Cross-origin authentication requests are not permitted.",
      });
      return;
    }

    const ip = getClientIp(req);
    const body = (req.body ?? {}) as { email?: unknown; password?: unknown; name?: unknown };
    const email = normalizeEmail(body.email);
    const password = typeof body.password === "string" ? body.password : "";
    const providedName = typeof body.name === "string" ? body.name.trim().slice(0, 80) : "";

    const rate = authRateLimiter.consume(`register:${ip}`, 12, 15 * 60_000);
    if (!rate.allowed) {
      res.setHeader("Retry-After", String(rate.retryAfterSeconds));
      res.status(429).json({
        code: "auth/too-many-requests",
        error: "Too many account attempts. Please wait a few minutes and try again.",
      });
      return;
    }

    if (!isValidEmail(email)) {
      res.status(400).json({
        code: "auth/invalid-email",
        error: "Enter a valid email address.",
      });
      return;
    }
    if (password.length < 6 || password.length > 200) {
      res.status(400).json({
        code: "auth/weak-password",
        error: "Password must be between 6 and 200 characters.",
      });
      return;
    }

    try {
      const existingCredential = await db.getEmailCredentialByEmail(email);
      if (existingCredential) {
        res.status(409).json({
          code: "auth/email-already-in-use",
          error:
            "An account with this email already exists. Sign in or use Forgot password.",
        });
        return;
      }

      const existingUser = await db.getUserByEmail(email);
      if (existingUser) {
        res.status(409).json({
          code: "auth/email-already-in-use",
          error:
            "An account with this email already exists (such as Google sign-in). Use Google or Forgot password to set an email password.",
        });
        return;
      }

      const openId = createEmailOpenId(email);
      const displayName = providedName || email.split("@")[0] || "Lexed User";
      const role: "admin" | "user" = isOwnerEmail(email) ? "admin" : "user";
      const passwordHash = await hashPassword(password);

      await db.upsertUser({
        openId,
        name: displayName,
        email,
        loginMethod: "email",
        role,
        lastSignedIn: new Date(),
      });

      const user = await db.getUserByOpenId(openId);
      if (!user) {
        res.status(500).json({
          code: "auth/error",
          error: "Could not create your account record. Please try again.",
        });
        return;
      }

      await db.upsertEmailCredential({
        userId: user.id,
        email,
        passwordHash,
      });

      const sessionToken = await sdk.createSessionToken(user.openId, {
        name: displayName,
        email,
        role: user.role,
        loginMethod: "email",
        tokenVersion: user.tokenVersion ?? 1,
        expiresInMs: ONE_YEAR_MS,
      });

      res.cookie(COOKIE_NAME, sessionToken, {
        ...getSessionCookieOptions(req),
        maxAge: ONE_YEAR_MS,
      });

      res.status(201).json({
        ok: true,
        user: {
          id: user.id,
          openId: user.openId,
          name: user.name,
          email: user.email,
          role: user.role,
          loginMethod: user.loginMethod,
        },
      });
    } catch (error) {
      res.status(500).json({
        code: "auth/error",
        error:
          error instanceof Error ? error.message : "Could not create account.",
      });
    }
  });

  app.post("/api/auth/email/signin", async (req: Request, res: Response) => {
    if (!isAllowedAuthOrigin(req)) {
      res.status(403).json({
        code: "auth/invalid-origin",
        error: "Cross-origin authentication requests are not permitted.",
      });
      return;
    }

    const ip = getClientIp(req);
    const body = (req.body ?? {}) as { email?: unknown; password?: unknown };
    const email = normalizeEmail(body.email);
    const password = typeof body.password === "string" ? body.password : "";

    const ipRate = authRateLimiter.consume(`signin-ip:${ip}`, 30, 15 * 60_000);
    const emailRate = email
      ? authRateLimiter.consume(`signin-email:${email}`, 10, 15 * 60_000)
      : { allowed: true, retryAfterSeconds: 0, remaining: 10 };
    if (!ipRate.allowed || !emailRate.allowed) {
      const wait = Math.max(ipRate.retryAfterSeconds, emailRate.retryAfterSeconds);
      res.setHeader("Retry-After", String(wait));
      res.status(429).json({
        code: "auth/too-many-requests",
        error: "Too many sign-in attempts. Please wait a few minutes and try again.",
      });
      return;
    }

    if (!isValidEmail(email)) {
      res.status(400).json({
        code: "auth/invalid-email",
        error: "Enter a valid email address.",
      });
      return;
    }
    if (!password) {
      res.status(400).json({
        code: "auth/invalid-credential",
        error: "Enter your password to sign in.",
      });
      return;
    }

    try {
      const credential = await db.getEmailCredentialByEmail(email);
      const valid = credential
        ? await verifyPassword(password, credential.passwordHash)
        : await verifyPassword(password, DUMMY_PASSWORD_HASH).then(() => false);

      if (!credential || !valid) {
        res.status(401).json({
          code: "auth/invalid-credential",
          error:
            "Incorrect email or password. If you signed up with Google, use Continue with Google or Forgot password.",
        });
        return;
      }

      const user = await db.getUserById(credential.userId);
      if (!user) {
        res.status(401).json({
          code: "auth/invalid-credential",
          error: "Account could not be found. Please create a new account.",
        });
        return;
      }

      const displayName = user.name || email.split("@")[0] || "Lexed User";
      const role: "admin" | "user" =
        user.role === "admin" || isOwnerEmail(email) ? "admin" : "user";
      await db.upsertUser({
        openId: user.openId,
        name: displayName,
        email: user.email || email,
        loginMethod: user.loginMethod || "email",
        role,
        lastSignedIn: new Date(),
      });

      const sessionToken = await sdk.createSessionToken(user.openId, {
        name: displayName,
        email: user.email || email,
        role,
        loginMethod: user.loginMethod || "email",
        tokenVersion: user.tokenVersion ?? 1,
        expiresInMs: ONE_YEAR_MS,
      });

      res.cookie(COOKIE_NAME, sessionToken, {
        ...getSessionCookieOptions(req),
        maxAge: ONE_YEAR_MS,
      });

      res.json({
        ok: true,
        user: {
          id: user.id,
          openId: user.openId,
          name: displayName,
          email: user.email || email,
          role,
          loginMethod: user.loginMethod || "email",
        },
      });
    } catch (error) {
      res.status(500).json({
        code: "auth/error",
        error:
          error instanceof Error ? error.message : "Could not sign in right now.",
      });
    }
  });

  // Primary forgot-password endpoint (decoupled outbox queue, 202 Accepted)
  app.post("/api/auth/forgot-password", handleForgotPasswordRequest);

  // Supports both spec completion ({ token, password }) and legacy request ({ email })
  app.post("/api/auth/reset-password", async (req: Request, res: Response) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    if (typeof body.token === "string" || typeof body.password === "string") {
      await handleResetPasswordConfirm(req, res);
      return;
    }
    await handleForgotPasswordRequest(req, res);
  });

  app.get("/api/auth/reset-password/verify", async (req: Request, res: Response) => {
    const rawToken = typeof req.query.token === "string" ? req.query.token.trim() : "";
    if (!RESET_TOKEN_PATTERN.test(rawToken)) {
      res.status(400).json({
        valid: false,
        code: "auth/invalid-reset-token",
        error: "This password reset link is invalid or malformed.",
      });
      return;
    }

    try {
      const tokenHash = hashResetToken(rawToken);
      const record = await db.findActivePasswordResetToken(tokenHash);
      if (!record || !safeEqualHexDigest(record.tokenHash, tokenHash)) {
        res.status(404).json({
          valid: false,
          code: "auth/expired-action-code",
          error: "This password reset link has expired or has already been used.",
        });
        return;
      }

      res.json({
        valid: true,
        maskedEmail: maskEmail(record.email),
        expiresAt: record.expiresAt.toISOString(),
      });
    } catch {
      res.status(500).json({
        valid: false,
        code: "auth/error",
        error: "Could not verify reset link right now.",
      });
    }
  });

  app.post("/api/auth/reset-password/confirm", handleResetPasswordConfirm);

  // Suppression webhook endpoint (Resend, Brevo, generic hard bounce & spam complaint)
  app.post("/api/webhooks/email-events", async (req: Request, res: Response) => {
    const cfg = getEmailRuntimeConfig();
    const rawBody =
      typeof (req as Request & { rawBody?: string }).rawBody === "string"
        ? (req as Request & { rawBody: string }).rawBody
        : JSON.stringify(req.body ?? {});

    const verified = verifyEmailWebhookSignature({
      secret: cfg.webhookSecret,
      rawBody,
      headerSecret:
        typeof req.headers["x-webhook-secret"] === "string"
          ? req.headers["x-webhook-secret"]
          : typeof req.headers["authorization"] === "string" &&
              req.headers["authorization"].startsWith("Bearer ")
            ? req.headers["authorization"].slice(7)
            : null,
      hmacSignature:
        typeof req.headers["x-email-webhook-signature"] === "string"
          ? req.headers["x-email-webhook-signature"]
          : null,
    });

    if (!verified.ok) {
      res.status(cfg.webhookSecret ? 401 : 503).json({
        ok: false,
        error: verified.reason || "Webhook verification failed.",
      });
      return;
    }

    const event = parseSuppressionWebhookEvent(req.body);
    if (!event) {
      res.json({ ok: true, ignored: true });
      return;
    }

    const suppressed = await db.suppressEmail(event);
    res.json({
      ok: true,
      suppressed: {
        email: suppressed.email,
        reason: suppressed.reason,
        provider: suppressed.provider,
      },
    });
  });

  // Internal Admin Email Health Panel API (gated by ENABLE_EMAIL_ADMIN=true + admin auth)
  app.get("/api/admin/email-health", async (req: Request, res: Response) => {
    if (!(await requireEmailAdmin(req, res))) return;
    const cfg = getEmailRuntimeConfig();
    const utcDate = getUtcDateKey();

    const [stats, recentJobs, usageToday, suppressions] = await Promise.all([
      db.getEmailOutboxStats(),
      db.listRecentEmailOutbox(40),
      db.getProviderUsageForDate(utcDate),
      db.listSuppressedEmails(100),
    ]);

    const isPreviewMode = cfg.effectiveMode === "preview";

    res.json({
      mode: cfg.mode,
      effectiveMode: cfg.effectiveMode,
      domain: cfg.domain,
      fromHeader: cfg.fromHeader,
      utcDate,
      stats,
      queueDepth: stats.pending + stats.sending + stats.failed,
      suppressedCount: suppressions.length,
      suppressions,
      turnstileEnabled: Boolean(cfg.turnstileSecretKey),
      webhookConfigured: Boolean(cfg.webhookSecret),
      providers: (["resend", "brevo", "smtp"] as const).map(id => ({
        id,
        configured: cfg.configuredLiveProviders.includes(id),
        usedToday: usageToday[id] ?? 0,
        dailyLimit: cfg.dailyLimits[id],
      })),
      previewUsedToday: usageToday.preview ?? 0,
      jobs: recentJobs.map(job => ({
        id: job.id,
        recipientEmail: isPreviewMode ? job.recipientEmail : maskEmail(job.recipientEmail),
        subject: job.subject,
        templateType: job.templateType,
        status: job.status,
        attempts: job.attempts,
        maxAttempts: job.maxAttempts,
        providerUsed: job.providerUsed,
        lastError: job.lastError,
        nextAttemptAt: job.nextAttemptAt,
        createdAt: job.createdAt,
        sentAt: job.sentAt,
        // Preview mode ONLY — never leak raw reset links or HTML bodies in live mode
        ...(isPreviewMode
          ? {
              previewHtml: job.htmlBody,
              previewText: job.textBody,
              previewResetUrl: extractPreviewResetUrl(job.textBody),
            }
          : {}),
      })),
    });
  });

  app.post("/api/admin/email-health/drain", async (req: Request, res: Response) => {
    if (!(await requireEmailAdmin(req, res))) return;
    const outcome = await drainEmailOutboxOnce();
    res.json({ ok: true, ...outcome });
  });

  app.post("/api/admin/email-health/requeue/:id", async (req: Request, res: Response) => {
    if (!(await requireEmailAdmin(req, res))) return;
    const ok = await db.requeueDeadLetterEmailJob(String(req.params.id || ""));
    if (!ok) {
      res.status(404).json({ ok: false, error: "Job not found or not retryable." });
      return;
    }
    triggerEmailQueueDrain();
    res.json({ ok: true });
  });

  app.delete("/api/admin/email-health/suppressions/:email", async (req: Request, res: Response) => {
    if (!(await requireEmailAdmin(req, res))) return;
    const target = decodeURIComponent(String(req.params.email || ""));
    await db.removeSuppressedEmail(target);
    res.json({ ok: true });
  });
}
