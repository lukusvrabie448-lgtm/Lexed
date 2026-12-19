import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Auth, UserRecord } from "firebase-admin/auth";
import {
  createFirebaseCustomTokenForGoogleUser,
  deriveGoogleFirebaseUid,
  findOrCreateGoogleFirebaseUser,
} from "./_core/firebaseAdmin";
import {
  DIRECT_GOOGLE_OAUTH_CLIENT_ID,
  buildDirectGoogleAuthorizeUrl,
  classifyGoogleTokenExchangeError,
  computePkceS256Challenge,
  createDirectOAuthStateJwt,
  getDirectGoogleOAuthCredentials,
  isAllowedCallbackRedirectUri,
  isFirebaseAdminIamUnavailableError,
  isValidPkceCodeVerifier,
  markDirectOAuthStateConsumed,
  resolveDirectGoogleOAuthCredentials,
  validateDirectGoogleIdTokenClaims,
  verifyDirectOAuthStateJwt,
} from "./_core/googleDirectAuth";

test("Direct Google OAuth client ID rejects auto-created Firebase and platform client IDs", () => {
  const prev = process.env.GOOGLE_CLIENT_ID;
  try {
    process.env.GOOGLE_CLIENT_ID =
      "194999751444-i2d1qti0546hupboufqn3s6gksg6t0p3.apps.googleusercontent.com";
    assert.equal(
      getDirectGoogleOAuthCredentials().clientId,
      DIRECT_GOOGLE_OAUTH_CLIENT_ID
    );

    process.env.GOOGLE_CLIENT_ID =
      "1001037572348-5litedhi0p0huorli5qi06nfp1j0ecem.apps.googleusercontent.com";
    assert.equal(
      getDirectGoogleOAuthCredentials().clientId,
      DIRECT_GOOGLE_OAUTH_CLIENT_ID
    );

    process.env.GOOGLE_CLIENT_ID = DIRECT_GOOGLE_OAUTH_CLIENT_ID;
    assert.equal(
      getDirectGoogleOAuthCredentials().clientId,
      DIRECT_GOOGLE_OAUTH_CLIENT_ID
    );
  } finally {
    if (prev === undefined) delete process.env.GOOGLE_CLIENT_ID;
    else process.env.GOOGLE_CLIENT_ID = prev;
  }
});

test("resolveDirectGoogleOAuthCredentials honors custom GOOGLE_CLIENT_* and LEXED_GOOGLE_OAUTH_* precedence and blocks mismatched container secrets", () => {
  const prevCwd = process.cwd();
  const prevEnv = {
    GOOGLE_CLIENT_ID: process.env.GOOGLE_CLIENT_ID,
    GOOGLE_CLIENT_SECRET: process.env.GOOGLE_CLIENT_SECRET,
    LEXED_GOOGLE_OAUTH_CLIENT_ID: process.env.LEXED_GOOGLE_OAUTH_CLIENT_ID,
    LEXED_GOOGLE_OAUTH_CLIENT_SECRET: process.env.LEXED_GOOGLE_OAUTH_CLIENT_SECRET,
  };
  const emptyDir = fs.mkdtempSync(path.join(os.tmpdir(), "lexed-oauth-test-"));

  try {
    process.chdir(emptyDir);
    delete process.env.LEXED_GOOGLE_OAUTH_CLIENT_ID;
    delete process.env.LEXED_GOOGLE_OAUTH_CLIENT_SECRET;

    // 1. Platform container ID + secret without .env must NOT pair DIRECT_GOOGLE_OAUTH_CLIENT_ID with platform secret
    process.env.GOOGLE_CLIENT_ID =
      "1001037572348-5litedhi0p0huorli5qi06nfp1j0ecem.apps.googleusercontent.com";
    process.env.GOOGLE_CLIENT_SECRET = "synthetic-platform-secret";
    const mismatched = resolveDirectGoogleOAuthCredentials();
    assert.equal(mismatched.clientId, DIRECT_GOOGLE_OAUTH_CLIENT_ID);
    assert.equal(mismatched.clientSecret, "");
    assert.equal(mismatched.rejectedEnvClientId, true);
    assert.ok(mismatched.configError);

    // 2. Explicit non-platform GOOGLE_CLIENT_ID + GOOGLE_CLIENT_SECRET are used together
    process.env.GOOGLE_CLIENT_ID =
      "999999999999-customclient.apps.googleusercontent.com";
    process.env.GOOGLE_CLIENT_SECRET = "synthetic-custom-secret";
    const googleEnv = resolveDirectGoogleOAuthCredentials();
    assert.equal(
      googleEnv.clientId,
      "999999999999-customclient.apps.googleusercontent.com"
    );
    assert.equal(googleEnv.clientSecret, "synthetic-custom-secret");
    assert.equal(googleEnv.source, "google_env");
    assert.equal(googleEnv.configError, null);

    // 3. Dedicated LEXED_GOOGLE_OAUTH_* overrides GOOGLE_CLIENT_*
    process.env.LEXED_GOOGLE_OAUTH_CLIENT_ID =
      "888888888888-dedicated.apps.googleusercontent.com";
    process.env.LEXED_GOOGLE_OAUTH_CLIENT_SECRET = "synthetic-dedicated-secret";
    const lexedEnv = resolveDirectGoogleOAuthCredentials();
    assert.equal(
      lexedEnv.clientId,
      "888888888888-dedicated.apps.googleusercontent.com"
    );
    assert.equal(lexedEnv.clientSecret, "synthetic-dedicated-secret");
    assert.equal(lexedEnv.source, "lexed_env");
    assert.equal(lexedEnv.configError, null);
  } finally {
    process.chdir(prevCwd);
    fs.rmSync(emptyDir, { recursive: true, force: true });
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});

test("PKCE challenge, verifier, and authorize URL use openid email profile and S256", () => {
  const verifier = "a".repeat(64);
  assert.equal(isValidPkceCodeVerifier(verifier), true);
  assert.equal(isValidPkceCodeVerifier("short"), false);

  const challenge = computePkceS256Challenge(verifier);
  assert.ok(challenge.length >= 43);

  const authUrl = new URL(
    buildDirectGoogleAuthorizeUrl({
      clientId: DIRECT_GOOGLE_OAUTH_CLIENT_ID,
      redirectUri: "https://lexedd.ai.studio/auth/callback",
      state: "state-token",
      nonce: "nonce-token",
      codeChallenge: challenge,
    })
  );

  assert.equal(authUrl.origin, "https://accounts.google.com");
  assert.equal(authUrl.searchParams.get("client_id"), DIRECT_GOOGLE_OAUTH_CLIENT_ID);
  assert.equal(authUrl.searchParams.get("redirect_uri"), "https://lexedd.ai.studio/auth/callback");
  assert.equal(authUrl.searchParams.get("response_type"), "code");
  assert.equal(authUrl.searchParams.get("scope"), "openid email profile");
  assert.equal(authUrl.searchParams.get("code_challenge"), challenge);
  assert.equal(authUrl.searchParams.get("code_challenge_method"), "S256");
  assert.equal(authUrl.searchParams.get("state"), "state-token");
  assert.equal(authUrl.searchParams.get("nonce"), "nonce-token");
});

test("Callback redirect URI allowlist accepts lexedd.ai.studio and rejects lexed-710ee.web.app or evil hosts", () => {
  assert.equal(
    isAllowedCallbackRedirectUri("https://lexedd.ai.studio/auth/callback"),
    true
  );
  assert.equal(
    isAllowedCallbackRedirectUri("http://localhost:3000/auth/callback"),
    true
  );
  assert.equal(
    isAllowedCallbackRedirectUri("https://lexed-710ee.web.app/auth/callback"),
    false
  );
  assert.equal(
    isAllowedCallbackRedirectUri("https://evil.example.com/auth/callback"),
    false
  );
  assert.equal(
    isAllowedCallbackRedirectUri("https://lexedd.ai.studio/other"),
    false
  );
});

test("Google ID token claims validator enforces issuer, audience, exp, nonce, sub, email, and email_verified", () => {
  const now = 1_800_000_000;
  const validClaims = {
    iss: "https://accounts.google.com",
    aud: DIRECT_GOOGLE_OAUTH_CLIENT_ID,
    azp: DIRECT_GOOGLE_OAUTH_CLIENT_ID,
    exp: now + 3600,
    nonce: "expected-nonce",
    sub: "109876543210987654321",
    email: "user@example.com",
    email_verified: true,
    name: "Test User",
    picture: "https://lh3.googleusercontent.com/a/avatar",
  };

  const profile = validateDirectGoogleIdTokenClaims(validClaims, {
    expectedClientId: DIRECT_GOOGLE_OAUTH_CLIENT_ID,
    expectedNonce: "expected-nonce",
    nowSeconds: now,
  });
  assert.equal(profile.sub, "109876543210987654321");
  assert.equal(profile.email, "user@example.com");
  assert.equal(profile.emailVerified, true);

  assert.throws(() =>
    validateDirectGoogleIdTokenClaims(
      { ...validClaims, iss: "https://attacker.example" },
      { expectedClientId: DIRECT_GOOGLE_OAUTH_CLIENT_ID, expectedNonce: "expected-nonce", nowSeconds: now }
    )
  );
  assert.throws(() =>
    validateDirectGoogleIdTokenClaims(
      { ...validClaims, aud: "wrong-client-id" },
      { expectedClientId: DIRECT_GOOGLE_OAUTH_CLIENT_ID, expectedNonce: "expected-nonce", nowSeconds: now }
    )
  );
  assert.throws(() =>
    validateDirectGoogleIdTokenClaims(
      { ...validClaims, exp: now - 1 },
      { expectedClientId: DIRECT_GOOGLE_OAUTH_CLIENT_ID, expectedNonce: "expected-nonce", nowSeconds: now }
    )
  );
  assert.throws(() =>
    validateDirectGoogleIdTokenClaims(
      { ...validClaims, nonce: "wrong-nonce" },
      { expectedClientId: DIRECT_GOOGLE_OAUTH_CLIENT_ID, expectedNonce: "expected-nonce", nowSeconds: now }
    )
  );
  assert.throws(() =>
    validateDirectGoogleIdTokenClaims(
      { ...validClaims, email_verified: false },
      { expectedClientId: DIRECT_GOOGLE_OAUTH_CLIENT_ID, expectedNonce: "expected-nonce", nowSeconds: now }
    )
  );
  assert.throws(() =>
    validateDirectGoogleIdTokenClaims(
      { ...validClaims, sub: "" },
      { expectedClientId: DIRECT_GOOGLE_OAUTH_CLIENT_ID, expectedNonce: "expected-nonce", nowSeconds: now }
    )
  );
});

test("OAuth state JWT verifies nonce/challenge and enforces single-use replay protection", async () => {
  const challenge = computePkceS256Challenge("b".repeat(64));
  const { state } = await createDirectOAuthStateJwt({
    nonce: "nonce-123",
    codeChallenge: challenge,
    redirectUri: "https://lexedd.ai.studio/auth/callback",
    returnTo: "/",
  });

  const verified1 = await verifyDirectOAuthStateJwt(state);
  const verified2 = await verifyDirectOAuthStateJwt(state);
  assert.equal(verified1.jti, verified2.jti);
  assert.equal(verified1.nonce, "nonce-123");

  markDirectOAuthStateConsumed(verified1.jti);
  await assert.rejects(() => verifyDirectOAuthStateJwt(state), /already been used/);
});

test("Stable Firebase UID uses Google sub claim and creates/updates user + mints custom token", async () => {
  assert.equal(
    deriveGoogleFirebaseUid("109876543210"),
    "google:109876543210"
  );

  const calls: string[] = [];
  const fakeRecord = {
    uid: "google:109876543210",
    email: "lukusvrabie356@gmail.com",
    emailVerified: true,
    displayName: "Lukus",
    photoURL: "https://lh3.googleusercontent.com/a/photo",
    providerData: [],
  } as unknown as UserRecord;

  const mockAuth = {
    async getUser(uid: string) {
      calls.push(`getUser:${uid}`);
      const err = new Error("Not found") as Error & { code: string };
      err.code = "auth/user-not-found";
      throw err;
    },
    async createUser(props: Record<string, unknown>) {
      calls.push(`createUser:${String(props.uid)}`);
      return fakeRecord;
    },
    async updateUser(uid: string) {
      calls.push(`updateUser:${uid}`);
      return fakeRecord;
    },
    async getUserByEmail() {
      throw new Error("Should not call getUserByEmail when new UID succeeds");
    },
    async createCustomToken(uid: string, claims: Record<string, unknown>) {
      calls.push(`createCustomToken:${uid}:${String(claims.googleSub)}`);
      return "mock.firebase.custom.token";
    },
  } as unknown as Auth;

  const result = await createFirebaseCustomTokenForGoogleUser(
    {
      sub: "109876543210",
      email: "lukusvrabie356@gmail.com",
      emailVerified: true,
      name: "Lukus",
      picture: "https://lh3.googleusercontent.com/a/photo",
    },
    mockAuth
  );

  assert.equal(result.uid, "google:109876543210");
  assert.equal(result.customToken, "mock.firebase.custom.token");
  assert.deepEqual(new Set(calls), new Set([
    "getUser:google:109876543210",
    "createUser:google:109876543210",
    "createCustomToken:google:109876543210:109876543210",
  ]));
});

test("findOrCreateGoogleFirebaseUser links safely when email already exists on verified legacy Firebase Google user", async () => {
  const legacyRecord = {
    uid: "legacyFirebaseUid123",
    email: "lukusvrabie356@gmail.com",
    emailVerified: true,
    displayName: "Lukus",
    photoURL: undefined,
    providerData: [{ providerId: "google.com", uid: "109876543210" }],
  } as unknown as UserRecord;

  const mockAuth = {
    async getUser() {
      const err = new Error("Not found") as Error & { code: string };
      err.code = "auth/user-not-found";
      throw err;
    },
    async createUser() {
      const err = new Error("Email exists") as Error & { code: string };
      err.code = "auth/email-already-exists";
      throw err;
    },
    async getUserByEmail() {
      return legacyRecord;
    },
    async updateUser(uid: string) {
      return { ...legacyRecord, uid } as unknown as UserRecord;
    },
  } as unknown as Auth;

  const resolved = await findOrCreateGoogleFirebaseUser(
    {
      sub: "109876543210",
      email: "lukusvrabie356@gmail.com",
      emailVerified: true,
      name: "Lukus",
      picture: null,
    },
    mockAuth
  );

  assert.equal(resolved.uid, "legacyFirebaseUid123");
});

test("classifyGoogleTokenExchangeError rejects failed exchanges instead of bypassing auth", () => {
  const invalidClient = classifyGoogleTokenExchangeError(
    {
      error: "invalid_client",
      error_description: "The OAuth client was not found.",
    },
    {
      clientId: "888888888888-dedicated.apps.googleusercontent.com",
      source: "lexed_env",
    }
  );
  assert.equal(invalidClient.status, 503);
  assert.match(invalidClient.message, /invalid_client/);
  assert.match(invalidClient.message, /LEXED_GOOGLE_OAUTH_CLIENT_ID/);
  assert.match(invalidClient.message, /888888888888-dedicated/);

  const invalidGrant = classifyGoogleTokenExchangeError({
    error: "invalid_grant",
    error_description: "Bad Request",
  });
  assert.equal(invalidGrant.status, 401);

  const denied = classifyGoogleTokenExchangeError({ error: "access_denied" });
  assert.equal(denied.status, 401);

  const networkUpstream = classifyGoogleTokenExchangeError({
    error: "temporarily_unavailable",
  });
  assert.equal(networkUpstream.status, 502);
});

test("isFirebaseAdminIamUnavailableError detects Starter Tier / missing IAM permission errors", () => {
  assert.equal(
    isFirebaseAdminIamUnavailableError(
      new Error("identitytoolkit.googleapis.com API has not been used in project 320229767348")
    ),
    true
  );
  assert.equal(
    isFirebaseAdminIamUnavailableError(new Error("7 PERMISSION_DENIED: signBlob")),
    true
  );
  assert.equal(
    isFirebaseAdminIamUnavailableError(new Error("Invalid Google ID token issuer.")),
    false
  );
});
