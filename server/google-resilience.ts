export const GOOGLE_RETRY_BACKOFF_MS = [1000, 2500] as const;

export function isGoogleTransientStatus(status: number) {
  return status === 429 || status === 503;
}

export class GoogleTransientError extends Error {
  constructor(readonly status: 429 | 503, context = "Google request") {
    super(`${context} failed (${status}) after retries.`);
    this.name = "GoogleTransientError";
  }
}

async function abortableDelay(milliseconds: number, signal?: AbortSignal | null) {
  if (signal?.aborted) throw signal.reason ?? new DOMException("The operation was aborted.", "AbortError");
  await new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      reject(signal?.reason ?? new DOMException("The operation was aborted.", "AbortError"));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, milliseconds);
    signal?.addEventListener("abort", onAbort, { once: true });
    if (signal?.aborted) onAbort();
  });
}

const googleModelCooldownUntil = new Map<string, number>();

export function isGoogleDailyQuotaExhausted(status: number, detail = ""): boolean {
  if (status !== 429) return false;
  return /per\s*day|free_tier_requests|limit:\s*0|retry in\s+\d+h|daily/i.test(detail);
}

export function markGoogleModelCooldown(model: string, durationMs = 45_000): void {
  const clean = model.trim();
  if (!clean) return;
  const nextUntil = Date.now() + Math.max(1000, durationMs);
  const existing = googleModelCooldownUntil.get(clean) ?? 0;
  if (nextUntil > existing) {
    googleModelCooldownUntil.set(clean, nextUntil);
  }
}

export function isGoogleModelOnCooldown(model: string): boolean {
  const clean = model.trim();
  const until = googleModelCooldownUntil.get(clean);
  if (!until) return false;
  if (Date.now() >= until) {
    googleModelCooldownUntil.delete(clean);
    return false;
  }
  return true;
}

export function orderGoogleCandidateModels(candidates: string[]): string[] {
  const unique = [...new Set(candidates.map(c => c.trim()).filter(Boolean))];
  const healthy = unique.filter(model => !isGoogleModelOnCooldown(model));
  return healthy.length > 0 ? healthy : unique;
}

export async function fetchGoogleAIStudio(
  input: RequestInfo | URL,
  init: RequestInit = {},
  wait: (milliseconds: number, signal?: AbortSignal | null) => Promise<void> = abortableDelay,
): Promise<Response> {
  for (let attempt = 0; ; attempt += 1) {
    const response = await fetch(input, init);
    if (!isGoogleTransientStatus(response.status) || attempt >= GOOGLE_RETRY_BACKOFF_MS.length) return response;
    if (response.status === 429) {
      const peek = await response.clone().text().catch(() => "");
      if (isGoogleDailyQuotaExhausted(429, peek)) {
        return response;
      }
    }
    await response.body?.cancel().catch(() => undefined);
    await wait(GOOGLE_RETRY_BACKOFF_MS[attempt], init.signal);
  }
}

