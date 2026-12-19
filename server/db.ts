import { and, desc, eq, gt, isNull, lte, or, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/mysql2";
import fs from "node:fs";
import path from "node:path";
import { randomBytes } from "node:crypto";
import {
  InsertUser,
  User,
  emailCredentials,
  emailOutbox,
  mcpServers,
  passwordResetTokens,
  providerUsage,
  suppressedEmails,
  tokenBalances,
  userMemories,
  users,
} from "../drizzle/schema";
import { ENV } from "./_core/env";
import { isOwnerEmail } from "./_core/owner";
import {
  FREE_DAILY_TOKENS,
  getDailyTokensForPlan,
  GUEST_MAX_USES,
  PRO_DAILY_TOKENS,
  ULTRA_DAILY_TOKENS,
} from "../shared/accessTier";
import {
  BUILTIN_SKILLS,
  normalizeSkillSlug,
  type LexedSkill,
} from "../shared/skills";
import {
  computeUsageSnapshot,
  consumeFromTokenBuckets,
  type UsageSnapshotMetrics,
} from "../shared/tokenEconomy";
import {
  normalizeCardBrand,
  type PaymentMethodBrand,
  type PaymentMethodSource,
  type PaymentMethodStatus,
} from "../shared/paymentMethods";
import {
  readSealedVaultFromFirestore,
  sealUserVaultPayload,
  unsealUserVaultPayload,
  type SealedUserVaultPayload,
} from "./sealed-vault";

let _db: ReturnType<typeof drizzle> | null = null;

type LocalUserRecord = {
  id: number;
  openId: string;
  name: string | null;
  email: string | null;
  loginMethod: string | null;
  role: "user" | "admin";
  tokenVersion?: number;
  createdAt: string;
  updatedAt: string;
  lastSignedIn: string;
};

type LocalTokenRecord = {
  userId: number;
  balance: number;
  lastResetAt: string;
  dailyRemaining?: number;
  dailyResetAt?: string;
  weeklyUsed?: number;
  weeklyResetAt?: string;
  purchasedTokens?: number;
  processedStripeSessions?: string[];
};

type LocalMemoryRecord = {
  id: number;
  userId: number;
  content: string;
  createdAt: string;
  updatedAt: string;
};

type LocalMcpRecord = {
  id: number;
  ownerUserId: number;
  name: string;
  endpoint: string;
  transport: "http" | "sse" | "local";
  authHeaders: string | null;
  enabled: number;
  lastHealth: string;
  toolCount: number;
  createdAt: string;
  updatedAt: string;
};

export type InstructionRuleRecord = {
  id: string;
  title: string;
  rule: string;
  enabled: boolean;
  createdAt: string;
};

export type AutoDeleteMonths = 3 | 18 | 36 | null;

export type BasePersonalityStyle = "Default" | "Listener" | "Robot" | "Nerd" | "Cynic";

export type UserSettingsRecord = {
  userId: number;
  enableCustomization: boolean;
  baseStyle: BasePersonalityStyle;
  customInstructionsText: string;
  nickname: string;
  aboutYou: string;
  instructionsEnabled: boolean;
  instructions: InstructionRuleRecord[];
  memoryEnabled: boolean;
  voiceProvider: "auto" | "groq" | "tavus" | "google";
  voiceId: string;
  voiceTone: string;
  voiceStyle: string;
  activityEnabled: boolean;
  autoDeleteMonths: AutoDeleteMonths;
  updatedAt: string;
};

export type AudioRecordingRecord = {
  id: string;
  userId: number;
  title: string;
  voiceId: string;
  provider: string;
  tone: string;
  transcriptPreview: string;
  createdAt: string;
};

export type PublicShareMessage = {
  role: "user" | "assistant";
  content: string;
  meta?: string;
};

export type PublicShareRecord = {
  id: string;
  userId: number;
  threadId: string;
  kind: "chat" | "response";
  title: string;
  featureLabel: string | null;
  messages: PublicShareMessage[];
  createdAt: string;
};

export type UserSubscriptionRecord = {
  userId: number;
  planTier: "free" | "pro" | "ultra";
  stripeCustomerId: string | null;
  stripeSubscriptionId: string | null;
  status: string;
  currentPeriodEnd: string | null;
  updatedAt: string;
};

export type GuestUsageRecord = {
  guestKey: string;
  usesUsed: number;
  updatedAt: string;
};

export type SavedPaymentMethodRecord = {
  id: string;
  userId: number;
  brand: PaymentMethodBrand;
  last4: string;
  expMonth: number;
  expYear: number;
  holderName: string;
  isDefault: boolean;
  status: PaymentMethodStatus;
  source: PaymentMethodSource;
  stripePaymentMethodId: string;
  createdAt: string;
  updatedAt: string;
};

export type UserSkillRecord = LexedSkill & {
  userId: number;
};

export type PendingActionPreviewField = {
  key: string;
  label: string;
  value: string;
  multiline?: boolean;
};

export type PendingActionRecord = {
  id: string;
  userId: number;
  functionName: string;
  toolkit: string;
  title: string;
  summary: string;
  args: Record<string, unknown>;
  previewFields: PendingActionPreviewField[];
  status: "pending" | "executed" | "discarded";
  createdAt: string;
  expiresAt: string;
};

export type ConnectedServiceRecord = {
  id: string;
  toolkit: string;
  name: string;
  status: "ACTIVE" | "NEEDS_TAKEOVER";
  alias: string;
  dataSource: "user_tos_profile";
  createdAt: string;
};

export type TosConnectorConsentRecord = {
  userId: number;
  termsAccepted: boolean;
  termsVersion: string;
  termsAcceptedAt: string | null;
  accounts: ConnectedServiceRecord[];
  updatedAt: string;
};

export type WorkspaceDocRecord = {
  id: string;
  userId: number;
  title: string;
  content: string;
  service: string;
  updatedAt: string;
};

type LocalStore = {
  nextUserId: number;
  nextMemoryId: number;
  nextMcpId: number;
  users: LocalUserRecord[];
  tokenBalances: LocalTokenRecord[];
  memories: LocalMemoryRecord[];
  mcpServers: LocalMcpRecord[];
  userSettings: UserSettingsRecord[];
  audioRecordings: AudioRecordingRecord[];
  publicShares: PublicShareRecord[];
  userSubscriptions: UserSubscriptionRecord[];
  guestUsages: GuestUsageRecord[];
  paymentMethods: SavedPaymentMethodRecord[];
  skills: UserSkillRecord[];
  pendingActions: PendingActionRecord[];
  tosConnectorConsents: TosConnectorConsentRecord[];
  workspaceDocs: WorkspaceDocRecord[];
  emailCredentials: LocalEmailCredentialRecord[];
  passwordResetTokens: LocalPasswordResetTokenRecord[];
  emailOutbox: EmailOutboxRecord[];
  suppressedEmails: SuppressedEmailRecord[];
  providerUsage: ProviderUsageRecord[];
};

export type EmailOutboxStatus =
  | "pending"
  | "sending"
  | "sent"
  | "failed"
  | "dead_letter";

export type EmailOutboxRecord = {
  id: string;
  idempotencyKey: string;
  recipientEmail: string;
  subject: string;
  htmlBody: string;
  textBody: string;
  templateType: string;
  status: EmailOutboxStatus;
  attempts: number;
  maxAttempts: number;
  nextAttemptAt: string;
  providerUsed: string | null;
  lastError: string | null;
  lockedAt: string | null;
  createdAt: string;
  sentAt: string | null;
};

export type SuppressedEmailReason = "hard_bounce" | "complaint" | "manual";

export type SuppressedEmailRecord = {
  id: number;
  email: string;
  reason: SuppressedEmailReason;
  provider: string;
  sourceEventId: string | null;
  createdAt: string;
};

export type ProviderUsageRecord = {
  provider: string;
  utcDate: string;
  count: number;
  updatedAt: string;
};

type LocalEmailCredentialRecord = {
  id: number;
  userId: number;
  email: string;
  passwordHash: string;
  createdAt: string;
  updatedAt: string;
};

type LocalPasswordResetTokenRecord = {
  id: number;
  userId: number;
  email: string;
  tokenHash: string;
  expiresAt: string;
  usedAt: string | null;
  createdAt: string;
};

const STORE_DIR = path.resolve(process.cwd(), ".lexed-data");
const STORE_PATH = path.join(STORE_DIR, "store.json");

let _localStore: LocalStore | null = null;

function defaultUserSettings(userId: number): UserSettingsRecord {
  return {
    userId,
    enableCustomization: true,
    baseStyle: "Default",
    customInstructionsText: "",
    nickname: "",
    aboutYou: "",
    instructionsEnabled: true,
    instructions: [],
    memoryEnabled: true,
    voiceProvider: "auto",
    voiceId: "troy",
    voiceTone: "Warm",
    voiceStyle: "Conversational",
    activityEnabled: true,
    autoDeleteMonths: null,
    updatedAt: new Date().toISOString(),
  };
}

function loadLocalStore(): LocalStore {
  if (_localStore) return _localStore;
  try {
    if (fs.existsSync(STORE_PATH)) {
      const parsed = JSON.parse(fs.readFileSync(STORE_PATH, "utf8")) as Partial<LocalStore>;
      _localStore = {
        nextUserId: Number(parsed.nextUserId) || 1,
        nextMemoryId: Number(parsed.nextMemoryId) || 1,
        nextMcpId: Number(parsed.nextMcpId) || 1,
        users: Array.isArray(parsed.users) ? parsed.users : [],
        tokenBalances: Array.isArray(parsed.tokenBalances) ? parsed.tokenBalances : [],
        memories: Array.isArray(parsed.memories) ? parsed.memories : [],
        mcpServers: Array.isArray(parsed.mcpServers) ? parsed.mcpServers : [],
        userSettings: Array.isArray(parsed.userSettings) ? parsed.userSettings : [],
        audioRecordings: Array.isArray(parsed.audioRecordings) ? parsed.audioRecordings : [],
        publicShares: Array.isArray(parsed.publicShares) ? parsed.publicShares : [],
        userSubscriptions: Array.isArray(parsed.userSubscriptions) ? parsed.userSubscriptions : [],
        guestUsages: Array.isArray(parsed.guestUsages) ? parsed.guestUsages : [],
        paymentMethods: Array.isArray(parsed.paymentMethods) ? parsed.paymentMethods : [],
        skills: Array.isArray(parsed.skills) ? parsed.skills : [],
        pendingActions: Array.isArray(parsed.pendingActions) ? parsed.pendingActions : [],
        tosConnectorConsents: Array.isArray(parsed.tosConnectorConsents) ? parsed.tosConnectorConsents : [],
        workspaceDocs: Array.isArray(parsed.workspaceDocs) ? parsed.workspaceDocs : [],
        emailCredentials: Array.isArray(parsed.emailCredentials) ? parsed.emailCredentials : [],
        passwordResetTokens: Array.isArray(parsed.passwordResetTokens) ? parsed.passwordResetTokens : [],
        emailOutbox: Array.isArray(parsed.emailOutbox) ? parsed.emailOutbox : [],
        suppressedEmails: Array.isArray(parsed.suppressedEmails) ? parsed.suppressedEmails : [],
        providerUsage: Array.isArray(parsed.providerUsage) ? parsed.providerUsage : [],
      };
      return _localStore;
    }
  } catch (error) {
    console.warn("[Database] Could not read local store:", error);
  }
  _localStore = {
    nextUserId: 1,
    nextMemoryId: 1,
    nextMcpId: 1,
    users: [],
    tokenBalances: [],
    memories: [],
    mcpServers: [],
    userSettings: [],
    audioRecordings: [],
    publicShares: [],
    userSubscriptions: [],
    guestUsages: [],
    paymentMethods: [],
    skills: [],
    pendingActions: [],
    tosConnectorConsents: [],
    workspaceDocs: [],
    emailCredentials: [],
    passwordResetTokens: [],
    emailOutbox: [],
    suppressedEmails: [],
    providerUsage: [],
  };
  return _localStore;
}

function saveLocalStore(store: LocalStore) {
  try {
    fs.mkdirSync(STORE_DIR, { recursive: true });
    const tmpPath = `${STORE_PATH}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(store, null, 2), "utf8");
    fs.renameSync(tmpPath, STORE_PATH);
  } catch (error) {
    console.warn("[Database] Could not persist local store:", error);
  }
}

function toUser(record: LocalUserRecord): User {
  return {
    id: record.id,
    openId: record.openId,
    name: record.name,
    email: record.email,
    loginMethod: record.loginMethod,
    role: record.role,
    tokenVersion: record.tokenVersion ?? 1,
    createdAt: new Date(record.createdAt),
    updatedAt: new Date(record.updatedAt),
    lastSignedIn: new Date(record.lastSignedIn),
  };
}

export async function getDb() {
  if (!_db && process.env.DATABASE_URL) {
    try {
      _db = drizzle(process.env.DATABASE_URL);
    } catch (error) {
      console.warn("[Database] Failed to connect:", error);
      _db = null;
    }
  }
  return _db;
}

export async function upsertUser(user: InsertUser): Promise<void> {
  if (!user.openId) throw new Error("User openId is required for upsert");
  const db = await getDb();
  if (!db) {
    const store = loadLocalStore();
    const nowIso = (user.lastSignedIn ?? new Date()).toISOString();
    const existing = store.users.find(entry => entry.openId === user.openId);
    const computedRole: "user" | "admin" =
      user.role ??
      (isOwnerEmail(user.email) || (ENV.ownerOpenId && user.openId === ENV.ownerOpenId)
        ? "admin"
        : existing?.role ?? "user");
    if (existing) {
      if (user.name !== undefined) existing.name = user.name ?? null;
      if (user.email !== undefined) existing.email = user.email ?? null;
      if (user.loginMethod !== undefined) existing.loginMethod = user.loginMethod ?? null;
      existing.role = computedRole;
      existing.lastSignedIn = nowIso;
      existing.updatedAt = new Date().toISOString();
    } else {
      store.users.push({
        id: store.nextUserId++,
        openId: user.openId,
        name: user.name ?? null,
        email: user.email ?? null,
        loginMethod: user.loginMethod ?? null,
        role: computedRole,
        createdAt: nowIso,
        updatedAt: nowIso,
        lastSignedIn: nowIso,
      });
    }
    saveLocalStore(store);
    return;
  }

  const values: InsertUser = { openId: user.openId };
  const updateSet: Record<string, unknown> = {};
  const textFields = ["name", "email", "loginMethod"] as const;
  for (const field of textFields) {
    if (user[field] !== undefined) {
      values[field] = user[field] ?? null;
      updateSet[field] = user[field] ?? null;
    }
  }
  if (user.lastSignedIn !== undefined) {
    values.lastSignedIn = user.lastSignedIn;
    updateSet.lastSignedIn = user.lastSignedIn;
  }
  if (user.role !== undefined) {
    values.role = user.role;
    updateSet.role = user.role;
  } else if (user.openId === ENV.ownerOpenId || isOwnerEmail(user.email)) {
    values.role = "admin";
    updateSet.role = "admin";
  }
  if (!values.lastSignedIn) values.lastSignedIn = new Date();
  if (Object.keys(updateSet).length === 0) updateSet.lastSignedIn = new Date();
  await db
    .insert(users)
    .values(values)
    .onDuplicateKeyUpdate({ set: updateSet });
}

export async function getUserByOpenId(openId: string) {
  const db = await getDb();
  if (!db) {
    const store = loadLocalStore();
    const record = store.users.find(entry => entry.openId === openId);
    return record ? toUser(record) : undefined;
  }
  const result = await db
    .select()
    .from(users)
    .where(eq(users.openId, openId))
    .limit(1);
  return result.length > 0 ? result[0] : undefined;
}

const utcDateKey = (date: Date) => date.toISOString().slice(0, 10);

export type TokenSnapshot = {
  balance: number;
  isOwner: boolean;
  lastResetAt: Date | null;
};

export type UserPlanStatus = {
  isPro: boolean;
  isUltra: boolean;
  planTier: "free" | "pro" | "ultra" | "owner";
  stripeCustomerId: string | null;
  stripeSubscriptionId: string | null;
  subscriptionStatus: string | null;
  currentPeriodEnd: string | null;
};

export async function getUserPlanStatus(
  userId: number,
  isOwner: boolean
): Promise<UserPlanStatus> {
  if (isOwner) {
    return {
      isPro: true,
      isUltra: true,
      planTier: "owner",
      stripeCustomerId: null,
      stripeSubscriptionId: null,
      subscriptionStatus: "owner",
      currentPeriodEnd: null,
    };
  }
  const store = loadLocalStore();
  const sub = store.userSubscriptions.find(entry => entry.userId === userId);
  if (!sub || (sub.planTier !== "pro" && sub.planTier !== "ultra")) {
    return {
      isPro: false,
      isUltra: false,
      planTier: "free",
      stripeCustomerId: sub?.stripeCustomerId ?? null,
      stripeSubscriptionId: sub?.stripeSubscriptionId ?? null,
      subscriptionStatus: sub?.status ?? null,
      currentPeriodEnd: sub?.currentPeriodEnd ?? null,
    };
  }
  const isUltra = sub.planTier === "ultra";
  return {
    isPro: true,
    isUltra,
    planTier: isUltra ? "ultra" : "pro",
    stripeCustomerId: sub.stripeCustomerId,
    stripeSubscriptionId: sub.stripeSubscriptionId,
    subscriptionStatus: sub.status,
    currentPeriodEnd: sub.currentPeriodEnd,
  };
}

export async function setUserStripeSubscription(input: {
  userId: number;
  planTier: "free" | "pro" | "ultra";
  stripeCustomerId?: string | null;
  stripeSubscriptionId?: string | null;
  status: string;
  currentPeriodEnd?: string | null;
}): Promise<UserPlanStatus> {
  const store = loadLocalStore();
  let existing = store.userSubscriptions.find(entry => entry.userId === input.userId);
  const nowIso = new Date().toISOString();
  if (!existing) {
    existing = {
      userId: input.userId,
      planTier: input.planTier,
      stripeCustomerId: input.stripeCustomerId ?? null,
      stripeSubscriptionId: input.stripeSubscriptionId ?? null,
      status: input.status,
      currentPeriodEnd: input.currentPeriodEnd ?? null,
      updatedAt: nowIso,
    };
    store.userSubscriptions.push(existing);
  } else {
    existing.planTier = input.planTier;
    if (input.stripeCustomerId !== undefined) existing.stripeCustomerId = input.stripeCustomerId;
    if (input.stripeSubscriptionId !== undefined) existing.stripeSubscriptionId = input.stripeSubscriptionId;
    existing.status = input.status;
    if (input.currentPeriodEnd !== undefined) existing.currentPeriodEnd = input.currentPeriodEnd;
    existing.updatedAt = nowIso;
  }

  if (input.planTier === "pro" || input.planTier === "ultra") {
    const targetTokens =
      input.planTier === "ultra" ? ULTRA_DAILY_TOKENS : PRO_DAILY_TOKENS;
    const tokenEntry = store.tokenBalances.find(entry => entry.userId === input.userId);
    if (tokenEntry && tokenEntry.balance < targetTokens) {
      tokenEntry.balance = targetTokens;
      tokenEntry.lastResetAt = nowIso;
    } else if (!tokenEntry) {
      store.tokenBalances.push({
        userId: input.userId,
        balance: targetTokens,
        lastResetAt: nowIso,
      });
    }
  }
  saveLocalStore(store);
  return getUserPlanStatus(input.userId, false);
}

export function findUserIdByStripeCustomer(customerId: string): number | null {
  if (!customerId) return null;
  const store = loadLocalStore();
  const found = store.userSubscriptions.find(entry => entry.stripeCustomerId === customerId);
  return found ? found.userId : null;
}

export async function setUserStripeCustomerId(
  userId: number,
  stripeCustomerId: string
): Promise<void> {
  if (!stripeCustomerId) return;
  const store = loadLocalStore();
  const nowIso = new Date().toISOString();
  const existing = store.userSubscriptions.find(entry => entry.userId === userId);
  if (!existing) {
    store.userSubscriptions.push({
      userId,
      planTier: "free",
      stripeCustomerId,
      stripeSubscriptionId: null,
      status: "none",
      currentPeriodEnd: null,
      updatedAt: nowIso,
    });
  } else {
    existing.stripeCustomerId = stripeCustomerId;
    existing.updatedAt = nowIso;
  }
  saveLocalStore(store);
}

export async function listUserPaymentMethods(
  userId: number
): Promise<SavedPaymentMethodRecord[]> {
  const store = loadLocalStore();
  return store.paymentMethods
    .filter(entry => entry.userId === userId)
    .sort((a, b) => {
      if (a.isDefault !== b.isDefault) return a.isDefault ? -1 : 1;
      return Date.parse(b.updatedAt) - Date.parse(a.updatedAt);
    })
    .map(entry => ({ ...entry }));
}

export async function upsertUserPaymentMethod(
  userId: number,
  input: {
    id?: string;
    brand: unknown;
    last4: string;
    expMonth: number;
    expYear: number;
    holderName: string;
    stripePaymentMethodId?: string;
    source?: PaymentMethodSource;
    status?: PaymentMethodStatus;
    setAsMain?: boolean;
  }
): Promise<SavedPaymentMethodRecord> {
  const store = loadLocalStore();
  const nowIso = new Date().toISOString();
  const cleanLast4 = input.last4.replace(/\D+/g, "").slice(-4);
  if (!/^[0-9]{4}$/.test(cleanLast4)) {
    throw new Error("Only valid 4-digit card last4 values can be stored.");
  }
  const cleanExpMonth = Math.min(12, Math.max(1, Math.trunc(input.expMonth)));
  const cleanExpYear = Math.min(2100, Math.max(2020, Math.trunc(input.expYear)));
  const cleanHolder = input.holderName.trim().slice(0, 100) || "Cardholder";
  const cleanBrand = normalizeCardBrand(input.brand);
  const cleanStripePmId =
    input.stripePaymentMethodId && /^pm_[a-zA-Z0-9_]+$/.test(input.stripePaymentMethodId)
      ? input.stripePaymentMethodId.slice(0, 128)
      : "";
  const cleanSource: PaymentMethodSource =
    input.source === "stripe_setup" || input.source === "stripe_subscription"
      ? input.source
      : "manual";
  const cleanStatus: PaymentMethodStatus =
    input.status === "inactive" ? "inactive" : "active";
  const setAsMain = input.setAsMain !== false;

  const userCards = store.paymentMethods.filter(entry => entry.userId === userId);
  let target =
    (input.id
      ? userCards.find(entry => entry.id === input.id)
      : undefined) ||
    (cleanStripePmId
      ? userCards.find(entry => entry.stripePaymentMethodId === cleanStripePmId)
      : undefined) ||
    userCards.find(
      entry =>
        entry.brand === cleanBrand &&
        entry.last4 === cleanLast4 &&
        entry.expMonth === cleanExpMonth &&
        entry.expYear === cleanExpYear
    );

  if (setAsMain) {
    for (const entry of store.paymentMethods) {
      if (entry.userId === userId) {
        entry.isDefault = false;
      }
    }
  }

  if (!target) {
    if (userCards.length >= 2) {
      throw new Error(
        "Maximum of 2 saved cards reached. Remove a card before adding a new one."
      );
    }
    const cleanId =
      input.id && /^[a-zA-Z0-9_:-]{1,128}$/.test(input.id)
        ? input.id
        : cleanStripePmId || `pm_local_${randomBytes(6).toString("hex")}`;
    const hasAnyDefault = userCards.some(c => c.isDefault);
    target = {
      id: cleanId,
      userId,
      brand: cleanBrand,
      last4: cleanLast4,
      expMonth: cleanExpMonth,
      expYear: cleanExpYear,
      holderName: cleanHolder,
      isDefault: setAsMain || !hasAnyDefault,
      status: cleanStatus,
      source: cleanSource,
      stripePaymentMethodId: cleanStripePmId,
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    store.paymentMethods.unshift(target);
  } else {
    target.brand = cleanBrand;
    target.last4 = cleanLast4;
    target.expMonth = cleanExpMonth;
    target.expYear = cleanExpYear;
    target.holderName = cleanHolder;
    if (cleanStripePmId) target.stripePaymentMethodId = cleanStripePmId;
    if (input.source) target.source = cleanSource;
    target.status = cleanStatus;
    if (setAsMain) target.isDefault = true;
    target.updatedAt = nowIso;
  }

  // Enforce hard maximum of 2 saved payment methods per user.
  const allForUser = store.paymentMethods.filter(entry => entry.userId === userId);
  if (allForUser.length > 2) {
    const keepIds = new Set(
      allForUser
        .sort((a, b) => {
          if (a.isDefault !== b.isDefault) return a.isDefault ? -1 : 1;
          return Date.parse(b.updatedAt) - Date.parse(a.updatedAt);
        })
        .slice(0, 2)
        .map(item => item.id)
    );
    store.paymentMethods = store.paymentMethods.filter(
      entry => entry.userId !== userId || keepIds.has(entry.id)
    );
  }

  saveLocalStore(store);
  return { ...target };
}

export async function setDefaultUserPaymentMethod(
  userId: number,
  methodId: string
): Promise<SavedPaymentMethodRecord | null> {
  const store = loadLocalStore();
  const target = store.paymentMethods.find(
    entry => entry.userId === userId && entry.id === methodId
  );
  if (!target) return null;
  const nowIso = new Date().toISOString();
  for (const entry of store.paymentMethods) {
    if (entry.userId === userId) {
      entry.isDefault = entry.id === methodId;
      if (entry.id === methodId) {
        entry.status = "active";
        entry.updatedAt = nowIso;
      }
    }
  }
  saveLocalStore(store);
  return { ...target };
}

export async function setUserPaymentMethodStatus(
  userId: number,
  methodId: string,
  status: PaymentMethodStatus
): Promise<SavedPaymentMethodRecord | null> {
  const store = loadLocalStore();
  const target = store.paymentMethods.find(
    entry => entry.userId === userId && entry.id === methodId
  );
  if (!target) return null;
  target.status = status;
  target.updatedAt = new Date().toISOString();
  saveLocalStore(store);
  return { ...target };
}

export async function deleteUserPaymentMethod(
  userId: number,
  methodId: string
): Promise<SavedPaymentMethodRecord | null> {
  const store = loadLocalStore();
  const target = store.paymentMethods.find(
    entry => entry.userId === userId && entry.id === methodId
  );
  if (!target) return null;
  store.paymentMethods = store.paymentMethods.filter(
    entry => !(entry.userId === userId && entry.id === methodId)
  );
  if (target.isDefault) {
    const replacement = store.paymentMethods
      .filter(entry => entry.userId === userId && entry.status === "active")
      .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))[0];
    if (replacement) {
      replacement.isDefault = true;
      replacement.updatedAt = new Date().toISOString();
    }
  }
  saveLocalStore(store);
  return { ...target };
}

export async function getGuestUsesUsed(guestKey: string): Promise<number> {
  if (!guestKey) return 0;
  const store = loadLocalStore();
  const found = store.guestUsages.find(entry => entry.guestKey === guestKey);
  return found ? Math.max(0, found.usesUsed) : 0;
}

export async function consumeGuestUse(
  guestKey: string,
  maxUses = GUEST_MAX_USES
): Promise<{ allowed: boolean; usesUsed: number; usesRemaining: number }> {
  const store = loadLocalStore();
  let entry = store.guestUsages.find(item => item.guestKey === guestKey);
  if (!entry) {
    entry = { guestKey, usesUsed: 0, updatedAt: new Date().toISOString() };
    store.guestUsages.push(entry);
  }
  if (entry.usesUsed >= maxUses) {
    return {
      allowed: false,
      usesUsed: entry.usesUsed,
      usesRemaining: 0,
    };
  }
  entry.usesUsed += 1;
  entry.updatedAt = new Date().toISOString();
  saveLocalStore(store);
  return {
    allowed: true,
    usesUsed: entry.usesUsed,
    usesRemaining: Math.max(0, maxUses - entry.usesUsed),
  };
}

export async function refundGuestUse(guestKey: string): Promise<void> {
  if (!guestKey) return;
  const store = loadLocalStore();
  const entry = store.guestUsages.find(item => item.guestKey === guestKey);
  if (entry && entry.usesUsed > 0) {
    entry.usesUsed -= 1;
    entry.updatedAt = new Date().toISOString();
    saveLocalStore(store);
  }
}

const WEEKLY_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

function syncAndGetTokenRecord(
  store: LocalStore,
  userId: number,
  dailyQuota: number,
  now = new Date()
): LocalTokenRecord {
  const nowIso = now.toISOString();
  let entry = store.tokenBalances.find(item => item.userId === userId);
  let dirty = false;

  if (!entry) {
    entry = {
      userId,
      balance: dailyQuota,
      dailyRemaining: dailyQuota,
      dailyResetAt: nowIso,
      weeklyUsed: 0,
      weeklyResetAt: nowIso,
      purchasedTokens: 0,
      processedStripeSessions: [],
      lastResetAt: nowIso,
    };
    store.tokenBalances.push(entry);
    dirty = true;
  } else {
    if (typeof entry.dailyRemaining !== "number") {
      entry.dailyRemaining = Math.max(0, Math.min(dailyQuota, entry.balance));
      dirty = true;
    }
    if (!entry.dailyResetAt) {
      entry.dailyResetAt = entry.lastResetAt || nowIso;
      dirty = true;
    }
    if (!entry.weeklyResetAt) {
      entry.weeklyResetAt = nowIso;
      entry.weeklyUsed = 0;
      dirty = true;
    }
    if (typeof entry.purchasedTokens !== "number") {
      entry.purchasedTokens = 0;
      dirty = true;
    }
    if (!Array.isArray(entry.processedStripeSessions)) {
      entry.processedStripeSessions = [];
      dirty = true;
    }
    if (utcDateKey(new Date(entry.dailyResetAt)) !== utcDateKey(now)) {
      entry.dailyRemaining = dailyQuota;
      entry.dailyResetAt = nowIso;
      entry.lastResetAt = nowIso;
      dirty = true;
    }
    const weeklyResetMs = Date.parse(entry.weeklyResetAt);
    if (!Number.isFinite(weeklyResetMs) || now.getTime() - weeklyResetMs >= WEEKLY_WINDOW_MS) {
      entry.weeklyUsed = 0;
      entry.weeklyResetAt = nowIso;
      dirty = true;
    }
    const totalAvailable = (entry.dailyRemaining ?? 0) + (entry.purchasedTokens ?? 0);
    if (entry.balance !== totalAvailable) {
      entry.balance = totalAvailable;
      dirty = true;
    }
  }

  if (dirty) {
    saveLocalStore(store);
  }
  return entry;
}

export async function getUsageAndWalletSnapshot(
  userId: number,
  isOwner: boolean
): Promise<UsageSnapshotMetrics & { lastResetAt: Date | null }> {
  const plan = await getUserPlanStatus(userId, isOwner);
  const effectivePlanTier = isOwner ? "owner" : plan.planTier;
  const dailyQuota = isOwner ? 100_000 : getDailyTokensForPlan(plan.planTier);
  const store = loadLocalStore();
  const entry = syncAndGetTokenRecord(store, userId, dailyQuota);
  const usage = computeUsageSnapshot({
    planTier: effectivePlanTier,
    dailyRemaining: isOwner ? dailyQuota : (entry.dailyRemaining ?? dailyQuota),
    dailyLimit: dailyQuota,
    weeklyUsed: entry.weeklyUsed ?? 0,
    purchasedTokens: entry.purchasedTokens ?? 0,
  });
  return {
    ...usage,
    lastResetAt: entry.dailyResetAt ? new Date(entry.dailyResetAt) : null,
  };
}

export async function getTokenSnapshot(
  userId: number,
  isOwner: boolean
): Promise<TokenSnapshot & { usage: UsageSnapshotMetrics }> {
  const usage = await getUsageAndWalletSnapshot(userId, isOwner);
  return {
    balance: isOwner ? Number.POSITIVE_INFINITY : usage.totalAvailable,
    isOwner,
    lastResetAt: usage.lastResetAt,
    usage,
  };
}

export async function consumeTokens(
  userId: number,
  amount: number,
  isOwner: boolean
) {
  const plan = await getUserPlanStatus(userId, isOwner);
  const dailyQuota = isOwner ? 100_000 : getDailyTokensForPlan(plan.planTier);
  const store = loadLocalStore();
  const existing = syncAndGetTokenRecord(store, userId, dailyQuota);
  const cost = Math.max(0, Math.round(amount));

  if (isOwner) {
    existing.weeklyUsed = (existing.weeklyUsed ?? 0) + cost;
    saveLocalStore(store);
    return getTokenSnapshot(userId, true);
  }

  const spent = consumeFromTokenBuckets({
    amount: cost,
    dailyRemaining: existing.dailyRemaining ?? 0,
    purchasedTokens: existing.purchasedTokens ?? 0,
  });
  if (!spent.ok) return null;

  existing.dailyRemaining = spent.nextDailyRemaining;
  existing.purchasedTokens = spent.nextPurchasedTokens;
  existing.weeklyUsed = (existing.weeklyUsed ?? 0) + cost;
  existing.balance = spent.nextDailyRemaining + spent.nextPurchasedTokens;
  saveLocalStore(store);
  return getTokenSnapshot(userId, false);
}

export async function refundTokens(
  userId: number,
  amount: number,
  isOwner: boolean
) {
  if (amount <= 0) return getTokenSnapshot(userId, isOwner);
  const plan = await getUserPlanStatus(userId, isOwner);
  const dailyQuota = isOwner ? 100_000 : getDailyTokensForPlan(plan.planTier);
  const store = loadLocalStore();
  const existing = syncAndGetTokenRecord(store, userId, dailyQuota);
  const refund = Math.max(0, Math.round(amount));
  existing.weeklyUsed = Math.max(0, (existing.weeklyUsed ?? 0) - refund);

  if (!isOwner) {
    const dailyRoom = Math.max(0, dailyQuota - (existing.dailyRemaining ?? 0));
    const restoreToDaily = Math.min(refund, dailyRoom);
    const restoreToPurchased = refund - restoreToDaily;
    existing.dailyRemaining = (existing.dailyRemaining ?? 0) + restoreToDaily;
    existing.purchasedTokens = (existing.purchasedTokens ?? 0) + restoreToPurchased;
    existing.balance = existing.dailyRemaining + existing.purchasedTokens;
  }

  saveLocalStore(store);
  return getTokenSnapshot(userId, isOwner);
}

export async function creditPurchasedTokens(
  userId: number,
  tokens: number,
  stripeSessionId?: string
): Promise<UsageSnapshotMetrics & { lastResetAt: Date | null }> {
  const cleanTokens = Math.max(0, Math.round(tokens));
  const plan = await getUserPlanStatus(userId, false);
  const dailyQuota = getDailyTokensForPlan(plan.planTier);
  const store = loadLocalStore();
  const entry = syncAndGetTokenRecord(store, userId, dailyQuota);

  if (stripeSessionId) {
    const seen = entry.processedStripeSessions ?? [];
    if (seen.includes(stripeSessionId)) {
      return getUsageAndWalletSnapshot(userId, false);
    }
    entry.processedStripeSessions = [stripeSessionId, ...seen].slice(0, 60);
  }

  entry.purchasedTokens = (entry.purchasedTokens ?? 0) + cleanTokens;
  entry.balance = (entry.dailyRemaining ?? 0) + entry.purchasedTokens;
  saveLocalStore(store);
  return getUsageAndWalletSnapshot(userId, false);
}

export async function listUserMemories(userId: number) {
  const db = await getDb();
  if (!db) {
    const store = loadLocalStore();
    return store.memories
      .filter(entry => entry.userId === userId)
      .map(entry => ({
        id: entry.id,
        userId: entry.userId,
        content: entry.content,
        createdAt: new Date(entry.createdAt),
        updatedAt: new Date(entry.updatedAt),
      }));
  }
  return db.select().from(userMemories).where(eq(userMemories.userId, userId));
}

export async function saveUserMemory(userId: number, content: string) {
  const db = await getDb();
  if (!db) {
    const store = loadLocalStore();
    const nowIso = new Date().toISOString();
    const id = store.nextMemoryId++;
    store.memories.push({
      id,
      userId,
      content,
      createdAt: nowIso,
      updatedAt: nowIso,
    });
    saveLocalStore(store);
    return { id, content };
  }
  const rows = await db.insert(userMemories).values({ userId, content });
  return { id: Number((rows as any).insertId), content };
}

export async function deleteUserMemory(userId: number, id: number) {
  const db = await getDb();
  if (!db) {
    const store = loadLocalStore();
    store.memories = store.memories.filter(
      entry => !(entry.id === id && entry.userId === userId)
    );
    saveLocalStore(store);
    return;
  }
  await db
    .delete(userMemories)
    .where(and(eq(userMemories.id, id), eq(userMemories.userId, userId)));
}

export async function listMcpServersForOwner(ownerUserId: number) {
  const db = await getDb();
  if (!db) {
    const store = loadLocalStore();
    return store.mcpServers
      .filter(entry => entry.ownerUserId === ownerUserId)
      .map(entry => ({
        ...entry,
        createdAt: new Date(entry.createdAt),
        updatedAt: new Date(entry.updatedAt),
      }));
  }
  return db
    .select()
    .from(mcpServers)
    .where(eq(mcpServers.ownerUserId, ownerUserId));
}

export async function getMcpServerById(id: number, ownerUserId: number) {
  const db = await getDb();
  if (!db) {
    const store = loadLocalStore();
    const entry = store.mcpServers.find(
      item => item.id === id && item.ownerUserId === ownerUserId
    );
    return entry
      ? {
          ...entry,
          createdAt: new Date(entry.createdAt),
          updatedAt: new Date(entry.updatedAt),
        }
      : undefined;
  }
  const rows = await db
    .select()
    .from(mcpServers)
    .where(and(eq(mcpServers.id, id), eq(mcpServers.ownerUserId, ownerUserId)))
    .limit(1);
  return rows[0];
}

export async function getEnabledMcpServers(ownerUserId: number) {
  const settings = await getUserSettings(ownerUserId);
  if (!settings.activityEnabled) {
    return [];
  }
  const db = await getDb();
  if (!db) {
    const store = loadLocalStore();
    return store.mcpServers
      .filter(entry => entry.ownerUserId === ownerUserId && entry.enabled === 1)
      .map(entry => ({
        ...entry,
        createdAt: new Date(entry.createdAt),
        updatedAt: new Date(entry.updatedAt),
      }));
  }
  return db
    .select()
    .from(mcpServers)
    .where(
      and(eq(mcpServers.ownerUserId, ownerUserId), eq(mcpServers.enabled, 1))
    );
}

export async function saveMcpServer(input: {
  ownerUserId: number;
  name: string;
  endpoint: string;
  transport: "http" | "sse";
  authHeaders: string | null;
  enabled: number;
}) {
  const db = await getDb();
  if (!db) {
    const store = loadLocalStore();
    const nowIso = new Date().toISOString();
    const id = store.nextMcpId++;
    store.mcpServers.push({
      id,
      ownerUserId: input.ownerUserId,
      name: input.name,
      endpoint: input.endpoint,
      transport: input.transport,
      authHeaders: input.authHeaders,
      enabled: input.enabled,
      lastHealth: "unknown",
      toolCount: 0,
      createdAt: nowIso,
      updatedAt: nowIso,
    });
    saveLocalStore(store);
    return id;
  }
  const result = await db
    .insert(mcpServers)
    .values({ ...input, lastHealth: "unknown", toolCount: 0 });
  return Number((result as any).insertId);
}

export async function setMcpServerEnabled(
  id: number,
  ownerUserId: number,
  enabled: boolean
) {
  const db = await getDb();
  if (!db) {
    const store = loadLocalStore();
    const target = store.mcpServers.find(
      item => item.id === id && item.ownerUserId === ownerUserId
    );
    if (target) {
      target.enabled = enabled ? 1 : 0;
      target.updatedAt = new Date().toISOString();
      saveLocalStore(store);
    }
    return;
  }
  await db
    .update(mcpServers)
    .set({ enabled: enabled ? 1 : 0 })
    .where(and(eq(mcpServers.id, id), eq(mcpServers.ownerUserId, ownerUserId)));
}

export async function deleteMcpServer(id: number, ownerUserId: number) {
  const db = await getDb();
  if (!db) {
    const store = loadLocalStore();
    store.mcpServers = store.mcpServers.filter(
      item => !(item.id === id && item.ownerUserId === ownerUserId)
    );
    saveLocalStore(store);
    return;
  }
  await db
    .delete(mcpServers)
    .where(and(eq(mcpServers.id, id), eq(mcpServers.ownerUserId, ownerUserId)));
}

export async function updateMcpHealth(
  id: number,
  ownerUserId: number,
  health: string,
  toolCount: number
) {
  const db = await getDb();
  if (!db) {
    const store = loadLocalStore();
    const target = store.mcpServers.find(
      item => item.id === id && item.ownerUserId === ownerUserId
    );
    if (target) {
      target.lastHealth = health.slice(0, 32);
      target.toolCount = Math.max(0, toolCount);
      target.updatedAt = new Date().toISOString();
      saveLocalStore(store);
    }
    return;
  }
  await db
    .update(mcpServers)
    .set({
      lastHealth: health.slice(0, 32),
      toolCount: Math.max(0, toolCount),
    })
    .where(and(eq(mcpServers.id, id), eq(mcpServers.ownerUserId, ownerUserId)));
}

function ensureUserSettingsRecord(store: LocalStore, userId: number): UserSettingsRecord {
  let existing = store.userSettings.find(entry => entry.userId === userId);
  if (!existing) {
    existing = defaultUserSettings(userId);
    store.userSettings.push(existing);
    saveLocalStore(store);
  }
  return existing;
}

export function isTimestampExpiredByMonths(
  isoDate: string,
  months: AutoDeleteMonths,
  nowMs = Date.now()
): boolean {
  if (!months) return false;
  const createdMs = Date.parse(isoDate);
  if (!Number.isFinite(createdMs)) return false;
  const cutoff = new Date(nowMs);
  cutoff.setMonth(cutoff.getMonth() - months);
  return createdMs < cutoff.getTime();
}

export async function getUserSettings(userId: number): Promise<UserSettingsRecord> {
  const store = loadLocalStore();
  const record = ensureUserSettingsRecord(store, userId);
  return {
    ...defaultUserSettings(userId),
    ...record,
    instructions: Array.isArray(record.instructions) ? record.instructions.map(item => ({ ...item })) : [],
  };
}

export async function updateUserSettings(
  userId: number,
  patch: Partial<
    Pick<
      UserSettingsRecord,
      | "enableCustomization"
      | "baseStyle"
      | "customInstructionsText"
      | "nickname"
      | "aboutYou"
      | "instructionsEnabled"
      | "memoryEnabled"
      | "voiceProvider"
      | "voiceId"
      | "voiceTone"
      | "voiceStyle"
      | "activityEnabled"
      | "autoDeleteMonths"
    >
  >
): Promise<UserSettingsRecord> {
  const store = loadLocalStore();
  const record = ensureUserSettingsRecord(store, userId);
  if (typeof patch.enableCustomization === "boolean") record.enableCustomization = patch.enableCustomization;
  if (patch.baseStyle) record.baseStyle = patch.baseStyle;
  if (typeof patch.customInstructionsText === "string") record.customInstructionsText = patch.customInstructionsText.slice(0, 2000);
  if (typeof patch.nickname === "string") record.nickname = patch.nickname.slice(0, 80);
  if (typeof patch.aboutYou === "string") record.aboutYou = patch.aboutYou.slice(0, 1200);
  if (typeof patch.instructionsEnabled === "boolean") record.instructionsEnabled = patch.instructionsEnabled;
  if (typeof patch.memoryEnabled === "boolean") record.memoryEnabled = patch.memoryEnabled;
  if (patch.voiceProvider) record.voiceProvider = patch.voiceProvider;
  if (typeof patch.voiceId === "string" && patch.voiceId.trim()) record.voiceId = patch.voiceId.trim();
  if (typeof patch.voiceTone === "string" && patch.voiceTone.trim()) record.voiceTone = patch.voiceTone.trim();
  if (typeof patch.voiceStyle === "string" && patch.voiceStyle.trim()) record.voiceStyle = patch.voiceStyle.trim();
  if (typeof patch.activityEnabled === "boolean") record.activityEnabled = patch.activityEnabled;
  if (patch.autoDeleteMonths !== undefined) {
    record.autoDeleteMonths = patch.autoDeleteMonths;
    if (patch.autoDeleteMonths) {
      store.audioRecordings = store.audioRecordings.filter(
        entry => !(entry.userId === userId && isTimestampExpiredByMonths(entry.createdAt, patch.autoDeleteMonths!))
      );
    }
  }
  record.updatedAt = new Date().toISOString();
  saveLocalStore(store);
  return getUserSettings(userId);
}

export async function addUserInstruction(
  userId: number,
  input: { title: string; rule: string; enabled?: boolean }
): Promise<InstructionRuleRecord> {
  const store = loadLocalStore();
  const record = ensureUserSettingsRecord(store, userId);
  const item: InstructionRuleRecord = {
    id: randomBytes(6).toString("hex"),
    title: input.title.trim().slice(0, 80) || "Custom instruction",
    rule: input.rule.trim().slice(0, 1200),
    enabled: input.enabled ?? true,
    createdAt: new Date().toISOString(),
  };
  record.instructions = [item, ...record.instructions].slice(0, 40);
  record.updatedAt = new Date().toISOString();
  saveLocalStore(store);
  return { ...item };
}

export async function updateUserInstruction(
  userId: number,
  id: string,
  patch: { title?: string; rule?: string; enabled?: boolean }
): Promise<InstructionRuleRecord | null> {
  const store = loadLocalStore();
  const record = ensureUserSettingsRecord(store, userId);
  const target = record.instructions.find(item => item.id === id);
  if (!target) return null;
  if (typeof patch.title === "string") target.title = patch.title.trim().slice(0, 80) || target.title;
  if (typeof patch.rule === "string" && patch.rule.trim()) target.rule = patch.rule.trim().slice(0, 1200);
  if (typeof patch.enabled === "boolean") target.enabled = patch.enabled;
  record.updatedAt = new Date().toISOString();
  saveLocalStore(store);
  return { ...target };
}

export async function deleteUserInstruction(userId: number, id: string): Promise<boolean> {
  const store = loadLocalStore();
  const record = ensureUserSettingsRecord(store, userId);
  const before = record.instructions.length;
  record.instructions = record.instructions.filter(item => item.id !== id);
  if (record.instructions.length === before) return false;
  record.updatedAt = new Date().toISOString();
  saveLocalStore(store);
  return true;
}

export async function hydrateUserFromCloud(
  userId: number,
  payload: {
    preferences?: Partial<
      Pick<
        UserSettingsRecord,
        | "enableCustomization"
        | "baseStyle"
        | "customInstructionsText"
        | "nickname"
        | "aboutYou"
        | "instructionsEnabled"
        | "memoryEnabled"
        | "voiceProvider"
        | "voiceId"
        | "voiceTone"
        | "voiceStyle"
        | "activityEnabled"
        | "autoDeleteMonths"
      >
    >;
    instructions?: Array<{
      id: string;
      title: string;
      rule: string;
      enabled: boolean;
    }>;
    memories?: string[];
    paymentMethods?: Array<{
      id: string;
      brand: PaymentMethodBrand;
      last4: string;
      expMonth: number;
      expYear: number;
      holderName: string;
      isDefault: boolean;
      status: PaymentMethodStatus;
      source: PaymentMethodSource;
      stripePaymentMethodId?: string;
    }>;
  }
) {
  if (payload.preferences) {
    await updateUserSettings(userId, payload.preferences);
  }

  if (Array.isArray(payload.instructions)) {
    const store = loadLocalStore();
    const record = ensureUserSettingsRecord(store, userId);
    const mergedById = new Map<string, InstructionRuleRecord>();
    for (const item of record.instructions) {
      mergedById.set(item.id, item);
    }
    for (const cloudRule of payload.instructions.slice(0, 40)) {
      const id = cloudRule.id.trim().slice(0, 64);
      const rule = cloudRule.rule.trim().slice(0, 1200);
      if (!id || rule.length < 2) continue;
      if (!mergedById.has(id)) {
        mergedById.set(id, {
          id,
          title: cloudRule.title.trim().slice(0, 80) || "Custom rule",
          rule,
          enabled: Boolean(cloudRule.enabled),
          createdAt: new Date().toISOString(),
        });
      }
    }
    record.instructions = Array.from(mergedById.values()).slice(0, 40);
    record.updatedAt = new Date().toISOString();
    saveLocalStore(store);
  }

  if (Array.isArray(payload.memories) && payload.memories.length > 0) {
    const existing = await listUserMemories(userId);
    const seen = new Set(existing.map(m => m.content.trim().toLowerCase()));
    for (const rawContent of payload.memories.slice(0, 100)) {
      const trimmed = rawContent.trim().slice(0, 500);
      if (trimmed.length < 2) continue;
      if (seen.has(trimmed.toLowerCase())) continue;
      seen.add(trimmed.toLowerCase());
      await saveUserMemory(userId, trimmed);
    }
  }

  if (Array.isArray(payload.paymentMethods) && payload.paymentMethods.length > 0) {
    for (const pm of payload.paymentMethods.slice(0, 20)) {
      await upsertUserPaymentMethod(userId, {
        id: pm.id,
        brand: pm.brand,
        last4: pm.last4,
        expMonth: pm.expMonth,
        expYear: pm.expYear,
        holderName: pm.holderName,
        stripePaymentMethodId: pm.stripePaymentMethodId,
        source: pm.source,
        status: pm.status,
        setAsMain: pm.isDefault,
      });
    }
  }

  return {
    settings: await getUserSettings(userId),
    memories: await listUserMemories(userId),
    paymentMethods: await listUserPaymentMethods(userId),
  };
}

export async function listAudioRecordings(userId: number): Promise<AudioRecordingRecord[]> {
  const store = loadLocalStore();
  const settings = ensureUserSettingsRecord(store, userId);
  if (settings.autoDeleteMonths) {
    const before = store.audioRecordings.length;
    store.audioRecordings = store.audioRecordings.filter(
      entry => !(entry.userId === userId && isTimestampExpiredByMonths(entry.createdAt, settings.autoDeleteMonths))
    );
    if (store.audioRecordings.length !== before) saveLocalStore(store);
  }
  return store.audioRecordings
    .filter(entry => entry.userId === userId)
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
    .map(entry => ({ ...entry }));
}

export async function saveAudioRecording(input: {
  userId: number;
  title: string;
  voiceId: string;
  provider: string;
  tone: string;
  transcriptPreview: string;
}): Promise<AudioRecordingRecord | null> {
  const store = loadLocalStore();
  const settings = ensureUserSettingsRecord(store, input.userId);
  if (!settings.activityEnabled) return null;
  const record: AudioRecordingRecord = {
    id: randomBytes(6).toString("hex"),
    userId: input.userId,
    title: input.title.trim().slice(0, 80) || "Voice clip",
    voiceId: input.voiceId.trim().slice(0, 80),
    provider: input.provider.trim().slice(0, 32),
    tone: input.tone.trim().slice(0, 32),
    transcriptPreview: input.transcriptPreview.trim().slice(0, 220),
    createdAt: new Date().toISOString(),
  };
  store.audioRecordings.unshift(record);
  const userRecords = store.audioRecordings.filter(entry => entry.userId === input.userId);
  if (userRecords.length > 100) {
    const keepIds = new Set(userRecords.slice(0, 100).map(item => item.id));
    store.audioRecordings = store.audioRecordings.filter(
      entry => entry.userId !== input.userId || keepIds.has(entry.id)
    );
  }
  saveLocalStore(store);
  return { ...record };
}

export async function deleteAudioRecording(userId: number, id: string): Promise<boolean> {
  const store = loadLocalStore();
  const before = store.audioRecordings.length;
  store.audioRecordings = store.audioRecordings.filter(
    entry => !(entry.userId === userId && entry.id === id)
  );
  if (store.audioRecordings.length === before) return false;
  saveLocalStore(store);
  return true;
}

export async function clearAudioRecordings(userId: number): Promise<void> {
  const store = loadLocalStore();
  store.audioRecordings = store.audioRecordings.filter(entry => entry.userId !== userId);
  saveLocalStore(store);
}

export async function listPublicLinksForUser(userId: number): Promise<PublicShareRecord[]> {
  const store = loadLocalStore();
  return store.publicShares
    .filter(entry => entry.userId === userId)
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
    .map(entry => ({ ...entry, messages: entry.messages.map(m => ({ ...m })) }));
}

export async function createPublicLink(input: {
  userId: number;
  threadId: string;
  kind: "chat" | "response";
  title: string;
  featureLabel?: string | null;
  messages: PublicShareMessage[];
}): Promise<PublicShareRecord> {
  const store = loadLocalStore();
  const record: PublicShareRecord = {
    id: randomBytes(10).toString("base64url"),
    userId: input.userId,
    threadId: input.threadId.slice(0, 80),
    kind: input.kind,
    title: input.title.trim().slice(0, 120) || "Shared from Lexed",
    featureLabel: input.featureLabel?.trim().slice(0, 48) || null,
    messages: input.messages.slice(0, 60).map(msg => ({
      role: msg.role,
      content: msg.content.slice(0, 32000),
      ...(msg.meta ? { meta: msg.meta.slice(0, 120) } : {}),
    })),
    createdAt: new Date().toISOString(),
  };
  store.publicShares.unshift(record);
  saveLocalStore(store);
  return { ...record, messages: record.messages.map(m => ({ ...m })) };
}

export async function getPublicLinkById(id: string): Promise<Omit<PublicShareRecord, "userId"> | null> {
  if (!id || !/^[a-zA-Z0-9_-]{6,64}$/.test(id)) return null;
  const store = loadLocalStore();
  const found = store.publicShares.find(entry => entry.id === id);
  if (!found) return null;
  return {
    id: found.id,
    threadId: found.threadId,
    kind: found.kind,
    title: found.title,
    featureLabel: found.featureLabel,
    messages: found.messages.map(m => ({ ...m })),
    createdAt: found.createdAt,
  };
}

export async function deletePublicLink(userId: number, id: string): Promise<boolean> {
  const store = loadLocalStore();
  const before = store.publicShares.length;
  store.publicShares = store.publicShares.filter(
    entry => !(entry.userId === userId && entry.id === id)
  );
  if (store.publicShares.length === before) return false;
  saveLocalStore(store);
  return true;
}

export async function listUserSkills(userId: number): Promise<LexedSkill[]> {
  const store = loadLocalStore();
  const custom = store.skills
    .filter(item => item.userId === userId && !item.isBuiltIn)
    .map(({ userId: _uid, ...skill }) => skill);
  return [...BUILTIN_SKILLS, ...custom];
}

export async function createUserSkill(
  userId: number,
  input: {
    name: string;
    slug?: string;
    description: string;
    instruction: string;
    category?: string;
  }
): Promise<LexedSkill> {
  const store = loadLocalStore();
  const name = input.name.trim().slice(0, 60);
  const slug = normalizeSkillSlug(input.slug?.trim() || name);
  if (!name || !slug) {
    throw new Error("Provide a valid skill name and slash command.");
  }
  const existingForUser = store.skills.filter(s => s.userId === userId);
  if (
    BUILTIN_SKILLS.some(b => b.slug === slug) ||
    existingForUser.some(s => s.slug === slug)
  ) {
    throw new Error(`A skill named "/${slug}" already exists.`);
  }
  if (existingForUser.length >= 25) {
    throw new Error("Maximum of 25 custom skills reached.");
  }
  const created: UserSkillRecord = {
    userId,
    id: `skill_${randomBytes(6).toString("hex")}`,
    slug,
    name,
    description: input.description.trim().slice(0, 220) || `Custom skill for /${slug}`,
    instruction: input.instruction.trim().slice(0, 2500),
    category: input.category?.trim().slice(0, 40) || "Custom",
    isBuiltIn: false,
    createdAtMs: Date.now(),
  };
  store.skills.push(created);
  saveLocalStore(store);
  const { userId: _uid, ...skill } = created;
  return skill;
}

export async function deleteUserSkill(
  userId: number,
  skillId: string
): Promise<boolean> {
  if (!skillId || skillId.startsWith("builtin-") || skillId.startsWith("builtin:")) return false;
  const store = loadLocalStore();
  const before = store.skills.length;
  store.skills = store.skills.filter(
    s => !(s.userId === userId && s.id === skillId)
  );
  if (store.skills.length === before) return false;
  saveLocalStore(store);
  return true;
}

export async function createPendingAction(input: {
  userId: number;
  functionName: string;
  toolkit: string;
  title: string;
  summary: string;
  args: Record<string, unknown>;
  previewFields: PendingActionPreviewField[];
}): Promise<PendingActionRecord> {
  const store = loadLocalStore();
  const now = Date.now();
  store.pendingActions = store.pendingActions.filter(
    item => Date.parse(item.expiresAt) > now
  );
  const record: PendingActionRecord = {
    id: `act_${randomBytes(8).toString("hex")}`,
    userId: input.userId,
    functionName: input.functionName,
    toolkit: input.toolkit,
    title: input.title.slice(0, 120),
    summary: input.summary.slice(0, 200),
    args: input.args,
    previewFields: input.previewFields.slice(0, 12),
    status: "pending",
    createdAt: new Date(now).toISOString(),
    expiresAt: new Date(now + 2 * 60 * 60 * 1000).toISOString(),
  };
  store.pendingActions.unshift(record);
  if (store.pendingActions.length > 200) {
    store.pendingActions = store.pendingActions.slice(0, 200);
  }
  saveLocalStore(store);
  return record;
}

export async function getPendingAction(
  actionId: string,
  userId: number
): Promise<PendingActionRecord | null> {
  const store = loadLocalStore();
  const found = store.pendingActions.find(
    item => item.id === actionId && item.userId === userId
  );
  if (!found) return null;
  if (Date.parse(found.expiresAt) <= Date.now()) return null;
  return { ...found, args: { ...found.args }, previewFields: [...found.previewFields] };
}

export async function updatePendingActionStatus(
  actionId: string,
  userId: number,
  status: "executed" | "discarded",
  updatedArgs?: Record<string, unknown>
): Promise<PendingActionRecord | null> {
  const store = loadLocalStore();
  const target = store.pendingActions.find(
    item => item.id === actionId && item.userId === userId
  );
  if (!target) return null;
  target.status = status;
  if (updatedArgs) {
    target.args = updatedArgs;
  }
  saveLocalStore(store);
  return { ...target, args: { ...target.args }, previewFields: [...target.previewFields] };
}

const restoredVaultOpenIds = new Set<string>();

export async function exportUserVaultBlob(
  userId: number,
  openId: string,
  isOwner: boolean
): Promise<string> {
  const store = loadLocalStore();
  const plan = await getUserPlanStatus(userId, isOwner);
  const dailyQuota = isOwner ? 100_000 : getDailyTokensForPlan(plan.planTier);
  const tokenEntry = syncAndGetTokenRecord(store, userId, dailyQuota);
  const settings = await getUserSettings(userId);
  const memories = await listUserMemories(userId);
  const skills = store.skills
    .filter(s => s.userId === userId && !s.isBuiltIn)
    .map(({ userId: _uid, ...skill }) => skill);
  const cards = (await listUserPaymentMethods(userId)).map(
    ({ userId: _uid, ...card }) => card
  );
  const { userId: _settingsUid, ...cleanSettings } = settings;

  const payload: SealedUserVaultPayload = {
    version: 1,
    openId,
    updatedAt: new Date().toISOString(),
    planTier: plan.planTier,
    stripeCustomerId: plan.stripeCustomerId,
    stripeSubscriptionId: plan.stripeSubscriptionId,
    subscriptionStatus: plan.subscriptionStatus,
    currentPeriodEnd: plan.currentPeriodEnd,
    tokens: {
      dailyRemaining: tokenEntry.dailyRemaining ?? dailyQuota,
      dailyResetAt: tokenEntry.dailyResetAt ?? new Date().toISOString(),
      weeklyUsed: tokenEntry.weeklyUsed ?? 0,
      weeklyResetAt: tokenEntry.weeklyResetAt ?? new Date().toISOString(),
      purchasedTokens: tokenEntry.purchasedTokens ?? 0,
      processedStripeSessions: tokenEntry.processedStripeSessions ?? [],
    },
    settings: cleanSettings,
    memories: memories.map(m => m.content),
    skills,
    paymentMethods: cards,
  };

  return sealUserVaultPayload(openId, payload);
}

export async function hydrateUserFromSealedVault(
  userId: number,
  openId: string,
  input: string | SealedUserVaultPayload
): Promise<boolean> {
  const payload =
    typeof input === "string" ? unsealUserVaultPayload(openId, input) : input;
  if (!payload || payload.openId !== openId) return false;

  const store = loadLocalStore();
  if (
    payload.planTier &&
    payload.planTier !== "owner" &&
    !store.userSubscriptions.some(s => s.userId === userId && s.planTier !== "free")
  ) {
    await setUserStripeSubscription({
      userId,
      planTier: payload.planTier === "ultra" ? "ultra" : payload.planTier === "pro" ? "pro" : "free",
      stripeCustomerId: payload.stripeCustomerId ?? null,
      stripeSubscriptionId: payload.stripeSubscriptionId ?? null,
      status: payload.subscriptionStatus ?? "active",
      currentPeriodEnd: payload.currentPeriodEnd ?? null,
    });
  }

  if (payload.tokens) {
    const existing = store.tokenBalances.find(t => t.userId === userId);
    if (!existing) {
      store.tokenBalances.push({
        userId,
        balance:
          (payload.tokens.dailyRemaining ?? 0) +
          (payload.tokens.purchasedTokens ?? 0),
        dailyRemaining: payload.tokens.dailyRemaining,
        dailyResetAt: payload.tokens.dailyResetAt,
        weeklyUsed: payload.tokens.weeklyUsed,
        weeklyResetAt: payload.tokens.weeklyResetAt,
        purchasedTokens: payload.tokens.purchasedTokens,
        processedStripeSessions: payload.tokens.processedStripeSessions ?? [],
        lastResetAt: payload.tokens.dailyResetAt,
      });
    } else if ((payload.tokens.purchasedTokens ?? 0) > (existing.purchasedTokens ?? 0)) {
      existing.purchasedTokens = payload.tokens.purchasedTokens;
      existing.balance = (existing.dailyRemaining ?? 0) + existing.purchasedTokens;
    }
  }

  if (payload.settings) {
    await updateUserSettings(userId, payload.settings);
    if (Array.isArray(payload.settings.instructions)) {
      const settingsRec = ensureUserSettingsRecord(store, userId);
      if (settingsRec.instructions.length === 0) {
        settingsRec.instructions = payload.settings.instructions.slice(0, 40);
      }
    }
  }

  if (Array.isArray(payload.memories) && payload.memories.length > 0) {
    const existingMems = await listUserMemories(userId);
    const seen = new Set(existingMems.map(m => m.content.trim().toLowerCase()));
    for (const mem of payload.memories.slice(0, 100)) {
      const trimmed = mem.trim();
      if (trimmed.length >= 2 && !seen.has(trimmed.toLowerCase())) {
        seen.add(trimmed.toLowerCase());
        await saveUserMemory(userId, trimmed);
      }
    }
  }

  if (Array.isArray(payload.skills) && payload.skills.length > 0) {
    const existingSlugs = new Set(
      store.skills.filter(s => s.userId === userId).map(s => s.slug)
    );
    for (const skill of payload.skills.slice(0, 25)) {
      if (!skill.isBuiltIn && skill.slug && !existingSlugs.has(skill.slug)) {
        existingSlugs.add(skill.slug);
        store.skills.push({ ...skill, userId });
      }
    }
  }

  if (
    Array.isArray(payload.paymentMethods) &&
    payload.paymentMethods.length > 0 &&
    store.paymentMethods.filter(c => c.userId === userId).length === 0
  ) {
    for (const card of payload.paymentMethods.slice(0, 2)) {
      await upsertUserPaymentMethod(userId, {
        id: card.id,
        brand: card.brand,
        last4: card.last4,
        expMonth: card.expMonth,
        expYear: card.expYear,
        holderName: card.holderName,
        stripePaymentMethodId: card.stripePaymentMethodId,
        source: card.source,
        status: card.status,
        setAsMain: card.isDefault,
      }).catch(() => undefined);
    }
  }

  saveLocalStore(store);
  return true;
}

export async function tryRestoreSealedVaultOnce(
  userId: number,
  openId: string,
  firebaseIdToken: string
): Promise<boolean> {
  if (!openId || !firebaseIdToken || restoredVaultOpenIds.has(openId)) {
    return false;
  }
  restoredVaultOpenIds.add(openId);
  const payload = await readSealedVaultFromFirestore(openId, firebaseIdToken);
  if (!payload) return false;
  return hydrateUserFromSealedVault(userId, openId, payload);
}

export function getTosConnectorState(userId: number): TosConnectorConsentRecord {
  const store = loadLocalStore();
  const existing = store.tosConnectorConsents.find(c => c.userId === userId);
  if (existing) return existing;
  return {
    userId,
    termsAccepted: false,
    termsVersion: "2026.12",
    termsAcceptedAt: null,
    accounts: [],
    updatedAt: new Date().toISOString(),
  };
}

export function saveTosConnectorState(record: TosConnectorConsentRecord): TosConnectorConsentRecord {
  const store = loadLocalStore();
  const idx = store.tosConnectorConsents.findIndex(c => c.userId === record.userId);
  if (idx >= 0) {
    store.tosConnectorConsents[idx] = record;
  } else {
    store.tosConnectorConsents.push(record);
  }
  saveLocalStore(store);
  return record;
}

export function listWorkspaceDocs(userId: number): WorkspaceDocRecord[] {
  const store = loadLocalStore();
  return store.workspaceDocs
    .filter(d => d.userId === userId)
    .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
}

export function addConnectedAccountDoc(
  userId: number,
  input: { title: string; content: string; service?: string }
): WorkspaceDocRecord {
  const store = loadLocalStore();
  const nowIso = new Date().toISOString();
  const title = input.title.trim().slice(0, 160) || "Untitled Document";
  const existing = store.workspaceDocs.find(
    d => d.userId === userId && d.title.toLowerCase() === title.toLowerCase()
  );
  if (existing) {
    existing.content = input.content.slice(0, 50_000);
    existing.service = input.service?.trim() || existing.service;
    existing.updatedAt = nowIso;
    saveLocalStore(store);
    return existing;
  }
  const doc: WorkspaceDocRecord = {
    id: `doc_${randomBytes(6).toString("hex")}`,
    userId,
    title,
    content: input.content.slice(0, 50_000),
    service: input.service?.trim() || "docs",
    updatedAt: nowIso,
  };
  store.workspaceDocs.unshift(doc);
  if (store.workspaceDocs.length > 500) {
    store.workspaceDocs = store.workspaceDocs.slice(0, 500);
  }
  saveLocalStore(store);
  return doc;
}

export type StoredEmailCredential = {
  userId: number;
  email: string;
  passwordHash: string;
};

export type StoredPasswordResetToken = {
  userId: number;
  email: string;
  tokenHash: string;
  expiresAt: Date;
  usedAt: Date | null;
};

export async function getUserByEmail(email: string): Promise<User | undefined> {
  const normalized = email.trim().toLowerCase();
  if (!normalized) return undefined;
  const db = await getDb();
  if (!db) {
    const store = loadLocalStore();
    const record = store.users.find(
      entry => entry.email && entry.email.trim().toLowerCase() === normalized
    );
    return record ? toUser(record) : undefined;
  }
  const rows = await db
    .select()
    .from(users)
    .where(sql`LOWER(${users.email}) = ${normalized}`)
    .limit(1);
  return rows.length > 0 ? rows[0] : undefined;
}

export async function getUserById(userId: number): Promise<User | undefined> {
  const db = await getDb();
  if (!db) {
    const store = loadLocalStore();
    const record = store.users.find(entry => entry.id === userId);
    return record ? toUser(record) : undefined;
  }
  const rows = await db.select().from(users).where(eq(users.id, userId)).limit(1);
  return rows.length > 0 ? rows[0] : undefined;
}

export async function getEmailCredentialByEmail(
  email: string
): Promise<StoredEmailCredential | undefined> {
  const normalized = email.trim().toLowerCase();
  if (!normalized) return undefined;
  const db = await getDb();
  if (!db) {
    const store = loadLocalStore();
    const record = store.emailCredentials.find(
      entry => entry.email.trim().toLowerCase() === normalized
    );
    return record
      ? {
          userId: record.userId,
          email: record.email,
          passwordHash: record.passwordHash,
        }
      : undefined;
  }
  const rows = await db
    .select()
    .from(emailCredentials)
    .where(sql`LOWER(${emailCredentials.email}) = ${normalized}`)
    .limit(1);
  if (!rows.length) return undefined;
  return {
    userId: rows[0]!.userId,
    email: rows[0]!.email,
    passwordHash: rows[0]!.passwordHash,
  };
}

export async function upsertEmailCredential(params: {
  userId: number;
  email: string;
  passwordHash: string;
}): Promise<void> {
  const normalized = params.email.trim().toLowerCase();
  const db = await getDb();
  if (!db) {
    const store = loadLocalStore();
    const nowIso = new Date().toISOString();
    const existing = store.emailCredentials.find(
      entry =>
        entry.userId === params.userId ||
        entry.email.trim().toLowerCase() === normalized
    );
    if (existing) {
      existing.userId = params.userId;
      existing.email = normalized;
      existing.passwordHash = params.passwordHash;
      existing.updatedAt = nowIso;
    } else {
      const nextId =
        store.emailCredentials.reduce((max, item) => Math.max(max, item.id), 0) + 1;
      store.emailCredentials.push({
        id: nextId,
        userId: params.userId,
        email: normalized,
        passwordHash: params.passwordHash,
        createdAt: nowIso,
        updatedAt: nowIso,
      });
    }
    saveLocalStore(store);
    return;
  }

  await db
    .insert(emailCredentials)
    .values({
      userId: params.userId,
      email: normalized,
      passwordHash: params.passwordHash,
    })
    .onDuplicateKeyUpdate({
      set: {
        email: normalized,
        passwordHash: params.passwordHash,
      },
    });
}

export async function createPasswordResetToken(params: {
  userId: number;
  email: string;
  tokenHash: string;
  expiresAt: Date;
}): Promise<void> {
  const normalized = params.email.trim().toLowerCase();
  const db = await getDb();
  if (!db) {
    const store = loadLocalStore();
    const nowIso = new Date().toISOString();
    for (const entry of store.passwordResetTokens) {
      if (entry.userId === params.userId && !entry.usedAt) {
        entry.usedAt = nowIso;
      }
    }
    const nextId =
      store.passwordResetTokens.reduce((max, item) => Math.max(max, item.id), 0) + 1;
    store.passwordResetTokens.push({
      id: nextId,
      userId: params.userId,
      email: normalized,
      tokenHash: params.tokenHash,
      expiresAt: params.expiresAt.toISOString(),
      usedAt: null,
      createdAt: nowIso,
    });
    if (store.passwordResetTokens.length > 500) {
      store.passwordResetTokens = store.passwordResetTokens.slice(-500);
    }
    saveLocalStore(store);
    return;
  }

  const now = new Date();
  await db
    .update(passwordResetTokens)
    .set({ usedAt: now })
    .where(
      and(
        eq(passwordResetTokens.userId, params.userId),
        isNull(passwordResetTokens.usedAt)
      )
    );
  await db.insert(passwordResetTokens).values({
    userId: params.userId,
    email: normalized,
    tokenHash: params.tokenHash,
    expiresAt: params.expiresAt,
    usedAt: null,
  });
}

export async function findActivePasswordResetToken(
  tokenHash: string
): Promise<StoredPasswordResetToken | undefined> {
  const now = new Date();
  const db = await getDb();
  if (!db) {
    const store = loadLocalStore();
    const record = store.passwordResetTokens.find(
      entry =>
        entry.tokenHash === tokenHash &&
        !entry.usedAt &&
        Date.parse(entry.expiresAt) > now.getTime()
    );
    return record
      ? {
          userId: record.userId,
          email: record.email,
          tokenHash: record.tokenHash,
          expiresAt: new Date(record.expiresAt),
          usedAt: record.usedAt ? new Date(record.usedAt) : null,
        }
      : undefined;
  }

  const rows = await db
    .select()
    .from(passwordResetTokens)
    .where(
      and(
        eq(passwordResetTokens.tokenHash, tokenHash),
        isNull(passwordResetTokens.usedAt),
        gt(passwordResetTokens.expiresAt, now)
      )
    )
    .limit(1);
  if (!rows.length) return undefined;
  return {
    userId: rows[0]!.userId,
    email: rows[0]!.email,
    tokenHash: rows[0]!.tokenHash,
    expiresAt: rows[0]!.expiresAt,
    usedAt: rows[0]!.usedAt ?? null,
  };
}

export async function consumePasswordResetToken(
  tokenHash: string
): Promise<StoredPasswordResetToken | undefined> {
  const now = new Date();
  const db = await getDb();
  if (!db) {
    const store = loadLocalStore();
    const record = store.passwordResetTokens.find(
      entry =>
        entry.tokenHash === tokenHash &&
        !entry.usedAt &&
        Date.parse(entry.expiresAt) > now.getTime()
    );
    if (!record) return undefined;
    const nowIso = now.toISOString();
    record.usedAt = nowIso;
    for (const entry of store.passwordResetTokens) {
      if (entry.userId === record.userId && !entry.usedAt) {
        entry.usedAt = nowIso;
      }
    }
    saveLocalStore(store);
    return {
      userId: record.userId,
      email: record.email,
      tokenHash: record.tokenHash,
      expiresAt: new Date(record.expiresAt),
      usedAt: now,
    };
  }

  // Claim the token with a single conditional UPDATE. A read-then-update flow
  // allows two concurrent reset requests to both observe the same live token.
  const updateResult = await db
    .update(passwordResetTokens)
    .set({ usedAt: now })
    .where(
      and(
        eq(passwordResetTokens.tokenHash, tokenHash),
        isNull(passwordResetTokens.usedAt),
        gt(passwordResetTokens.expiresAt, now)
      )
    );
  const affectedRows = Number(
    (updateResult as unknown as { affectedRows?: number }).affectedRows ?? 0
  );
  if (affectedRows !== 1) return undefined;

  const rows = await db
    .select()
    .from(passwordResetTokens)
    .where(eq(passwordResetTokens.tokenHash, tokenHash))
    .limit(1);
  if (!rows.length) return undefined;
  return {
    userId: rows[0]!.userId,
    email: rows[0]!.email,
    tokenHash: rows[0]!.tokenHash,
    expiresAt: rows[0]!.expiresAt,
    usedAt: now,
  };
}

export async function bumpUserTokenVersion(userId: number): Promise<number> {
  const db = await getDb();
  if (!db) {
    const store = loadLocalStore();
    const target = store.users.find(u => u.id === userId);
    if (!target) return 1;
    target.tokenVersion = (target.tokenVersion ?? 1) + 1;
    target.updatedAt = new Date().toISOString();
    saveLocalStore(store);
    return target.tokenVersion;
  }
  await db
    .update(users)
    .set({ tokenVersion: sql`${users.tokenVersion} + 1` })
    .where(eq(users.id, userId));
  const rows = await db
    .select({ tokenVersion: users.tokenVersion })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  return rows[0]?.tokenVersion ?? 2;
}

export async function invalidateAllPendingResetTokensForUser(userId: number): Promise<void> {
  const now = new Date();
  const db = await getDb();
  if (!db) {
    const store = loadLocalStore();
    const nowIso = now.toISOString();
    let changed = false;
    for (const entry of store.passwordResetTokens) {
      if (entry.userId === userId && !entry.usedAt) {
        entry.usedAt = nowIso;
        changed = true;
      }
    }
    if (changed) saveLocalStore(store);
    return;
  }
  await db
    .update(passwordResetTokens)
    .set({ usedAt: now })
    .where(
      and(
        eq(passwordResetTokens.userId, userId),
        isNull(passwordResetTokens.usedAt)
      )
    );
}

export async function listActivePasswordResetTokensByEmail(
  email: string
): Promise<StoredPasswordResetToken[]> {
  const normalized = email.trim().toLowerCase();
  const now = new Date();
  const db = await getDb();
  if (!db) {
    const store = loadLocalStore();
    return store.passwordResetTokens
      .filter(
        entry =>
          entry.email.trim().toLowerCase() === normalized &&
          !entry.usedAt &&
          Date.parse(entry.expiresAt) > now.getTime()
      )
      .map(record => ({
        userId: record.userId,
        email: record.email,
        tokenHash: record.tokenHash,
        expiresAt: new Date(record.expiresAt),
        usedAt: null,
      }));
  }
  const rows = await db
    .select()
    .from(passwordResetTokens)
    .where(
      and(
        sql`LOWER(${passwordResetTokens.email}) = ${normalized}`,
        isNull(passwordResetTokens.usedAt),
        gt(passwordResetTokens.expiresAt, now)
      )
    );
  return rows.map(r => ({
    userId: r.userId,
    email: r.email,
    tokenHash: r.tokenHash,
    expiresAt: r.expiresAt,
    usedAt: r.usedAt ?? null,
  }));
}

export async function enqueueEmailOutbox(input: {
  idempotencyKey: string;
  recipientEmail: string;
  subject: string;
  htmlBody: string;
  textBody: string;
  templateType: string;
  maxAttempts?: number;
}): Promise<{ created: boolean; record: EmailOutboxRecord }> {
  const id = `mail_${randomBytes(12).toString("base64url")}`;
  const nowIso = new Date().toISOString();
  const recipientEmail = input.recipientEmail.trim().toLowerCase();
  const maxAttempts = input.maxAttempts ?? 5;
  const db = await getDb();

  if (!db) {
    const store = loadLocalStore();
    const existing = store.emailOutbox.find(
      item => item.idempotencyKey === input.idempotencyKey
    );
    if (existing) {
      return { created: false, record: { ...existing } };
    }
    const record: EmailOutboxRecord = {
      id,
      idempotencyKey: input.idempotencyKey,
      recipientEmail,
      subject: input.subject.slice(0, 240),
      htmlBody: input.htmlBody,
      textBody: input.textBody,
      templateType: input.templateType.slice(0, 64),
      status: "pending",
      attempts: 0,
      maxAttempts,
      nextAttemptAt: nowIso,
      providerUsed: null,
      lastError: null,
      lockedAt: null,
      createdAt: nowIso,
      sentAt: null,
    };
    store.emailOutbox.unshift(record);
    if (store.emailOutbox.length > 500) {
      store.emailOutbox = store.emailOutbox.slice(0, 500);
    }
    saveLocalStore(store);
    return { created: true, record: { ...record } };
  }

  const existing = await db
    .select()
    .from(emailOutbox)
    .where(eq(emailOutbox.idempotencyKey, input.idempotencyKey))
    .limit(1);
  if (existing.length > 0) {
    const row = existing[0]!;
    return {
      created: false,
      record: {
        id: row.id,
        idempotencyKey: row.idempotencyKey,
        recipientEmail: row.recipientEmail,
        subject: row.subject,
        htmlBody: row.htmlBody,
        textBody: row.textBody,
        templateType: row.templateType,
        status: row.status,
        attempts: row.attempts,
        maxAttempts: row.maxAttempts,
        nextAttemptAt: row.nextAttemptAt.toISOString(),
        providerUsed: row.providerUsed ?? null,
        lastError: row.lastError ?? null,
        lockedAt: row.lockedAt ? row.lockedAt.toISOString() : null,
        createdAt: row.createdAt.toISOString(),
        sentAt: row.sentAt ? row.sentAt.toISOString() : null,
      },
    };
  }

  const now = new Date();
  await db.insert(emailOutbox).values({
    id,
    idempotencyKey: input.idempotencyKey,
    recipientEmail,
    subject: input.subject.slice(0, 240),
    htmlBody: input.htmlBody,
    textBody: input.textBody,
    templateType: input.templateType.slice(0, 64),
    status: "pending",
    attempts: 0,
    maxAttempts,
    nextAttemptAt: now,
    providerUsed: null,
    lastError: null,
    lockedAt: null,
    sentAt: null,
  });

  return {
    created: true,
    record: {
      id,
      idempotencyKey: input.idempotencyKey,
      recipientEmail,
      subject: input.subject.slice(0, 240),
      htmlBody: input.htmlBody,
      textBody: input.textBody,
      templateType: input.templateType.slice(0, 64),
      status: "pending",
      attempts: 0,
      maxAttempts,
      nextAttemptAt: now.toISOString(),
      providerUsed: null,
      lastError: null,
      lockedAt: null,
      createdAt: now.toISOString(),
      sentAt: null,
    },
  };
}

export async function claimDueEmailOutboxJobs(params: {
  limit: number;
  staleLockMs: number;
  now?: Date;
}): Promise<EmailOutboxRecord[]> {
  const now = params.now ?? new Date();
  const nowMs = now.getTime();
  const nowIso = now.toISOString();
  const staleCutoff = new Date(nowMs - params.staleLockMs);
  const db = await getDb();

  if (!db) {
    const store = loadLocalStore();
    // Stale-lock recovery for jobs stuck in "sending"
    for (const item of store.emailOutbox) {
      if (
        item.status === "sending" &&
        item.lockedAt &&
        Date.parse(item.lockedAt) <= staleCutoff.getTime()
      ) {
        item.status = "failed";
        item.lockedAt = null;
        item.nextAttemptAt = nowIso;
        item.lastError = item.lastError || "Recovered from stale worker lock";
      }
    }

    const due = store.emailOutbox
      .filter(
        item =>
          (item.status === "pending" || item.status === "failed") &&
          Date.parse(item.nextAttemptAt) <= nowMs &&
          item.attempts < item.maxAttempts
      )
      .sort((a, b) => Date.parse(a.nextAttemptAt) - Date.parse(b.nextAttemptAt))
      .slice(0, params.limit);

    for (const item of due) {
      item.status = "sending";
      item.lockedAt = nowIso;
      item.attempts += 1;
    }
    if (due.length > 0) saveLocalStore(store);
    return due.map(d => ({ ...d }));
  }

  await db
    .update(emailOutbox)
    .set({
      status: "failed",
      lockedAt: null,
      nextAttemptAt: now,
      lastError: sql`COALESCE(${emailOutbox.lastError}, 'Recovered from stale worker lock')`,
    })
    .where(
      and(
        eq(emailOutbox.status, "sending"),
        lte(emailOutbox.lockedAt, staleCutoff)
      )
    );

  const candidates = await db
    .select()
    .from(emailOutbox)
    .where(
      and(
        or(eq(emailOutbox.status, "pending"), eq(emailOutbox.status, "failed")),
        lte(emailOutbox.nextAttemptAt, now),
        sql`${emailOutbox.attempts} < ${emailOutbox.maxAttempts}`
      )
    )
    .limit(params.limit);

  const claimed: EmailOutboxRecord[] = [];
  for (const row of candidates) {
    const claimResult = await db
      .update(emailOutbox)
      .set({
        status: "sending",
        lockedAt: now,
        attempts: row.attempts + 1,
      })
      .where(
        and(
          eq(emailOutbox.id, row.id),
          or(eq(emailOutbox.status, "pending"), eq(emailOutbox.status, "failed")),
          isNull(emailOutbox.lockedAt)
        )
      );
    const affectedRows = Number(
      (claimResult as unknown as { affectedRows?: number }).affectedRows ?? 0
    );
    if (affectedRows !== 1) continue;
    claimed.push({
      id: row.id,
      idempotencyKey: row.idempotencyKey,
      recipientEmail: row.recipientEmail,
      subject: row.subject,
      htmlBody: row.htmlBody,
      textBody: row.textBody,
      templateType: row.templateType,
      status: "sending",
      attempts: row.attempts + 1,
      maxAttempts: row.maxAttempts,
      nextAttemptAt: row.nextAttemptAt.toISOString(),
      providerUsed: row.providerUsed ?? null,
      lastError: row.lastError ?? null,
      lockedAt: nowIso,
      createdAt: row.createdAt.toISOString(),
      sentAt: row.sentAt ? row.sentAt.toISOString() : null,
    });
  }
  return claimed;
}

export async function markEmailOutboxSent(
  id: string,
  providerUsed: string
): Promise<void> {
  const now = new Date();
  const db = await getDb();
  if (!db) {
    const store = loadLocalStore();
    const target = store.emailOutbox.find(item => item.id === id);
    if (!target) return;
    target.status = "sent";
    target.providerUsed = providerUsed;
    target.lastError = null;
    target.lockedAt = null;
    target.sentAt = now.toISOString();
    saveLocalStore(store);
    return;
  }
  await db
    .update(emailOutbox)
    .set({
      status: "sent",
      providerUsed,
      lastError: null,
      lockedAt: null,
      sentAt: now,
    })
    .where(eq(emailOutbox.id, id));
}

export async function markEmailOutboxRetry(
  id: string,
  params: {
    error: string;
    nextAttemptAt: Date;
    deadLetter: boolean;
    providerUsed?: string | null;
  }
): Promise<void> {
  const status: EmailOutboxStatus = params.deadLetter ? "dead_letter" : "failed";
  const safeErr = params.error.slice(0, 500);
  const db = await getDb();
  if (!db) {
    const store = loadLocalStore();
    const target = store.emailOutbox.find(item => item.id === id);
    if (!target) return;
    target.status = status;
    target.lastError = safeErr;
    target.nextAttemptAt = params.nextAttemptAt.toISOString();
    target.lockedAt = null;
    if (params.providerUsed) target.providerUsed = params.providerUsed;
    saveLocalStore(store);
    return;
  }
  await db
    .update(emailOutbox)
    .set({
      status,
      lastError: safeErr,
      nextAttemptAt: params.nextAttemptAt,
      lockedAt: null,
      ...(params.providerUsed ? { providerUsed: params.providerUsed } : {}),
    })
    .where(eq(emailOutbox.id, id));
}

export async function requeueDeadLetterEmailJob(id: string): Promise<boolean> {
  const now = new Date();
  const db = await getDb();
  if (!db) {
    const store = loadLocalStore();
    const target = store.emailOutbox.find(item => item.id === id);
    if (!target || (target.status !== "dead_letter" && target.status !== "failed")) {
      return false;
    }
    target.status = "pending";
    target.attempts = 0;
    target.lockedAt = null;
    target.nextAttemptAt = now.toISOString();
    target.lastError = null;
    saveLocalStore(store);
    return true;
  }
  await db
    .update(emailOutbox)
    .set({
      status: "pending",
      attempts: 0,
      lockedAt: null,
      nextAttemptAt: now,
      lastError: null,
    })
    .where(eq(emailOutbox.id, id));
  return true;
}

export async function getEmailOutboxStats(): Promise<{
  pending: number;
  sending: number;
  sent: number;
  failed: number;
  dead_letter: number;
  total: number;
}> {
  const counts = { pending: 0, sending: 0, sent: 0, failed: 0, dead_letter: 0, total: 0 };
  const db = await getDb();
  if (!db) {
    const store = loadLocalStore();
    for (const item of store.emailOutbox) {
      counts[item.status] += 1;
      counts.total += 1;
    }
    return counts;
  }
  const rows = await db
    .select({
      status: emailOutbox.status,
      cnt: sql<number>`COUNT(*)`,
    })
    .from(emailOutbox)
    .groupBy(emailOutbox.status);
  for (const row of rows) {
    const n = Number(row.cnt) || 0;
    counts[row.status] = n;
    counts.total += n;
  }
  return counts;
}

export async function listRecentEmailOutbox(limitCount = 40): Promise<EmailOutboxRecord[]> {
  const db = await getDb();
  if (!db) {
    const store = loadLocalStore();
    return [...store.emailOutbox]
      .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
      .slice(0, limitCount)
      .map(item => ({ ...item }));
  }
  const rows = await db
    .select()
    .from(emailOutbox)
    .orderBy(desc(emailOutbox.createdAt))
    .limit(limitCount);
  return rows.map(row => ({
    id: row.id,
    idempotencyKey: row.idempotencyKey,
    recipientEmail: row.recipientEmail,
    subject: row.subject,
    htmlBody: row.htmlBody,
    textBody: row.textBody,
    templateType: row.templateType,
    status: row.status,
    attempts: row.attempts,
    maxAttempts: row.maxAttempts,
    nextAttemptAt: row.nextAttemptAt.toISOString(),
    providerUsed: row.providerUsed ?? null,
    lastError: row.lastError ?? null,
    lockedAt: row.lockedAt ? row.lockedAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
    sentAt: row.sentAt ? row.sentAt.toISOString() : null,
  }));
}

export async function isEmailSuppressed(email: string): Promise<boolean> {
  const normalized = email.trim().toLowerCase();
  if (!normalized) return false;
  const db = await getDb();
  if (!db) {
    const store = loadLocalStore();
    return store.suppressedEmails.some(
      entry => entry.email.trim().toLowerCase() === normalized
    );
  }
  const rows = await db
    .select({ id: suppressedEmails.id })
    .from(suppressedEmails)
    .where(sql`LOWER(${suppressedEmails.email}) = ${normalized}`)
    .limit(1);
  return rows.length > 0;
}

export async function suppressEmail(input: {
  email: string;
  reason: SuppressedEmailReason;
  provider?: string;
  sourceEventId?: string | null;
}): Promise<SuppressedEmailRecord> {
  const normalized = input.email.trim().toLowerCase();
  const nowIso = new Date().toISOString();
  const provider = (input.provider || "webhook").slice(0, 64);
  const sourceEventId = input.sourceEventId ? input.sourceEventId.slice(0, 180) : null;
  const db = await getDb();

  if (!db) {
    const store = loadLocalStore();
    const existing = store.suppressedEmails.find(
      e => e.email.trim().toLowerCase() === normalized
    );
    if (existing) {
      existing.reason = input.reason;
      existing.provider = provider;
      if (sourceEventId) existing.sourceEventId = sourceEventId;
      saveLocalStore(store);
      return { ...existing };
    }
    const nextId =
      store.suppressedEmails.reduce((max, item) => Math.max(max, item.id), 0) + 1;
    const record: SuppressedEmailRecord = {
      id: nextId,
      email: normalized,
      reason: input.reason,
      provider,
      sourceEventId,
      createdAt: nowIso,
    };
    store.suppressedEmails.unshift(record);
    saveLocalStore(store);
    return { ...record };
  }

  await db
    .insert(suppressedEmails)
    .values({
      email: normalized,
      reason: input.reason,
      provider,
      sourceEventId,
    })
    .onDuplicateKeyUpdate({
      set: {
        reason: input.reason,
        provider,
        sourceEventId,
      },
    });
  const rows = await db
    .select()
    .from(suppressedEmails)
    .where(sql`LOWER(${suppressedEmails.email}) = ${normalized}`)
    .limit(1);
  const row = rows[0]!;
  return {
    id: row.id,
    email: row.email,
    reason: row.reason,
    provider: row.provider,
    sourceEventId: row.sourceEventId ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}

export async function removeSuppressedEmail(email: string): Promise<boolean> {
  const normalized = email.trim().toLowerCase();
  const db = await getDb();
  if (!db) {
    const store = loadLocalStore();
    const before = store.suppressedEmails.length;
    store.suppressedEmails = store.suppressedEmails.filter(
      e => e.email.trim().toLowerCase() !== normalized
    );
    if (store.suppressedEmails.length === before) return false;
    saveLocalStore(store);
    return true;
  }
  await db
    .delete(suppressedEmails)
    .where(sql`LOWER(${suppressedEmails.email}) = ${normalized}`);
  return true;
}

export async function listSuppressedEmails(
  limitCount = 100
): Promise<SuppressedEmailRecord[]> {
  const db = await getDb();
  if (!db) {
    const store = loadLocalStore();
    return [...store.suppressedEmails]
      .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
      .slice(0, limitCount)
      .map(e => ({ ...e }));
  }
  const rows = await db
    .select()
    .from(suppressedEmails)
    .orderBy(desc(suppressedEmails.createdAt))
    .limit(limitCount);
  return rows.map(row => ({
    id: row.id,
    email: row.email,
    reason: row.reason,
    provider: row.provider,
    sourceEventId: row.sourceEventId ?? null,
    createdAt: row.createdAt.toISOString(),
  }));
}

export async function getProviderUsageForDate(
  utcDate: string
): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  const db = await getDb();
  if (!db) {
    const store = loadLocalStore();
    for (const entry of store.providerUsage) {
      if (entry.utcDate === utcDate) {
        out[entry.provider] = entry.count;
      }
    }
    return out;
  }
  const rows = await db
    .select()
    .from(providerUsage)
    .where(eq(providerUsage.utcDate, utcDate));
  for (const row of rows) {
    out[row.provider] = row.count;
  }
  return out;
}

export async function incrementProviderUsage(
  provider: string,
  utcDate: string
): Promise<number> {
  const nowIso = new Date().toISOString();
  const db = await getDb();
  if (!db) {
    const store = loadLocalStore();
    const existing = store.providerUsage.find(
      entry => entry.provider === provider && entry.utcDate === utcDate
    );
    if (existing) {
      existing.count += 1;
      existing.updatedAt = nowIso;
      saveLocalStore(store);
      return existing.count;
    }
    store.providerUsage.push({
      provider,
      utcDate,
      count: 1,
      updatedAt: nowIso,
    });
    saveLocalStore(store);
    return 1;
  }
  const rows = await db
    .select()
    .from(providerUsage)
    .where(
      and(
        eq(providerUsage.provider, provider),
        eq(providerUsage.utcDate, utcDate)
      )
    )
    .limit(1);
  if (rows.length > 0) {
    await db
      .update(providerUsage)
      .set({ count: sql`${providerUsage.count} + 1` })
      .where(eq(providerUsage.id, rows[0]!.id));
    return rows[0]!.count + 1;
  }
  await db.insert(providerUsage).values({
    provider,
    utcDate,
    count: 1,
  });
  return 1;
}


