import * as db from "../db";
import { getEmailRuntimeConfig } from "./config";
import { routeEmailWithFailover } from "./router";
import { buildTransactionalHeaders } from "./templates";
import { buildMessageFromConfig } from "./transports";

// Exponential backoff schedule: 5s -> 30s -> 2m -> 10m -> dead_letter
const BACKOFF_SCHEDULE_MS = [
  5_000,
  30_000,
  2 * 60_000,
  10 * 60_000,
];

export function computeBackoffDelayMs(
  attempt: number,
  randomValue: number = Math.random()
): number {
  const index = Math.max(0, Math.min(BACKOFF_SCHEDULE_MS.length - 1, attempt - 1));
  const base = BACKOFF_SCHEDULE_MS[index]!;
  // +/- 15% jitter avoids thundering herd retries
  const jitterFactor = 0.85 + Math.max(0, Math.min(1, randomValue)) * 0.3;
  return Math.round(base * jitterFactor);
}

let drainInFlight = false;
let drainRequestedAgain = false;
let workerTimer: NodeJS.Timeout | null = null;

async function processSingleOutboxJob(job: db.EmailOutboxRecord): Promise<void> {
  // Always guard sender reputation right before dispatch
  const suppressed = await db.isEmailSuppressed(job.recipientEmail);
  if (suppressed) {
    await db.markEmailOutboxRetry(job.id, {
      error: "Skipped: recipient email is suppressed (hard bounce/complaint).",
      nextAttemptAt: new Date(),
      deadLetter: true,
      providerUsed: "suppressed",
    });
    return;
  }

  const config = getEmailRuntimeConfig();
  const message = buildMessageFromConfig(config, {
    to: job.recipientEmail,
    subject: job.subject,
    html: job.htmlBody,
    text: job.textBody,
    headers: buildTransactionalHeaders(config.domain),
  });

  const result = await routeEmailWithFailover(message, { config });
  if (result.ok) {
    await db.markEmailOutboxSent(job.id, result.provider);
    return;
  }

  const shouldDeadLetter = !result.retryable || job.attempts >= job.maxAttempts;
  const delayMs = computeBackoffDelayMs(job.attempts);
  await db.markEmailOutboxRetry(job.id, {
    error: result.error,
    nextAttemptAt: new Date(Date.now() + delayMs),
    deadLetter: shouldDeadLetter,
    providerUsed: result.provider,
  });
}

export async function drainEmailOutboxOnce(): Promise<{
  processed: number;
  skipped?: boolean;
}> {
  if (drainInFlight) {
    drainRequestedAgain = true;
    return { processed: 0, skipped: true };
  }

  drainInFlight = true;
  let totalProcessed = 0;

  try {
    const config = getEmailRuntimeConfig();
    const batch = await db.claimDueEmailOutboxJobs({
      limit: config.workerConcurrency,
      staleLockMs: config.staleLockMs,
    });

    if (batch.length > 0) {
      await Promise.allSettled(batch.map(job => processSingleOutboxJob(job)));
      totalProcessed += batch.length;
    }
  } catch (err) {
    console.warn(
      "[EmailQueue] Drain error:",
      err instanceof Error ? err.message : String(err)
    );
  } finally {
    drainInFlight = false;
    if (drainRequestedAgain) {
      drainRequestedAgain = false;
      setImmediate(() => {
        void drainEmailOutboxOnce();
      });
    }
  }

  return { processed: totalProcessed };
}

export function triggerEmailQueueDrain(): void {
  setImmediate(() => {
    void drainEmailOutboxOnce();
  });
}

export function startEmailQueueWorker(pollIntervalMs = 10_000): void {
  if (workerTimer) return;
  workerTimer = setInterval(() => {
    void drainEmailOutboxOnce();
  }, pollIntervalMs);
  if (typeof workerTimer.unref === "function") {
    workerTimer.unref();
  }
}

export function stopEmailQueueWorker(): void {
  if (!workerTimer) return;
  clearInterval(workerTimer);
  workerTimer = null;
}
