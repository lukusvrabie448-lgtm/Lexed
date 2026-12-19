import { createHash } from "node:crypto";

export type KeyProviderId = "gemini" | "groq" | "tavily";

export type KeyHealthSnapshot = {
  id: string;
  inFlight: number;
  requests: number;
  rateLimits: number;
  coolingDown: boolean;
  invalid: boolean;
};

export type ProviderPoolSnapshot = {
  provider: KeyProviderId;
  totalKeys: number;
  healthyKeys: number;
  coolingKeys: number;
  invalidKeys: number;
  activeRequests: number;
};

type InternalKeyState = {
  fingerprint: string;
  inFlight: number;
  requests: number;
  rateLimits: number;
  cooldownUntil: number;
  invalid: boolean;
};

export function fingerprintApiKey(key: string): string {
  return createHash("sha256").update(key, "utf8").digest("hex").slice(0, 10);
}

export class ScalableKeyPoolManager {
  private readonly states = new Map<string, InternalKeyState>();
  private readonly cursors = new Map<KeyProviderId, number>();

  private keyStateId(provider: KeyProviderId, key: string): string {
    return `${provider}:${fingerprintApiKey(key)}`;
  }

  private getOrCreateState(provider: KeyProviderId, key: string): InternalKeyState {
    const stateId = this.keyStateId(provider, key);
    let existing = this.states.get(stateId);
    if (!existing) {
      existing = {
        fingerprint: fingerprintApiKey(key),
        inFlight: 0,
        requests: 0,
        rateLimits: 0,
        cooldownUntil: 0,
        invalid: false,
      };
      this.states.set(stateId, existing);
    }
    if (existing.cooldownUntil > 0 && Date.now() >= existing.cooldownUntil) {
      existing.cooldownUntil = 0;
    }
    return existing;
  }

  /**
   * Selects keys ordered by health -> lowest concurrent in-flight load -> rotating shard cursor
   * so large pools distribute load evenly across hundreds of thousands of users.
   */
  orderKeys(provider: KeyProviderId, pool: readonly string[]): string[] {
    const deduped = [...new Set(pool.map(k => k.trim()).filter(Boolean))];
    if (deduped.length <= 1) {
      if (deduped[0]) this.getOrCreateState(provider, deduped[0]);
      return deduped;
    }

    const startCursor = this.cursors.get(provider) ?? 0;
    this.cursors.set(provider, (startCursor + 1) % deduped.length);

    const indexed = deduped.map((key, idx) => ({
      key,
      rotatedRank: (idx - startCursor + deduped.length) % deduped.length,
      state: this.getOrCreateState(provider, key),
    }));

    const now = Date.now();
    const healthy = indexed.filter(
      item => !item.state.invalid && item.state.cooldownUntil <= now
    );
    const cooling = indexed.filter(
      item => !item.state.invalid && item.state.cooldownUntil > now
    );

    healthy.sort((a, b) => {
      if (a.state.inFlight !== b.state.inFlight) {
        return a.state.inFlight - b.state.inFlight;
      }
      return a.rotatedRank - b.rotatedRank;
    });

    cooling.sort((a, b) => a.state.cooldownUntil - b.state.cooldownUntil);

    if (healthy.length > 0 || cooling.length > 0) {
      return [...healthy, ...cooling].map(item => item.key);
    }
    return indexed.map(item => item.key);
  }

  beginLease(provider: KeyProviderId, key: string): () => void {
    const state = this.getOrCreateState(provider, key);
    state.inFlight += 1;
    state.requests += 1;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      state.inFlight = Math.max(0, state.inFlight - 1);
    };
  }

  markRateLimited(
    provider: KeyProviderId,
    key: string,
    cooldownMs = 30_000,
    isDailyExhausted = false
  ): void {
    const state = this.getOrCreateState(provider, key);
    state.rateLimits += 1;
    const duration = isDailyExhausted
      ? Math.max(cooldownMs, 15 * 60_000)
      : Math.min(5 * 60_000, Math.max(5_000, cooldownMs));
    const until = Date.now() + duration;
    if (until > state.cooldownUntil) {
      state.cooldownUntil = until;
    }
  }

  markInvalid(provider: KeyProviderId, key: string): void {
    const state = this.getOrCreateState(provider, key);
    state.invalid = true;
  }

  clearProvider(provider?: KeyProviderId): void {
    if (!provider) {
      this.states.clear();
      this.cursors.clear();
      return;
    }
    for (const key of this.states.keys()) {
      if (key.startsWith(`${provider}:`)) {
        this.states.delete(key);
      }
    }
    this.cursors.delete(provider);
  }

  getPoolSnapshot(provider: KeyProviderId, pool: readonly string[]): ProviderPoolSnapshot {
    const deduped = [...new Set(pool.map(k => k.trim()).filter(Boolean))];
    const now = Date.now();
    let healthyKeys = 0;
    let coolingKeys = 0;
    let invalidKeys = 0;
    let activeRequests = 0;

    for (const key of deduped) {
      const st = this.getOrCreateState(provider, key);
      activeRequests += st.inFlight;
      if (st.invalid) {
        invalidKeys += 1;
      } else if (st.cooldownUntil > now) {
        coolingKeys += 1;
      } else {
        healthyKeys += 1;
      }
    }

    return {
      provider,
      totalKeys: deduped.length,
      healthyKeys,
      coolingKeys,
      invalidKeys,
      activeRequests,
    };
  }
}

export class TtlResponseCache<T> {
  private readonly store = new Map<string, { value: T; expiresAt: number }>();
  private hits = 0;
  private misses = 0;

  constructor(private readonly maxEntries = 500) {}

  get(key: string): T | undefined {
    const entry = this.store.get(key);
    if (!entry) {
      this.misses += 1;
      return undefined;
    }
    if (Date.now() >= entry.expiresAt) {
      this.store.delete(key);
      this.misses += 1;
      return undefined;
    }
    // Refresh insertion order for simple LRU behavior
    this.store.delete(key);
    this.store.set(key, entry);
    this.hits += 1;
    return entry.value;
  }

  set(key: string, value: T, ttlMs: number): void {
    if (ttlMs <= 0) return;
    if (this.store.has(key)) {
      this.store.delete(key);
    } else if (this.store.size >= this.maxEntries) {
      const oldestKey = this.store.keys().next().value;
      if (oldestKey !== undefined) this.store.delete(oldestKey);
    }
    this.store.set(key, { value, expiresAt: Date.now() + ttlMs });
  }

  clear(): void {
    this.store.clear();
    this.hits = 0;
    this.misses = 0;
  }

  stats() {
    return {
      size: this.store.size,
      hits: this.hits,
      misses: this.misses,
    };
  }
}

export class SingleFlightCoalescer {
  private readonly inflight = new Map<string, Promise<unknown>>();
  private coalescedCount = 0;

  async run<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const existing = this.inflight.get(key) as Promise<T> | undefined;
    if (existing) {
      this.coalescedCount += 1;
      return existing;
    }
    const promise = fn().finally(() => {
      if (this.inflight.get(key) === promise) {
        this.inflight.delete(key);
      }
    });
    this.inflight.set(key, promise);
    return promise;
  }

  stats() {
    return {
      activeInFlight: this.inflight.size,
      coalescedCount: this.coalescedCount,
    };
  }
}

export const scalableKeyPool = new ScalableKeyPoolManager();
export const singleFlight = new SingleFlightCoalescer();
