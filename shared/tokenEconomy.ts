import {
  FREE_DAILY_TOKENS,
  PRO_DAILY_TOKENS,
  ULTRA_DAILY_TOKENS,
  type PlanTier,
} from "./accessTier";

export const MIN_TOPUP_TOKENS = 10_000;
export const MAX_TOPUP_TOKENS = 1_000_000;
export const TOPUP_STEP_TOKENS = 1_000;

export type TokenTopUpPack = {
  id: string;
  tokens: number;
  priceCents: number;
  label: string;
  badge?: string;
  perThousandLabel: string;
  discountNote?: string;
};

const PRICE_ANCHORS: Array<{ tokens: number; priceCents: number }> = [
  { tokens: 10_000, priceCents: 200 },
  { tokens: 50_000, priceCents: 800 },
  { tokens: 150_000, priceCents: 2000 },
  { tokens: 500_000, priceCents: 5000 },
  { tokens: 1_000_000, priceCents: 8500 },
];

export const TOKEN_TOPUP_PRESETS: TokenTopUpPack[] = [
  {
    id: "pack-10k",
    tokens: 10_000,
    priceCents: 200,
    label: "10,000 tokens",
    perThousandLabel: "$0.20 / 1K",
  },
  {
    id: "pack-50k",
    tokens: 50_000,
    priceCents: 800,
    label: "50,000 tokens",
    perThousandLabel: "$0.16 / 1K",
    discountNote: "Save 20%",
  },
  {
    id: "pack-150k",
    tokens: 150_000,
    priceCents: 2000,
    label: "150,000 tokens",
    badge: "Popular",
    perThousandLabel: "$0.13 / 1K",
    discountNote: "Save 33%",
  },
  {
    id: "pack-500k",
    tokens: 500_000,
    priceCents: 5000,
    label: "500,000 tokens",
    perThousandLabel: "$0.10 / 1K",
    discountNote: "Save 50%",
  },
  {
    id: "pack-1m",
    tokens: 1_000_000,
    priceCents: 8500,
    label: "1,000,000 tokens",
    badge: "Best value",
    perThousandLabel: "$0.085 / 1K",
    discountNote: "Save 58%",
  },
];

export function clampTopUpTokens(rawTokens: number): number {
  if (!Number.isFinite(rawTokens)) return MIN_TOPUP_TOKENS;
  const clamped = Math.max(
    MIN_TOPUP_TOKENS,
    Math.min(MAX_TOPUP_TOKENS, Math.round(rawTokens / TOPUP_STEP_TOKENS) * TOPUP_STEP_TOKENS)
  );
  return clamped;
}

export const clampTokenPackAmount = clampTopUpTokens;

/**
 * Calculates deterministic USD cents for any custom token pack between 10,000 and 1,000,000 tokens.
 * Follows a smooth volume-discount curve matching the preset packs.
 */
export function calculateTokenPackPriceCents(rawTokens: number): number {
  const tokens = clampTopUpTokens(rawTokens);
  for (const anchor of PRICE_ANCHORS) {
    if (tokens === anchor.tokens) return anchor.priceCents;
  }

  for (let i = 0; i < PRICE_ANCHORS.length - 1; i += 1) {
    const low = PRICE_ANCHORS[i];
    const high = PRICE_ANCHORS[i + 1];
    if (tokens > low.tokens && tokens < high.tokens) {
      const ratio = (tokens - low.tokens) / (high.tokens - low.tokens);
      return Math.round(low.priceCents + ratio * (high.priceCents - low.priceCents));
    }
  }
  return PRICE_ANCHORS[0].priceCents;
}

export function formatUsdFromCents(cents: number): string {
  const dollars = cents / 100;
  return Number.isInteger(dollars) ? `$${dollars}` : `$${dollars.toFixed(2)}`;
}

export type BurnFeatureKind =
  | "chat"
  | "agent"
  | "code"
  | "research"
  | "canvas"
  | "image"
  | "video"
  | "live";

const THINKING_BASE_COST: Record<string, number> = {
  Low: 1,
  Medium: 2,
  High: 4,
  Max: 7,
  Extreme: 10,
};

const MODEL_WEIGHT_MULTIPLIER: Record<string, number> = {
  "Maer 3.6": 1.0,
  "Maer 4.3": 1.0,
  "gemini-3.1-flash-lite": 1.0,
  "Jaer 4.5": 1.4,
  "Soka 5.5": 1.5,
  "gemini-4-hydrogen": 1.5,
  "openai/gpt-oss-120b": 1.5,
  "Jaer 4.8": 2.2,
  "Nore 5.1": 2.4,
  "Nore 5.2": 2.6,
};

const FEATURE_SURCHARGE: Record<BurnFeatureKind, number> = {
  chat: 0,
  canvas: 6,
  research: 14,
  agent: 16,
  code: 20,
  image: 18,
  video: 32,
  live: 3,
};

export function getModelWeight(model?: string | null): number {
  if (!model) return 1.5;
  return MODEL_WEIGHT_MULTIPLIER[model] ?? 1.5;
}

export function calculateTurnTokenCost(input: {
  model?: string | null;
  thinking?: string | null;
  feature?: BurnFeatureKind | null;
  attachmentCount?: number;
  imageAttachmentCount?: number;
  promptChars?: number;
  toolSteps?: number;
  liveWithVideo?: boolean;
}): {
  total: number;
  thinkingBase: number;
  modelMultiplier: number;
  featureSurcharge: number;
  mediaSurcharge: number;
  contextSurcharge: number;
} {
  const thinkingBase =
    THINKING_BASE_COST[input.thinking ?? "High"] ?? THINKING_BASE_COST.High;
  const modelMultiplier = getModelWeight(input.model);
  const featureKey: BurnFeatureKind = input.feature ?? "chat";
  const featureSurcharge =
    featureKey === "live" && input.liveWithVideo
      ? 6
      : FEATURE_SURCHARGE[featureKey] ?? 0;

  const totalAttachments = Math.max(0, Math.floor(input.attachmentCount ?? 0));
  const imageCount = Math.min(
    totalAttachments,
    Math.max(0, Math.floor(input.imageAttachmentCount ?? 0))
  );
  const docCount = Math.max(0, totalAttachments - imageCount);
  const mediaSurcharge = docCount * 2 + imageCount * 3;

  const promptChars = Math.max(0, Math.floor(input.promptChars ?? 0));
  const lengthSurcharge = Math.min(8, Math.floor(promptChars / 4000));
  const extraSteps = Math.max(0, Math.floor(input.toolSteps ?? 0) - 1);
  const stepSurcharge = Math.min(20, extraSteps * 3);
  const contextSurcharge = lengthSurcharge + stepSurcharge;

  const weightedThinking = Math.round(thinkingBase * modelMultiplier);
  const rawTotal =
    weightedThinking + featureSurcharge + mediaSurcharge + contextSurcharge;

  return {
    total: Math.max(1, Math.min(120, rawTotal)),
    thinkingBase,
    modelMultiplier,
    featureSurcharge,
    mediaSurcharge,
    contextSurcharge,
  };
}

export function getWeeklyTokensForPlan(planTier: PlanTier): number {
  if (planTier === "owner") return Number.POSITIVE_INFINITY;
  if (planTier === "ultra") return ULTRA_DAILY_TOKENS * 7;
  if (planTier === "pro") return PRO_DAILY_TOKENS * 7;
  if (planTier === "free") return FREE_DAILY_TOKENS * 7;
  return 0;
}

export type UsageSnapshotMetrics = {
  planTier: PlanTier;
  dailyUsed: number;
  dailyLimit: number;
  dailyRemaining: number;
  dailyPercentUsed: number;
  dailyPercentRemaining: number;
  weeklyUsed: number;
  weeklyLimit: number;
  weeklyRemaining: number;
  weeklyPercentUsed: number;
  weeklyPercentRemaining: number;
  purchasedTokens: number;
  totalAvailable: number;
};

export function computeUsageSnapshot(params: {
  planTier: PlanTier;
  dailyRemaining: number;
  dailyLimit: number;
  weeklyUsed: number;
  purchasedTokens: number;
}): UsageSnapshotMetrics {
  const isOwner = params.planTier === "owner";
  const dailyLimit = isOwner
    ? 0
    : Math.max(0, Math.floor(params.dailyLimit || FREE_DAILY_TOKENS));
  const dailyRemaining = isOwner
    ? 0
    : Math.max(0, Math.min(dailyLimit, Math.floor(params.dailyRemaining)));
  const dailyUsed = isOwner ? 0 : Math.max(0, dailyLimit - dailyRemaining);

  const weeklyLimit = isOwner
    ? 0
    : getWeeklyTokensForPlan(params.planTier);
  const weeklyUsed = Math.max(0, Math.floor(params.weeklyUsed));
  const weeklyRemaining = isOwner
    ? 0
    : Math.max(0, weeklyLimit - weeklyUsed);

  const dailyPercentUsed =
    isOwner || dailyLimit <= 0
      ? 0
      : Math.min(100, Math.round((dailyUsed / dailyLimit) * 100));
  const weeklyPercentUsed =
    isOwner || weeklyLimit <= 0
      ? 0
      : Math.min(100, Math.round((weeklyUsed / weeklyLimit) * 100));

  const purchasedTokens = Math.max(0, Math.floor(params.purchasedTokens));

  return {
    planTier: params.planTier,
    dailyUsed,
    dailyLimit,
    dailyRemaining,
    dailyPercentUsed,
    dailyPercentRemaining: Math.max(0, 100 - dailyPercentUsed),
    weeklyUsed,
    weeklyLimit,
    weeklyRemaining,
    weeklyPercentUsed,
    weeklyPercentRemaining: Math.max(0, 100 - weeklyPercentUsed),
    purchasedTokens,
    totalAvailable: dailyRemaining + purchasedTokens,
  };
}

export function consumeFromTokenBuckets(params: {
  amount: number;
  dailyRemaining: number;
  purchasedTokens: number;
}):
  | {
      ok: true;
      nextDailyRemaining: number;
      nextPurchasedTokens: number;
      chargedFromDaily: number;
      chargedFromPurchased: number;
    }
  | { ok: false; deficit: number } {
  const amount = Math.max(1, Math.floor(params.amount));
  const daily = Math.max(0, Math.floor(params.dailyRemaining));
  const purchased = Math.max(0, Math.floor(params.purchasedTokens));
  const available = daily + purchased;

  if (available < amount) {
    return { ok: false, deficit: amount - available };
  }

  const chargedFromDaily = Math.min(daily, amount);
  const chargedFromPurchased = amount - chargedFromDaily;
  return {
    ok: true,
    nextDailyRemaining: daily - chargedFromDaily,
    nextPurchasedTokens: purchased - chargedFromPurchased,
    chargedFromDaily,
    chargedFromPurchased,
  };
}
