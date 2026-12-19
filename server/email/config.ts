export type EmailProviderId = "resend" | "brevo" | "smtp" | "preview";
export type EmailProviderMode = "preview" | "live";

export type ProviderDailyLimits = Record<Exclude<EmailProviderId, "preview">, number>;

export type EmailRuntimeConfig = {
  mode: EmailProviderMode;
  effectiveMode: EmailProviderMode;
  fromAddress: string;
  fromName: string;
  fromHeader: string;
  replyTo: string | null;
  domain: string;
  appBaseUrl: string | null;
  dailyLimits: ProviderDailyLimits;
  workerConcurrency: number;
  staleLockMs: number;
  turnstileSecretKey: string | null;
  webhookSecret: string | null;
  enableAdminPanel: boolean;
  configuredLiveProviders: Array<Exclude<EmailProviderId, "preview">>;
};

const DEFAULT_DAILY_LIMITS: ProviderDailyLimits = {
  resend: 100,
  brevo: 300,
  smtp: 500,
};

export function parseDailyLimits(raw: string | undefined): ProviderDailyLimits {
  const limits: ProviderDailyLimits = { ...DEFAULT_DAILY_LIMITS };
  if (!raw || !raw.trim()) return limits;
  const trimmed = raw.trim();

  if (trimmed.startsWith("{")) {
    try {
      const parsed = JSON.parse(trimmed) as Record<string, unknown>;
      for (const key of ["resend", "brevo", "smtp"] as const) {
        const val = Number(parsed[key]);
        if (Number.isFinite(val) && val > 0) limits[key] = Math.floor(val);
      }
      return limits;
    } catch {
      return limits;
    }
  }

  for (const part of trimmed.split(",")) {
    const [k, v] = part.split("=").length === 2 ? part.split("=") : part.split(":");
    const key = k?.trim().toLowerCase();
    const val = Number(v?.trim());
    if (
      (key === "resend" || key === "brevo" || key === "smtp") &&
      Number.isFinite(val) &&
      val > 0
    ) {
      limits[key] = Math.floor(val);
    }
  }
  return limits;
}

function extractEmailAndNameFromMailFrom(raw: string | undefined): {
  name?: string;
  address?: string;
} {
  if (!raw || !raw.trim()) return {};
  const trimmed = raw.trim().replace(/^["']|["']$/g, "");
  const angleMatch = trimmed.match(/^(.*?)<([^>]+)>$/);
  if (angleMatch) {
    return {
      name: angleMatch[1]?.trim().replace(/^["']|["']$/g, "") || undefined,
      address: angleMatch[2]?.trim(),
    };
  }
  if (trimmed.includes("@")) return { address: trimmed };
  return {};
}

export function getConfiguredLiveProviders(
  env: NodeJS.ProcessEnv = process.env
): Array<Exclude<EmailProviderId, "preview">> {
  const list: Array<Exclude<EmailProviderId, "preview">> = [];
  if (env.RESEND_API_KEY?.trim()) list.push("resend");
  if (env.BREVO_API_KEY?.trim()) list.push("brevo");
  if (
    env.SMTP_HOST?.trim() &&
    env.SMTP_USER?.trim() &&
    env.SMTP_PASS?.trim()
  ) {
    list.push("smtp");
  }
  return list;
}

export function getUtcDateKey(date: Date = new Date()): string {
  return date.toISOString().slice(0, 10);
}

export function getEmailRuntimeConfig(
  env: NodeJS.ProcessEnv = process.env
): EmailRuntimeConfig {
  const rawMode = env.EMAIL_PROVIDER_MODE?.trim().toLowerCase();
  const configuredLiveProviders = getConfiguredLiveProviders(env);

  const mode: EmailProviderMode =
    rawMode === "live"
      ? "live"
      : rawMode === "preview"
        ? "preview"
        : configuredLiveProviders.length > 0
          ? "live"
          : "preview";

  // Automatically fall back to preview when live mode has zero configured providers
  const effectiveMode: EmailProviderMode =
    mode === "live" && configuredLiveProviders.length > 0 ? "live" : "preview";

  const legacyFrom = extractEmailAndNameFromMailFrom(env.MAIL_FROM);
  const fromName = env.EMAIL_FROM_NAME?.trim() || legacyFrom.name || "Lexed";
  const fromAddress =
    env.EMAIL_FROM_ADDRESS?.trim() ||
    legacyFrom.address ||
    (configuredLiveProviders.includes("resend")
      ? "onboarding@resend.dev"
      : env.SMTP_USER?.trim()?.includes("@")
        ? env.SMTP_USER.trim()
        : "no-reply@lexed.app");

  const inferredDomain =
    env.EMAIL_DOMAIN?.trim().toLowerCase() ||
    fromAddress.split("@")[1]?.toLowerCase() ||
    "lexed.app";

  const replyTo = env.EMAIL_REPLY_TO?.trim() || null;
  const appBaseUrl =
    env.APP_BASE_URL?.trim().replace(/\/+$/, "") ||
    (env.APP_URL?.trim() && env.APP_URL.trim() !== "MY_APP_URL"
      ? env.APP_URL.trim().replace(/\/+$/, "")
      : null);

  const workerConcurrencyRaw = Number(env.EMAIL_WORKER_CONCURRENCY || 3);
  const workerConcurrency =
    Number.isFinite(workerConcurrencyRaw) && workerConcurrencyRaw >= 1
      ? Math.min(10, Math.floor(workerConcurrencyRaw))
      : 3;

  const staleLockRaw = Number(env.EMAIL_STALE_LOCK_MS || 120_000);
  const staleLockMs =
    Number.isFinite(staleLockRaw) && staleLockRaw >= 10_000
      ? Math.floor(staleLockRaw)
      : 120_000;

  const enableAdminFlag = env.ENABLE_EMAIL_ADMIN?.trim().toLowerCase();
  const enableAdminPanel =
    enableAdminFlag === "true" ||
    enableAdminFlag === "1" ||
    (enableAdminFlag === undefined && env.NODE_ENV !== "production");

  return {
    mode,
    effectiveMode,
    fromAddress,
    fromName,
    fromHeader: `${fromName} <${fromAddress}>`,
    replyTo,
    domain: inferredDomain,
    appBaseUrl,
    dailyLimits: parseDailyLimits(env.PROVIDER_DAILY_LIMITS),
    workerConcurrency,
    staleLockMs,
    turnstileSecretKey: env.TURNSTILE_SECRET_KEY?.trim() || null,
    webhookSecret: env.EMAIL_WEBHOOK_SECRET?.trim() || null,
    enableAdminPanel,
    configuredLiveProviders,
  };
}
