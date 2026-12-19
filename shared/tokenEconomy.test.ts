import assert from "node:assert/strict";
import test from "node:test";
import {
  TOKEN_TOPUP_PRESETS,
  calculateTokenPackPriceCents,
  calculateTurnTokenCost,
  clampTopUpTokens,
  computeUsageSnapshot,
  consumeFromTokenBuckets,
} from "./tokenEconomy";
import {
  BUILTIN_SKILLS,
  filterSkillSuggestions,
  matchLeadingSkillTrigger,
} from "./skills";
import { LEXED_CORE_VOICES, getNextRotatedVoice } from "./voices";

test("token top-up pricing clamps 10,000 to 1,000,000 and discounts cleanly with volume", () => {
  assert.equal(clampTopUpTokens(500), 10_000);
  assert.equal(clampTopUpTokens(2_500_000), 1_000_000);
  assert.equal(calculateTokenPackPriceCents(10_000), 200);
  assert.equal(calculateTokenPackPriceCents(50_000), 800);
  assert.equal(calculateTokenPackPriceCents(150_000), 2000);
  assert.equal(calculateTokenPackPriceCents(500_000), 5000);
  assert.equal(calculateTokenPackPriceCents(1_000_000), 8500);

  const unitAt10k = calculateTokenPackPriceCents(10_000) / 10_000;
  const unitAt1M = calculateTokenPackPriceCents(1_000_000) / 1_000_000;
  assert.ok(unitAt1M < unitAt10k);
  assert.equal(TOKEN_TOPUP_PRESETS.length, 5);
});

test("weighted token burning reflects model weight, thinking depth, feature, and media", () => {
  const lightChat = calculateTurnTokenCost({
    model: "Maer 3.6",
    thinking: "Low",
    feature: "chat",
  });
  const heavyAgent = calculateTurnTokenCost({
    model: "Nore 5.2",
    thinking: "Extreme",
    feature: "agent",
    attachmentCount: 2,
    imageAttachmentCount: 1,
    toolSteps: 4,
  });
  assert.ok(lightChat.total < heavyAgent.total);
  assert.equal(lightChat.total, 1);
  assert.ok(heavyAgent.total >= 40);
});

test("bucket spending consumes daily allowance first and preserves purchased tokens", () => {
  const spend = consumeFromTokenBuckets({
    amount: 30,
    dailyRemaining: 10,
    purchasedTokens: 10_000,
  });
  assert.equal(spend.ok, true);
  if (spend.ok) {
    assert.equal(spend.chargedFromDaily, 10);
    assert.equal(spend.chargedFromPurchased, 20);
    assert.equal(spend.nextDailyRemaining, 0);
    assert.equal(spend.nextPurchasedTokens, 9980);
  }

  const insufficient = consumeFromTokenBuckets({
    amount: 50,
    dailyRemaining: 10,
    purchasedTokens: 10,
  });
  assert.equal(insufficient.ok, false);
});

test("usage snapshot calculates daily and weekly percentages accurately", () => {
  const snap = computeUsageSnapshot({
    planTier: "free",
    dailyRemaining: 250,
    dailyLimit: 500,
    weeklyUsed: 1750,
    purchasedTokens: 10_000,
  });
  assert.equal(snap.dailyUsed, 250);
  assert.equal(snap.dailyPercentUsed, 50);
  assert.equal(snap.dailyPercentRemaining, 50);
  assert.equal(snap.weeklyLimit, 3500);
  assert.equal(snap.weeklyPercentUsed, 50);
  assert.equal(snap.weeklyPercentRemaining, 50);
  assert.equal(snap.totalAvailable, 10_250);
});

test("slash skill matching handles multi-word skills like /email buddy and /excel", () => {
  const emailMatch = matchLeadingSkillTrigger("/email buddy draft a note to Alex", BUILTIN_SKILLS);
  assert.ok(emailMatch);
  assert.equal(emailMatch.skill.name, "Email Buddy");
  assert.equal(emailMatch.remainder, "draft a note to Alex");

  const excelMatch = matchLeadingSkillTrigger("/excel ", BUILTIN_SKILLS);
  assert.ok(excelMatch);
  assert.equal(excelMatch.skill.name, "Excel");
  assert.equal(excelMatch.remainder, "");

  assert.equal(filterSkillSuggestions("/ex", BUILTIN_SKILLS)[0]?.name, "Excel");
});

test("voice rotation keeps Atlas and cycles across Feminine British, Masculine Deep, and Male Energetic", () => {
  assert.equal(LEXED_CORE_VOICES[0].name, "Atlas");
  const v2 = getNextRotatedVoice("troy");
  const v3 = getNextRotatedVoice(v2.id);
  const v4 = getNextRotatedVoice(v3.id);
  assert.match(v2.tone, /Feminine British/i);
  assert.match(v3.tone, /Masculine Deep/i);
  assert.match(v4.tone, /Male Energetic/i);
  assert.equal(getNextRotatedVoice(v4.id).id, "troy");
});
