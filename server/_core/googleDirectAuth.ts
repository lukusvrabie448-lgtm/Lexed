import { COOKIE_NAME, ONE_YEAR_MS } from "@shared/const";
import type { Express, Request, Response } from "express";
import { SignJWT, createRemoteJWKSet, jwtVerify } from "jose";
import fs from "node:fs";
import path from "node:path";
import dotenv from "dotenv";
import { createHash, randomBytes } from "node:crypto";
import * as db from "../db";
import { getSessionCookieOptions } from "./cookies";
import { ENV } from "./env";
import {
  createFirebaseCustomTokenForGoogleUser,
  deriveGoogleFirebaseUid,
  type VerifiedGoogleUserProfile,
} from "./firebaseAdmin";
import {
  cleanOAuthCredential,
  resolveAppBaseUrl,
  sanitizeReturnToPath,
} from "./oauthHelpers";
import { isOwnerEmail } from "./owner";
import { sdk } from "./sdk";

export const DIRECT_GOOGLE_OAUTH_CLIENT_ID =
  "194999751444-j9ecou0fc98em31egu5cac85fs8lkdbm.apps.googleusercontent.com";

export const OAUTH_TX_COOKIE_NAME = "lexed_google_oauth_tx";

const AUTO_CREATED_FIREBASE_CLIENT_PREFIX = "194999751444-i2d1";
const PLATFORM_CONTAINER_CLIENT_PREFIX = "1001037572348-";
const GOOGLE_ISSUERS = ["https://accounts.google.com", "accounts.google.com"];
const GOOGLE_JWKS = createRemoteJWKSet(
  new URL("https://www.googleapis.com/oauth2/v3/certs")
);
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const consumedStateJtis = new Map<string, number>();

function pruneConsumedStateJtis(nowMs = Date.now()) {
  if (consumedStateJtis.size < 250) return;
  for (const [jti, expiresAt] of consumedStateJtis.entries()) {
    if (expiresAt <= nowMs) {
      consumedStateJtis.delete(jti);
    }
  }
}

function isRejectedContainerClientId(clientId: string): boolean {
  return (
    clientId.startsWith(AUTO_CREATED_FIREBASE_CLIENT_PREFIX) ||
    clientId.startsWith(PLATFORM_CONTAINER_CLIENT_PREFIX)
  );
}

function readDotEnvPair(): { clientId: string; clientSecret: string } {
  try {
    const envPath = path.resolve(process.cwd(), ".env");
    if (!fs.existsSync(envPath)) return { clientId: "", clientSecret: "" };
    const parsed = dotenv.parse(fs.readFileSync(envPath, "utf8"));
    return {
      clientId: cleanOAuthCredential(parsed.GOOGLE_CLIENT_ID),
      clientSecret: cleanOAuthCredential(parsed.GOOGLE_CLIENT_SECRET),
    };
  } catch {
    return { clientId: "", clientSecret: "" };
  }
}

export type DirectGoogleOAuthSource =
  | "lexed_env"
  | "google_env"
  | "dotenv"
  | "fallback_default";

export type DirectGoogleOAuthResolution = {
  clientId: string;
  clientSecret: string;
  source: DirectGoogleOAuthSource;
  rejectedEnvClientId: boolean;
  configError: string | null;
};

export function resolveDirectGoogleOAuthCredentials(): DirectGoogleOAuthResolution {
  const dedicatedClientId = cleanOAuthCredential(
    process.env.LEXED_GOOGLE_OAUTH_CLIENT_ID
  );
  const dedicatedSecret = cleanOAuthCredential(
    process.env.LEXED_GOOGLE_OAUTH_CLIENT_SECRET
  );
  const envClientId = cleanOAuthCredential(process.env.GOOGLE_CLIENT_ID);
  const envSecret = cleanOAuthCredential(process.env.GOOGLE_CLIENT_SECRET);
  const dotEnv = readDotEnvPair();

  const validDedicatedClientId =
    dedicatedClientId && !isRejectedContainerClientId(dedicatedClientId)
      ? dedicatedClientId
      : "";
  const validEnvClientId =
    envClientId && !isRejectedContainerClientId(envClientId) ? envClientId : "";
  const validDotEnvClientId =
    dotEnv.clientId && !isRejectedContainerClientId(dotEnv.clientId)
      ? dotEnv.clientId
      : "";
  const rejectedEnvClientId = Boolean(
    envClientId && isRejectedContainerClientId(envClientId)
  );

  // 1. Dedicated LEXED_GOOGLE_OAUTH_* variables take highest precedence so platform defaults cannot clobber them.
  if (validDedicatedClientId) {
    if (dedicatedSecret) {
      return {
        clientId: validDedicatedClientId,
        clientSecret: dedicatedSecret,
        source: "lexed_env",
        rejectedEnvClientId,
        configError: null,
      };
    }
    const matchingEnvSecret =
      (!envClientId || envClientId === validDedicatedClientId) && envSecret
        ? envSecret
        : "";
    const matchingDotEnvSecret =
      dotEnv.clientId === validDedicatedClientId && dotEnv.clientSecret
        ? dotEnv.clientSecret
        : "";
    const resolvedSecret = matchingEnvSecret || matchingDotEnvSecret;
    return {
      clientId: validDedicatedClientId,
      clientSecret: resolvedSecret,
      source: "lexed_env",
      rejectedEnvClientId,
      configError: resolvedSecret
        ? null
        : "LEXED_GOOGLE_OAUTH_CLIENT_ID is set, but LEXED_GOOGLE_OAUTH_CLIENT_SECRET is missing.",
    };
  }

  if (dedicatedSecret) {
    const targetClientId =
      validEnvClientId || validDotEnvClientId || DIRECT_GOOGLE_OAUTH_CLIENT_ID;
    return {
      clientId: targetClientId,
      clientSecret: dedicatedSecret,
      source: "lexed_env",
      rejectedEnvClientId,
      configError: null,
    };
  }

  // 2. Standard GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET when not set to a platform/Firebase placeholder.
  if (validEnvClientId) {
    const matchingDotEnvSecret =
      dotEnv.clientId === validEnvClientId && dotEnv.clientSecret
        ? dotEnv.clientSecret
        : "";
    const resolvedSecret = envSecret || matchingDotEnvSecret;
    const source: DirectGoogleOAuthSource = envSecret
      ? "google_env"
      : matchingDotEnvSecret
        ? "dotenv"
        : "google_env";
    return {
      clientId: validEnvClientId,
      clientSecret: resolvedSecret,
      source,
      rejectedEnvClientId: false,
      configError: resolvedSecret
        ? null
        : "GOOGLE_CLIENT_ID is configured, but GOOGLE_CLIENT_SECRET (or LEXED_GOOGLE_OAUTH_CLIENT_SECRET) is missing.",
    };
  }

  // 3. Local .env pair (dev container fallback when platform injects 1001037572348-* or 194999751444-i2d1*).
  if (validDotEnvClientId && dotEnv.clientSecret) {
    return {
      clientId: validDotEnvClientId,
      clientSecret: dotEnv.clientSecret,
      source: "dotenv",
      rejectedEnvClientId,
      configError: null,
    };
  }

  // 4. Built-in Lexed OAuth client ID fallback.
  // Never pair the built-in client ID with an envSecret from a rejected platform/Firebase GOOGLE_CLIENT_ID.
  if (rejectedEnvClientId) {
    return {
      clientId: DIRECT_GOOGLE_OAUTH_CLIENT_ID,
      clientSecret: "",
      source: "fallback_default",
      rejectedEnvClientId: true,
      configError:
        "Backend runtime GOOGLE_CLIENT_ID is a platform or auto-created Firebase client ID that does not match Lexed's OAuth client, and no matching client secret is configured. Set LEXED_GOOGLE_OAUTH_CLIENT_ID and LEXED_GOOGLE_OAUTH_CLIENT_SECRET (or override GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET) in the backend runtime.",
    };
  }

  return {
    clientId: DIRECT_GOOGLE_OAUTH_CLIENT_ID,
    clientSecret: envSecret,
    source: "fallback_default",
    rejectedEnvClientId: false,
    configError: envSecret
      ? null
      : "Google OAuth client secret is not configured on the backend runtime. Set LEXED_GOOGLE_OAUTH_CLIENT_ID and LEXED_GOOGLE_OAUTH_CLIENT_SECRET (or GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET).",
  };
}

export function getDirectGoogleOAuthCredentials(): {
  clientId: string;
  clientSecret: string;
} {
  const { clientId, clientSecret } = resolveDirectGoogleOAuthCredentials();
  return { clientId, clientSecret };
}

export function computePkceS256Challenge(codeVerifier: string): string {
  return createHash("sha256")
    .update(codeVerifier, "utf8")
    .digest("base64url");
}

export function isValidPkceCodeVerifier(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length >= 43 &&
    value.length <= 128 &&
    /^[A-Za-z0-9\-._~]+$/.test(value)
  );
}

export function isAllowedCallbackRedirectUri(
  rawRedirectUri: string,
  requestOrigin?: string
): boolean {
  let parsed: URL;
  try {
    parsed = new URL(rawRedirectUri);
  } catch {
    return false;
  }

  if (parsed.pathname !== "/auth/callback" || parsed.search || parsed.hash) {
    return false;
  }

  const origin = parsed.origin.toLowerCase();
  if (origin === "https://lexedd.ai.studio") {
    return true;
  }
  if (
    parsed.protocol === "http:" &&
    (parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1")
  ) {
    return true;
  }
  if (requestOrigin) {
    try {
      const reqUrl = new URL(requestOrigin);
      if (
        origin === reqUrl.origin.toLowerCase() &&
        origin !== "https://lexed-710ee.web.app" &&
        (reqUrl.protocol === "https:" ||
          reqUrl.hostname === "localhost" ||
          reqUrl.hostname === "127.0.0.1")
      ) {
        return true;
      }
    } catch {
      return false;
    }
  }
  return false;
}

export function buildDirectGoogleAuthorizeUrl(params: {
  clientId: string;
  redirectUri: string;
  state: string;
  nonce: string;
  codeChallenge: string;
}): string {
  const query = new URLSearchParams({
    client_id: params.clientId,
    redirect_uri: params.redirectUri,
    response_type: "code",
    scope: "openid email profile",
    state: params.state,
    nonce: params.nonce,
    code_challenge: params.codeChallenge,
    code_challenge_method: "S256",
    access_type: "online",
    include_granted_scopes: "true",
    prompt: "select_account",
  });
  return `https://accounts.google.com/o/oauth2/v2/auth?${query.toString()}`;
}

export type GoogleIdTokenClaimsInput = {
  iss?: unknown;
  aud?: unknown;
  azp?: unknown;
  exp?: unknown;
  sub?: unknown;
  email?: unknown;
  email_verified?: unknown;
  nonce?: unknown;
  name?: unknown;
  picture?: unknown;
};

export function validateDirectGoogleIdTokenClaims(
  claims: GoogleIdTokenClaimsInput,
  options: {
    expectedClientId: string;
    expectedNonce?: string;
    nowSeconds?: number;
  }
): VerifiedGoogleUserProfile {
  const nowSeconds = options.nowSeconds ?? Math.floor(Date.now() / 1000);
  const iss = typeof claims.iss === "string" ? claims.iss : "";
  if (!GOOGLE_ISSUERS.includes(iss)) {
    throw new Error("Invalid Google ID token issuer.");
  }

  const aud = claims.aud;
  const audMatches =
    aud === options.expectedClientId ||
    (Array.isArray(aud) && aud.includes(options.expectedClientId));
  if (!audMatches) {
    throw new Error("Google ID token audience does not match OAuth client ID.");
  }

  if (
    typeof claims.azp === "string" &&
    claims.azp &&
    claims.azp !== options.expectedClientId
  ) {
    throw new Error("Google ID token authorized party does not match OAuth client ID.");
  }

  if (typeof claims.exp !== "number" || !Number.isFinite(claims.exp) || claims.exp <= nowSeconds) {
    throw new Error("Google ID token has expired.");
  }

  if (options.expectedNonce) {
    if (typeof claims.nonce !== "string" || claims.nonce !== options.expectedNonce) {
      throw new Error("Google ID token nonce mismatch.");
    }
  }

  const sub = typeof claims.sub === "string" ? claims.sub.trim() : "";
  if (!sub) {
    throw new Error("Google ID token is missing the subject (sub) claim.");
  }

  const email = typeof claims.email === "string" ? claims.email.trim() : "";
  if (!email || !EMAIL_REGEX.test(email)) {
    throw new Error("Google ID token is missing a valid email address.");
  }

  if (claims.email_verified !== true) {
    throw new Error("Google account email address is not verified.");
  }

  const name =
    typeof claims.name === "string" && claims.name.trim()
      ? claims.name.trim()
      : null;
  const picture =
    typeof claims.picture === "string" && claims.picture.trim()
      ? claims.picture.trim()
      : null;

  return {
    sub,
    email,
    emailVerified: true,
    name,
    picture,
  };
}

export async function verifyDirectGoogleIdToken(
  idToken: string,
  options: {
    expectedClientId: string;
    expectedNonce?: string;
  }
): Promise<VerifiedGoogleUserProfile> {
  if (!idToken || typeof idToken !== "string") {
    throw new Error("Google ID token is required.");
  }

  const { payload } = await jwtVerify(idToken, GOOGLE_JWKS, {
    algorithms: ["RS256"],
    issuer: GOOGLE_ISSUERS,
    audience: options.expectedClientId,
  });

  return validateDirectGoogleIdTokenClaims(payload, options);
}

export type DirectOAuthStatePayload = {
  jti: string;
  nonce: string;
  codeChallenge: string;
  redirectUri: string;
  returnTo: string;
};

export async function createDirectOAuthStateJwt(params: {
  nonce: string;
  codeChallenge: string;
  redirectUri: string;
  returnTo: string;
}): Promise<{ state: string; jti: string }> {
  const jti = randomBytes(16).toString("hex");
  const secret = new TextEncoder().encode(ENV.cookieSecret);
  const state = await new SignJWT({
    purpose: "google_direct_pkce",
    jti,
    nonce: params.nonce,
    codeChallenge: params.codeChallenge,
    redirectUri: params.redirectUri,
    returnTo: sanitizeReturnToPath(params.returnTo),
  })
    .setProtectedHeader({ alg: "HS256", typ: "JWT" })
    .setIssuedAt()
    .setExpirationTime("10m")
    .sign(secret);

  return { state, jti };
}

export async function verifyDirectOAuthStateJwt(
  stateToken: string,
  options: { markConsumed?: boolean } = {}
): Promise<DirectOAuthStatePayload> {
  if (!stateToken || typeof stateToken !== "string") {
    throw new Error("Missing OAuth state parameter.");
  }
  const secret = new TextEncoder().encode(ENV.cookieSecret);
  const { payload } = await jwtVerify(stateToken, secret, {
    algorithms: ["HS256"],
  });

  if (payload.purpose !== "google_direct_pkce") {
    throw new Error("Invalid OAuth state purpose.");
  }

  const jti = typeof payload.jti === "string" ? payload.jti : "";
  const nonce = typeof payload.nonce === "string" ? payload.nonce : "";
  const codeChallenge =
    typeof payload.codeChallenge === "string" ? payload.codeChallenge : "";
  const redirectUri =
    typeof payload.redirectUri === "string" ? payload.redirectUri : "";
  const returnTo = sanitizeReturnToPath(payload.returnTo);

  if (!jti || !nonce || !codeChallenge || !redirectUri) {
    throw new Error("Malformed OAuth state payload.");
  }

  if (consumedStateJtis.has(jti)) {
    throw new Error("OAuth state has already been used.");
  }

  if (options.markConsumed) {
    markDirectOAuthStateConsumed(jti, payload.exp);
  }

  return { jti, nonce, codeChallenge, redirectUri, returnTo };
}

export function markDirectOAuthStateConsumed(
  jti: string,
  expSeconds?: unknown
): void {
  pruneConsumedStateJtis();
  const expMs =
    typeof expSeconds === "number"
      ? expSeconds * 1000
      : Date.now() + 10 * 60_000;
  consumedStateJtis.set(jti, expMs);
}

function parseCookieValue(
  cookieHeader: string | undefined,
  name: string
): string | null {
  if (!cookieHeader) return null;
  for (const segment of cookieHeader.split(";")) {
    const idx = segment.indexOf("=");
    if (idx <= 0) continue;
    if (segment.slice(0, idx).trim() !== name) continue;
    const rawVal = segment.slice(idx + 1).trim();
    try {
      return decodeURIComponent(rawVal);
    } catch {
      return rawVal;
    }
  }
  return null;
}

function getRequestOrigin(req: Request): string {
  return resolveAppBaseUrl(
    process.env.APP_URL,
    req.get("x-forwarded-proto") || req.protocol,
    req.get("x-forwarded-host") || req.get("host")
  );
}

export function isFirebaseAdminIamUnavailableError(error: unknown): boolean {
  const msg = error instanceof Error ? error.message : String(error ?? "");
  return /signBlob|iam\.serviceAccounts|PERMISSION_DENIED|insufficient permission|Failed to determine service account|identitytoolkit\.googleapis\.com|credential/i.test(
    msg
  );
}

export function classifyGoogleTokenExchangeError(
  tokenJson: {
    error?: string;
    error_description?: string;
  },
  context?: {
    clientId?: string;
    source?: DirectGoogleOAuthSource;
  }
): { status: number; message: string } {
  const err = (tokenJson.error ?? "").trim().toLowerCase();
  const desc = (tokenJson.error_description ?? "").trim();
  if (err === "invalid_client" || err === "unauthorized_client") {
    const sourceHint =
      context?.source === "lexed_env"
        ? "LEXED_GOOGLE_OAUTH_CLIENT_ID and LEXED_GOOGLE_OAUTH_CLIENT_SECRET"
        : context?.source === "google_env"
          ? "GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET"
          : "LEXED_GOOGLE_OAUTH_CLIENT_ID / LEXED_GOOGLE_OAUTH_CLIENT_SECRET or GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET";
    const clientPart = context?.clientId ? ` (client ${context.clientId})` : "";
    return {
      status: 503,
      message: `Google OAuth client configuration is invalid (invalid_client)${clientPart}. Check ${sourceHint} in the backend runtime.`,
    };
  }
  if (err === "invalid_grant" || err === "access_denied") {
    return {
      status: 401,
      message:
        desc || "Google authorization code was rejected or expired. Please sign in again.",
    };
  }
  return {
    status: 502,
    message: desc || tokenJson.error || "Google token exchange failed.",
  };
}

async function mintOptionalFirebaseCustomToken(
  googleUser: VerifiedGoogleUserProfile
): Promise<{ uid: string; customToken: string | null }> {
  try {
    return await createFirebaseCustomTokenForGoogleUser(googleUser);
  } catch (error) {
    if (isFirebaseAdminIamUnavailableError(error)) {
      console.warn(
        "[Auth] Firebase Admin custom-token minting unavailable; continuing with verified Lexed session:",
        error instanceof Error ? error.message : String(error)
      );
      return {
        uid: deriveGoogleFirebaseUid(googleUser.sub),
        customToken: null,
      };
    }
    throw error;
  }
}

function formatCustomTokenErrorMessage(error: unknown): {
  status: number;
  message: string;
} {
  const msg = error instanceof Error ? error.message : String(error);
  if (isFirebaseAdminIamUnavailableError(error)) {
    return {
      status: 503,
      message:
        "Firebase Admin SDK lacks IAM permissions on project lexed-710ee to mint custom tokens (requires Firebase Authentication Admin and Service Account Token Creator roles).",
    };
  }
  return {
    status: 500,
    message: msg || "Could not create Firebase custom token.",
  };
}

export function registerDirectGoogleAuthRoutes(app: Express) {
  app.post("/api/auth/google/init", async (req: Request, res: Response) => {
    const body = req.body as
      | {
          codeChallenge?: unknown;
          redirectUri?: unknown;
          returnTo?: unknown;
        }
      | undefined;

    const codeChallenge =
      typeof body?.codeChallenge === "string" ? body.codeChallenge.trim() : "";
    if (!codeChallenge || !/^[A-Za-z0-9\-_]{43,128}$/.test(codeChallenge)) {
      res.status(400).json({ error: "Valid PKCE codeChallenge is required." });
      return;
    }

    const reqOrigin = getRequestOrigin(req);
    const requestedRedirect =
      typeof body?.redirectUri === "string" && body.redirectUri.trim()
        ? body.redirectUri.trim()
        : `${reqOrigin}/auth/callback`;

    if (!isAllowedCallbackRedirectUri(requestedRedirect, reqOrigin)) {
      res.status(400).json({
        error: "Invalid or unauthorized OAuth callback redirect URI.",
      });
      return;
    }

    const credentialResolution = resolveDirectGoogleOAuthCredentials();
    const { clientId, clientSecret } = credentialResolution;
    if (!clientSecret) {
      res.status(503).json({
        error:
          credentialResolution.configError ||
          "Google OAuth client secret is not configured on the backend runtime yet.",
      });
      return;
    }

    const returnTo = sanitizeReturnToPath(body?.returnTo);
    const nonce = randomBytes(16).toString("hex");
    const { state } = await createDirectOAuthStateJwt({
      nonce,
      codeChallenge,
      redirectUri: requestedRedirect,
      returnTo,
    });

    const cookieOptions = getSessionCookieOptions(req);
    res.cookie(OAUTH_TX_COOKIE_NAME, state, {
      ...cookieOptions,
      maxAge: 10 * 60 * 1000,
    });

    const authorizeUrl = buildDirectGoogleAuthorizeUrl({
      clientId,
      redirectUri: requestedRedirect,
      state,
      nonce,
      codeChallenge,
    });

    res.json({
      authorizeUrl,
      state,
      nonce,
      clientId,
      redirectUri: requestedRedirect,
    });
  });

  app.post("/api/auth/google", async (req: Request, res: Response) => {
    const body = req.body as
      | {
          code?: unknown;
          state?: unknown;
          codeVerifier?: unknown;
          nonce?: unknown;
          redirectUri?: unknown;
          idToken?: unknown;
        }
      | undefined;

    const credentialResolution = resolveDirectGoogleOAuthCredentials();
    const { clientId, clientSecret } = credentialResolution;
    const reqOrigin = getRequestOrigin(req);

    // Clear transaction cookie once this callback attempt runs.
    const txCookie = parseCookieValue(req.headers.cookie, OAUTH_TX_COOKIE_NAME);
    const cookieOptions = getSessionCookieOptions(req);
    res.clearCookie(OAUTH_TX_COOKIE_NAME, { ...cookieOptions, maxAge: -1 });

    // Mode 1: Direct Google ID token verification (e.g. Google Identity Services credential)
    if (typeof body?.idToken === "string" && body.idToken.trim()) {
      const expectedNonce =
        typeof body.nonce === "string" && body.nonce.trim()
          ? body.nonce.trim()
          : undefined;
      try {
        const googleUser = await verifyDirectGoogleIdToken(
          body.idToken.trim(),
          {
            expectedClientId: clientId,
            expectedNonce,
          }
        );
        const displayName =
          googleUser.name || googleUser.email.split("@")[0] || "Lexed User";
        const role: "admin" | "user" = isOwnerEmail(googleUser.email)
          ? "admin"
          : "user";

        const { uid, customToken } =
          await mintOptionalFirebaseCustomToken(googleUser);

        const [, sessionToken] = await Promise.all([
          db.upsertUser({
            openId: uid,
            name: displayName,
            email: googleUser.email,
            loginMethod: "google",
            role,
            lastSignedIn: new Date(),
          }),
          sdk.createSessionToken(uid, {
            name: displayName,
            email: googleUser.email,
            role,
            loginMethod: "google",
            expiresInMs: ONE_YEAR_MS,
          }),
        ]);
        res.cookie(COOKIE_NAME, sessionToken, {
          ...cookieOptions,
          maxAge: ONE_YEAR_MS,
        });

        res.json({
          customToken,
          returnTo: "/",
          user: {
            uid,
            email: googleUser.email,
            name: displayName,
            picture: googleUser.picture,
          },
        });
        return;
      } catch (error) {
        const formatted = formatCustomTokenErrorMessage(error);
        const status =
          error instanceof Error &&
          /token|issuer|audience|expired|nonce|verified|email|subject/i.test(
            error.message
          )
            ? 401
            : formatted.status;
        res.status(status).json({
          error: status === 401 && error instanceof Error ? error.message : formatted.message,
        });
        return;
      }
    }

    // Mode 2: Authorization Code + PKCE callback verification
    const code = typeof body?.code === "string" ? body.code.trim() : "";
    const state = typeof body?.state === "string" ? body.state.trim() : "";
    const codeVerifier = body?.codeVerifier;

    if (!code) {
      res.status(400).json({ error: "Google authorization code is required." });
      return;
    }
    if (!state) {
      res.status(400).json({ error: "OAuth state parameter is required." });
      return;
    }
    if (!isValidPkceCodeVerifier(codeVerifier)) {
      res.status(400).json({ error: "Valid PKCE codeVerifier is required." });
      return;
    }
    if (!clientSecret) {
      res.status(503).json({
        error:
          credentialResolution.configError ||
          "Google OAuth client secret is not configured on the backend runtime.",
      });
      return;
    }

    let verifiedState: DirectOAuthStatePayload;
    try {
      verifiedState = await verifyDirectOAuthStateJwt(state);
      if (txCookie) {
        const cookieState = await verifyDirectOAuthStateJwt(txCookie);
        if (
          cookieState.jti !== verifiedState.jti ||
          cookieState.nonce !== verifiedState.nonce
        ) {
          throw new Error("OAuth state does not match browser transaction.");
        }
      }
      if (
        typeof body?.nonce === "string" &&
        body.nonce.trim() &&
        body.nonce.trim() !== verifiedState.nonce
      ) {
        throw new Error("OAuth nonce mismatch.");
      }
      if (computePkceS256Challenge(codeVerifier) !== verifiedState.codeChallenge) {
        throw new Error("PKCE code_verifier verification failed.");
      }
      const requestedRedirect =
        typeof body?.redirectUri === "string" && body.redirectUri.trim()
          ? body.redirectUri.trim()
          : verifiedState.redirectUri;
      if (
        requestedRedirect !== verifiedState.redirectUri ||
        !isAllowedCallbackRedirectUri(requestedRedirect, reqOrigin)
      ) {
        throw new Error("OAuth redirect URI mismatch.");
      }
      markDirectOAuthStateConsumed(verifiedState.jti);
    } catch (error) {
      res.status(400).json({
        error:
          error instanceof Error ? error.message : "Invalid OAuth state.",
      });
      return;
    }

    const redirectUri = verifiedState.redirectUri;

    try {
      const tokenRes = await fetch("https://oauth2.googleapis.com/token", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          client_id: clientId,
          client_secret: clientSecret,
          code,
          code_verifier: codeVerifier,
          redirect_uri: redirectUri,
          grant_type: "authorization_code",
        }),
      });

      const tokenJson = (await tokenRes.json().catch(() => ({}))) as {
        id_token?: string;
        error?: string;
        error_description?: string;
      };

      if (!tokenRes.ok || !tokenJson.id_token) {
        const failure = classifyGoogleTokenExchangeError(tokenJson, {
          clientId,
          source: credentialResolution.source,
        });
        res.status(failure.status).json({ error: failure.message });
        return;
      }

      const googleUser = await verifyDirectGoogleIdToken(tokenJson.id_token, {
        expectedClientId: clientId,
        expectedNonce: verifiedState.nonce,
      });

      const displayName =
        googleUser.name || googleUser.email.split("@")[0] || "Lexed User";
      const role: "admin" | "user" = isOwnerEmail(googleUser.email)
        ? "admin"
        : "user";

      const { uid, customToken } =
        await mintOptionalFirebaseCustomToken(googleUser);

      const [, sessionToken] = await Promise.all([
        db.upsertUser({
          openId: uid,
          name: displayName,
          email: googleUser.email,
          loginMethod: "google",
          role,
          lastSignedIn: new Date(),
        }),
        sdk.createSessionToken(uid, {
          name: displayName,
          email: googleUser.email,
          role,
          loginMethod: "google",
          expiresInMs: ONE_YEAR_MS,
        }),
      ]);
      res.cookie(COOKIE_NAME, sessionToken, {
        ...cookieOptions,
        maxAge: ONE_YEAR_MS,
      });

      res.json({
        customToken,
        returnTo: verifiedState.returnTo,
        user: {
          uid,
          email: googleUser.email,
          name: displayName,
          picture: googleUser.picture,
        },
      });
    } catch (error) {
      const formatted = formatCustomTokenErrorMessage(error);
      const isTokenError =
        error instanceof Error &&
        /token|issuer|audience|expired|nonce|verified|email|subject/i.test(
          error.message
        ) &&
        formatted.status !== 503;
      res.status(isTokenError ? 401 : formatted.status).json({
        error:
          isTokenError && error instanceof Error
            ? error.message
            : formatted.message,
      });
    }
  });
}
