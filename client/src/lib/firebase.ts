import { initializeApp, getApps } from "firebase/app";
import {
  browserLocalPersistence,
  getAuth,
  GoogleAuthProvider,
  setPersistence,
  signInWithCustomToken,
  signInWithPopup,
  onAuthStateChanged,
  onIdTokenChanged,
  signOut,
  updateProfile,
  type User as FirebaseUser,
} from "firebase/auth";
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocFromServer,
  getDocs,
  getFirestore,
  limit,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
} from "firebase/firestore";
import firebaseConfig from "../../../firebase-applet-config.json";
import {
  normalizeCardBrand,
  type PaymentMethodBrand,
  type PaymentMethodSource,
  type PaymentMethodStatus,
  type SavedPaymentMethodSummary,
} from "@shared/paymentMethods";
import {
  formatOAuthCallbackError,
} from "./authHelpers";

const app = getApps().length ? getApps()[0] : initializeApp(firebaseConfig);
export const auth = getAuth(app);
if (typeof window !== "undefined") {
  auth.useDeviceLanguage();
  void setPersistence(auth, browserLocalPersistence).catch(() => undefined);
}
export const db = firebaseConfig.firestoreDatabaseId
  ? getFirestore(app, firebaseConfig.firestoreDatabaseId)
  : getFirestore(app);

export type OAuthProviderName = "google" | "email" | "microsoft";

export type AuthProviderStatus = {
  google: "oauth";
  googleConfigured?: boolean;
  googleClientId?: string | null;
  callbacks: {
    google: string;
    firebaseHandler: string;
  };
};

export const AUTH_CHANGED_EVENT = "lexed:auth-changed";
export const AUTH_ERROR_EVENT = "lexed:auth-error";

export enum OperationType {
  CREATE = "create",
  UPDATE = "update",
  DELETE = "delete",
  LIST = "list",
  GET = "get",
  WRITE = "write",
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map(provider => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error("Firestore Error: ", JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

async function testConnection() {
  try {
    await getDocFromServer(doc(db, "test", "connection"));
  } catch {
    // Non-blocking connection check; ignore missing test doc or offline status.
  }
}
if (typeof window !== "undefined") {
  void testConnection();
}

let signInInFlight: Promise<FirebaseUser | null> | null = null;

const syncedSessionByUid = new Map<string, number>();

export function markSessionCookieSynced(uid: string): void {
  if (!uid) return;
  syncedSessionByUid.set(uid, Date.now());
}

export function wasSessionCookieSyncedRecently(
  uid: string,
  withinMs = 60_000
): boolean {
  const ts = syncedSessionByUid.get(uid);
  return typeof ts === "number" && Date.now() - ts < withinMs;
}

export function broadcastAuthCompletion(uid?: string): void {
  if (typeof window === "undefined") return;
  try {
    if ("BroadcastChannel" in window) {
      const ch = new BroadcastChannel("lexed_auth_sync");
      ch.postMessage({ type: "LEXED_AUTH_COMPLETE", uid: uid ?? null, ts: Date.now() });
      ch.close();
    }
  } catch {
    // Ignore BroadcastChannel unavailability
  }
  try {
    window.localStorage.setItem("lexed:auth_sync_ts", String(Date.now()));
  } catch {
    // Ignore storage errors
  }
  window.dispatchEvent(new CustomEvent(AUTH_CHANGED_EVENT));
}

export async function syncFirestoreAccount(user: FirebaseUser): Promise<void> {
  const userPath = `users/${user.uid}`;
  try {
    const userRef = doc(db, "users", user.uid);
    const displayName = (
      user.displayName?.trim() ||
      user.email?.split("@")[0] ||
      "Lexed User"
    ).slice(0, 100);

    const existingProfile = await getDoc(userRef).catch(() => null);
    if (!existingProfile || !existingProfile.exists()) {
      await setDoc(
        userRef,
        {
          uid: user.uid,
          displayName,
          ...(user.photoURL ? { photoUrl: user.photoURL.slice(0, 500) } : {}),
          defaultModel: "Soka 5.5",
          defaultThinkingTier: "High",
          byokEnabled: false,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        },
        { merge: true }
      );
    } else {
      await setDoc(
        userRef,
        {
          displayName,
          ...(user.photoURL ? { photoUrl: user.photoURL.slice(0, 500) } : {}),
          updatedAt: serverTimestamp(),
        },
        { merge: true }
      );
    }

    if (user.email) {
      const privatePath = `users/${user.uid}/private/info`;
      const privateRef = doc(db, "users", user.uid, "private", "info");
      try {
        await setDoc(
          privateRef,
          {
            uid: user.uid,
            email: user.email.slice(0, 254),
            role: "member",
            updatedAt: serverTimestamp(),
          },
          { merge: true }
        );
      } catch (err) {
        handleFirestoreError(err, OperationType.WRITE, privatePath);
      }
    }
  } catch (error) {
    console.warn("[Firebase] Profile sync notice:", error);
    try {
      handleFirestoreError(error, OperationType.WRITE, userPath);
    } catch {
      // Logged structured JSON diagnostics without blocking login flow
    }
  }
}

export async function saveFirestoreSealedVault(
  ciphertext: string
): Promise<void> {
  const user = auth.currentUser;
  if (!user || !ciphertext) return;
  try {
    await setDoc(
      doc(db, "users", user.uid, "private", "vault"),
      {
        uid: user.uid,
        ciphertext,
        updatedAtIso: new Date().toISOString(),
        updatedAt: serverTimestamp(),
      },
      { merge: true }
    );
  } catch {
    // Best-effort client mirror; server also manages local and REST vault persistence
  }
}

export async function loadFirestoreSealedVault(
  uid: string
): Promise<string | null> {
  if (!uid) return null;
  try {
    const snap = await getDoc(doc(db, "users", uid, "private", "vault"));
    if (!snap.exists()) return null;
    const data = snap.data() as Record<string, unknown>;
    return typeof data.ciphertext === "string" && data.ciphertext.startsWith("v1.")
      ? data.ciphertext
      : null;
  } catch {
    return null;
  }
}

const exchangeSessionInFlight = new Map<string, Promise<void>>();

async function fetchWithAuthTimeout(
  input: RequestInfo | URL,
  init: RequestInit,
  timeoutMs = 15_000,
  timeoutMessage = "Authentication request timed out. Check your connection and try again."
): Promise<Response> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(input, {
      ...init,
      signal: controller.signal,
    });
  } catch (err) {
    if (err instanceof Error && err.name === "AbortError") {
      throw new Error(timeoutMessage);
    }
    throw err;
  } finally {
    window.clearTimeout(timer);
  }
}

export async function exchangeFirebaseSession(user: FirebaseUser): Promise<void> {
  const existing = exchangeSessionInFlight.get(user.uid);
  if (existing) return existing;

  const task = (async () => {
    markSessionCookieSynced(user.uid);
    const idToken = await user.getIdToken();
    const response = await fetchWithAuthTimeout(
      "/api/auth/firebase",
      {
        method: "POST",
        credentials: "include",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ idToken }),
      },
      12_000,
      "Lexed session verification timed out. Please try signing in again."
    );
    if (!response.ok) {
      syncedSessionByUid.delete(user.uid);
      const payload = (await response.json().catch(() => null)) as {
        error?: string;
      } | null;
      throw new Error(payload?.error || "Failed to establish Lexed session.");
    }
  })().finally(() => {
    exchangeSessionInFlight.delete(user.uid);
  });

  exchangeSessionInFlight.set(user.uid, task);
  return task;
}

export type AuthUiErrorDetail = {
  provider: OAuthProviderName;
  code: string;
  message: string;
  origin: string;
  isFramed: boolean;
  needsNewTab?: boolean;
  directStartUrl?: string;
};

export function describeFirebaseAuthError(
  error: unknown,
  provider: OAuthProviderName = "google"
): AuthUiErrorDetail {
  const code = String((error as { code?: string } | null)?.code || "auth/error");
  const origin = typeof window !== "undefined" ? window.location.origin : "";
  const isFramed =
    typeof window !== "undefined" ? window.self !== window.top : false;
  const label = provider === "google" ? "Google" : "Email";

  const rawMessage =
    error instanceof Error && error.message.trim() ? error.message.trim() : "";

  if (code === "auth/email-service-not-configured" || code === "auth/email-send-failed") {
    return {
      provider,
      code,
      origin,
      isFramed,
      message:
        rawMessage ||
        "Password reset email delivery is not configured on this server yet.",
    };
  }
  if (code === "auth/operation-not-allowed") {
    return {
      provider,
      code,
      origin,
      isFramed,
      message:
        "Email/password sign-in is handled by Lexed's account server. Refresh and try again.",
    };
  }
  if (code === "auth/invalid-credential" || code === "auth/wrong-password" || code === "auth/user-not-found") {
    return {
      provider,
      code,
      origin,
      isFramed,
      message:
        rawMessage ||
        "Incorrect email or password. Please check your credentials or create a new account.",
    };
  }
  if (code === "auth/email-already-in-use") {
    return {
      provider,
      code,
      origin,
      isFramed,
      message: "An account with this email already exists. Sign in or reset your password.",
    };
  }
  if (code === "auth/weak-password") {
    return {
      provider,
      code,
      origin,
      isFramed,
      message: "Password should be at least 6 characters long.",
    };
  }
  if (code === "auth/invalid-email") {
    return {
      provider,
      code,
      origin,
      isFramed,
      message: "Enter a valid email address.",
    };
  }
  if (code === "auth/too-many-requests") {
    return {
      provider,
      code,
      origin,
      isFramed,
      message: "Too many attempts. Wait a moment and try again.",
    };
  }
  if (code === "auth/network-request-failed") {
    return {
      provider,
      code,
      origin,
      isFramed,
      message: "Network error while signing in. Check your connection and try again.",
    };
  }
  if (code === "auth/popup-blocked") {
    return {
      provider,
      code,
      origin,
      isFramed,
      needsNewTab: true,
      message: `Your browser blocked the ${label} Sign-In popup inside this preview frame. Open Lexed in a new tab or allow popups.`,
    };
  }
  if (code === "auth/unauthorized-domain") {
    const hostname = (() => {
      try {
        return origin ? new URL(origin).hostname : "your app host";
      } catch {
        return origin || "your app host";
      }
    })();
    return {
      provider,
      code,
      origin,
      isFramed,
      message: `Add "${hostname}" in Firebase Console (${firebaseConfig.projectId}) → Authentication → Settings → Authorized domains.`,
    };
  }
  if (
    code === "auth/invalid-continue-uri" ||
    code === "auth/unauthorized-continue-uri" ||
    code === "auth/missing-continue-uri"
  ) {
    return {
      provider,
      code,
      origin,
      isFramed,
      message: `The redirect link for project "${firebaseConfig.projectId}" is invalid or unauthorized. Reload the page, verify ${origin || "your app domain"} is in Firebase Authorized domains, and ensure your Password Reset template Action URL uses the default https://${firebaseConfig.authDomain}/__/auth/action link.`,
    };
  }
  if (code === "auth/configuration-not-found") {
    return {
      provider,
      code,
      origin,
      isFramed,
      message: `Firebase Authentication is not initialized yet in project "${firebaseConfig.projectId}". Open Firebase Console → Authentication → click "Get started", then enable Google and Email/Password.`,
    };
  }
  return {
    provider,
    code,
    origin,
    isFramed,
    message:
      error instanceof Error
        ? error.message
        : `${label} Sign-In could not be completed.`,
  };
}

export function describeGoogleOAuthError(
  errorCode: string,
  callbackUrl?: string
): AuthUiErrorDetail {
  const origin = typeof window !== "undefined" ? window.location.origin : "";
  const isFramed =
    typeof window !== "undefined" ? window.self !== window.top : false;

  if (errorCode === "google_oauth_unconfigured") {
    return {
      provider: "google",
      code: "oauth/google-not-configured",
      origin,
      isFramed,
      message: callbackUrl
        ? `Google OAuth 2.0 credentials (GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET) are not configured yet. Add ${callbackUrl} as an Authorized Redirect URI in Google Cloud Console.`
        : "Google OAuth 2.0 credentials (GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET) are not configured on the server yet.",
    };
  }
  return {
    provider: "google",
    code: "oauth/google-error",
    origin,
    isFramed,
    message: errorCode || "Google OAuth 2.0 sign-in could not be completed.",
  };
}

export function isEmbeddedPreviewFrame(): boolean {
  return typeof window !== "undefined" && window.self !== window.top;
}

export function startGoogleOAuthRedirect(
  returnTo = "/"
): { redirected: boolean; detail?: AuthUiErrorDetail } {
  const safeReturn =
    returnTo.startsWith("/") && !returnTo.startsWith("//") ? returnTo : "/";
  const startPath = `/api/auth/google/start?returnTo=${encodeURIComponent(safeReturn)}`;
  if (typeof window === "undefined") {
    return { redirected: false };
  }

  const origin = window.location.origin;
  const fullStartUrl = `${origin}${startPath}`;
  const isFramed = window.self !== window.top;

  if (!isFramed) {
    window.location.assign(startPath);
    return { redirected: true };
  }

  try {
    if (window.top) {
      window.top.location.href = fullStartUrl;
      return { redirected: true };
    }
  } catch {
    // Embedded cross-origin preview frame restricts top navigation
  }

  return {
    redirected: false,
    detail: {
      provider: "google",
      code: "oauth/frame-top-redirect",
      origin,
      isFramed: true,
      needsNewTab: true,
      directStartUrl: fullStartUrl,
      message:
        "This preview frame blocked popups and top-tab redirects. Tap below to sign in with Google in a new tab.",
    },
  };
}

export async function fetchAuthProviderStatus(): Promise<AuthProviderStatus | null> {
  try {
    const res = await fetch("/api/auth/providers", { credentials: "include" });
    if (!res.ok) return null;
    return (await res.json()) as AuthProviderStatus;
  } catch {
    return null;
  }
}

export const DIRECT_GOOGLE_OAUTH_CLIENT_ID =
  "194999751444-j9ecou0fc98em31egu5cac85fs8lkdbm.apps.googleusercontent.com";

const GOOGLE_PKCE_STORAGE_KEY = "lexed:google_pkce_tx";

type StoredGooglePkceTx = {
  state: string;
  nonce: string;
  codeVerifier: string;
  redirectUri: string;
  returnTo: string;
  createdAt: number;
};

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function generatePkceCodeVerifier(): string {
  const bytes = new Uint8Array(48);
  window.crypto.getRandomValues(bytes);
  return bytesToBase64Url(bytes);
}

async function computePkceCodeChallenge(codeVerifier: string): Promise<string> {
  const data = new TextEncoder().encode(codeVerifier);
  const digest = await window.crypto.subtle.digest("SHA-256", data);
  return bytesToBase64Url(new Uint8Array(digest));
}

export async function startDirectGoogleOAuth(
  returnTo = "/"
): Promise<{ redirected: boolean; detail?: AuthUiErrorDetail }> {
  if (typeof window === "undefined") {
    return { redirected: false };
  }

  const safeReturn =
    returnTo.startsWith("/") && !returnTo.startsWith("//") ? returnTo : "/";
  const origin = window.location.origin;
  const redirectUri = `${origin}/auth/callback`;
  const codeVerifier = generatePkceCodeVerifier();
  const codeChallenge = await computePkceCodeChallenge(codeVerifier);

  const initRes = await fetchWithAuthTimeout(
    "/api/auth/google/init",
    {
      method: "POST",
      credentials: "include",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        codeChallenge,
        redirectUri,
        returnTo: safeReturn,
      }),
    },
    12_000,
    "Starting Google sign-in timed out. Please try again."
  );
  const initJson = (await initRes.json().catch(() => ({}))) as {
    authorizeUrl?: string;
    state?: string;
    nonce?: string;
    redirectUri?: string;
    error?: string;
  };

  if (!initRes.ok || !initJson.authorizeUrl || !initJson.state || !initJson.nonce) {
    throw new Error(
      initJson.error || "Could not initialize Google OAuth sign-in."
    );
  }

  const tx: StoredGooglePkceTx = {
    state: initJson.state,
    nonce: initJson.nonce,
    codeVerifier,
    redirectUri: initJson.redirectUri || redirectUri,
    returnTo: safeReturn,
    createdAt: Date.now(),
  };

  try {
    const serialized = JSON.stringify(tx);
    window.sessionStorage.setItem(GOOGLE_PKCE_STORAGE_KEY, serialized);
    window.localStorage.setItem(GOOGLE_PKCE_STORAGE_KEY, serialized);
  } catch {
    // Ignore storage quota issues; backend state JWT still secures the flow.
  }

  const isFramed = window.self !== window.top;
  if (!isFramed) {
    window.location.assign(initJson.authorizeUrl);
    return { redirected: true };
  }

  try {
    const newWindow = window.open(initJson.authorizeUrl, "_blank");
    if (newWindow) {
      return { redirected: true };
    }
  } catch {
    // Popup blocked
  }

  try {
    if (window.top) {
      window.top.location.href = initJson.authorizeUrl;
      return { redirected: true };
    }
  } catch {
    // Cross-origin preview iframe blocks top navigation
  }

  return {
    redirected: false,
    detail: {
      provider: "google",
      code: "oauth/frame-top-redirect",
      origin,
      isFramed: true,
      needsNewTab: true,
      directStartUrl: initJson.authorizeUrl,
      message:
        "This preview frame cannot navigate directly to Google Sign-In. Open Lexed in a new tab to continue.",
    },
  };
}

export async function completeDirectGoogleCallback(params: {
  code?: string | null;
  state?: string | null;
  error?: string | null;
  errorDescription?: string | null;
}): Promise<{ user: FirebaseUser | null; returnTo: string }> {
  if (params.error) {
    throw new Error(
      formatOAuthCallbackError(params.error, params.errorDescription)
    );
  }

  const code = params.code?.trim() || "";
  const state = params.state?.trim() || "";
  if (!code || !state) {
    throw new Error("Missing Google authorization code or OAuth state.");
  }

  let storedTx: StoredGooglePkceTx | null = null;
  if (typeof window !== "undefined") {
    try {
      const raw =
        window.sessionStorage.getItem(GOOGLE_PKCE_STORAGE_KEY) ||
        window.localStorage.getItem(GOOGLE_PKCE_STORAGE_KEY);
      window.sessionStorage.removeItem(GOOGLE_PKCE_STORAGE_KEY);
      window.localStorage.removeItem(GOOGLE_PKCE_STORAGE_KEY);
      if (raw) {
        storedTx = JSON.parse(raw) as StoredGooglePkceTx;
      }
    } catch {
      storedTx = null;
    }
  }

  if (!storedTx || storedTx.state !== state || !storedTx.codeVerifier) {
    throw new Error(
      "OAuth verification state expired or did not match this browser session. Please try signing in again."
    );
  }

  const res = await fetchWithAuthTimeout(
    "/api/auth/google",
    {
      method: "POST",
      credentials: "include",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        code,
        state,
        codeVerifier: storedTx.codeVerifier,
        nonce: storedTx.nonce,
        redirectUri: storedTx.redirectUri,
      }),
    },
    14_000,
    "Verifying Google sign-in timed out. Please try again."
  );

  const payload = (await res.json().catch(() => ({}))) as {
    customToken?: string | null;
    returnTo?: string;
    error?: string;
    user?: {
      uid?: string;
      email?: string | null;
      name?: string | null;
      picture?: string | null;
    };
  };

  if (!res.ok || !payload.user?.uid) {
    throw new Error(payload.error || "Google authentication verification failed.");
  }

  // Server already verified the Google ID token and issued the Lexed session cookie.
  let syncedUser: FirebaseUser | null = null;
  if (payload.customToken) {
    const customTokenPromise = signInWithCustomToken(auth, payload.customToken)
      .then(credential => {
        markSessionCookieSynced(credential.user.uid);
        if (
          payload.user?.picture &&
          credential.user.photoURL !== payload.user.picture
        ) {
          void updateProfile(credential.user, {
            displayName: payload.user.name || credential.user.displayName || undefined,
            photoURL: payload.user.picture,
          }).catch(() => undefined);
        }
        void syncFirestoreAccount(credential.user);
        broadcastAuthCompletion(credential.user.uid);
        return credential.user;
      })
      .catch(() => null);

    syncedUser = await Promise.race([
      customTokenPromise,
      new Promise<null>(resolve => window.setTimeout(() => resolve(null), 2200)),
    ]);
  }

  if (!syncedUser) {
    broadcastAuthCompletion(payload.user.uid);
  }

  return {
    user: syncedUser ?? auth.currentUser ?? null,
    returnTo:
      payload.returnTo &&
      payload.returnTo.startsWith("/") &&
      !payload.returnTo.startsWith("//")
        ? payload.returnTo
        : "/",
  };
}

export async function signInWithGooglePopup(): Promise<FirebaseUser> {
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: "select_account" });
  const credential = await signInWithPopup(auth, provider);
  await exchangeFirebaseSession(credential.user);
  void syncFirestoreAccount(credential.user);
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent(AUTH_CHANGED_EVENT));
  }
  return credential.user;
}

type EmailAuthServerUser = {
  id: number;
  openId: string;
  name: string | null;
  email: string | null;
  role: "user" | "admin";
  loginMethod: string | null;
};

function makeCodedAuthError(code: string, message: string): Error & { code: string } {
  const err = new Error(message) as Error & { code: string };
  err.code = code;
  return err;
}

export async function signInWithEmailPassword(
  email: string,
  pass: string
): Promise<EmailAuthServerUser> {
  const response = await fetchWithAuthTimeout(
    "/api/auth/email/signin",
    {
      method: "POST",
      credentials: "include",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email, password: pass }),
    },
    12_000,
    "Email sign-in timed out. Please try again."
  );
  const payload = (await response.json().catch(() => null)) as {
    ok?: boolean;
    code?: string;
    error?: string;
    user?: EmailAuthServerUser;
  } | null;

  if (!response.ok || !payload?.ok || !payload.user) {
    throw makeCodedAuthError(
      payload?.code || "auth/invalid-credential",
      payload?.error || "Incorrect email or password."
    );
  }

  broadcastAuthCompletion(payload.user.openId);
  return payload.user;
}

export async function signUpWithEmailPassword(
  email: string,
  pass: string
): Promise<EmailAuthServerUser> {
  const response = await fetchWithAuthTimeout(
    "/api/auth/email/register",
    {
      method: "POST",
      credentials: "include",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email, password: pass }),
    },
    12_000,
    "Account creation timed out. Please try again."
  );
  const payload = (await response.json().catch(() => null)) as {
    ok?: boolean;
    code?: string;
    error?: string;
    user?: EmailAuthServerUser;
  } | null;

  if (!response.ok || !payload?.ok || !payload.user) {
    throw makeCodedAuthError(
      payload?.code || "auth/error",
      payload?.error || "Could not create your account."
    );
  }

  broadcastAuthCompletion(payload.user.openId);
  return payload.user;
}

export async function sendPasswordReset(
  email: string
): Promise<{ message: string; delivery: string; cooldownSeconds?: number }> {
  const response = await fetchWithAuthTimeout(
    "/api/auth/forgot-password",
    {
      method: "POST",
      credentials: "include",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email }),
    },
    15_000,
    "Password reset request timed out. Please try again."
  );
  const payload = (await response.json().catch(() => null)) as {
    ok?: boolean;
    code?: string;
    delivery?: string;
    cooldownSeconds?: number;
    message?: string;
    error?: string;
  } | null;

  if (!response.ok || !payload?.ok) {
    throw makeCodedAuthError(
      payload?.code || "auth/email-send-failed",
      payload?.error || "Could not send password reset link."
    );
  }

  return {
    message:
      payload.message ||
      "If an account exists for that email, a password reset link is on its way. The link expires in 15 minutes.",
    delivery: payload.delivery || "queued",
    cooldownSeconds: payload.cooldownSeconds ?? 60,
  };
}

export async function signOutFirebase(): Promise<void> {
  try {
    await signOut(auth);
  } finally {
    await fetch("/api/auth/logout", {
      method: "POST",
      credentials: "include",
    }).catch(() => undefined);
    if (typeof window !== "undefined") {
      window.dispatchEvent(new CustomEvent(AUTH_CHANGED_EVENT));
    }
  }
}

export async function getFirebaseIdToken(): Promise<string | null> {
  const current = auth.currentUser;
  if (!current) return null;
  try {
    return await current.getIdToken();
  } catch {
    return null;
  }
}

export async function getAuthHeaders(): Promise<Record<string, string>> {
  const token = await getFirebaseIdToken();
  return token ? { Authorization: `Bearer ${token}` } : {};
}

export function subscribeToAuth(
  callback: (user: FirebaseUser | null) => void
): () => void {
  return onAuthStateChanged(auth, callback);
}

export function subscribeToIdToken(
  callback: (user: FirebaseUser | null) => void
): () => void {
  return onIdTokenChanged(auth, callback);
}

export async function signInWithFirebaseProvider(providerName: string): Promise<void> {
  throw new Error(`${providerName} authentication is not enabled. Please sign in with email and password or Google.`);
}

export type BaseStylePreference = "Default" | "Listener" | "Robot" | "Nerd" | "Cynic";
export type VoiceProviderPreference = "auto" | "groq" | "tavus" | "google";
export type AutoDeleteMonthsPreference = 3 | 18 | 36 | null;

export type FirestoreUserPreferences = {
  enableCustomization: boolean;
  baseStyle: BaseStylePreference;
  customInstructionsText: string;
  nickname: string;
  aboutYou: string;
  instructionsEnabled: boolean;
  memoryEnabled: boolean;
  voiceProvider: VoiceProviderPreference;
  voiceId: string;
  voiceTone: string;
  voiceStyle: string;
  activityEnabled: boolean;
  autoDeleteMonths: AutoDeleteMonthsPreference;
  defaultModel: string;
  defaultThinkingTier: string;
};

export type FirestoreMemoryRecord = {
  id: string;
  content: string;
  createdAtMs: number;
  updatedAtMs: number;
};

export type FirestoreInstructionRecord = {
  id: string;
  title: string;
  rule: string;
  enabled: boolean;
  createdAtMs: number;
};

export type FirestoreProfileRecord = {
  uid: string;
  displayName: string;
  photoUrl: string | null;
  defaultModel: string;
  defaultThinkingTier: string;
};

export type FirestoreThreadMessageRecord = {
  id: string;
  role: "user" | "assistant";
  content: string;
  model: string;
  thinkingTier: string;
  createdAtMs: number;
};

export type FirestoreThreadRecord = {
  id: string;
  title: string;
  model: string;
  thinkingTier: string;
  mode: string;
  status: "active" | "archived";
  messageCount: number;
  lastMessagePreview: string;
  updatedAtMs: number;
  messages: FirestoreThreadMessageRecord[];
};

const ALLOWED_MODELS = new Set([
  "Jaer 4.5",
  "Jaer 4.8",
  "Maer 3.6",
  "Maer 4.3",
  "Nore 5.1",
  "Nore 5.2",
  "Soka 5.5",
  "gemini-4-hydrogen",
  "gemini-3.1-flash-lite",
  "openai/gpt-oss-120b",
]);
const ALLOWED_TIERS = new Set(["Low", "Medium", "High", "Max", "Extreme"]);
const ALLOWED_STYLES = new Set<BaseStylePreference>([
  "Default",
  "Listener",
  "Robot",
  "Nerd",
  "Cynic",
]);
const ALLOWED_VOICE_PROVIDERS = new Set<VoiceProviderPreference>([
  "auto",
  "groq",
  "tavus",
  "google",
]);
const ALLOWED_MODES = new Set([
  "chat",
  "agent",
  "code",
  "research",
  "image",
  "video",
]);

function clampModel(value: unknown, fallback = "Soka 5.5"): string {
  return typeof value === "string" && ALLOWED_MODELS.has(value) ? value : fallback;
}

function clampTier(value: unknown, fallback = "High"): string {
  return typeof value === "string" && ALLOWED_TIERS.has(value) ? value : fallback;
}

function clampMode(value: unknown): string {
  return typeof value === "string" && ALLOWED_MODES.has(value) ? value : "chat";
}

function sanitizeFirestoreId(raw: string): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9_:-]/g, "-").slice(0, 128);
  return cleaned || "item";
}

function timestampToMs(ts: unknown): number {
  if (
    ts &&
    typeof ts === "object" &&
    "toMillis" in ts &&
    typeof (ts as { toMillis?: unknown }).toMillis === "function"
  ) {
    return (ts as { toMillis: () => number }).toMillis();
  }
  return Date.now();
}

export const DEFAULT_FIRESTORE_PREFERENCES: FirestoreUserPreferences = {
  enableCustomization: true,
  baseStyle: "Default",
  customInstructionsText: "",
  nickname: "",
  aboutYou: "",
  instructionsEnabled: true,
  memoryEnabled: true,
  voiceProvider: "auto",
  voiceId: "troy",
  voiceTone: "Warm",
  voiceStyle: "Conversational",
  activityEnabled: true,
  autoDeleteMonths: null,
  defaultModel: "Soka 5.5",
  defaultThinkingTier: "High",
};

function sanitizePreferences(
  input: Partial<FirestoreUserPreferences>,
  base: FirestoreUserPreferences = DEFAULT_FIRESTORE_PREFERENCES
): FirestoreUserPreferences {
  const autoDelete =
    input.autoDeleteMonths === undefined
      ? base.autoDeleteMonths
      : input.autoDeleteMonths === 3 ||
          input.autoDeleteMonths === 18 ||
          input.autoDeleteMonths === 36
        ? input.autoDeleteMonths
        : null;
  return {
    enableCustomization:
      typeof input.enableCustomization === "boolean"
        ? input.enableCustomization
        : base.enableCustomization,
    baseStyle:
      input.baseStyle && ALLOWED_STYLES.has(input.baseStyle)
        ? input.baseStyle
        : base.baseStyle,
    customInstructionsText:
      typeof input.customInstructionsText === "string"
        ? input.customInstructionsText.slice(0, 2000)
        : base.customInstructionsText,
    nickname:
      typeof input.nickname === "string"
        ? input.nickname.slice(0, 80)
        : base.nickname,
    aboutYou:
      typeof input.aboutYou === "string"
        ? input.aboutYou.slice(0, 1200)
        : base.aboutYou,
    instructionsEnabled:
      typeof input.instructionsEnabled === "boolean"
        ? input.instructionsEnabled
        : base.instructionsEnabled,
    memoryEnabled:
      typeof input.memoryEnabled === "boolean"
        ? input.memoryEnabled
        : base.memoryEnabled,
    voiceProvider:
      input.voiceProvider && ALLOWED_VOICE_PROVIDERS.has(input.voiceProvider)
        ? input.voiceProvider
        : base.voiceProvider,
    voiceId:
      typeof input.voiceId === "string" && input.voiceId.trim()
        ? input.voiceId.trim().slice(0, 80)
        : base.voiceId,
    voiceTone:
      typeof input.voiceTone === "string" && input.voiceTone.trim()
        ? input.voiceTone.trim().slice(0, 40)
        : base.voiceTone,
    voiceStyle:
      typeof input.voiceStyle === "string" && input.voiceStyle.trim()
        ? input.voiceStyle.trim().slice(0, 40)
        : base.voiceStyle,
    activityEnabled:
      typeof input.activityEnabled === "boolean"
        ? input.activityEnabled
        : base.activityEnabled,
    autoDeleteMonths: autoDelete,
    defaultModel: clampModel(input.defaultModel, base.defaultModel),
    defaultThinkingTier: clampTier(input.defaultThinkingTier, base.defaultThinkingTier),
  };
}

async function ensureVerifiedUserDoc(user: FirebaseUser): Promise<boolean> {
  if (!user.emailVerified) return false;
  const profileRef = doc(db, "users", user.uid);
  const snap = await getDoc(profileRef).catch(() => null);
  if (!snap || !snap.exists()) {
    await syncFirestoreAccount(user);
  }
  return true;
}

export async function loadFirestoreUserProfile(
  uid: string
): Promise<FirestoreProfileRecord | null> {
  const path = `users/${uid}`;
  try {
    const snap = await getDoc(doc(db, "users", uid));
    if (!snap.exists()) return null;
    const data = snap.data() as Record<string, unknown>;
    return {
      uid: String(data.uid || uid),
      displayName: String(data.displayName || "Lexed User"),
      photoUrl: typeof data.photoUrl === "string" ? data.photoUrl : null,
      defaultModel: clampModel(data.defaultModel),
      defaultThinkingTier: clampTier(data.defaultThinkingTier),
    };
  } catch (error) {
    console.warn("[Firestore] Could not load user profile:", error);
    try {
      handleFirestoreError(error, OperationType.GET, path);
    } catch {
      return null;
    }
  }
}

export async function loadFirestorePreferences(
  uid: string
): Promise<FirestoreUserPreferences | null> {
  const path = `users/${uid}/preferences/settings`;
  try {
    const snap = await getDoc(doc(db, "users", uid, "preferences", "settings"));
    if (!snap.exists()) return null;
    return sanitizePreferences(snap.data() as Partial<FirestoreUserPreferences>);
  } catch (error) {
    console.warn("[Firestore] Could not load preferences:", error);
    try {
      handleFirestoreError(error, OperationType.GET, path);
    } catch {
      return null;
    }
  }
}

export async function saveFirestorePreferences(
  patch: Partial<FirestoreUserPreferences>
): Promise<FirestoreUserPreferences | null> {
  const user = auth.currentUser;
  if (!user || !user.emailVerified) return null;
  const path = `users/${user.uid}/preferences/settings`;
  try {
    await ensureVerifiedUserDoc(user);
    const ref = doc(db, "users", user.uid, "preferences", "settings");
    const existingSnap = await getDoc(ref);
    if (!existingSnap.exists()) {
      const full = sanitizePreferences(patch, DEFAULT_FIRESTORE_PREFERENCES);
      await setDoc(ref, {
        uid: user.uid,
        ...full,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      return full;
    }
    const existingData = sanitizePreferences(
      existingSnap.data() as Partial<FirestoreUserPreferences>
    );
    const merged = sanitizePreferences(patch, existingData);
    await updateDoc(ref, {
      ...merged,
      updatedAt: serverTimestamp(),
    });
    if (patch.defaultModel !== undefined || patch.defaultThinkingTier !== undefined) {
      await updateDoc(doc(db, "users", user.uid), {
        defaultModel: merged.defaultModel,
        defaultThinkingTier: merged.defaultThinkingTier,
        updatedAt: serverTimestamp(),
      }).catch(() => undefined);
    }
    return merged;
  } catch (error) {
    console.warn("[Firestore] Could not save preferences:", error);
    try {
      handleFirestoreError(error, OperationType.WRITE, path);
    } catch {
      return null;
    }
  }
}

export async function listFirestoreMemories(
  uid: string
): Promise<FirestoreMemoryRecord[]> {
  const path = `users/${uid}/memories`;
  try {
    const q = query(
      collection(db, "users", uid, "memories"),
      where("ownerId", "==", uid),
      limit(100)
    );
    const snap = await getDocs(q);
    return snap.docs
      .map(d => {
        const data = d.data() as Record<string, unknown>;
        return {
          id: d.id,
          content: String(data.content || ""),
          createdAtMs: timestampToMs(data.createdAt),
          updatedAtMs: timestampToMs(data.updatedAt),
        };
      })
      .filter(item => item.content.length >= 2)
      .sort((a, b) => a.createdAtMs - b.createdAtMs);
  } catch (error) {
    console.warn("[Firestore] Could not list memories:", error);
    try {
      handleFirestoreError(error, OperationType.LIST, path);
    } catch {
      return [];
    }
  }
}

export async function saveFirestoreMemory(
  content: string,
  preferredId?: string
): Promise<FirestoreMemoryRecord | null> {
  const user = auth.currentUser;
  const trimmed = content.trim().slice(0, 500);
  if (!user || !user.emailVerified || trimmed.length < 2) return null;
  const memoryId = sanitizeFirestoreId(
    preferredId ||
      (typeof crypto !== "undefined" && "randomUUID" in crypto
        ? crypto.randomUUID()
        : `mem_${Date.now()}`)
  );
  const path = `users/${user.uid}/memories/${memoryId}`;
  try {
    await ensureVerifiedUserDoc(user);
    const existing = await listFirestoreMemories(user.uid);
    const duplicate = existing.find(
      item => item.content.trim().toLowerCase() === trimmed.toLowerCase()
    );
    if (duplicate) return duplicate;

    await setDoc(doc(db, "users", user.uid, "memories", memoryId), {
      ownerId: user.uid,
      content: trimmed,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    const now = Date.now();
    return { id: memoryId, content: trimmed, createdAtMs: now, updatedAtMs: now };
  } catch (error) {
    console.warn("[Firestore] Could not save memory:", error);
    try {
      handleFirestoreError(error, OperationType.CREATE, path);
    } catch {
      return null;
    }
  }
}

export async function deleteFirestoreMemory(memoryId: string): Promise<void> {
  const user = auth.currentUser;
  if (!user || !user.emailVerified || !memoryId) return;
  const cleanId = sanitizeFirestoreId(memoryId);
  const path = `users/${user.uid}/memories/${cleanId}`;
  try {
    await deleteDoc(doc(db, "users", user.uid, "memories", cleanId));
  } catch (error) {
    console.warn("[Firestore] Could not delete memory:", error);
    try {
      handleFirestoreError(error, OperationType.DELETE, path);
    } catch {
      // Logged structured error
    }
  }
}

export async function deleteFirestoreMemoryByContent(content: string): Promise<void> {
  const user = auth.currentUser;
  const needle = content.trim().toLowerCase();
  if (!user || !user.emailVerified || !needle) return;
  try {
    const existing = await listFirestoreMemories(user.uid);
    const matches = existing.filter(
      item => item.content.trim().toLowerCase() === needle
    );
    await Promise.all(matches.map(item => deleteFirestoreMemory(item.id)));
  } catch {
    // Error logged inside list/delete helpers
  }
}

export async function listFirestoreInstructions(
  uid: string
): Promise<FirestoreInstructionRecord[]> {
  const path = `users/${uid}/instructions`;
  try {
    const q = query(
      collection(db, "users", uid, "instructions"),
      where("ownerId", "==", uid),
      limit(50)
    );
    const snap = await getDocs(q);
    return snap.docs
      .map(d => {
        const data = d.data() as Record<string, unknown>;
        return {
          id: d.id,
          title: String(data.title || "Rule"),
          rule: String(data.rule || ""),
          enabled: typeof data.enabled === "boolean" ? data.enabled : true,
          createdAtMs: timestampToMs(data.createdAt),
        };
      })
      .filter(item => item.rule.length >= 2)
      .sort((a, b) => b.createdAtMs - a.createdAtMs);
  } catch (error) {
    console.warn("[Firestore] Could not list instructions:", error);
    try {
      handleFirestoreError(error, OperationType.LIST, path);
    } catch {
      return [];
    }
  }
}

export async function saveFirestoreInstruction(input: {
  id: string;
  title: string;
  rule: string;
  enabled: boolean;
}): Promise<void> {
  const user = auth.currentUser;
  const ruleId = sanitizeFirestoreId(input.id);
  const title = input.title.trim().slice(0, 80) || "Custom rule";
  const rule = input.rule.trim().slice(0, 1200);
  if (!user || !user.emailVerified || rule.length < 2) return;
  const path = `users/${user.uid}/instructions/${ruleId}`;
  try {
    await ensureVerifiedUserDoc(user);
    const ref = doc(db, "users", user.uid, "instructions", ruleId);
    const existing = await getDoc(ref);
    if (!existing.exists()) {
      await setDoc(ref, {
        ownerId: user.uid,
        title,
        rule,
        enabled: Boolean(input.enabled),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      await updateDoc(ref, {
        title,
        rule,
        enabled: Boolean(input.enabled),
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    console.warn("[Firestore] Could not save instruction:", error);
    try {
      handleFirestoreError(error, OperationType.WRITE, path);
    } catch {
      // Logged structured error
    }
  }
}

export async function deleteFirestoreInstruction(ruleId: string): Promise<void> {
  const user = auth.currentUser;
  if (!user || !user.emailVerified || !ruleId) return;
  const cleanId = sanitizeFirestoreId(ruleId);
  const path = `users/${user.uid}/instructions/${cleanId}`;
  try {
    await deleteDoc(doc(db, "users", user.uid, "instructions", cleanId));
  } catch (error) {
    console.warn("[Firestore] Could not delete instruction:", error);
    try {
      handleFirestoreError(error, OperationType.DELETE, path);
    } catch {
      // Logged structured error
    }
  }
}

export async function loadFirestoreThreads(
  uid: string
): Promise<FirestoreThreadRecord[]> {
  const path = `users/${uid}/threads`;
  try {
    const q = query(
      collection(db, "users", uid, "threads"),
      where("ownerId", "==", uid),
      limit(25)
    );
    const snap = await getDocs(q);
    const threads = snap.docs
      .map(d => {
        const data = d.data() as Record<string, unknown>;
        return {
          id: d.id,
          title: String(data.title || "New chat"),
          model: clampModel(data.model),
          thinkingTier: clampTier(data.thinkingTier),
          mode: clampMode(data.mode),
          status: (data.status === "archived" ? "archived" : "active") as
            | "active"
            | "archived",
          messageCount:
            typeof data.messageCount === "number" ? data.messageCount : 0,
          lastMessagePreview: String(data.lastMessagePreview || ""),
          updatedAtMs: timestampToMs(data.updatedAt),
        };
      })
      .filter(t => t.status === "active")
      .sort((a, b) => b.updatedAtMs - a.updatedAtMs)
      .slice(0, 20);

    const hydrated = await Promise.all(
      threads.map(async thread => {
        const msgPath = `users/${uid}/threads/${thread.id}/messages`;
        try {
          const mq = query(
            collection(db, "users", uid, "threads", thread.id, "messages"),
            where("ownerId", "==", uid),
            where("threadId", "==", thread.id),
            limit(60)
          );
          const msgSnap = await getDocs(mq);
          const messages: FirestoreThreadMessageRecord[] = msgSnap.docs
            .map(m => {
              const md = m.data() as Record<string, unknown>;
              return {
                id: m.id,
                role: (md.role === "user" ? "user" : "assistant") as
                  | "user"
                  | "assistant",
                content: String(md.content || ""),
                model: clampModel(md.model, thread.model),
                thinkingTier: clampTier(md.thinkingTier, thread.thinkingTier),
                createdAtMs: timestampToMs(md.createdAt),
              };
            })
            .filter(m => m.content.length > 0)
            .sort((a, b) => a.createdAtMs - b.createdAtMs);
          return { ...thread, messages };
        } catch (err) {
          console.warn("[Firestore] Could not load thread messages:", msgPath, err);
          return { ...thread, messages: [] as FirestoreThreadMessageRecord[] };
        }
      })
    );

    return hydrated;
  } catch (error) {
    console.warn("[Firestore] Could not load workspace threads:", error);
    try {
      handleFirestoreError(error, OperationType.LIST, path);
    } catch {
      return [];
    }
  }
}

export async function syncFirestoreThreadMessages(params: {
  threadId: string;
  title: string;
  model: string;
  thinkingTier: string;
  mode: string;
  messages: Array<{
    id: string;
    role: "user" | "assistant";
    content: string;
    model?: string;
    thinkingTier?: string;
  }>;
}): Promise<void> {
  const user = auth.currentUser;
  if (!user || !user.emailVerified) return;
  const threadId = sanitizeFirestoreId(params.threadId);
  const validMessages = params.messages
    .filter(m => m.content.trim().length > 0)
    .map(m => ({
      id: sanitizeFirestoreId(m.id),
      role: m.role,
      content: m.content.slice(0, 16000),
      model: clampModel(m.model ?? params.model),
      thinkingTier: clampTier(m.thinkingTier ?? params.thinkingTier),
    }));
  if (validMessages.length === 0) return;

  const threadPath = `users/${user.uid}/threads/${threadId}`;
  try {
    await ensureVerifiedUserDoc(user);
    const threadRef = doc(db, "users", user.uid, "threads", threadId);
    const existingThreadSnap = await getDoc(threadRef);
    const cleanTitle = (params.title.trim() || "New chat").slice(0, 140);
    const safeModel = clampModel(params.model);
    const safeTier = clampTier(params.thinkingTier);
    const safeMode = clampMode(params.mode);

    let currentCount = 0;
    const existingIds = new Set<string>();
    if (!existingThreadSnap.exists()) {
      await setDoc(threadRef, {
        ownerId: user.uid,
        title: cleanTitle,
        model: safeModel,
        thinkingTier: safeTier,
        mode: safeMode,
        status: "active",
        messageCount: 0,
        lastMessagePreview: "",
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      const data = existingThreadSnap.data() as Record<string, unknown>;
      if (data.status === "archived") return;
      currentCount = typeof data.messageCount === "number" ? data.messageCount : 0;
      const mq = query(
        collection(db, "users", user.uid, "threads", threadId, "messages"),
        where("ownerId", "==", user.uid),
        where("threadId", "==", threadId),
        limit(100)
      );
      const existingMsgsSnap = await getDocs(mq);
      for (const d of existingMsgsSnap.docs) existingIds.add(d.id);
    }

    const pending = validMessages.filter(m => !existingIds.has(m.id));
    for (let i = 0; i < pending.length; i += 2) {
      const chunk = pending.slice(i, i + 2);
      const batch = writeBatch(db);
      for (const msg of chunk) {
        const msgRef = doc(
          db,
          "users",
          user.uid,
          "threads",
          threadId,
          "messages",
          msg.id
        );
        batch.set(msgRef, {
          ownerId: user.uid,
          threadId,
          role: msg.role,
          content: msg.content,
          model: msg.model,
          thinkingTier: msg.thinkingTier,
          createdAt: serverTimestamp(),
        });
      }
      currentCount += chunk.length;
      const lastPreview = chunk[chunk.length - 1].content
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 240);
      batch.update(threadRef, {
        messageCount: currentCount,
        lastMessagePreview: lastPreview,
        model: safeModel,
        thinkingTier: safeTier,
        updatedAt: serverTimestamp(),
      });
      await batch.commit();
    }
  } catch (error) {
    console.warn("[Firestore] Could not sync thread messages:", error);
    try {
      handleFirestoreError(error, OperationType.WRITE, threadPath);
    } catch {
      // Logged structured error
    }
  }
}

export async function renameFirestoreThread(
  threadId: string,
  title: string
): Promise<void> {
  const user = auth.currentUser;
  if (!user || !user.emailVerified) return;
  const cleanId = sanitizeFirestoreId(threadId);
  const cleanTitle = title.trim().slice(0, 140);
  if (!cleanTitle) return;
  const path = `users/${user.uid}/threads/${cleanId}`;
  try {
    const ref = doc(db, "users", user.uid, "threads", cleanId);
    const snap = await getDoc(ref);
    if (!snap.exists()) return;
    await updateDoc(ref, {
      title: cleanTitle,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    console.warn("[Firestore] Could not rename thread:", error);
    try {
      handleFirestoreError(error, OperationType.UPDATE, path);
    } catch {
      // Logged structured error
    }
  }
}

export async function deleteFirestoreThread(threadId: string): Promise<void> {
  const user = auth.currentUser;
  if (!user || !user.emailVerified) return;
  const cleanId = sanitizeFirestoreId(threadId);
  const path = `users/${user.uid}/threads/${cleanId}`;
  try {
    const ref = doc(db, "users", user.uid, "threads", cleanId);
    const snap = await getDoc(ref);
    if (!snap.exists()) return;
    await deleteDoc(ref);
  } catch (error) {
    console.warn("[Firestore] Could not delete thread:", error);
    try {
      handleFirestoreError(error, OperationType.DELETE, path);
    } catch {
      // Logged structured error
    }
  }
}

function mapFirestorePaymentMethodDoc(
  id: string,
  data: Record<string, unknown>
): SavedPaymentMethodSummary | null {
  const last4 = String(data.last4 || "").trim();
  if (!/^[0-9]{4}$/.test(last4)) return null;
  const expMonth = Number(data.expMonth);
  const expYear = Number(data.expYear);
  if (
    !Number.isInteger(expMonth) ||
    expMonth < 1 ||
    expMonth > 12 ||
    !Number.isInteger(expYear) ||
    expYear < 2020 ||
    expYear > 2100
  ) {
    return null;
  }
  const rawSource = String(data.source || "manual");
  const source: PaymentMethodSource =
    rawSource === "stripe_setup" || rawSource === "stripe_subscription"
      ? rawSource
      : "manual";
  const status: PaymentMethodStatus =
    data.status === "inactive" ? "inactive" : "active";
  const rawPmId = String(data.stripePaymentMethodId || "").trim();
  const stripePaymentMethodId = /^pm_[a-zA-Z0-9_]+$/.test(rawPmId)
    ? rawPmId
    : "";

  return {
    id,
    brand: normalizeCardBrand(data.brand),
    last4,
    expMonth,
    expYear,
    holderName: String(data.holderName || "Cardholder").slice(0, 100),
    isDefault: Boolean(data.isDefault),
    status,
    source,
    stripePaymentMethodId,
    createdAtMs: timestampToMs(data.createdAt),
    updatedAtMs: timestampToMs(data.updatedAt),
  };
}

export async function listFirestorePaymentMethods(
  uid: string
): Promise<SavedPaymentMethodSummary[]> {
  const path = `users/${uid}/paymentMethods`;
  try {
    const q = query(
      collection(db, "users", uid, "paymentMethods"),
      where("ownerId", "==", uid),
      limit(20)
    );
    const snap = await getDocs(q);
    return snap.docs
      .map(d =>
        mapFirestorePaymentMethodDoc(d.id, d.data() as Record<string, unknown>)
      )
      .filter((item): item is SavedPaymentMethodSummary => item !== null)
      .sort((a, b) => {
        if (a.isDefault !== b.isDefault) return a.isDefault ? -1 : 1;
        return b.updatedAtMs - a.updatedAtMs;
      });
  } catch (error) {
    console.warn("[Firestore] Could not list saved payment methods:", error);
    try {
      handleFirestoreError(error, OperationType.LIST, path);
    } catch {
      return [];
    }
  }
}

export async function saveFirestorePaymentMethod(input: {
  id?: string;
  brand: PaymentMethodBrand;
  last4: string;
  expMonth: number;
  expYear: number;
  holderName: string;
  source?: PaymentMethodSource;
  stripePaymentMethodId?: string;
  status?: PaymentMethodStatus;
  setAsMain?: boolean;
}): Promise<SavedPaymentMethodSummary | null> {
  const user = auth.currentUser;
  if (!user || !user.emailVerified) return null;

  const cleanLast4 = String(input.last4 || "").replace(/\D+/g, "").slice(-4);
  if (!/^[0-9]{4}$/.test(cleanLast4)) return null;

  const expMonth = Math.trunc(Number(input.expMonth));
  const expYear = Math.trunc(Number(input.expYear));
  if (
    !Number.isInteger(expMonth) ||
    expMonth < 1 ||
    expMonth > 12 ||
    !Number.isInteger(expYear) ||
    expYear < 2020 ||
    expYear > 2100
  ) {
    return null;
  }

  const brand = normalizeCardBrand(input.brand);
  const holderName = (input.holderName?.trim() || "Cardholder").slice(0, 100);
  const source: PaymentMethodSource =
    input.source === "stripe_setup" || input.source === "stripe_subscription"
      ? input.source
      : "manual";
  const status: PaymentMethodStatus =
    input.status === "inactive" ? "inactive" : "active";
  const rawPmId = String(input.stripePaymentMethodId || "").trim();
  const stripePaymentMethodId = /^pm_[a-zA-Z0-9_]+$/.test(rawPmId)
    ? rawPmId
    : "";
  const makeDefault = input.setAsMain !== false;

  const collectionPath = `users/${user.uid}/paymentMethods`;
  try {
    await ensureVerifiedUserDoc(user);
    const q = query(
      collection(db, "users", user.uid, "paymentMethods"),
      where("ownerId", "==", user.uid),
      limit(20)
    );
    const existingSnap = await getDocs(q);
    const existingDocs = existingSnap.docs
      .map(d => ({
        ref: d.ref,
        item: mapFirestorePaymentMethodDoc(
          d.id,
          d.data() as Record<string, unknown>
        ),
      }))
      .filter(
        (entry): entry is { ref: typeof entry.ref; item: SavedPaymentMethodSummary } =>
          entry.item !== null
      );

    const requestedId = input.id ? sanitizeFirestoreId(input.id) : null;
    const matched = existingDocs.find(entry => {
      if (requestedId && entry.item.id === requestedId) return true;
      if (
        stripePaymentMethodId &&
        entry.item.stripePaymentMethodId === stripePaymentMethodId
      ) {
        return true;
      }
      return (
        entry.item.brand === brand &&
        entry.item.last4 === cleanLast4 &&
        entry.item.expMonth === expMonth &&
        entry.item.expYear === expYear
      );
    });

    const targetId = sanitizeFirestoreId(
      matched?.item.id ||
        requestedId ||
        (stripePaymentMethodId ? `pm_${stripePaymentMethodId.slice(3)}` : "") ||
        (typeof crypto !== "undefined" && "randomUUID" in crypto
          ? `card_${crypto.randomUUID()}`
          : `card_${Date.now()}`)
    );

    const batch = writeBatch(db);
    const shouldBeDefault = makeDefault || existingDocs.length === 0;

    if (shouldBeDefault) {
      for (const entry of existingDocs) {
        if (entry.item.id !== targetId && entry.item.isDefault) {
          batch.update(entry.ref, {
            isDefault: false,
            updatedAt: serverTimestamp(),
          });
        }
      }
    }

    const now = Date.now();
    if (matched) {
      batch.update(matched.ref, {
        holderName,
        expMonth,
        expYear,
        isDefault: shouldBeDefault ? true : matched.item.isDefault,
        status,
        stripePaymentMethodId:
          stripePaymentMethodId || matched.item.stripePaymentMethodId,
        updatedAt: serverTimestamp(),
      });
      await batch.commit();
      return {
        ...matched.item,
        holderName,
        expMonth,
        expYear,
        isDefault: shouldBeDefault ? true : matched.item.isDefault,
        status,
        stripePaymentMethodId:
          stripePaymentMethodId || matched.item.stripePaymentMethodId,
        updatedAtMs: now,
      };
    }

    const targetRef = doc(db, "users", user.uid, "paymentMethods", targetId);
    batch.set(targetRef, {
      ownerId: user.uid,
      brand,
      last4: cleanLast4,
      expMonth,
      expYear,
      holderName,
      isDefault: shouldBeDefault,
      status,
      source,
      stripePaymentMethodId,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    await batch.commit();

    return {
      id: targetId,
      brand,
      last4: cleanLast4,
      expMonth,
      expYear,
      holderName,
      isDefault: shouldBeDefault,
      status,
      source,
      stripePaymentMethodId,
      createdAtMs: now,
      updatedAtMs: now,
    };
  } catch (error) {
    console.warn("[Firestore] Could not save payment method:", error);
    try {
      handleFirestoreError(error, OperationType.WRITE, collectionPath);
    } catch {
      return null;
    }
  }
}

export async function setDefaultFirestorePaymentMethod(
  methodId: string
): Promise<boolean> {
  const user = auth.currentUser;
  if (!user || !user.emailVerified || !methodId) return false;
  const cleanId = sanitizeFirestoreId(methodId);
  const path = `users/${user.uid}/paymentMethods/${cleanId}`;
  try {
    const q = query(
      collection(db, "users", user.uid, "paymentMethods"),
      where("ownerId", "==", user.uid),
      limit(20)
    );
    const snap = await getDocs(q);
    const target = snap.docs.find(d => d.id === cleanId);
    if (!target) return false;

    const batch = writeBatch(db);
    for (const d of snap.docs) {
      const data = d.data() as Record<string, unknown>;
      if (d.id === cleanId) {
        batch.update(d.ref, {
          isDefault: true,
          status: "active",
          updatedAt: serverTimestamp(),
        });
      } else if (data.isDefault === true) {
        batch.update(d.ref, {
          isDefault: false,
          updatedAt: serverTimestamp(),
        });
      }
    }
    await batch.commit();
    return true;
  } catch (error) {
    console.warn("[Firestore] Could not set main payment method:", error);
    try {
      handleFirestoreError(error, OperationType.UPDATE, path);
    } catch {
      return false;
    }
  }
}

export async function setStatusFirestorePaymentMethod(
  methodId: string,
  status: PaymentMethodStatus
): Promise<boolean> {
  const user = auth.currentUser;
  if (!user || !user.emailVerified || !methodId) return false;
  const cleanId = sanitizeFirestoreId(methodId);
  const path = `users/${user.uid}/paymentMethods/${cleanId}`;
  try {
    const ref = doc(db, "users", user.uid, "paymentMethods", cleanId);
    const snap = await getDoc(ref);
    if (!snap.exists()) return false;
    await updateDoc(ref, {
      status: status === "inactive" ? "inactive" : "active",
      updatedAt: serverTimestamp(),
    });
    return true;
  } catch (error) {
    console.warn("[Firestore] Could not update payment method status:", error);
    try {
      handleFirestoreError(error, OperationType.UPDATE, path);
    } catch {
      return false;
    }
  }
}

export async function deleteFirestorePaymentMethod(
  methodId: string
): Promise<void> {
  const user = auth.currentUser;
  if (!user || !user.emailVerified || !methodId) return;
  const cleanId = sanitizeFirestoreId(methodId);
  const path = `users/${user.uid}/paymentMethods/${cleanId}`;
  try {
    const q = query(
      collection(db, "users", user.uid, "paymentMethods"),
      where("ownerId", "==", user.uid),
      limit(20)
    );
    const snap = await getDocs(q);
    const target = snap.docs.find(d => d.id === cleanId);
    if (!target) return;

    const targetData = target.data() as Record<string, unknown>;
    const remaining = snap.docs
      .filter(d => d.id !== cleanId)
      .map(d => ({
        ref: d.ref,
        item: mapFirestorePaymentMethodDoc(
          d.id,
          d.data() as Record<string, unknown>
        ),
      }))
      .filter(
        (entry): entry is { ref: typeof entry.ref; item: SavedPaymentMethodSummary } =>
          entry.item !== null
      )
      .sort((a, b) => b.item.updatedAtMs - a.item.updatedAtMs);

    const batch = writeBatch(db);
    batch.delete(target.ref);
    if (targetData.isDefault === true && remaining.length > 0) {
      const replacement =
        remaining.find(entry => entry.item.status === "active") ?? remaining[0];
      batch.update(replacement.ref, {
        isDefault: true,
        updatedAt: serverTimestamp(),
      });
    }
    await batch.commit();
  } catch (error) {
    console.warn("[Firestore] Could not delete payment method:", error);
    try {
      handleFirestoreError(error, OperationType.DELETE, path);
    } catch {
      // Logged structured error
    }
  }
}





