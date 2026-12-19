import type { Request, Response } from "express";
import type { User } from "../drizzle/schema";
import {
  evaluateAccessPolicy,
  FREE_DAILY_TOKENS,
  getDailyTokensForPlan,
  GUEST_MAX_USES,
  resolvePlanTier,
  type PlanTier,
} from "../shared/accessTier";
import { isOwnerEmail } from "./_core/owner";
import { sdk } from "./_core/sdk";
import {
  consumeGuestUse,
  consumeTokens,
  getGuestUsesUsed,
  getUserPlanStatus,
  refundGuestUse,
  refundTokens,
} from "./db";
import { resolveOrIssueGuestKey } from "./guest-session";

export type CallerAccessContext = {
  user: User | null;
  actor: User;
  isSignedIn: boolean;
  isOwner: boolean;
  planTier: PlanTier;
  hasPro: boolean;
  hasUltra: boolean;
  dailyQuota: number;
  guestKey: string | null;
  guestUsesUsed: number;
};

export type AccessGrantResult =
  | {
      allowed: true;
      access: CallerAccessContext;
      balance: number | null;
      guestUsesRemaining: number | null;
      refund: () => Promise<void>;
    }
  | {
      allowed: false;
    };

export async function inspectCallerAccess(
  req: Request,
  res?: Response,
  options?: { issueCookie?: boolean }
): Promise<CallerAccessContext> {
  const authenticated = await sdk.authenticateRequest(req).catch(() => null);
  if (authenticated) {
    const isOwner = isOwnerEmail(authenticated.email);
    const plan = await getUserPlanStatus(authenticated.id, isOwner);
    const planTier = resolvePlanTier({
      isSignedIn: true,
      isOwner,
      hasActivePro: plan.isPro,
      paidTier:
        plan.planTier === "ultra"
          ? "ultra"
          : plan.planTier === "pro"
            ? "pro"
            : null,
    });
    const hasPro =
      planTier === "owner" || planTier === "pro" || planTier === "ultra";
    const hasUltra = planTier === "owner" || planTier === "ultra";
    return {
      user: authenticated,
      actor: authenticated,
      isSignedIn: true,
      isOwner,
      planTier,
      hasPro,
      hasUltra,
      dailyQuota: getDailyTokensForPlan(planTier),
      guestKey: null,
      guestUsesUsed: 0,
    };
  }

  const guestKey = await resolveOrIssueGuestKey(req, res, {
    issueCookie: Boolean(options?.issueCookie),
  });
  const actor = await sdk.getOrCreateGuestUser(req, res);
  const guestUsesUsed = await getGuestUsesUsed(guestKey);
  return {
    user: null,
    actor,
    isSignedIn: false,
    isOwner: false,
    planTier: "guest",
    hasPro: false,
    hasUltra: false,
    dailyQuota: 0,
    guestKey,
    guestUsesUsed,
  };
}

export async function enforceAndConsumeAccess(
  req: Request,
  res: Response,
  options: {
    model?: string | null;
    feature?: string | null;
    tokenCost: number;
    insufficientTokensMessage?: string;
  }
): Promise<AccessGrantResult> {
  const access = await inspectCallerAccess(req, res);
  const decision = evaluateAccessPolicy({
    isSignedIn: access.isSignedIn,
    isOwner: access.isOwner,
    planTier: access.planTier,
    guestUsesUsed: access.guestUsesUsed,
    guestMaxUses: GUEST_MAX_USES,
    model: options.model,
    feature: options.feature,
  });

  if (!decision.allowed) {
    res.status(decision.status).json({
      code: decision.code,
      message: decision.message,
      requiresSignIn: decision.requiresSignIn,
      requiresUpgrade: decision.requiresUpgrade,
    });
    return { allowed: false };
  }

  if (!access.isSignedIn && access.guestKey) {
    const guestDebit = await consumeGuestUse(access.guestKey, GUEST_MAX_USES);
    if (!guestDebit.allowed) {
      res.status(403).json({
        code: "GUEST_LIMIT_REACHED",
        message: `You've used all ${GUEST_MAX_USES} free guest uses. Sign in to keep going with ${FREE_DAILY_TOKENS} daily tokens.`,
        requiresSignIn: true,
        requiresUpgrade: false,
      });
      return { allowed: false };
    }
    const guestKey = access.guestKey;
    return {
      allowed: true,
      access: { ...access, guestUsesUsed: guestDebit.usesUsed },
      balance: null,
      guestUsesRemaining: guestDebit.usesRemaining,
      refund: async () => {
        await refundGuestUse(guestKey).catch(() => undefined);
      },
    };
  }

  const debit = await consumeTokens(
    access.actor.id,
    options.tokenCost,
    access.isOwner
  );
  if (!debit) {
    res.status(403).json({
      code: "INSUFFICIENT_TOKENS",
      message:
        options.insufficientTokensMessage ||
        `Not enough tokens. You need ${options.tokenCost} tokens.`,
    });
    return { allowed: false };
  }

  return {
    allowed: true,
    access,
    balance: access.isOwner ? null : debit.balance,
    guestUsesRemaining: null,
    refund: async () => {
      await refundTokens(access.actor.id, options.tokenCost, access.isOwner).catch(
        () => undefined
      );
    },
  };
}
