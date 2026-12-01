import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/mysql2";
import { githubVault, InsertUser, mcpServers, tokenBalances, userMemories, users } from "../drizzle/schema";
import { ENV } from "./_core/env";

let _db: ReturnType<typeof drizzle> | null = null;
const fallbackBalances = new Map<
  number,
  { balance: number; lastResetAt: Date }
>();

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
  if (!db) throw new Error("Database is not available");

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
  } else if (user.openId === ENV.ownerOpenId) {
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
  if (!db) return undefined;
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

  const db = await getDb();
  if (!db) {
    const existing = fallbackBalances.get(userId);
    const now = new Date();
    if (!existing || utcDateKey(existing.lastResetAt) !== utcDateKey(now)) {
      const fresh = { balance: 500, lastResetAt: now };
      fallbackBalances.set(userId, fresh);
      return { ...fresh, isOwner: false };
    }
    return { ...existing, isOwner: false };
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
      .values({ userId, balance: 500, lastResetAt: now });
    return { balance: 500, isOwner: false, lastResetAt: now };
  }

  const record = existing[0];
  if (utcDateKey(record.lastResetAt) !== utcDateKey(now)) {
    await db
      .update(tokenBalances)
      .set({ balance: 500, lastResetAt: now })
      .where(eq(tokenBalances.userId, userId));
    return { balance: 500, isOwner: false, lastResetAt: now };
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
    const next = {
      balance: snapshot.balance - amount,
      lastResetAt: snapshot.lastResetAt ?? new Date(),
    };
    fallbackBalances.set(userId, next);
    return { ...next, isOwner: false };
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
  // Drizzle's MySQL result exposes affectedRows at runtime. A zero result means a concurrent debit won.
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

export async function listUserMemories(userId: number) {
  const db = await getDb();
  if (!db) return [];
  return db.select().from(userMemories).where(eq(userMemories.userId, userId));
}

export async function saveUserMemory(userId: number, content: string) {
  const db = await getDb();
  if (!db) throw new Error("Database is not available");
  const rows = await db.insert(userMemories).values({ userId, content });
  return { id: Number((rows as any).insertId), content };
}

export async function deleteUserMemory(userId: number, id: number) {
  const db = await getDb();
  if (!db) throw new Error("Database is not available");
  await db.delete(userMemories).where(and(eq(userMemories.id, id), eq(userMemories.userId, userId)));
}


export async function listMcpServersForOwner(ownerUserId: number) {
  const db = await getDb();
  if (!db) return [];
  return db.select().from(mcpServers).where(eq(mcpServers.ownerUserId, ownerUserId));
}

export async function getMcpServerById(id: number, ownerUserId: number) {
  const db = await getDb();
  if (!db) return undefined;
  const rows = await db.select().from(mcpServers).where(and(eq(mcpServers.id, id), eq(mcpServers.ownerUserId, ownerUserId))).limit(1);
  return rows[0];
}

export async function getEnabledMcpServers(ownerUserId: number) {
  const db = await getDb();
  if (!db) return [];
  return db.select().from(mcpServers).where(and(eq(mcpServers.ownerUserId, ownerUserId), eq(mcpServers.enabled, 1)));
}

export async function saveMcpServer(input: { ownerUserId: number; name: string; endpoint: string; transport: "http" | "sse"; authHeaders: string | null; enabled: number }) {
  const db = await getDb();
  if (!db) throw new Error("Database is not available; MCP server configuration requires DATABASE_URL.");
  const result = await db.insert(mcpServers).values({ ...input, lastHealth: "unknown", toolCount: 0 });
  return Number((result as any).insertId);
}

export async function setMcpServerEnabled(id: number, ownerUserId: number, enabled: boolean) {
  const db = await getDb();
  if (!db) throw new Error("Database is not available.");
  await db.update(mcpServers).set({ enabled: enabled ? 1 : 0 }).where(and(eq(mcpServers.id, id), eq(mcpServers.ownerUserId, ownerUserId)));
}

export async function deleteMcpServer(id: number, ownerUserId: number) {
  const db = await getDb();
  if (!db) throw new Error("Database is not available.");
  await db.delete(mcpServers).where(and(eq(mcpServers.id, id), eq(mcpServers.ownerUserId, ownerUserId)));
}

export async function updateMcpHealth(id: number, ownerUserId: number, health: string, toolCount: number) {
  const db = await getDb();
  if (!db) return;
  await db.update(mcpServers).set({ lastHealth: health.slice(0, 32), toolCount: Math.max(0, toolCount) }).where(and(eq(mcpServers.id, id), eq(mcpServers.ownerUserId, ownerUserId)));
}

export async function getEncryptedGitHubReadToken(ownerUserId: number) {
  const db = await getDb();
  if (!db) return null;
  const rows = await db.select({ encryptedToken: githubVault.encryptedToken }).from(githubVault).where(eq(githubVault.ownerUserId, ownerUserId)).limit(1);
  return rows[0]?.encryptedToken ?? null;
}

export async function saveEncryptedGitHubReadToken(ownerUserId: number, encryptedToken: string) {
  const db = await getDb();
  if (!db) throw new Error("Database is not available; GitHub Vault storage requires DATABASE_URL.");
  await db.insert(githubVault).values({ ownerUserId, encryptedToken }).onDuplicateKeyUpdate({ set: { encryptedToken } });
}

export async function clearGitHubReadToken(ownerUserId: number) {
  const db = await getDb();
  if (!db) throw new Error("Database is not available.");
  await db.delete(githubVault).where(eq(githubVault.ownerUserId, ownerUserId));
}
