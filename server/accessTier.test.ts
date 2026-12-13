import assert from "node:assert/strict";
import test from "node:test";
import {
  evaluateAccessPolicy,
  FREE_DAILY_TOKENS,
  getDailyTokensForPlan,
  getRemainingGuestUses,
  GUEST_MAX_USES,
  isProFeature,
  isProModel,
  PRO_DAILY_TOKENS,
  PRO_PRICE_USD_CENTS,
  resolvePlanTier,
  ULTRA_DAILY_TOKENS,
  ULTRA_PRICE_USD_CENTS,
} from "../shared/accessTier";

test("Identifies Pro models, Lexed Code, and updated Pro/Ultra token quotas accurately", () => {
  assert.equal(isProModel("Jaer 4.8"), true);
  assert.equal(isProModel("Nore 5.1"), true);
  assert.equal(isProModel("Nore 5.2"), true);
  assert.equal(isProModel("Soka 5.5"), false);
  assert.equal(isProModel("Jaer 4.5"), false);
  assert.equal(isProModel("Maer 3.6"), false);
  assert.equal(isProModel("Maer 4.3"), false);

  assert.equal(isProFeature("code"), true);
  assert.equal(isProFeature("research"), false);
  assert.equal(isProFeature("chat"), false);

  assert.equal(FREE_DAILY_TOKENS, 500);
  assert.ok(PRO_DAILY_TOKENS >= 6000);
  assert.equal(PRO_PRICE_USD_CENTS, 2000);
  assert.equal(ULTRA_DAILY_TOKENS, 18000);
  assert.equal(ULTRA_PRICE_USD_CENTS, 5000);

  assert.equal(getDailyTokensForPlan("guest"), 0);
  assert.equal(getDailyTokensForPlan("free"), 500);
  assert.equal(getDailyTokensForPlan("pro"), PRO_DAILY_TOKENS);
  assert.equal(getDailyTokensForPlan("ultra"), 18000);
  assert.equal(getDailyTokensForPlan("owner"), Number.POSITIVE_INFINITY);
});

test("Enforces 5 free uses for unsigned guests while blocking Pro models and Lexed Code", () => {
  assert.equal(GUEST_MAX_USES, 5);
  assert.equal(getRemainingGuestUses(0), 5);
  assert.equal(getRemainingGuestUses(4), 1);
  assert.equal(getRemainingGuestUses(7), 0);

  const okTurn = evaluateAccessPolicy({
    isSignedIn: false,
    isOwner: false,
    planTier: "guest",
    guestUsesUsed: 4,
    model: "Soka 5.5",
    feature: "chat",
  });
  assert.equal(okTurn.allowed, true);

  const blockedAfter5 = evaluateAccessPolicy({
    isSignedIn: false,
    isOwner: false,
    planTier: "guest",
    guestUsesUsed: 5,
    model: "Soka 5.5",
    feature: "chat",
  });
  assert.equal(blockedAfter5.allowed, false);
  if (!blockedAfter5.allowed) {
    assert.equal(blockedAfter5.code, "GUEST_LIMIT_REACHED");
    assert.equal(blockedAfter5.requiresSignIn, true);
  }

  const blockedProModel = evaluateAccessPolicy({
    isSignedIn: false,
    isOwner: false,
    planTier: "guest",
    guestUsesUsed: 0,
    model: "Jaer 4.8",
    feature: "chat",
  });
  assert.equal(blockedProModel.allowed, false);
  if (!blockedProModel.allowed) {
    assert.equal(blockedProModel.code, "PRO_REQUIRED");
    assert.equal(blockedProModel.requiresUpgrade, true);
  }

  const blockedCode = evaluateAccessPolicy({
    isSignedIn: true,
    isOwner: false,
    planTier: "free",
    guestUsesUsed: 0,
    model: "Soka 5.5",
    feature: "code",
  });
  assert.equal(blockedCode.allowed, false);
  if (!blockedCode.allowed) {
    assert.equal(blockedCode.code, "PRO_REQUIRED");
  }
});

test("Pro, Ultra, and owner tiers resolve correctly and unlock Pro models and Lexed Code", () => {
  assert.equal(resolvePlanTier({ isSignedIn: false, isOwner: false, paidTier: "ultra" }), "guest");
  assert.equal(resolvePlanTier({ isSignedIn: true, isOwner: false, hasActivePro: false }), "free");
  assert.equal(resolvePlanTier({ isSignedIn: true, isOwner: false, paidTier: "pro" }), "pro");
  assert.equal(resolvePlanTier({ isSignedIn: true, isOwner: false, paidTier: "ultra" }), "ultra");
  assert.equal(resolvePlanTier({ isSignedIn: true, isOwner: true, paidTier: "free" as unknown as null }), "owner");

  for (const tier of ["pro", "ultra"] as const) {
    for (const proModel of ["Jaer 4.8", "Nore 5.1", "Nore 5.2"]) {
      assert.equal(
        evaluateAccessPolicy({
          isSignedIn: true,
          isOwner: false,
          planTier: tier,
          guestUsesUsed: 0,
          model: proModel,
          feature: "code",
        }).allowed,
        true
      );
    }
  }
});
