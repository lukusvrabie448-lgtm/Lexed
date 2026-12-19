import assert from "node:assert/strict";
import test from "node:test";
import {
  PRO_FEATURES,
  ULTRA_FEATURES,
  evaluateAccessPolicy,
  isProFeature,
  isUltraFeature,
  resolvePlanTier,
} from "./accessTier";
import { sanitizeCardSubmissionToSafeMetadata } from "./paymentMethods";
import {
  buildPendingActionPreview,
  isExternalWriteAction,
} from "../server/action-confirmation";
import {
  sealUserVaultPayload,
  unsealUserVaultPayload,
} from "../server/sealed-vault";

test("Agent Mode is an Ultra feature and Lexed Code is a Pro feature", () => {
  assert.ok((ULTRA_FEATURES as readonly string[]).includes("agent"));
  assert.ok((PRO_FEATURES as readonly string[]).includes("code"));
  assert.equal(isUltraFeature("agent"), true);
  assert.equal(isProFeature("code"), true);

  const guestAgent = evaluateAccessPolicy({
    isSignedIn: false,
    isOwner: false,
    planTier: "guest",
    guestUsesUsed: 0,
    feature: "agent",
  });
  assert.equal(guestAgent.allowed, false);
  if (!guestAgent.allowed) {
    assert.equal(guestAgent.code, "PRO_REQUIRED");
  }

  const freeAgent = evaluateAccessPolicy({
    isSignedIn: true,
    isOwner: false,
    planTier: "free",
    guestUsesUsed: 0,
    feature: "agent",
  });
  assert.equal(freeAgent.allowed, false);

  const proAgent = evaluateAccessPolicy({
    isSignedIn: true,
    isOwner: false,
    planTier: resolvePlanTier({ isSignedIn: true, isOwner: false, paidTier: "pro" }),
    guestUsesUsed: 0,
    feature: "agent",
  });
  assert.equal(proAgent.allowed, false);

  const ultraAgent = evaluateAccessPolicy({
    isSignedIn: true,
    isOwner: false,
    planTier: resolvePlanTier({ isSignedIn: true, isOwner: false, paidTier: "ultra" }),
    guestUsesUsed: 0,
    feature: "agent",
  });
  assert.equal(ultraAgent.allowed, true);

  const proCode = evaluateAccessPolicy({
    isSignedIn: true,
    isOwner: false,
    planTier: resolvePlanTier({ isSignedIn: true, isOwner: false, paidTier: "pro" }),
    guestUsesUsed: 0,
    feature: "code",
  });
  assert.equal(proCode.allowed, true);
});

test("card sanitization keeps only brand, last4, expiry, holderName and rejects invalid cards", () => {
  const valid = sanitizeCardSubmissionToSafeMetadata(
    {
      holderName: "Alex Rivera",
      cardNumber: "4111 1111 1111 1111",
      expiry: "12/30",
    },
    new Date("2026-06-01T00:00:00Z")
  );
  assert.equal(valid.ok, true);
  if (valid.ok) {
    assert.equal(valid.data.brand, "visa");
    assert.equal(valid.data.last4, "1111");
    assert.deepEqual(Object.keys(valid.data).sort(), [
      "brand",
      "expMonth",
      "expYear",
      "holderName",
      "last4",
    ]);
  }

  const expired = sanitizeCardSubmissionToSafeMetadata(
    {
      holderName: "Alex Rivera",
      cardNumber: "4111 1111 1111 1111",
      expiry: "01/24",
    },
    new Date("2026-06-01T00:00:00Z")
  );
  assert.equal(expired.ok, false);
});

test("external write actions require confirmation while read-only lookups pass through", () => {
  assert.equal(isExternalWriteAction("lexed_conn_GMAIL_PREPARE_EMAIL"), true);
  assert.equal(isExternalWriteAction("lexed_conn_SOCIAL_PREPARE_POST_INSTAGRAM"), true);
  assert.equal(isExternalWriteAction("mcp_1_create_ticket"), true);
  assert.equal(isExternalWriteAction("lexed_conn_GMAIL_SEARCH_CONTACTS"), false);
  assert.equal(isExternalWriteAction("mcp_1_search_records"), false);

  const preview = buildPendingActionPreview("lexed_conn_GMAIL_PREPARE_EMAIL", {
    recipient_email: "team@example.com",
    subject: "Quarterly Review",
    body: "Attached is the Q3 workbook.",
  });
  assert.equal(preview.toolkit, "gmail");
  assert.equal(preview.previewFields.length, 3);
  assert.equal(preview.previewFields[0]?.key, "to");
  assert.equal(preview.previewFields[1]?.key, "subject");
  assert.equal(preview.previewFields[2]?.key, "body");
});

test("AES-256-GCM sealed vault round-trips validly and rejects tampered or cross-user ciphertexts", () => {
  const sealed = sealUserVaultPayload("user_123", {
    version: 1,
    openId: "user_123",
    updatedAt: "2026-12-16T00:00:00.000Z",
    planTier: "pro",
    memories: ["Prefers concise tables"],
  });
  assert.ok(sealed.startsWith("v1."));

  const unsealed = unsealUserVaultPayload("user_123", sealed);
  assert.ok(unsealed);
  assert.equal(unsealed.planTier, "pro");
  assert.deepEqual(unsealed.memories, ["Prefers concise tables"]);

  // Wrong UID fails AAD verification
  assert.equal(unsealUserVaultPayload("other_user", sealed), null);

  // Tampered ciphertext fails GCM auth tag
  const tampered = sealed.slice(0, -4) + "AAAA";
  assert.equal(unsealUserVaultPayload("user_123", tampered), null);
});
