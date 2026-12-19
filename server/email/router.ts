import * as db from "../db";
import {
  getEmailRuntimeConfig,
  getUtcDateKey,
  type EmailProviderId,
  type EmailRuntimeConfig,
} from "./config";
import {
  BrevoTransport,
  PreviewTransport,
  ResendTransport,
  SmtpTransport,
  type EmailSendOutcome,
  type EmailTransport,
  type OutboundEmailMessage,
} from "./transports";

export type FailoverRouteDeps = {
  config: EmailRuntimeConfig;
  transports: EmailTransport[];
  getUsage: (utcDate: string) => Promise<Record<string, number>>;
  incrementUsage: (provider: EmailProviderId, utcDate: string) => Promise<number>;
  now?: () => Date;
};

export type FailoverSendResult = EmailSendOutcome & {
  attemptsLog: Array<{ provider: EmailProviderId; ok: boolean; error?: string }>;
};

export function createDefaultTransports(
  env: NodeJS.ProcessEnv = process.env
): EmailTransport[] {
  return [
    new ResendTransport(env),
    new BrevoTransport(env),
    new SmtpTransport(env),
    new PreviewTransport(),
  ];
}

export async function routeEmailWithFailover(
  message: OutboundEmailMessage,
  deps?: Partial<FailoverRouteDeps>
): Promise<FailoverSendResult> {
  const config = deps?.config ?? getEmailRuntimeConfig();
  const transports = deps?.transports ?? createDefaultTransports();
  const getUsage = deps?.getUsage ?? db.getProviderUsageForDate;
  const incrementUsage =
    deps?.incrementUsage ??
    ((provider: EmailProviderId, utcDate: string) =>
      db.incrementProviderUsage(provider, utcDate));
  const now = deps?.now ? deps.now() : new Date();
  const utcDate = getUtcDateKey(now);

  const attemptsLog: Array<{
    provider: EmailProviderId;
    ok: boolean;
    error?: string;
  }> = [];

  if (config.effectiveMode === "preview") {
    const preview =
      transports.find(t => t.id === "preview") ?? new PreviewTransport();
    const res = await preview.send(message);
    attemptsLog.push({
      provider: preview.id,
      ok: res.ok,
      ...(res.ok ? {} : { error: res.error }),
    });
    if (res.ok) {
      await incrementUsage("preview", utcDate).catch(() => 0);
    }
    return { ...res, attemptsLog };
  }

  const liveTransports = transports.filter(
    t => t.id !== "preview" && t.isConfigured()
  );
  if (liveTransports.length === 0) {
    return {
      ok: false,
      provider: "preview",
      retryable: true,
      error: "No live email providers are configured.",
      attemptsLog,
    };
  }

  const usageToday = await getUsage(utcDate).catch(() => ({} as Record<string, number>));
  let lastFailure: EmailSendOutcome | null = null;

  for (const transport of liveTransports) {
    const providerKey = transport.id as Exclude<EmailProviderId, "preview">;
    const limit = config.dailyLimits[providerKey] ?? 100;
    const used = usageToday[providerKey] ?? 0;

    if (used >= limit) {
      attemptsLog.push({
        provider: transport.id,
        ok: false,
        error: `Daily soft cap reached (${used}/${limit})`,
      });
      continue;
    }

    const result = await transport.send(message);
    if (result.ok) {
      await incrementUsage(transport.id, utcDate).catch(() => 0);
      attemptsLog.push({ provider: transport.id, ok: true });
      return { ...result, attemptsLog };
    }

    lastFailure = result;
    attemptsLog.push({
      provider: transport.id,
      ok: false,
      error: result.error,
    });

    // Permanent non-retryable error (e.g., invalid recipient 400/422) stops failover immediately
    if (!result.retryable) {
      return { ...result, attemptsLog };
    }
  }

  if (lastFailure) {
    return { ...lastFailure, attemptsLog };
  }

  return {
    ok: false,
    provider: liveTransports[0]!.id,
    retryable: true,
    error: "All configured email providers reached their daily soft cap.",
    attemptsLog,
  };
}
