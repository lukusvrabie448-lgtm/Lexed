import { initializeApp, getApps } from "firebase/app";
import {
  getAuth,
  GoogleAuthProvider,
  signInWithPopup,
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  sendPasswordResetEmail,
  onAuthStateChanged,
  onIdTokenChanged,
  signOut,
  type User as FirebaseUser,
} from "firebase/auth";
import {
  doc,
  getDoc,
  getDocFromServer,
  getFirestore,
  serverTimestamp,
  setDoc,
} from "firebase/firestore";
import firebaseConfig from "../../../firebase-applet-config.json";
import { buildPasswordResetRedirectUrl } from "./authHelpers";

const app = getApps().length ? getApps()[0] : initializeApp(firebaseConfig);
export const auth = getAuth(app);
if (typeof window !== "undefined") {
  auth.useDeviceLanguage();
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

export async function syncFirestoreAccount(user: FirebaseUser): Promise<void> {
  const userPath = `users/${user.uid}`;
  try {
    const userRef = doc(db, "users", user.uid);
    const existingProfile = await getDoc(userRef);
    const displayName = (
      user.displayName?.trim() ||
      user.email?.split("@")[0] ||
      "Lexed User"
    ).slice(0, 100);

    if (!existingProfile.exists()) {
      await setDoc(userRef, {
        uid: user.uid,
        displayName,
        ...(user.photoURL ? { photoUrl: user.photoURL.slice(0, 500) } : {}),
        defaultModel: "Soka 5.5",
        defaultThinkingTier: "High",
        byokEnabled: false,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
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
        const existingPrivate = await getDoc(privateRef);
        if (!existingPrivate.exists()) {
          await setDoc(privateRef, {
            uid: user.uid,
            email: user.email.slice(0, 254),
            role: "member",
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        }
      } catch (err) {
        handleFirestoreError(err, OperationType.WRITE, privatePath);
      }
    }

    const creditPath = `users/${user.uid}/credits/account`;
    const creditRef = doc(db, "users", user.uid, "credits", "account");
    try {
      const existingCredit = await getDoc(creditRef);
      if (!existingCredit.exists()) {
        await setDoc(creditRef, {
          uid: user.uid,
          balance: 500,
          dailyAllowance: 500,
          byokEnabled: false,
          lastResetAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, creditPath);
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

export async function exchangeFirebaseSession(user: FirebaseUser): Promise<void> {
  const idToken = await user.getIdToken();
  const response = await fetch("/api/auth/firebase", {
    method: "POST",
    credentials: "include",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ idToken }),
  });
  if (!response.ok) {
    const payload = (await response.json().catch(() => null)) as {
      error?: string;
    } | null;
    throw new Error(payload?.error || "Failed to establish Lexed session.");
  }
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

  if (code === "auth/invalid-credential" || code === "auth/wrong-password" || code === "auth/user-not-found") {
    return {
      provider,
      code,
      origin,
      isFramed,
      message: "Incorrect email or password. Please check your credentials or create a new account.",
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
  if (code === "auth/operation-not-allowed") {
    return {
      provider,
      code,
      origin,
      isFramed,
      message: `${label} sign-in is not enabled yet in Lexed Authentication for project "${firebaseConfig.projectId}".`,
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

export async function signInWithGooglePopup(): Promise<FirebaseUser> {
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: "select_account" });
  const credential = await signInWithPopup(auth, provider);
  await exchangeFirebaseSession(credential.user);
  await syncFirestoreAccount(credential.user);
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent(AUTH_CHANGED_EVENT));
  }
  return credential.user;
}

export async function signInWithEmailPassword(
  email: string,
  pass: string
): Promise<FirebaseUser> {
  const credential = await signInWithEmailAndPassword(auth, email, pass);
  await exchangeFirebaseSession(credential.user);
  await syncFirestoreAccount(credential.user);
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent(AUTH_CHANGED_EVENT));
  }
  return credential.user;
}

export async function signUpWithEmailPassword(
  email: string,
  pass: string
): Promise<FirebaseUser> {
  const credential = await createUserWithEmailAndPassword(auth, email, pass);
  await exchangeFirebaseSession(credential.user);
  await syncFirestoreAccount(credential.user);
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent(AUTH_CHANGED_EVENT));
  }
  return credential.user;
}

export async function sendPasswordReset(
  email: string
): Promise<{ redirectedTo: string }> {
  await sendPasswordResetEmail(auth, email);
  return {
    redirectedTo: `https://${firebaseConfig.authDomain}`,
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



