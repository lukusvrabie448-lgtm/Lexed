import { COOKIE_NAME, ONE_YEAR_MS } from "@shared/const";
import type { Express, Request, Response } from "express";
import { SignJWT, createRemoteJWKSet, jwtVerify } from "jose";
import { randomBytes } from "node:crypto";
import firebaseConfig from "../../firebase-applet-config.json";
import * as db from "../db";
import { getSessionCookieOptions } from "./cookies";
import { ENV } from "./env";
import {
  buildAppleAuthorizeUrl,
  buildGoogleAuthorizeUrl,
  buildMicrosoftAuthorizeUrl,
  cleanOAuthCredential,
  parseAppleUserPayload,
  resolveAppBaseUrl,
  sanitizeReturnToPath,
} from "./oauthHelpers";
import { isOwnerEmail } from "./owner";
import {
  getDirectGoogleOAuthCredentials,
  registerDirectGoogleAuthRoutes,
  resolveDirectGoogleOAuthCredentials,
} from "./googleDirectAuth";
import { registerEmailAuthRoutes } from "./emailAuth";
import { getMailProviderName, isMailerConfigured } from "./mailer";
import { getEmailRuntimeConfig } from "../email/config";
import { sdk } from "./sdk";

const APPLE_JWKS = createRemoteJWKSet(
  new URL("https://appleid.apple.com/auth/keys")
);
const GOOGLE_JWKS = createRemoteJWKSet(
  new URL("https://www.googleapis.com/oauth2/v3/certs")
);

function getGoogleOAuthCredentials(): {
  clientId: string;
  clientSecret: string;
} {
  return getDirectGoogleOAuthCredentials();
}

function hasGoogleDirectOAuth(): boolean {
  const { clientId, clientSecret } = getGoogleOAuthCredentials();
  return Boolean(clientId && clientSecret);
}

function hasMicrosoftDirectOAuth(): boolean {
  return Boolean(
    process.env.MICROSOFT_CLIENT_ID?.trim() &&
      process.env.MICROSOFT_CLIENT_SECRET?.trim()
  );
}

function hasAppleDirectOAuth(): boolean {
  return Boolean(process.env.APPLE_CLIENT_ID?.trim());
}

type OAuthFlowMode = "redirect" | "popup";

async function createOAuthStateToken(
  provider: "google" | "microsoft" | "apple",
  returnTo = "/",
  flowMode: OAuthFlowMode = "redirect"
): Promise<string> {
  const secret = new TextEncoder().encode(ENV.cookieSecret);
  return new SignJWT({
    provider,
    flowMode,
    nonce: randomBytes(12).toString("hex"),
    returnTo: sanitizeReturnToPath(returnTo),
  })
    .setProtectedHeader({ alg: "HS256", typ: "JWT" })
    .setIssuedAt()
    .setExpirationTime("15m")
    .sign(secret);
}

async function verifyOAuthStateToken(
  token: string | undefined,
  expectedProvider: "google" | "microsoft" | "apple"
): Promise<{ returnTo: string; flowMode: OAuthFlowMode } | null> {
  if (!token) return null;
  try {
    const secret = new TextEncoder().encode(ENV.cookieSecret);
    const { payload } = await jwtVerify(token, secret, { algorithms: ["HS256"] });
    if (payload.provider !== expectedProvider) return null;
    const flowMode: OAuthFlowMode =
      payload.flowMode === "popup" ? "popup" : "redirect";
    return { returnTo: sanitizeReturnToPath(payload.returnTo), flowMode };
  } catch {
    return null;
  }
}

function renderPopupCallbackHtml(payload: {
  ok: boolean;
  provider: "google" | "microsoft" | "apple";
  message?: string;
  returnTo?: string;
}): string {
  const fallbackTarget = payload.ok
    ? sanitizeReturnToPath(payload.returnTo)
    : `/login?${new URLSearchParams({
        authProvider: payload.provider,
        authError: payload.message || `${payload.provider}_oauth_failed`,
      }).toString()}`;
  const safeJson = JSON.stringify({
    type: payload.ok ? "OAUTH_AUTH_SUCCESS" : "OAUTH_AUTH_ERROR",
    provider: payload.provider,
    message: payload.message ?? "",
    fallbackTarget,
  }).replace(/</g, "\\u003c");
  return `<!doctype html>
<html>
<head><meta charset="utf-8" /><title>Lexed Authentication</title></head>
<body style="margin:0;min-height:100vh;display:grid;place-items:center;background:#000;color:#fff;font-family:system-ui,-apple-system,sans-serif;">
  <div style="text-align:center;padding:24px;">
    <p style="font-size:14px;opacity:0.86;">${
      payload.ok
        ? "Authentication successful. Returning to Lexed…"
        : payload.message || "Authentication could not be completed."
    }</p>
  </div>
  <script>
    (function() {
      var data = ${safeJson};
      if (window.opener) {
        window.opener.postMessage(data, "*");
        window.close();
      } else {
        window.location.href = data.fallbackTarget || "/";
      }
    })();
  </script>
</body>
</html>`;
}

function requestBaseUrl(req: Request): string {
  return resolveAppBaseUrl(
    process.env.APP_URL,
    req.get("x-forwarded-proto") || req.protocol,
    req.get("x-forwarded-host") || req.get("host")
  );
}

async function completeGoogleCodeExchange(params: {
  code: string;
  redirectUri: string;
  clientId: string;
  clientSecret: string;
  req: Request;
  res: Response;
}): Promise<{ openId: string; name: string; email: string | null }> {
  const tokenRes = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: params.clientId,
      client_secret: params.clientSecret,
      code: params.code,
      redirect_uri: params.redirectUri,
      grant_type: "authorization_code",
    }),
  });
  const tokenJson = (await tokenRes.json().catch(() => ({}))) as {
    access_token?: string;
    id_token?: string;
    error?: string;
    error_description?: string;
  };
  if (!tokenRes.ok || (!tokenJson.id_token && !tokenJson.access_token)) {
    throw new Error(
      tokenJson.error_description ||
        tokenJson.error ||
        "Google token exchange failed."
    );
  }

  let sub = "";
  let email: string | null = null;
  let emailVerified = false;
  let name: string | null = null;

  if (tokenJson.id_token) {
    const { payload } = await jwtVerify(tokenJson.id_token, GOOGLE_JWKS, {
      issuer: ["https://accounts.google.com", "accounts.google.com"],
      audience: params.clientId,
    });
    sub = typeof payload.sub === "string" ? payload.sub : "";
    email = typeof payload.email === "string" ? payload.email : null;
    emailVerified = Boolean(payload.email_verified);
    name = typeof payload.name === "string" ? payload.name : null;
  } else if (tokenJson.access_token) {
    const userInfoRes = await fetch(
      "https://openidconnect.googleapis.com/v1/userinfo",
      {
        headers: { authorization: `Bearer ${tokenJson.access_token}` },
      }
    );
    const profile = (await userInfoRes.json().catch(() => ({}))) as {
      sub?: string;
      email?: string;
      email_verified?: boolean;
      name?: string;
    };
    sub = typeof profile.sub === "string" ? profile.sub : "";
    email = typeof profile.email === "string" ? profile.email : null;
    emailVerified = Boolean(profile.email_verified);
    name = typeof profile.name === "string" ? profile.name : null;
  }

  if (!sub) {
    throw new Error("Google identity did not include a subject identifier.");
  }

  const displayName = name || email?.split("@")[0] || "Google User";
  const openId = `google:${sub}`;

  const role: "admin" | "user" =
    emailVerified && isOwnerEmail(email) ? "admin" : "user";
  await db.upsertUser({
    openId,
    name: displayName,
    email,
    loginMethod: "google",
    role,
    lastSignedIn: new Date(),
  });

  const sessionToken = await sdk.createSessionToken(openId, {
    name: displayName,
    email,
    role,
    loginMethod: "google",
    expiresInMs: ONE_YEAR_MS,
  });
  const cookieOptions = getSessionCookieOptions(params.req);
  params.res.cookie(COOKIE_NAME, sessionToken, {
    ...cookieOptions,
    maxAge: ONE_YEAR_MS,
  });

  return { openId, name: displayName, email };
}

export function registerOAuthRoutes(app: Express) {
  registerDirectGoogleAuthRoutes(app);
  registerEmailAuthRoutes(app);

  app.get("/api/auth/providers", (req: Request, res: Response) => {
    const baseUrl = requestBaseUrl(req);
    const authDomain = firebaseConfig.authDomain || `${ENV.firebaseProjectId}.firebaseapp.com`;
    const resolution = resolveDirectGoogleOAuthCredentials();
    const emailCfg = getEmailRuntimeConfig();
    res.json({
      google: "oauth",
      googleConfigured: Boolean(resolution.clientId && resolution.clientSecret),
      googleClientId: resolution.clientId || null,
      googleCredentialSource: resolution.source,
      googleConfigNote: resolution.configError,
      emailPassword: true,
      passwordResetEmailConfigured: isMailerConfigured(),
      passwordResetProvider: getMailProviderName(),
      emailProviderMode: emailCfg.mode,
      emailEffectiveMode: emailCfg.effectiveMode,
      passwordResetCooldownSeconds: 60,
      turnstileEnabled: Boolean(emailCfg.turnstileSecretKey),
      microsoft: hasMicrosoftDirectOAuth() ? "oauth" : "firebase",
      apple: hasAppleDirectOAuth() ? "oauth" : "firebase",
      callbacks: {
        google: `${baseUrl}/auth/callback`,
        legacyGoogle: `${baseUrl}/api/auth/google/callback`,
        microsoft: `${baseUrl}/api/auth/microsoft/callback`,
        apple: `${baseUrl}/api/auth/apple/callback`,
        firebaseHandler: `https://${authDomain}/__/auth/handler`,
      },
    });
  });

  app.get("/api/auth/google/url", async (req: Request, res: Response) => {
    const returnTo = sanitizeReturnToPath(req.query.returnTo);
    const { clientId, clientSecret } = getGoogleOAuthCredentials();
    const redirectUri = `${requestBaseUrl(req)}/api/auth/google/callback`;

    if (!clientId || !clientSecret) {
      res.status(400).json({
        error:
          "Google OAuth 2.0 credentials (GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET) are not configured on the server yet.",
        redirectUri,
      });
      return;
    }

    const state = await createOAuthStateToken("google", returnTo, "popup");
    const nonce = randomBytes(12).toString("hex");
    const url = buildGoogleAuthorizeUrl({
      clientId,
      redirectUri,
      state,
      nonce,
    });
    res.json({ url, redirectUri, clientId });
  });

  app.post("/api/auth/google/code", async (req: Request, res: Response) => {
    const body = req.body as { code?: unknown } | undefined;
    const code = typeof body?.code === "string" ? body.code.trim() : "";
    if (!code) {
      res.status(400).json({ error: "Google authorization code is required." });
      return;
    }

    const { clientId, clientSecret } = getGoogleOAuthCredentials();
    if (!clientId || !clientSecret) {
      res.status(400).json({
        error:
          "Google OAuth 2.0 credentials (GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET) are not configured on the server yet.",
      });
      return;
    }

    try {
      const user = await completeGoogleCodeExchange({
        code,
        redirectUri: "postmessage",
        clientId,
        clientSecret,
        req,
        res,
      });
      res.json({ ok: true, user });
    } catch (error) {
      res.status(400).json({
        error:
          error instanceof Error
            ? error.message
            : "Google OAuth 2.0 sign-in failed.",
      });
    }
  });

  app.get("/api/auth/google/start", async (req: Request, res: Response) => {
    const returnTo = sanitizeReturnToPath(req.query.returnTo);
    const { clientId, clientSecret } = getGoogleOAuthCredentials();
    const redirectUri = `${requestBaseUrl(req)}/api/auth/google/callback`;

    if (!clientId || !clientSecret) {
      const errorQuery = new URLSearchParams({
        authProvider: "google",
        authError: "google_oauth_unconfigured",
      });
      res.redirect(`/login?${errorQuery.toString()}`);
      return;
    }

    const state = await createOAuthStateToken("google", returnTo, "redirect");
    const nonce = randomBytes(12).toString("hex");
    const url = buildGoogleAuthorizeUrl({
      clientId,
      redirectUri,
      state,
      nonce,
    });
    res.redirect(url);
  });

  app.get(
    ["/api/auth/google/callback", "/api/auth/google/callback/"],
    async (req: Request, res: Response) => {
      const code = typeof req.query.code === "string" ? req.query.code : "";
      const state = typeof req.query.state === "string" ? req.query.state : "";
      const errMsg =
        typeof req.query.error_description === "string"
          ? req.query.error_description
          : typeof req.query.error === "string"
            ? req.query.error
            : "";

      const verifiedState = await verifyOAuthStateToken(state, "google");
      const flowMode = verifiedState?.flowMode ?? "redirect";

      const sendFailure = (codeStr: string) => {
        if (flowMode === "popup") {
          res.status(400).send(
            renderPopupCallbackHtml({
              ok: false,
              provider: "google",
              message: codeStr,
            })
          );
          return;
        }
        const params = new URLSearchParams({
          authProvider: "google",
          authError: codeStr,
        });
        res.redirect(`/login?${params.toString()}`);
      };

      if (errMsg || !code) {
        sendFailure(errMsg || "google_missing_code");
        return;
      }

      if (!verifiedState) {
        sendFailure("invalid_oauth_state");
        return;
      }

      const { clientId, clientSecret } = getGoogleOAuthCredentials();
      const redirectUri = `${requestBaseUrl(req)}/api/auth/google/callback`;

      try {
        await completeGoogleCodeExchange({
          code,
          redirectUri,
          clientId,
          clientSecret,
          req,
          res,
        });

        if (verifiedState.flowMode === "popup") {
          res.send(
            renderPopupCallbackHtml({
              ok: true,
              provider: "google",
              returnTo: verifiedState.returnTo || "/",
            })
          );
          return;
        }

        res.redirect(verifiedState.returnTo || "/");
      } catch (error) {
        sendFailure(
          error instanceof Error ? error.message : "google_oauth_failed"
        );
      }
    }
  );

  app.post("/api/auth/firebase", async (req: Request, res: Response) => {
    const body = req.body as { idToken?: unknown } | undefined;
    const idToken = typeof body?.idToken === "string" ? body.idToken.trim() : "";
    if (!idToken) {
      res.status(400).json({ error: "Firebase idToken is required" });
      return;
    }

    const identity = await sdk.verifyFirebaseIdToken(idToken);
    if (!identity) {
      res.status(401).json({ error: "Invalid Firebase ID token" });
      return;
    }

    const displayName =
      identity.name || identity.email?.split("@")[0] || "Lexed User";
    const role: "admin" | "user" =
      identity.emailVerified && isOwnerEmail(identity.email) ? "admin" : "user";
    await db.upsertUser({
      openId: identity.uid,
      name: displayName,
      email: identity.email,
      loginMethod: identity.loginMethod,
      role,
      lastSignedIn: new Date(),
    });

    const [user, sessionToken] = await Promise.all([
      db.getUserByOpenId(identity.uid),
      sdk.createSessionToken(identity.uid, {
        name: displayName,
        email: identity.email,
        role,
        loginMethod: identity.loginMethod,
        expiresInMs: ONE_YEAR_MS,
      }),
    ]);
    if (user) {
      void db.tryRestoreSealedVaultOnce(user.id, identity.uid, idToken);
    }

    const cookieOptions = getSessionCookieOptions(req);
    res.cookie(COOKIE_NAME, sessionToken, {
      ...cookieOptions,
      maxAge: ONE_YEAR_MS,
    });

    res.json({ user: user ?? null });
  });

  app.get("/api/auth/microsoft/url", async (req: Request, res: Response) => {
    const clientId = process.env.MICROSOFT_CLIENT_ID?.trim();
    const clientSecret = process.env.MICROSOFT_CLIENT_SECRET?.trim();
    if (!clientId || !clientSecret) {
      res.status(400).json({
        error:
          "Microsoft direct OAuth is not configured on the server. Enable Microsoft in Firebase Authentication or configure MICROSOFT_CLIENT_ID and MICROSOFT_CLIENT_SECRET.",
      });
      return;
    }
    const redirectUri = `${requestBaseUrl(req)}/api/auth/microsoft/callback`;
    const state = await createOAuthStateToken("microsoft");
    const url = buildMicrosoftAuthorizeUrl({
      clientId,
      redirectUri,
      state,
      tenant: process.env.MICROSOFT_TENANT_ID,
    });
    res.json({ url, redirectUri });
  });

  app.get(
    ["/api/auth/microsoft/callback", "/api/auth/microsoft/callback/"],
    async (req: Request, res: Response) => {
      const code = typeof req.query.code === "string" ? req.query.code : "";
      const state = typeof req.query.state === "string" ? req.query.state : "";
      const errMsg =
        typeof req.query.error_description === "string"
          ? req.query.error_description
          : typeof req.query.error === "string"
            ? req.query.error
            : "";

      if (errMsg || !code) {
        res.status(400).send(
          renderPopupCallbackHtml({
            ok: false,
            provider: "microsoft",
            message: errMsg || "Microsoft sign-in did not return an authorization code.",
          })
        );
        return;
      }

      const validState = await verifyOAuthStateToken(state, "microsoft");
      if (!validState) {
        res.status(400).send(
          renderPopupCallbackHtml({
            ok: false,
            provider: "microsoft",
            message: "Invalid or expired Microsoft OAuth state.",
          })
        );
        return;
      }

      const clientId = process.env.MICROSOFT_CLIENT_ID?.trim() || "";
      const clientSecret = process.env.MICROSOFT_CLIENT_SECRET?.trim() || "";
      const tenant = process.env.MICROSOFT_TENANT_ID?.trim() || "common";
      const redirectUri = `${requestBaseUrl(req)}/api/auth/microsoft/callback`;

      try {
        const tokenRes = await fetch(
          `https://login.microsoftonline.com/${encodeURIComponent(tenant)}/oauth2/v2.0/token`,
          {
            method: "POST",
            headers: { "content-type": "application/x-www-form-urlencoded" },
            body: new URLSearchParams({
              client_id: clientId,
              client_secret: clientSecret,
              code,
              redirect_uri: redirectUri,
              grant_type: "authorization_code",
            }),
          }
        );
        const tokenJson = (await tokenRes.json().catch(() => ({}))) as {
          access_token?: string;
          error_description?: string;
        };
        if (!tokenRes.ok || !tokenJson.access_token) {
          throw new Error(
            tokenJson.error_description || "Microsoft token exchange failed."
          );
        }

        const profileRes = await fetch("https://graph.microsoft.com/v1.0/me", {
          headers: { authorization: `Bearer ${tokenJson.access_token}` },
        });
        const profile = (await profileRes.json().catch(() => ({}))) as {
          id?: string;
          displayName?: string;
          mail?: string;
          userPrincipalName?: string;
        };
        if (!profileRes.ok || !profile.id) {
          throw new Error("Could not load Microsoft Graph profile.");
        }

        const email = profile.mail || profile.userPrincipalName || null;
        const displayName =
          profile.displayName || email?.split("@")[0] || "Microsoft User";
        const openId = `microsoft:${profile.id}`;

        await db.upsertUser({
          openId,
          name: displayName,
          email,
          loginMethod: "microsoft",
          role: isOwnerEmail(email) ? "admin" : "user",
          lastSignedIn: new Date(),
        });

        const sessionToken = await sdk.createSessionToken(openId, {
          name: displayName,
          expiresInMs: ONE_YEAR_MS,
        });
        const cookieOptions = getSessionCookieOptions(req);
        res.cookie(COOKIE_NAME, sessionToken, {
          ...cookieOptions,
          maxAge: ONE_YEAR_MS,
        });
        res.send(renderPopupCallbackHtml({ ok: true, provider: "microsoft" }));
      } catch (error) {
        res.status(502).send(
          renderPopupCallbackHtml({
            ok: false,
            provider: "microsoft",
            message:
              error instanceof Error
                ? error.message
                : "Microsoft OAuth failed.",
          })
        );
      }
    }
  );

  app.get("/api/auth/apple/url", async (req: Request, res: Response) => {
    const clientId = process.env.APPLE_CLIENT_ID?.trim();
    if (!clientId) {
      res.status(400).json({
        error:
          "Apple direct OAuth is not configured on the server. Enable Apple in Firebase Authentication or configure APPLE_CLIENT_ID.",
      });
      return;
    }
    const redirectUri = `${requestBaseUrl(req)}/api/auth/apple/callback`;
    const state = await createOAuthStateToken("apple");
    const nonce = randomBytes(12).toString("hex");
    const url = buildAppleAuthorizeUrl({ clientId, redirectUri, state, nonce });
    res.json({ url, redirectUri });
  });

  const handleAppleCallback = async (req: Request, res: Response) => {
    const source = (
      req.method === "POST" ? req.body : req.query
    ) as Record<string, unknown>;
    const state = typeof source?.state === "string" ? source.state : "";
    const idToken = typeof source?.id_token === "string" ? source.id_token : "";
    const errText = typeof source?.error === "string" ? source.error : "";

    if (errText || !idToken) {
      res.status(400).send(
        renderPopupCallbackHtml({
          ok: false,
          provider: "apple",
          message: errText || "Apple sign-in did not return an identity token.",
        })
      );
      return;
    }

    const validState = await verifyOAuthStateToken(state, "apple");
    if (!validState) {
      res.status(400).send(
        renderPopupCallbackHtml({
          ok: false,
          provider: "apple",
          message: "Invalid or expired Apple OAuth state.",
        })
      );
      return;
    }

    const clientId = process.env.APPLE_CLIENT_ID?.trim() || "";
    try {
      const { payload } = await jwtVerify(idToken, APPLE_JWKS, {
        issuer: "https://appleid.apple.com",
        audience: clientId,
      });
      const sub = typeof payload.sub === "string" ? payload.sub : "";
      if (!sub) throw new Error("Missing Apple subject identifier.");

      const appleUser = parseAppleUserPayload(source?.user);
      const email =
        appleUser.email ||
        (typeof payload.email === "string" ? payload.email : null);
      const emailVerified =
        payload.email_verified === true || payload.email_verified === "true";
      const displayName =
        appleUser.name || email?.split("@")[0] || "Apple User";
      const openId = `apple:${sub}`;

      await db.upsertUser({
        openId,
        name: displayName,
        email,
        loginMethod: "apple",
        role: emailVerified && isOwnerEmail(email) ? "admin" : "user",
        lastSignedIn: new Date(),
      });

      const sessionToken = await sdk.createSessionToken(openId, {
        name: displayName,
        expiresInMs: ONE_YEAR_MS,
      });
      const cookieOptions = getSessionCookieOptions(req);
      res.cookie(COOKIE_NAME, sessionToken, {
        ...cookieOptions,
        maxAge: ONE_YEAR_MS,
      });
      res.send(renderPopupCallbackHtml({ ok: true, provider: "apple" }));
    } catch (error) {
      res.status(401).send(
        renderPopupCallbackHtml({
          ok: false,
          provider: "apple",
          message:
            error instanceof Error ? error.message : "Apple OAuth failed.",
        })
      );
    }
  };

  app.post(
    ["/api/auth/apple/callback", "/api/auth/apple/callback/"],
    handleAppleCallback
  );
  app.get(
    ["/api/auth/apple/callback", "/api/auth/apple/callback/"],
    handleAppleCallback
  );

  app.post("/api/auth/logout", (req: Request, res: Response) => {
    const cookieOptions = getSessionCookieOptions(req);
    res.clearCookie(COOKIE_NAME, { ...cookieOptions, maxAge: -1 });
    res.json({ success: true });
  });
}
