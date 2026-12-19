import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import {
  createEmailOpenId,
  generateResetToken,
  hashPassword,
  hashResetToken,
  isAllowedAuthOrigin,
  isValidEmail,
  maskEmail,
  normalizeEmail,
  validateResetPasswordInput,
  verifyPassword,
} from "./_core/emailAuth";
import { buildPasswordResetEmailContent, resolveMailFrom } from "./_core/mailer";
import * as db from "./db";

test("normalizeEmail and isValidEmail handle edge cases", () => {
  assert.equal(normalizeEmail("  User@Example.COM "), "user@example.com");
  assert.equal(normalizeEmail(null), "");
  assert.equal(normalizeEmail(123), "");
  assert.equal(isValidEmail("user@example.com"), true);
  assert.equal(isValidEmail("not-an-email"), false);
  assert.equal(isValidEmail("a@b"), false);
  assert.equal(isValidEmail(""), false);
});

test("createEmailOpenId is deterministic and case-insensitive", () => {
  const idA = createEmailOpenId("Test.User@Example.com");
  const idB = createEmailOpenId(" test.user@example.com ");
  const idC = createEmailOpenId("other@example.com");
  assert.match(idA, /^email:[0-9a-f]{32}$/);
  assert.equal(idA, idB);
  assert.notEqual(idA, idC);
});

test("hashPassword and verifyPassword use salted scrypt safely", async () => {
  const h1 = await hashPassword("SuperSecret123!");
  const h2 = await hashPassword("SuperSecret123!");
  assert.match(h1, /^scrypt\$[0-9a-f]{32}\$[0-9a-f]{128}$/);
  assert.notEqual(h1, h2, "each hash should have a unique random salt");
  assert.equal(await verifyPassword("SuperSecret123!", h1), true);
  assert.equal(await verifyPassword("WrongPassword!", h1), false);
  assert.equal(await verifyPassword("SuperSecret123!", "invalid-hash"), false);
  assert.equal(await verifyPassword("SuperSecret123!", "scrypt$bad$nothex"), false);
});

test("reset tokens are high-entropy and hashed deterministically", () => {
  const t1 = generateResetToken();
  const t2 = generateResetToken();
  assert.ok(t1.length >= 43);
  assert.match(t1, /^[A-Za-z0-9_-]+$/);
  assert.notEqual(t1, t2);
  const hashA = hashResetToken(t1);
  const hashB = hashResetToken(t1);
  assert.equal(hashA, hashB);
  assert.match(hashA, /^[0-9a-f]{64}$/);
  assert.notEqual(hashA, t1);
});

test("maskEmail obscures local part while keeping domain", () => {
  assert.equal(maskEmail("alice@example.com"), "al***@example.com");
  assert.equal(maskEmail("ab@example.com"), "ab**@example.com");
  assert.equal(maskEmail("a@example.com"), "a**@example.com");
  assert.equal(maskEmail("broken"), "***");
});

test("isAllowedAuthOrigin enforces same-origin and blocks cross-site", () => {
  assert.equal(
    isAllowedAuthOrigin({
      headers: {
        host: "lexed.example.com",
        origin: "https://lexed.example.com",
        "sec-fetch-site": "same-origin",
      },
    }),
    true
  );
  assert.equal(
    isAllowedAuthOrigin({
      headers: {
        host: "lexed.example.com",
        origin: "https://evil.example.net",
      },
    }),
    false
  );
  assert.equal(
    isAllowedAuthOrigin({
      headers: {
        host: "lexed.example.com",
        "sec-fetch-site": "cross-site",
      },
    }),
    false
  );
  assert.equal(
    isAllowedAuthOrigin({
      headers: {
        host: "localhost:3000",
        "x-forwarded-host": "app.lexed.ai",
        origin: "https://app.lexed.ai",
      },
    }),
    true
  );
  assert.equal(
    isAllowedAuthOrigin({
      headers: {
        host: "localhost:3000",
        origin: "not-a-url",
      },
    }),
    false
  );
});

test("validateResetPasswordInput checks token format and password length", () => {
  const validToken = generateResetToken();
  const ok = validateResetPasswordInput({ token: validToken, password: "NewPassword1!" });
  assert.equal(ok.ok, true);

  const badToken = validateResetPasswordInput({ token: "short", password: "NewPassword1!" });
  assert.equal(badToken.ok, false);
  if (!badToken.ok) assert.equal(badToken.code, "auth/invalid-reset-token");

  const weakPw = validateResetPasswordInput({ token: validToken, password: "123" });
  assert.equal(weakPw.ok, false);
  if (!weakPw.ok) assert.equal(weakPw.code, "auth/weak-password");
});

test("buildPasswordResetEmailContent escapes HTML and includes reset link", () => {
  const url = "https://lexed.example.com/reset-password?token=abc_123&next=<script>";
  const content = buildPasswordResetEmailContent({
    recipientName: '<img src=x onerror="alert(1)">',
    resetUrl: url,
    expiresMinutes: 30,
  });
  assert.equal(content.subject, "Reset your Lexed password");
  assert.ok(content.text.includes(url));
  assert.ok(content.text.includes("30 minutes"));
  assert.ok(!content.html.includes("<img src=x"));
  assert.ok(!content.html.includes("<script>"));
  assert.ok(content.html.includes("&lt;img src=x onerror=&quot;alert(1)&quot;&gt;"));
});

test("resolveMailFrom defaults to onboarding@resend.dev for Resend when MAIL_FROM is unset", () => {
  const previous = process.env.MAIL_FROM;
  delete process.env.MAIL_FROM;
  try {
    assert.equal(resolveMailFrom("resend"), "Lexed <onboarding@resend.dev>");
    process.env.MAIL_FROM = "Lexed Support <support@example.com>";
    assert.equal(resolveMailFrom("resend"), "Lexed Support <support@example.com>");
  } finally {
    if (previous === undefined) delete process.env.MAIL_FROM;
    else process.env.MAIL_FROM = previous;
  }
});

test("database email credentials and single-use reset tokens behave properly", async () => {
  const testEmail = `unit-test-${Date.now()}@example.test`;
  const testOpenId = createEmailOpenId(testEmail);
  const storePath = path.resolve(process.cwd(), ".lexed-data", "store.json");
  const hadStore = fs.existsSync(storePath);

  try {
    await db.upsertUser({
      openId: testOpenId,
      name: "Unit Test User",
      email: testEmail,
      loginMethod: "email",
      role: "user",
      lastSignedIn: new Date(),
    });

    const user = await db.getUserByEmail(testEmail.toUpperCase());
    assert.ok(user, "getUserByEmail should find user case-insensitively");
    assert.equal(user.email, testEmail);

    const pwHash = await hashPassword("InitialPass1!");
    await db.upsertEmailCredential({
      userId: user.id,
      email: testEmail,
      passwordHash: pwHash,
    });

    const cred = await db.getEmailCredentialByEmail(testEmail);
    assert.ok(cred);
    assert.equal(cred.userId, user.id);
    assert.equal(await verifyPassword("InitialPass1!", cred.passwordHash), true);

    const token1 = generateResetToken();
    const hash1 = hashResetToken(token1);
    const token2 = generateResetToken();
    const hash2 = hashResetToken(token2);
    const expiresAt = new Date(Date.now() + 30 * 60 * 1000);

    await db.createPasswordResetToken({
      userId: user.id,
      email: testEmail,
      tokenHash: hash1,
      expiresAt,
    });
    assert.ok(await db.findActivePasswordResetToken(hash1));

    // Creating a newer token invalidates prior unused tokens for the same user
    await db.createPasswordResetToken({
      userId: user.id,
      email: testEmail,
      tokenHash: hash2,
      expiresAt,
    });
    assert.equal(await db.findActivePasswordResetToken(hash1), undefined);
    assert.ok(await db.findActivePasswordResetToken(hash2));

    // Consuming token2 succeeds once and fails on replay
    const consumed = await db.consumePasswordResetToken(hash2);
    assert.ok(consumed);
    assert.equal(consumed.email, testEmail);
    assert.equal(await db.findActivePasswordResetToken(hash2), undefined);
    assert.equal(await db.consumePasswordResetToken(hash2), undefined);
  } finally {
    if (fs.existsSync(storePath)) {
      if (!hadStore) {
        fs.unlinkSync(storePath);
      } else {
        const raw = JSON.parse(fs.readFileSync(storePath, "utf8")) as {
          users?: Array<{ id: number; openId?: string; email?: string | null }>;
          emailCredentials?: Array<{ userId: number; email: string }>;
          passwordResetTokens?: Array<{ userId: number; email: string }>;
        };
        const removedIds = new Set(
          (raw.users ?? [])
            .filter(u => u.openId === testOpenId || u.email === testEmail)
            .map(u => u.id)
        );
        raw.users = (raw.users ?? []).filter(
          u => u.openId !== testOpenId && u.email !== testEmail
        );
        raw.emailCredentials = (raw.emailCredentials ?? []).filter(
          c => !removedIds.has(c.userId) && c.email !== testEmail
        );
        raw.passwordResetTokens = (raw.passwordResetTokens ?? []).filter(
          t => !removedIds.has(t.userId) && t.email !== testEmail
        );
        fs.writeFileSync(storePath, JSON.stringify(raw, null, 2), "utf8");
      }
    }
  }
});
