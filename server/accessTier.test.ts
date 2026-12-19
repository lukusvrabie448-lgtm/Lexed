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
  isUltraFeature,
  isUltraModel,
  PRO_DAILY_TOKENS,
  PRO_PRICE_USD_CENTS,
  resolvePlanTier,
  ULTRA_DAILY_TOKENS,
  ULTRA_PRICE_USD_CENTS,
} from "../shared/accessTier";

test("Identifies Pro models (Jaer 4.5, Jaer 4.8, Maer 4.3), Ultra models (Nore 5.1, Nore 5.2), Lexed Code, Agent Mode, and token quotas accurately", () => {
  assert.equal(isProModel("Jaer 4.5"), true);
  assert.equal(isProModel("Jaer 4.8"), true);
  assert.equal(isProModel("Maer 4.3"), true);
  assert.equal(isProModel("Nore 5.1"), false);
  assert.equal(isProModel("Nore 5.2"), false);
  assert.equal(isProModel("Soka 5.5"), false);
  assert.equal(isProModel("Maer 3.6"), false);

  assert.equal(isUltraModel("Nore 5.1"), true);
  assert.equal(isUltraModel("Nore 5.2"), true);
  assert.equal(isUltraModel("Jaer 4.5"), false);
  assert.equal(isUltraModel("Jaer 4.8"), false);
  assert.equal(isUltraModel("Maer 4.3"), false);

  assert.equal(isProFeature("code"), true);
  assert.equal(isProFeature("agent"), false);
  assert.equal(isProFeature("research"), false);
  assert.equal(isProFeature("chat"), false);

  assert.equal(isUltraFeature("agent"), true);
  assert.equal(isUltraFeature("code"), false);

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

test("Enforces 5 free uses for unsigned guests while blocking Pro/Ultra models and tools", () => {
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
    model: "Jaer 4.5",
    feature: "chat",
  });
  assert.equal(blockedProModel.allowed, false);
  if (!blockedProModel.allowed) {
    assert.equal(blockedProModel.code, "PRO_REQUIRED");
    assert.equal(blockedProModel.requiresUpgrade, true);
  }

  const blockedUltraModel = evaluateAccessPolicy({
    isSignedIn: false,
    isOwner: false,
    planTier: "guest",
    guestUsesUsed: 0,
    model: "Nore 5.1",
    feature: "chat",
  });
  assert.equal(blockedUltraModel.allowed, false);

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

  const blockedAgent = evaluateAccessPolicy({
    isSignedIn: true,
    isOwner: false,
    planTier: "free",
    guestUsesUsed: 0,
    model: "Soka 5.5",
    feature: "agent",
  });
  assert.equal(blockedAgent.allowed, false);
  if (!blockedAgent.allowed) {
    assert.equal(blockedAgent.code, "PRO_REQUIRED");
  }
});

test("Pro unlocks Jaer 4.5, Jaer 4.8, Maer 4.3, and Lexed Code, but blocks Nore 5.1, Nore 5.2, and Agent Mode", () => {
  assert.equal(resolvePlanTier({ isSignedIn: false, isOwner: false, paidTier: "ultra" }), "guest");
  assert.equal(resolvePlanTier({ isSignedIn: true, isOwner: false, hasActivePro: false }), "free");
  assert.equal(resolvePlanTier({ isSignedIn: true, isOwner: false, paidTier: "pro" }), "pro");
  assert.equal(resolvePlanTier({ isSignedIn: true, isOwner: false, paidTier: "ultra" }), "ultra");
  assert.equal(resolvePlanTier({ isSignedIn: true, isOwner: true, paidTier: "free" as unknown as null }), "owner");

  // Pro tier unlocks Jaer 4.5, Jaer 4.8, Maer 4.3, and code
  for (const proModel of ["Jaer 4.5", "Jaer 4.8", "Maer 4.3"]) {
    assert.equal(
      evaluateAccessPolicy({
        isSignedIn: true,
        isOwner: false,
        planTier: "pro",
        guestUsesUsed: 0,
        model: proModel,
        feature: "code",
      }).allowed,
      true
    );
  }

  // Pro tier is BLOCKED from Ultra models and Agent Mode
  for (const ultraModel of ["Nore 5.1", "Nore 5.2"]) {
    const dec = evaluateAccessPolicy({
      isSignedIn: true,
      isOwner: false,
      planTier: "pro",
      guestUsesUsed: 0,
      model: ultraModel,
      feature: "chat",
    });
    assert.equal(dec.allowed, false);
  }

  const proAgent = evaluateAccessPolicy({
    isSignedIn: true,
    isOwner: false,
    planTier: "pro",
    guestUsesUsed: 0,
    model: "Jaer 4.5",
    feature: "agent",
  });
  assert.equal(proAgent.allowed, false);

  // Ultra tier unlocks everything (Pro models, Ultra models, code, agent)
  for (const allModel of ["Jaer 4.5", "Jaer 4.8", "Maer 4.3", "Nore 5.1", "Nore 5.2"]) {
    assert.equal(
      evaluateAccessPolicy({
        isSignedIn: true,
        isOwner: false,
        planTier: "ultra",
        guestUsesUsed: 0,
        model: allModel,
        feature: "agent",
      }).allowed,
      true
    );
  }

  // Owner tier unlocks everything
  assert.equal(
    evaluateAccessPolicy({
      isSignedIn: true,
      isOwner: true,
      planTier: "owner",
      guestUsesUsed: 0,
      model: "Nore 5.2",
      feature: "agent",
    }).allowed,
    true
  );
});
