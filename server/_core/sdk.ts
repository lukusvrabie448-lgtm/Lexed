import { COOKIE_NAME, ONE_YEAR_MS } from "@shared/const";
import { ForbiddenError } from "@shared/_core/errors";
import type { Request, Response } from "express";
import { SignJWT, createRemoteJWKSet, jwtVerify } from "jose";
import type { User } from "../../drizzle/schema";
import * as db from "../db";
import { resolveOrIssueGuestKey } from "../guest-session";
import { ENV } from "./env";
import { mapFirebaseSignInProvider, type SupportedOAuthMethod } from "./oauthHelpers";
import { isOwnerEmail } from "./owner";

const FIREBASE_JWKS_URL = new URL(
  "https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com"
);
const firebaseJwks = createRemoteJWKSet(FIREBASE_JWKS_URL);

const LAST_SIGNIN_TOUCH_INTERVAL_MS = 5 * 60 * 1000;

const isNonEmptyString = (value: unknown): value is string =>
  typeof value === "string" && value.length > 0;

export type SessionPayload = {
  openId: string;
  appId: string;
  name: string;
  email?: string | null;
  role?: "user" | "admin";
  loginMethod?: string | null;
  tokenVersion?: number;
};

export type VerifiedFirebaseIdentity = {
  uid: string;
  email: string | null;
  emailVerified: boolean;
  name: string | null;
  loginMethod: SupportedOAuthMethod;
};

export type AuthenticatedUser = User;

class SDKServer {
  private parseCookies(cookieHeader: string | undefined) {
    const map = new Map<string, string>();
    if (!cookieHeader) {
      return map;
    }
    for (const segment of cookieHeader.split(";")) {
      const idx = segment.indexOf("=");
      if (idx <= 0) continue;
      const key = segment.slice(0, idx).trim();
      const rawVal = segment.slice(idx + 1).trim();
      try {
        map.set(key, decodeURIComponent(rawVal));
      } catch {
        map.set(key, rawVal);
      }
    }
    return map;
  }

  private getSessionSecret() {
    return new TextEncoder().encode(ENV.cookieSecret);
  }

  async verifyFirebaseIdToken(
    idToken: string
  ): Promise<VerifiedFirebaseIdentity | null> {
    if (!isNonEmptyString(idToken)) return null;
    const projectId = ENV.firebaseProjectId;
    try {
      const { payload } = await jwtVerify(idToken, firebaseJwks, {
        issuer: `https://securetoken.google.com/${projectId}`,
        audience: projectId,
      });
      const uid = payload.sub;
      if (!isNonEmptyString(uid)) return null;
      const email = typeof payload.email === "string" ? payload.email : null;
      const emailVerified = Boolean(payload.email_verified);
      const name = typeof payload.name === "string" ? payload.name : null;
      const firebaseClaim = payload.firebase as
        | { sign_in_provider?: string }
        | undefined;
      const loginMethod =
        firebaseClaim?.sign_in_provider === "custom" &&
        payload.authMethod === "google_oauth_direct"
          ? "google"
          : mapFirebaseSignInProvider(firebaseClaim?.sign_in_provider);
      return { uid, email, emailVerified, name, loginMethod };
    } catch (error) {
      console.warn(
        "[Auth] Firebase ID token verification failed:",
        error instanceof Error ? error.message : String(error)
      );
      return null;
    }
  }

  async createSessionToken(
    openId: string,
    options: {
      expiresInMs?: number;
      name?: string;
      email?: string | null;
      role?: "user" | "admin";
      loginMethod?: string | null;
      tokenVersion?: number;
    } = {}
  ): Promise<string> {
    return this.signSession(
      {
        openId,
        appId: ENV.appId,
        name: options.name || "",
        email: options.email ?? null,
        role: options.role,
        loginMethod: options.loginMethod ?? null,
        tokenVersion: options.tokenVersion,
      },
      options
    );
  }

  async signSession(
    payload: SessionPayload,
    options: { expiresInMs?: number } = {}
  ): Promise<string> {
    const issuedAt = Date.now();
    const expiresInMs = options.expiresInMs ?? ONE_YEAR_MS;
    const expirationSeconds = Math.floor((issuedAt + expiresInMs) / 1000);
    const secretKey = this.getSessionSecret();

    return new SignJWT({
      openId: payload.openId,
      appId: payload.appId,
      name: payload.name,
      ...(payload.email ? { email: payload.email } : {}),
      ...(payload.role ? { role: payload.role } : {}),
      ...(payload.loginMethod ? { loginMethod: payload.loginMethod } : {}),
      ...(typeof payload.tokenVersion === "number"
        ? { tokenVersion: payload.tokenVersion }
        : {}),
    })
      .setProtectedHeader({ alg: "HS256", typ: "JWT" })
      .setIssuedAt(Math.floor(issuedAt / 1000))
      .setExpirationTime(expirationSeconds)
      .sign(secretKey);
  }

  async verifySession(
    cookieValue: string | undefined | null
  ): Promise<SessionPayload | null> {
    if (!cookieValue) return null;
    try {
      const secretKey = this.getSessionSecret();
      const { payload } = await jwtVerify(cookieValue, secretKey, {
        algorithms: ["HS256"],
      });
      const { openId, appId, name, email, role, loginMethod, tokenVersion } =
        payload as Record<string, unknown>;
      if (
        !isNonEmptyString(openId) ||
        !isNonEmptyString(appId) ||
        appId !== ENV.appId ||
        typeof name !== "string"
      ) {
        return null;
      }
      return {
        openId,
        appId,
        name,
        email: typeof email === "string" ? email : null,
        role: role === "admin" ? "admin" : role === "user" ? "user" : undefined,
        loginMethod: typeof loginMethod === "string" ? loginMethod : null,
        tokenVersion:
          typeof tokenVersion === "number" && Number.isInteger(tokenVersion)
            ? tokenVersion
            : 1,
      };
    } catch {
      return null;
    }
  }

  async authenticateRequest(req: Request): Promise<AuthenticatedUser> {
    const authHeader = req.headers.authorization;
    const bearerToken =
      typeof authHeader === "string" && authHeader.startsWith("Bearer ")
        ? authHeader.slice(7).trim()
        : undefined;

    if (bearerToken) {
      const firebaseIdentity = await this.verifyFirebaseIdToken(bearerToken);
      if (firebaseIdentity) {
        const existing = await db.getUserByOpenId(firebaseIdentity.uid);
        const resolvedName =
          firebaseIdentity.name ||
          firebaseIdentity.email?.split("@")[0] ||
          "Lexed User";
        const resolvedRole: "admin" | "user" | undefined =
          firebaseIdentity.emailVerified && isOwnerEmail(firebaseIdentity.email)
            ? "admin"
            : undefined;
        const staleLastSignIn =
          !existing ||
          Date.now() - existing.lastSignedIn.getTime() >
            LAST_SIGNIN_TOUCH_INTERVAL_MS;
        const changedProfile =
          !existing ||
          existing.name !== resolvedName ||
          existing.email !== firebaseIdentity.email ||
          (resolvedRole && existing.role !== resolvedRole);

        if (staleLastSignIn || changedProfile) {
          await db.upsertUser({
            openId: firebaseIdentity.uid,
            name: resolvedName,
            email: firebaseIdentity.email,
            loginMethod: firebaseIdentity.loginMethod,
            role: resolvedRole,
            lastSignedIn: new Date(),
          });
        }

        const synced =
          changedProfile || !existing
            ? await db.getUserByOpenId(firebaseIdentity.uid)
            : existing;
        if (synced) {
          void db.tryRestoreSealedVaultOnce(
            synced.id,
            firebaseIdentity.uid,
            bearerToken
          );
          return synced;
        }
      }
    }

    const cookies = this.parseCookies(req.headers.cookie);
    const cookieToken = cookies.get(COOKIE_NAME) ?? bearerToken;
    const session = await this.verifySession(cookieToken);
    if (!session) {
      throw ForbiddenError("Invalid session or Firebase ID token");
    }

    let user = await db.getUserByOpenId(session.openId);
    if (!user) {
      // Auto-recreate missing DB record from verified session JWT so website updates never log users out.
      const fallbackRole: "admin" | "user" =
        session.role === "admin" || isOwnerEmail(session.email ?? null)
          ? "admin"
          : "user";
      await db.upsertUser({
        openId: session.openId,
        name:
          session.name ||
          session.email?.split("@")[0] ||
          "Lexed User",
        email: session.email ?? null,
        loginMethod: session.loginMethod ?? "google",
        role: fallbackRole,
        lastSignedIn: new Date(),
      });
      user = await db.getUserByOpenId(session.openId);
      if (!user) {
        throw ForbiddenError("User not found");
      }
      return user;
    }

    const currentTokenVersion = user.tokenVersion ?? 1;
    const sessionTokenVersion = session.tokenVersion ?? 1;
    if (sessionTokenVersion < currentTokenVersion) {
      throw ForbiddenError("Session revoked after password change");
    }

    if (
      Date.now() - user.lastSignedIn.getTime() >
      LAST_SIGNIN_TOUCH_INTERVAL_MS
    ) {
      await db.upsertUser({
        openId: user.openId,
        lastSignedIn: new Date(),
      });
    }

    return user;
  }

  async getOrCreateGuestUser(
    req?: Request,
    res?: Response
  ): Promise<AuthenticatedUser> {
    const guestKey = req
      ? await resolveOrIssueGuestKey(req, res, { issueCookie: Boolean(res) })
      : "workspace";
    const guestOpenId = `guest:${guestKey}`;
    const existing = await db.getUserByOpenId(guestOpenId);
    if (existing) {
      return existing;
    }
    await db.upsertUser({
      openId: guestOpenId,
      name: "Guest",
      email: null,
      loginMethod: "guest",
      role: "user",
      lastSignedIn: new Date(),
    });
    const created = await db.getUserByOpenId(guestOpenId);
    if (!created) {
      throw new Error("Could not initialize guest workspace user.");
    }
    return created;
  }

  async resolveActor(req: Request, res?: Response): Promise<AuthenticatedUser> {
    const authenticated = await this.authenticateRequest(req).catch(() => null);
    if (authenticated) {
      return authenticated;
    }
    return this.getOrCreateGuestUser(req, res);
  }
}

export const sdk = new SDKServer();

