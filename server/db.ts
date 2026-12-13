import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/mysql2";
import fs from "node:fs";
import path from "node:path";
import { randomBytes } from "node:crypto";
import {
  InsertUser,
  User,
  mcpServers,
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

let _db: ReturnType<typeof drizzle> | null = null;

type LocalUserRecord = {
  id: number;
  openId: string;
  name: string | null;
  email: string | null;
  loginMethod: string | null;
  role: "user" | "admin";
  createdAt: string;
  updatedAt: string;
  lastSignedIn: string;
};

type LocalTokenRecord = {
  userId: number;
  balance: number;
  lastResetAt: string;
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

export async function getTokenSnapshot(
  userId: number,
  isOwner: boolean
): Promise<TokenSnapshot> {
  if (isOwner)
    return {
      balance: Number.POSITIVE_INFINITY,
      isOwner: true,
      lastResetAt: null,
    };

  const plan = await getUserPlanStatus(userId, false);
  const dailyQuota = getDailyTokensForPlan(plan.planTier);

  const db = await getDb();
  if (!db) {
    const store = loadLocalStore();
    const existing = store.tokenBalances.find(entry => entry.userId === userId);
    const now = new Date();
    if (!existing || utcDateKey(new Date(existing.lastResetAt)) !== utcDateKey(now)) {
      if (existing) {
        existing.balance = dailyQuota;
        existing.lastResetAt = now.toISOString();
      } else {
        store.tokenBalances.push({
          userId,
          balance: dailyQuota,
          lastResetAt: now.toISOString(),
        });
      }
      saveLocalStore(store);
      return { balance: dailyQuota, isOwner: false, lastResetAt: now };
    }
    return {
      balance: existing.balance,
      isOwner: false,
      lastResetAt: new Date(existing.lastResetAt),
    };
  }

  const existing = await db
    .select()
    .from(tokenBalances)
    .where(eq(tokenBalances.userId, userId))
    .limit(1);
  const now = new Date();
  if (existing.length === 0) {
    await db
      .insert(tokenBalances)
      .values({ userId, balance: dailyQuota, lastResetAt: now });
    return { balance: dailyQuota, isOwner: false, lastResetAt: now };
  }

  const record = existing[0];
  if (utcDateKey(record.lastResetAt) !== utcDateKey(now)) {
    await db
      .update(tokenBalances)
      .set({ balance: dailyQuota, lastResetAt: now })
      .where(eq(tokenBalances.userId, userId));
    return { balance: dailyQuota, isOwner: false, lastResetAt: now };
  }
  return {
    balance: record.balance,
    isOwner: false,
    lastResetAt: record.lastResetAt,
  };
}

export async function consumeTokens(
  userId: number,
  amount: number,
  isOwner: boolean
) {
  if (isOwner) return getTokenSnapshot(userId, true);
  const snapshot = await getTokenSnapshot(userId, false);
  if (snapshot.balance < amount) return null;

  const db = await getDb();
  if (!db) {
    const store = loadLocalStore();
    const existing = store.tokenBalances.find(entry => entry.userId === userId);
    const nextBalance = snapshot.balance - amount;
    const lastResetAt = snapshot.lastResetAt ?? new Date();
    if (existing) {
      existing.balance = nextBalance;
      existing.lastResetAt = lastResetAt.toISOString();
    } else {
      store.tokenBalances.push({
        userId,
        balance: nextBalance,
        lastResetAt: lastResetAt.toISOString(),
      });
    }
    saveLocalStore(store);
    return {
      balance: nextBalance,
      isOwner: false,
      lastResetAt,
    };
  }

  const changed = await db
    .update(tokenBalances)
    .set({ balance: snapshot.balance - amount })
    .where(
      and(
        eq(tokenBalances.userId, userId),
        eq(tokenBalances.balance, snapshot.balance)
      )
    );
  if (
    Number(
      (changed as any).rowsAffected ?? (changed as any).affectedRows ?? 1
    ) === 0
  )
    return null;
  return {
    balance: snapshot.balance - amount,
    isOwner: false,
    lastResetAt: snapshot.lastResetAt,
  };
}

export async function refundTokens(
  userId: number,
  amount: number,
  isOwner: boolean
) {
  if (isOwner || amount <= 0) return getTokenSnapshot(userId, isOwner);
  const plan = await getUserPlanStatus(userId, false);
  const dailyQuota = getDailyTokensForPlan(plan.planTier);
  const snapshot = await getTokenSnapshot(userId, false);
  const refundedBalance = Math.min(dailyQuota, snapshot.balance + amount);

  const db = await getDb();
  if (!db) {
    const store = loadLocalStore();
    const existing = store.tokenBalances.find(entry => entry.userId === userId);
    const lastResetAt = snapshot.lastResetAt ?? new Date();
    if (existing) {
      existing.balance = refundedBalance;
      existing.lastResetAt = lastResetAt.toISOString();
    } else {
      store.tokenBalances.push({
        userId,
        balance: refundedBalance,
        lastResetAt: lastResetAt.toISOString(),
      });
    }
    saveLocalStore(store);
    return {
      balance: refundedBalance,
      isOwner: false,
      lastResetAt,
    };
  }

  await db
    .update(tokenBalances)
    .set({ balance: refundedBalance })
    .where(eq(tokenBalances.userId, userId));
  return {
    balance: refundedBalance,
    isOwner: false,
    lastResetAt: snapshot.lastResetAt,
  };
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

