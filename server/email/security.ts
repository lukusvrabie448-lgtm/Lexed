import { createHmac, timingSafeEqual } from "node:crypto";

export type RateLimitDecision = {
  allowed: boolean;
  retryAfterSeconds: number;
  remaining: number;
};

export class SlidingWindowLimiter {
  private readonly events = new Map<string, number[]>();

  consume(
    key: string,
    maxRequests: number,
    windowMs: number,
    nowMs: number = Date.now()
  ): RateLimitDecision {
    if (this.events.size > 10_000) {
      const oldestCutoff = nowMs - 2 * 60 * 60_000;
      for (const [k, timestamps] of this.events.entries()) {
        const kept = timestamps.filter(t => t > oldestCutoff);
        if (kept.length === 0) this.events.delete(k);
        else this.events.set(k, kept);
      }
    }

    const cutoff = nowMs - windowMs;
    const recent = (this.events.get(key) ?? []).filter(t => t > cutoff);

    if (recent.length >= maxRequests) {
      const oldest = recent[0]!;
      const retryAfterSeconds = Math.max(
        1,
        Math.ceil((oldest + windowMs - nowMs) / 1000)
      );
      this.events.set(key, recent);
      return { allowed: false, retryAfterSeconds, remaining: 0 };
    }

    recent.push(nowMs);
    this.events.set(key, recent);
    return {
      allowed: true,
      retryAfterSeconds: 0,
      remaining: Math.max(0, maxRequests - recent.length),
    };
  }

  checkCooldown(
    key: string,
    cooldownMs: number,
    nowMs: number = Date.now()
  ): RateLimitDecision {
    return this.consume(key, 1, cooldownMs, nowMs);
  }

  reset(): void {
    this.events.clear();
  }
}

export function safeEqualString(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

export function safeEqualHexDigest(a: string, b: string): boolean {
  if (!/^[0-9a-f]+$/i.test(a) || !/^[0-9a-f]+$/i.test(b)) return false;
  const bufA = Buffer.from(a.toLowerCase(), "hex");
  const bufB = Buffer.from(b.toLowerCase(), "hex");
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

export function verifyEmailWebhookSignature(params: {
  secret: string | null | undefined;
  rawBody: string;
  headerSecret?: string | null;
  hmacSignature?: string | null;
}): { ok: boolean; reason?: string } {
  const secret = params.secret?.trim();
  if (!secret) {
    return { ok: false, reason: "EMAIL_WEBHOOK_SECRET is not configured." };
  }

  // Option 1: Direct shared secret header (x-webhook-secret)
  if (params.headerSecret && params.headerSecret.trim()) {
    if (safeEqualString(params.headerSecret.trim(), secret)) {
      return { ok: true };
    }
    return { ok: false, reason: "Invalid webhook secret header." };
  }

  // Option 2: HMAC-SHA256 signature header (x-email-webhook-signature: sha256=<hex> or <hex>)
  if (params.hmacSignature && params.hmacSignature.trim()) {
    const provided = params.hmacSignature
      .trim()
      .replace(/^sha256=/i, "")
      .toLowerCase();
    const expected = createHmac("sha256", secret)
      .update(params.rawBody, "utf8")
      .digest("hex");
    if (safeEqualHexDigest(provided, expected)) {
      return { ok: true };
    }
    return { ok: false, reason: "Invalid HMAC signature." };
  }

  return { ok: false, reason: "Missing webhook signature or secret header." };
}

export async function verifyTurnstileToken(params: {
  secretKey: string | null | undefined;
  token: string | null | undefined;
  remoteIp?: string;
}): Promise<{ ok: boolean; skipped?: boolean; error?: string }> {
  const secret = params.secretKey?.trim();
  if (!secret) {
    return { ok: true, skipped: true };
  }
  const token = params.token?.trim();
  if (!token) {
    return { ok: false, error: "Please complete the bot verification challenge." };
  }

  try {
    const body = new URLSearchParams({
      secret,
      response: token,
      ...(params.remoteIp ? { remoteip: params.remoteIp } : {}),
    });
    const res = await fetch(
      "https://challenges.cloudflare.com/turnstile/v0/siteverify",
      {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body,
        signal: AbortSignal.timeout(8_000),
      }
    );
    const json = (await res.json().catch(() => null)) as {
      success?: boolean;
    } | null;
    if (!res.ok || !json?.success) {
      return { ok: false, error: "Bot verification failed. Please try again." };
    }
    return { ok: true };
  } catch {
    return { ok: false, error: "Could not verify bot challenge right now." };
  }
}

export type NormalizedWebhookEmailEvent = {
  email: string;
  reason: "hard_bounce" | "complaint";
  provider: string;
  sourceEventId: string | null;
};

export function parseSuppressionWebhookEvent(
  payload: unknown
): NormalizedWebhookEmailEvent | null {
  if (!payload || typeof payload !== "object") return null;
  const obj = payload as Record<string, unknown>;
  const rawType = String(obj.type ?? obj.event ?? "").trim().toLowerCase();
  const data =
    obj.data && typeof obj.data === "object"
      ? (obj.data as Record<string, unknown>)
      : obj;

  const provider =
    typeof obj.provider === "string" && obj.provider.trim()
      ? obj.provider.trim().toLowerCase()
      : "email_webhook";

  const sourceEventId =
    typeof obj.id === "string"
      ? obj.id
      : typeof obj.event_id === "string"
        ? obj.event_id
        : typeof data.email_id === "string"
          ? data.email_id
          : null;

  let reason: "hard_bounce" | "complaint" | null = null;
  if (
    rawType === "email.bounced" ||
    rawType === "hard_bounce" ||
    rawType === "hard-bounce" ||
    rawType === "hardbounce" ||
    rawType === "bounce"
  ) {
    // Ignore explicit soft bounces
    const bounceType = String(
      (data.bounce as Record<string, unknown> | undefined)?.type ??
        data.bounce_type ??
        obj.bounce_type ??
        ""
    ).toLowerCase();
    if (bounceType === "soft" || bounceType === "transient") return null;
    reason = "hard_bounce";
  } else if (
    rawType === "email.complained" ||
    rawType === "complaint" ||
    rawType === "spam" ||
    rawType === "spam_complaint"
  ) {
    reason = "complaint";
  }

  if (!reason) return null;

  let email = "";
  if (typeof data.email === "string") email = data.email;
  else if (typeof obj.email === "string") email = obj.email;
  else if (Array.isArray(data.to) && typeof data.to[0] === "string") email = data.to[0];
  else if (typeof data.recipient === "string") email = data.recipient;

  const normalized = email.trim().toLowerCase();
  if (!normalized || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized)) {
    return null;
  }

  return {
    email: normalized,
    reason,
    provider,
    sourceEventId,
  };
}
