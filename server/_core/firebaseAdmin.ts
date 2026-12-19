import {
  getApp,
  getApps,
  initializeApp,
  type App,
} from "firebase-admin/app";
import { getAuth, type Auth, type UserRecord } from "firebase-admin/auth";
import firebaseConfig from "../../firebase-applet-config.json";
import { ENV } from "./env";

let cachedAdminApp: App | null = null;

export function getFirebaseAdminApp(): App {
  if (cachedAdminApp) return cachedAdminApp;
  if (getApps().length > 0) {
    cachedAdminApp = getApp();
    return cachedAdminApp;
  }

  const projectId =
    ENV.firebaseProjectId || firebaseConfig.projectId || "lexed-710ee";

  cachedAdminApp = initializeApp({
    projectId,
  });

  return cachedAdminApp;
}

export function getFirebaseAdminAuth(): Auth {
  return getAuth(getFirebaseAdminApp());
}

export function deriveGoogleFirebaseUid(sub: string): string {
  const cleanSub = sub.trim();
  if (!cleanSub || /\s/.test(cleanSub) || cleanSub.includes("/")) {
    throw new Error("Invalid Google subject identifier.");
  }
  const uid = `google:${cleanSub}`;
  if (uid.length > 128) {
    throw new Error("Derived Firebase UID exceeds maximum allowed length.");
  }
  return uid;
}

export type VerifiedGoogleUserProfile = {
  sub: string;
  email: string;
  emailVerified: boolean;
  name: string | null;
  picture: string | null;
};

function isFirebaseErrorWithCode(
  error: unknown,
  code: string
): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === code
  );
}

export async function findOrCreateGoogleFirebaseUser(
  profile: VerifiedGoogleUserProfile,
  adminAuth: Auth = getFirebaseAdminAuth()
): Promise<UserRecord> {
  if (!profile.emailVerified) {
    throw new Error("Google account email must be verified.");
  }
  const stableUid = deriveGoogleFirebaseUid(profile.sub);
  const displayName =
    profile.name?.trim() || profile.email.split("@")[0] || "Lexed User";
  const photoURL =
    profile.picture && /^https:\/\//i.test(profile.picture)
      ? profile.picture
      : undefined;

  try {
    const existing = await adminAuth.getUser(stableUid);
    const needsUpdate =
      existing.email !== profile.email ||
      !existing.emailVerified ||
      (displayName && existing.displayName !== displayName) ||
      (photoURL && existing.photoURL !== photoURL);

    if (needsUpdate) {
      // Apply profile sync without blocking login response once verified identity matches
      void adminAuth
        .updateUser(stableUid, {
          email: profile.email,
          emailVerified: true,
          displayName,
          ...(photoURL ? { photoURL } : {}),
        })
        .catch(() => undefined);
    }
    return existing;
  } catch (error) {
    if (!isFirebaseErrorWithCode(error, "auth/user-not-found")) {
      throw error;
    }
  }

  try {
    return await adminAuth.createUser({
      uid: stableUid,
      email: profile.email,
      emailVerified: true,
      displayName,
      ...(photoURL ? { photoURL } : {}),
    });
  } catch (error) {
    if (!isFirebaseErrorWithCode(error, "auth/email-already-exists")) {
      throw error;
    }

    // Existing Firebase account created under the legacy Firebase Google provider.
    const existingByEmail = await adminAuth.getUserByEmail(profile.email);
    const matchesGoogleSub = existingByEmail.providerData.some(
      provider => provider.providerId === "google.com" && provider.uid === profile.sub
    );
    if (!existingByEmail.emailVerified && !matchesGoogleSub) {
      throw new Error(
        "An unverified account already exists for this email address."
      );
    }

    void adminAuth
      .updateUser(existingByEmail.uid, {
        emailVerified: true,
        ...(displayName && !existingByEmail.displayName ? { displayName } : {}),
        ...(photoURL && !existingByEmail.photoURL ? { photoURL } : {}),
      })
      .catch(() => undefined);
    return existingByEmail;
  }
}

export async function createFirebaseCustomTokenForGoogleUser(
  profile: VerifiedGoogleUserProfile,
  adminAuth: Auth = getFirebaseAdminAuth()
): Promise<{ uid: string; customToken: string }> {
  if (!profile.emailVerified) {
    throw new Error("Google account email must be verified.");
  }
  const stableUid = deriveGoogleFirebaseUid(profile.sub);
  const claims = {
    authMethod: "google_oauth_direct",
    googleSub: profile.sub,
    email: profile.email,
    email_verified: true,
  };

  // Run lookup and custom-token signing concurrently for the fast path (stableUid).
  const [userOutcome, optimisticToken] = await Promise.all([
    findOrCreateGoogleFirebaseUser(profile, adminAuth),
    adminAuth.createCustomToken(stableUid, claims).catch(() => null),
  ]);

  if (userOutcome.uid === stableUid && optimisticToken) {
    return { uid: userOutcome.uid, customToken: optimisticToken };
  }

  const customToken = await adminAuth.createCustomToken(userOutcome.uid, claims);
  return { uid: userOutcome.uid, customToken };
}
