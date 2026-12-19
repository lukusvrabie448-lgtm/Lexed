import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
} from "node:crypto";
import firebaseConfig from "../firebase-applet-config.json";
import { ENV } from "./_core/env";
import type { SavedPaymentMethodRecord, UserSettingsRecord } from "./db";
import type { LexedSkill } from "../shared/skills";

export type SealedUserVaultPayload = {
  version: 1;
  openId: string;
  updatedAt: string;
  planTier?: "free" | "pro" | "ultra" | "owner";
  stripeCustomerId?: string | null;
  stripeSubscriptionId?: string | null;
  subscriptionStatus?: string | null;
  currentPeriodEnd?: string | null;
  tokens?: {
    dailyRemaining: number;
    dailyResetAt: string;
    weeklyUsed: number;
    weeklyResetAt: string;
    purchasedTokens: number;
    processedStripeSessions?: string[];
  };
  settings?: Omit<UserSettingsRecord, "userId">;
  memories?: string[];
  skills?: LexedSkill[];
  paymentMethods?: Array<Omit<SavedPaymentMethodRecord, "userId">>;
};

const VAULT_PREFIX = "v1.";

function deriveVaultKey(): Buffer {
  return createHash("sha256")
    .update(`lexed-aes256-vault:${ENV.vaultKeySeed}`)
    .digest();
}

export function sealUserVaultPayload(
  openId: string,
  payload: SealedUserVaultPayload
): string {
  const key = deriveVaultKey();
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(`lexed-vault:${openId}`, "utf8"));
  const json = JSON.stringify(payload);
  const encrypted = Buffer.concat([cipher.update(json, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${VAULT_PREFIX}${iv.toString("base64url")}.${tag.toString("base64url")}.${encrypted.toString("base64url")}`;
}

export function unsealUserVaultPayload(
  openId: string,
  ciphertext: string
): SealedUserVaultPayload | null {
  if (typeof ciphertext !== "string" || !ciphertext.startsWith(VAULT_PREFIX)) {
    return null;
  }
  const rest = ciphertext.slice(VAULT_PREFIX.length);
  const parts = rest.split(".");
  if (parts.length !== 3) return null;
  try {
    const iv = Buffer.from(parts[0], "base64url");
    const tag = Buffer.from(parts[1], "base64url");
    const encrypted = Buffer.from(parts[2], "base64url");
    if (iv.length !== 12 || tag.length !== 16 || encrypted.length === 0) {
      return null;
    }
    const key = deriveVaultKey();
    const decipher = createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAAD(Buffer.from(`lexed-vault:${openId}`, "utf8"));
    decipher.setAuthTag(tag);
    const decrypted = Buffer.concat([
      decipher.update(encrypted),
      decipher.final(),
    ]).toString("utf8");
    const parsed = JSON.parse(decrypted) as SealedUserVaultPayload;
    if (!parsed || parsed.openId !== openId || parsed.version !== 1) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function getFirestoreDocUrl(uid: string): string {
  const projectId =
    ENV.firebaseProjectId || firebaseConfig.projectId || "lexed-710ee";
  const dbId =
    firebaseConfig.firestoreDatabaseId ||
    "ai-studio-b6a362f3-60ae-48a3-bf59-8c929308b97f";
  return `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/databases/${encodeURIComponent(dbId)}/documents/users/${encodeURIComponent(uid)}/private/vault`;
}

export async function readSealedVaultFromFirestore(
  uid: string,
  firebaseIdToken: string
): Promise<SealedUserVaultPayload | null> {
  if (!uid || !firebaseIdToken) return null;
  try {
    const res = await fetch(getFirestoreDocUrl(uid), {
      method: "GET",
      headers: {
        authorization: `Bearer ${firebaseIdToken}`,
      },
      signal: AbortSignal.timeout(4000),
    });
    if (!res.ok) return null;
    const json = (await res.json()) as {
      fields?: {
        ciphertext?: { stringValue?: string };
      };
    };
    const ciphertext = json.fields?.ciphertext?.stringValue;
    if (!ciphertext) return null;
    return unsealUserVaultPayload(uid, ciphertext);
  } catch {
    return null;
  }
}

export async function writeSealedVaultToFirestore(
  uid: string,
  firebaseIdToken: string,
  ciphertext: string
): Promise<boolean> {
  if (!uid || !firebaseIdToken || !ciphertext) return false;
  try {
    const url = `${getFirestoreDocUrl(uid)}?updateMask.fieldPaths=uid&updateMask.fieldPaths=ciphertext&updateMask.fieldPaths=updatedAtIso`;
    const res = await fetch(url, {
      method: "PATCH",
      headers: {
        authorization: `Bearer ${firebaseIdToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        fields: {
          uid: { stringValue: uid },
          ciphertext: { stringValue: ciphertext },
          updatedAtIso: { stringValue: new Date().toISOString() },
        },
      }),
      signal: AbortSignal.timeout(4000),
    });
    return res.ok;
  } catch {
    return false;
  }
}
