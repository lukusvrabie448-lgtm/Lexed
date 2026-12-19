import {
  int,
  mysqlEnum,
  mysqlTable,
  text,
  timestamp,
  varchar,
} from "drizzle-orm/mysql-core";

export const users = mysqlTable("users", {
  id: int("id").autoincrement().primaryKey(),
  openId: varchar("openId", { length: 64 }).notNull().unique(),
  name: text("name"),
  email: varchar("email", { length: 320 }),
  loginMethod: varchar("loginMethod", { length: 64 }),
  role: mysqlEnum("role", ["user", "admin"]).default("user").notNull(),
  tokenVersion: int("tokenVersion").default(1).notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  lastSignedIn: timestamp("lastSignedIn").defaultNow().notNull(),
});

export const tokenBalances = mysqlTable("token_balances", {
  id: int("id").autoincrement().primaryKey(),
  userId: int("userId").notNull().unique(),
  balance: int("balance").default(500).notNull(),
  lastResetAt: timestamp("lastResetAt").defaultNow().notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
});

export const conversations = mysqlTable("conversations", {
  id: int("id").autoincrement().primaryKey(),
  userId: int("userId").notNull(),
  title: varchar("title", { length: 180 }).notNull(),
  model: varchar("model", { length: 64 }).notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
});

export const messages = mysqlTable("messages", {
  id: int("id").autoincrement().primaryKey(),
  conversationId: int("conversationId").notNull(),
  role: mysqlEnum("role", ["user", "assistant", "system"]).notNull(),
  content: text("content").notNull(),
  model: varchar("model", { length: 64 }),
  thinkingMode: varchar("thinkingMode", { length: 32 }),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
});

export const userMemories = mysqlTable("user_memories", {
  id: int("id").autoincrement().primaryKey(),
  userId: int("userId").notNull(),
  content: text("content").notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
});

export const providerVault = mysqlTable("provider_vault", {
  id: int("id").autoincrement().primaryKey(),
  ownerUserId: int("ownerUserId").notNull(),
  provider: varchar("provider", { length: 64 }).notNull(),
  label: varchar("label", { length: 120 }).notNull(),
  modelAliases: text("modelAliases"),
  secretRef: varchar("secretRef", { length: 180 }),
  status: mysqlEnum("status", ["active", "inactive", "error"])
    .default("inactive")
    .notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
});

export const mcpServers = mysqlTable("mcp_servers", {
  id: int("id").autoincrement().primaryKey(),
  ownerUserId: int("ownerUserId").notNull(),
  name: varchar("name", { length: 120 }).notNull(),
  endpoint: varchar("endpoint", { length: 512 }).notNull(),
  transport: mysqlEnum("transport", ["http", "sse", "local"]).notNull(),
  authHeaders: text("authHeaders"),
  enabled: int("enabled").default(0).notNull(),
  lastHealth: varchar("lastHealth", { length: 32 })
    .default("unknown")
    .notNull(),
  toolCount: int("toolCount").default(0).notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
});

export const emailCredentials = mysqlTable("email_credentials", {
  id: int("id").autoincrement().primaryKey(),
  userId: int("userId").notNull().unique(),
  email: varchar("email", { length: 320 }).notNull().unique(),
  passwordHash: varchar("passwordHash", { length: 256 }).notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
});

export const passwordResetTokens = mysqlTable("password_reset_tokens", {
  id: int("id").autoincrement().primaryKey(),
  userId: int("userId").notNull(),
  email: varchar("email", { length: 320 }).notNull(),
  tokenHash: varchar("tokenHash", { length: 128 }).notNull().unique(),
  expiresAt: timestamp("expiresAt").notNull(),
  usedAt: timestamp("usedAt"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
});

export const emailOutbox = mysqlTable("email_outbox", {
  id: varchar("id", { length: 64 }).primaryKey(),
  idempotencyKey: varchar("idempotencyKey", { length: 180 }).notNull().unique(),
  recipientEmail: varchar("recipientEmail", { length: 320 }).notNull(),
  subject: varchar("subject", { length: 240 }).notNull(),
  htmlBody: text("htmlBody").notNull(),
  textBody: text("textBody").notNull(),
  templateType: varchar("templateType", { length: 64 }).notNull(),
  status: mysqlEnum("status", ["pending", "sending", "sent", "failed", "dead_letter"])
    .default("pending")
    .notNull(),
  attempts: int("attempts").default(0).notNull(),
  maxAttempts: int("maxAttempts").default(5).notNull(),
  nextAttemptAt: timestamp("nextAttemptAt").defaultNow().notNull(),
  providerUsed: varchar("providerUsed", { length: 64 }),
  lastError: text("lastError"),
  lockedAt: timestamp("lockedAt"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  sentAt: timestamp("sentAt"),
});

export const suppressedEmails = mysqlTable("suppressed_emails", {
  id: int("id").autoincrement().primaryKey(),
  email: varchar("email", { length: 320 }).notNull().unique(),
  reason: mysqlEnum("reason", ["hard_bounce", "complaint", "manual"]).notNull(),
  provider: varchar("provider", { length: 64 }).default("webhook").notNull(),
  sourceEventId: varchar("sourceEventId", { length: 180 }),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
});

export const providerUsage = mysqlTable("provider_usage", {
  id: int("id").autoincrement().primaryKey(),
  provider: varchar("provider", { length: 64 }).notNull(),
  utcDate: varchar("utcDate", { length: 16 }).notNull(),
  count: int("count").default(0).notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
});

export type User = typeof users.$inferSelect;
export type InsertUser = typeof users.$inferInsert;
export type TokenBalance = typeof tokenBalances.$inferSelect;
export type UserMemory = typeof userMemories.$inferSelect;
export type EmailCredential = typeof emailCredentials.$inferSelect;
export type PasswordResetToken = typeof passwordResetTokens.$inferSelect;
export type EmailOutboxRow = typeof emailOutbox.$inferSelect;
export type SuppressedEmailRow = typeof suppressedEmails.$inferSelect;
export type ProviderUsageRow = typeof providerUsage.$inferSelect;
