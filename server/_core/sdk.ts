import { COOKIE_NAME, ONE_YEAR_MS } from "@shared/const";
import { ForbiddenError } from "@shared/_core/errors";
import type { Request } from "express";
import { SignJWT, createRemoteJWKSet, jwtVerify } from "jose";
import type { User } from "../../drizzle/schema";
import * as db from "../db";
import { ENV } from "./env";
import { mapFirebaseSignInProvider, type SupportedOAuthMethod } from "./oauthHelpers";
import { isOwnerEmail } from "./owner";

const FIREBASE_JWKS_URL = new URL(
  "https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com"
);
const firebaseJwks = createRemoteJWKSet(FIREBASE_JWKS_URL);

const isNonEmptyString = (value: unknown): value is string =>
  typeof value === "string" && value.length > 0;

export type SessionPayload = {
  openId: string;
  appId: string;
  name: string;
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
      const loginMethod = mapFirebaseSignInProvider(
        firebaseClaim?.sign_in_provider
      );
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
    options: { expiresInMs?: number; name?: string } = {}
  ): Promise<string> {
    return this.signSession(
      {
        openId,
        appId: ENV.appId,
        name: options.name || "",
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
    })
      .setProtectedHeader({ alg: "HS256", typ: "JWT" })
      .setIssuedAt(Math.floor(issuedAt / 1000))
      .setExpirationTime(expirationSeconds)
      .sign(secretKey);
  }

  async verifySession(
    cookieValue: string | undefined | null
  ): Promise<{ openId: string; appId: string; name: string } | null> {
    if (!cookieValue) return null;
    try {
      const secretKey = this.getSessionSecret();
      const { payload } = await jwtVerify(cookieValue, secretKey, {
        algorithms: ["HS256"],
      });
      const { openId, appId, name } = payload as Record<string, unknown>;
      if (
        !isNonEmptyString(openId) ||
        !isNonEmptyString(appId) ||
        appId !== ENV.appId ||
        typeof name !== "string"
      ) {
        return null;
      }
      return { openId, appId, name };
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
        const signedInAt = new Date();
        await db.upsertUser({
          openId: firebaseIdentity.uid,
          name:
            firebaseIdentity.name ||
            firebaseIdentity.email?.split("@")[0] ||
            "Lexed User",
          email: firebaseIdentity.email,
          loginMethod: firebaseIdentity.loginMethod,
          role:
            firebaseIdentity.emailVerified &&
            isOwnerEmail(firebaseIdentity.email)
              ? "admin"
              : undefined,
          lastSignedIn: signedInAt,
        });
        const synced = await db.getUserByOpenId(firebaseIdentity.uid);
        if (synced) return synced;
      }
    }

    const cookies = this.parseCookies(req.headers.cookie);
    const cookieToken = cookies.get(COOKIE_NAME) ?? bearerToken;
    const session = await this.verifySession(cookieToken);
    if (!session) {
      throw ForbiddenError("Invalid session or Firebase ID token");
    }

    const user = await db.getUserByOpenId(session.openId);
    if (!user) {
      throw ForbiddenError("User not found");
    }

    await db.upsertUser({
      openId: user.openId,
      lastSignedIn: new Date(),
    });

    return user;
  }

  async getOrCreateGuestUser(): Promise<AuthenticatedUser> {
    const guestOpenId = "guest:workspace";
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

  async resolveActor(req: Request): Promise<AuthenticatedUser> {
    const authenticated = await this.authenticateRequest(req).catch(() => null);
    if (authenticated) {
      return authenticated;
    }
    return this.getOrCreateGuestUser();
  }
}

export const sdk = new SDKServer();

