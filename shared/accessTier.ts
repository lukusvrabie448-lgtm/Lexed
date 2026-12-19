export const GUEST_MAX_USES = 5;
export const FREE_DAILY_TOKENS = 500;
export const PRO_DAILY_TOKENS = 6000;
export const ULTRA_DAILY_TOKENS = 18000;

export const PRO_PRICE_USD_CENTS = 2000;
export const PRO_PRICE_LABEL = "$20/month";

export const ULTRA_PRICE_USD_CENTS = 5000;
export const ULTRA_PRICE_LABEL = "$50/month";

export const PRO_MODELS = ["Jaer 4.5", "Jaer 4.8", "Maer 4.3"] as const;
export const ULTRA_MODELS = ["Nore 5.1", "Nore 5.2"] as const;
export const PRO_FEATURES = ["code"] as const;
export const ULTRA_FEATURES = ["agent"] as const;

export type PaidPlanTier = "pro" | "ultra";
export type PlanTier = "guest" | "free" | "pro" | "ultra" | "owner";

export type AccessPolicyInput = {
  isSignedIn: boolean;
  isOwner: boolean;
  planTier: PlanTier;
  guestUsesUsed: number;
  guestMaxUses?: number;
  model?: string | null;
  feature?: string | null;
};

export type AccessPolicyDecision =
  | { allowed: true }
  | {
      allowed: false;
      code: "PRO_REQUIRED" | "GUEST_LIMIT_REACHED";
      status: 403;
      message: string;
      requiresSignIn: boolean;
      requiresUpgrade: boolean;
    };

export function isProModel(model?: string | null): boolean {
  if (!model) return false;
  return (PRO_MODELS as readonly string[]).includes(model);
}

export function isUltraModel(model?: string | null): boolean {
  if (!model) return false;
  return (ULTRA_MODELS as readonly string[]).includes(model);
}

export function isPaidModel(model?: string | null): boolean {
  return isProModel(model) || isUltraModel(model);
}

export function isProFeature(feature?: string | null): boolean {
  if (!feature) return false;
  return (PRO_FEATURES as readonly string[]).includes(feature);
}

export function isUltraFeature(feature?: string | null): boolean {
  if (!feature) return false;
  return (ULTRA_FEATURES as readonly string[]).includes(feature);
}

export function isPaidFeature(feature?: string | null): boolean {
  return isProFeature(feature) || isUltraFeature(feature);
}

export function getRemainingGuestUses(
  usesUsed: number,
  maxUses = GUEST_MAX_USES
): number {
  const safeUsed = Number.isFinite(usesUsed) ? Math.max(0, Math.floor(usesUsed)) : 0;
  return Math.max(0, maxUses - safeUsed);
}

export function getDailyTokensForPlan(planTier: PlanTier): number {
  if (planTier === "owner") return Number.POSITIVE_INFINITY;
  if (planTier === "ultra") return ULTRA_DAILY_TOKENS;
  if (planTier === "pro") return PRO_DAILY_TOKENS;
  if (planTier === "free") return FREE_DAILY_TOKENS;
  return 0;
}

export function resolvePlanTier(params: {
  isSignedIn: boolean;
  isOwner: boolean;
  hasActivePro?: boolean;
  paidTier?: PaidPlanTier | null;
}): PlanTier {
  if (!params.isSignedIn) return "guest";
  if (params.isOwner) return "owner";
  if (params.paidTier === "ultra") return "ultra";
  if (params.paidTier === "pro" || params.hasActivePro) return "pro";
  return "free";
}

export function evaluateAccessPolicy(
  input: AccessPolicyInput
): AccessPolicyDecision {
  const isOwnerOrUltra =
    input.isOwner ||
    input.planTier === "owner" ||
    input.planTier === "ultra";

  const isProTier = input.planTier === "pro";
  const hasProOrHigher = isOwnerOrUltra || isProTier;

  if (isUltraFeature(input.feature)) {
    if (!isOwnerOrUltra) {
      return {
        allowed: false,
        code: "PRO_REQUIRED",
        status: 403,
        message: "Agent Mode is an Ultra feature. Upgrade to Lexed Ultra to unlock autonomous multi-step browsing and VM playtesting.",
        requiresSignIn: !input.isSignedIn,
        requiresUpgrade: true,
      };
    }
  }

  if (isProFeature(input.feature)) {
    if (!hasProOrHigher) {
      const featureLabel = input.feature === "code" ? "Lexed Code" : "This feature";
      return {
        allowed: false,
        code: "PRO_REQUIRED",
        status: 403,
        message: `${featureLabel} is a Pro feature. Upgrade to Lexed Pro or Ultra to unlock.`,
        requiresSignIn: !input.isSignedIn,
        requiresUpgrade: true,
      };
    }
  }

  if (isUltraModel(input.model)) {
    if (!isOwnerOrUltra) {
      return {
        allowed: false,
        code: "PRO_REQUIRED",
        status: 403,
        message: `${input.model} is an Ultra model. Upgrade to Lexed Ultra to unlock ${input.model}.`,
        requiresSignIn: !input.isSignedIn,
        requiresUpgrade: true,
      };
    }
  }

  if (isProModel(input.model)) {
    if (!hasProOrHigher) {
      return {
        allowed: false,
        code: "PRO_REQUIRED",
        status: 403,
        message: `${input.model} is a Pro model. Upgrade to Lexed Pro or Ultra to unlock ${input.model}.`,
        requiresSignIn: !input.isSignedIn,
        requiresUpgrade: true,
      };
    }
  }

  if (
    input.isOwner ||
    input.planTier === "owner" ||
    input.planTier === "pro" ||
    input.planTier === "ultra"
  ) {
    return { allowed: true };
  }

  if (!input.isSignedIn) {
    const maxUses = input.guestMaxUses ?? GUEST_MAX_USES;
    if (input.guestUsesUsed >= maxUses) {
      return {
        allowed: false,
        code: "GUEST_LIMIT_REACHED",
        status: 403,
        message: `You've used all ${maxUses} free guest uses. Sign in to keep going with ${FREE_DAILY_TOKENS} daily tokens.`,
        requiresSignIn: true,
        requiresUpgrade: false,
      };
    }
  }

  return { allowed: true };
}
