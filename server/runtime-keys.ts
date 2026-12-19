import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { ENV } from "./_core/env";

import dotenv from "dotenv";

import { scalableKeyPool } from "./scalableKeyPool";

export type ManagedProviderKeyName =
  | "GEMINI_API_KEY"
  | "GOOGLE_API_KEY"
  | "GEMINI_API_KEYS"
  | "GROQ_API_KEY"
  | "GROQ_API_KEYS"
  | "TAVUS_API_KEY"
  | "TAVILY_API_KEY"
  | "TAVILY_API_KEYS"
  | "STRIPE_SECRET_KEY";

const VAULT_DIR = path.resolve(process.cwd(), ".lexed-data");
const VAULT_PATH = path.join(VAULT_DIR, "provider-vault.json");

let cachedVault: Partial<Record<ManagedProviderKeyName, string>> | null = null;
const invalidGeminiApiKeys = new Set<string>();

function vaultSecretKey(): Buffer {
  const raw =
    process.env.LEXED_VAULT_ENCRYPTION_KEY?.trim() ||
    ENV.cookieSecret ||
    "lexed-local-runtime-vault";
  return createHash("sha256").update(raw, "utf8").digest();
}

function encryptSecret(value: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", vaultSecretKey(), iv);
  const encrypted = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1:${iv.toString("base64url")}:${tag.toString("base64url")}:${encrypted.toString("base64url")}`;
}

function decryptSecret(encoded: string): string {
  const [version, ivText, tagText, cipherText] = encoded.split(":");
  if (version !== "v1" || !ivText || !tagText || !cipherText) return "";
  try {
    const decipher = createDecipheriv(
      "aes-256-gcm",
      vaultSecretKey(),
      Buffer.from(ivText, "base64url")
    );
    decipher.setAuthTag(Buffer.from(tagText, "base64url"));
    return Buffer.concat([
      decipher.update(Buffer.from(cipherText, "base64url")),
      decipher.final(),
    ]).toString("utf8");
  } catch {
    return "";
  }
}

function loadVault(): Partial<Record<ManagedProviderKeyName, string>> {
  if (cachedVault) return cachedVault;
  try {
    if (fs.existsSync(VAULT_PATH)) {
      const parsed = JSON.parse(fs.readFileSync(VAULT_PATH, "utf8")) as Record<string, string>;
      const out: Partial<Record<ManagedProviderKeyName, string>> = {};
      for (const [k, v] of Object.entries(parsed)) {
        if (typeof v === "string" && v.trim()) {
          const decrypted = decryptSecret(v.trim());
          if (decrypted) out[k as ManagedProviderKeyName] = decrypted;
        }
      }
      cachedVault = out;
      return cachedVault;
    }
  } catch {
    // ignore corrupt vault file and fall back cleanly
  }
  cachedVault = {};
  return cachedVault;
}

function readDotEnvValues(name: ManagedProviderKeyName): string[] {
  try {
    const envPath = path.resolve(process.cwd(), ".env");
    if (!fs.existsSync(envPath)) return [];
    const content = fs.readFileSync(envPath, "utf8");
    const values: string[] = [];
    for (const line of content.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const parsed = dotenv.parse(trimmed);
      const val = cleanRuntimeKey(parsed[name]);
      if (val && !values.includes(val)) {
        values.push(val);
      }
    }
    const wholeParsed = cleanRuntimeKey(dotenv.parse(content)[name]);
    if (wholeParsed && !values.includes(wholeParsed)) {
      values.push(wholeParsed);
    }
    return values;
  } catch {
    return [];
  }
}

function readDotEnvKey(name: ManagedProviderKeyName): string {
  return readDotEnvValues(name)[0] ?? "";
}

export function setManagedProviderKey(name: ManagedProviderKeyName, value: string): void {
  const vault = { ...loadVault() };
  const cleaned = value.trim();
  if (cleaned) {
    vault[name] = cleaned;
  } else {
    delete vault[name];
  }
  cachedVault = vault;
  if (name === "GEMINI_API_KEY" || name === "GOOGLE_API_KEY" || name === "GEMINI_API_KEYS") {
    invalidGeminiApiKeys.clear();
  }

  const encryptedPayload: Record<string, string> = {};
  for (const [k, v] of Object.entries(vault)) {
    if (v) encryptedPayload[k] = encryptSecret(v);
  }
  try {
    fs.mkdirSync(VAULT_DIR, { recursive: true });
    const tmp = `${VAULT_PATH}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(encryptedPayload, null, 2), "utf8");
    fs.renameSync(tmp, VAULT_PATH);
  } catch (err) {
    console.warn("[RuntimeKeys] Failed to persist encrypted vault:", err);
  }
}

export function clearRuntimeKeyCache() {
  cachedVault = null;
  invalidGeminiApiKeys.clear();
  scalableKeyPool.clearProvider();
}

export function cleanRuntimeKey(value?: string): string {
  if (!value) return "";
  return value.trim().replace(/^['"]+|['"]+$/g, "").replace(/\s+/g, "");
}

export function parseKeyPool(raw?: string): string[] {
  if (!raw) return [];
  const parts = raw
    .split(/[\n,;]+/)
    .map(item => cleanRuntimeKey(item))
    .filter(Boolean);
  return [...new Set(parts)];
}

export function collectIndexedEnvKeys(
  prefixes: string[],
  env: NodeJS.ProcessEnv = process.env
): string[] {
  const collected: string[] = [];
  const regexes = prefixes.map(p => new RegExp(`^${p}_(\\d+)$`));
  const matches: Array<{ idx: number; value: string }> = [];
  for (const [envName, rawVal] of Object.entries(env)) {
    if (!rawVal) continue;
    for (const re of regexes) {
      const m = envName.match(re);
      if (m) {
        const idx = Number(m[1]);
        for (const item of parseKeyPool(rawVal)) {
          matches.push({ idx, value: item });
        }
        break;
      }
    }
  }
  matches.sort((a, b) => a.idx - b.idx);
  for (const m of matches) {
    if (!collected.includes(m.value)) collected.push(m.value);
  }
  return collected;
}

export function markGeminiApiKeyInvalid(key: string): void {
  const cleaned = cleanRuntimeKey(key);
  if (cleaned) {
    invalidGeminiApiKeys.add(cleaned);
    scalableKeyPool.markInvalid("gemini", cleaned);
  }
}

export function isGeminiApiKeyInvalid(key: string): boolean {
  return invalidGeminiApiKeys.has(cleanRuntimeKey(key));
}

export function getManagedKey(name: ManagedProviderKeyName): string {
  const fromVault = cleanRuntimeKey(loadVault()[name]);
  const fromEnv = cleanRuntimeKey(process.env[name]);
  if (name === "STRIPE_SECRET_KEY") {
    if (fromEnv && !/^mk_/i.test(fromEnv)) return fromEnv;
    const dotEnvCandidates = readDotEnvValues(name);
    const validDotEnv = dotEnvCandidates.find(val => !/^mk_/i.test(val));
    if (validDotEnv) return validDotEnv;
    if (fromVault && !/^mk_/i.test(fromVault)) return fromVault;
    return fromEnv || dotEnvCandidates[0] || fromVault;
  }
  if (fromEnv) return fromEnv;
  if (fromVault) return fromVault;
  return readDotEnvKey(name);
}

function isUsableGeminiCandidate(key: string): boolean {
  if (!key) return false;
  if (/^__AISTUDIO_/i.test(key) || /^MY_/i.test(key)) return false;
  return !invalidGeminiApiKeys.has(key);
}

export function getGeminiKeyPool(): string[] {
  const vault = loadVault();
  const candidates = [
    ...new Set([
      ...parseKeyPool(process.env.GOOGLE_API_KEY),
      ...parseKeyPool(vault.GOOGLE_API_KEY),
      ...parseKeyPool(readDotEnvKey("GOOGLE_API_KEY")),
      ...parseKeyPool(vault.GEMINI_API_KEY),
      ...parseKeyPool(vault.GEMINI_API_KEYS),
      ...parseKeyPool(process.env.GEMINI_API_KEY),
      ...parseKeyPool(process.env.GEMINI_API_KEYS),
      ...collectIndexedEnvKeys(["GEMINI_API_KEY", "GOOGLE_API_KEY"]),
      ...parseKeyPool(readDotEnvKey("GEMINI_API_KEY")),
    ]),
  ];
  const preferred = candidates.filter(isUsableGeminiCandidate);
  if (preferred.length > 0) return preferred;
  const nonInvalid = candidates.filter(key => !invalidGeminiApiKeys.has(key));
  return nonInvalid.length > 0 ? nonInvalid : candidates;
}

export function getGroqKeyPool(): string[] {
  const vault = loadVault();
  return [
    ...new Set([
      ...parseKeyPool(process.env.GROQ_API_KEY),
      ...parseKeyPool(process.env.GROQ_API_KEYS),
      ...collectIndexedEnvKeys(["GROQ_API_KEY"]),
      ...parseKeyPool(vault.GROQ_API_KEY),
      ...parseKeyPool(vault.GROQ_API_KEYS),
      ...parseKeyPool(readDotEnvKey("GROQ_API_KEY")),
    ]),
  ];
}

export function getTavilyKeyPool(): string[] {
  const vault = loadVault();
  return [
    ...new Set([
      ...parseKeyPool(process.env.TAVILY_API_KEY),
      ...parseKeyPool(process.env.TAVILY_API_KEYS),
      ...collectIndexedEnvKeys(["TAVILY_API_KEY"]),
      ...parseKeyPool(vault.TAVILY_API_KEY),
      ...parseKeyPool(vault.TAVILY_API_KEYS),
      ...parseKeyPool(readDotEnvKey("TAVILY_API_KEY")),
    ]),
  ];
}

export function getGroqApiKey(): string {
  return getGroqKeyPool()[0] ?? "";
}

export function getTavusApiKey(): string {
  return getManagedKey("TAVUS_API_KEY");
}

export function getTavilyApiKey(): string {
  return getTavilyKeyPool()[0] ?? "";
}

export function getStripeSecretKey(): string {
  return getManagedKey("STRIPE_SECRET_KEY");
}

export function isStripeKeyIdPlaceholder(key?: string | null): boolean {
  return Boolean(key && /^mk_/i.test(cleanRuntimeKey(key)));
}

export function getManagedKeySummary(): Record<
  ManagedProviderKeyName,
  { configured: boolean; count: number; healthyCount?: number; coolingCount?: number; source: "env" | "vault" | "none" }
> {
  const vault = loadVault();
  const names: ManagedProviderKeyName[] = [
    "GEMINI_API_KEY",
    "GOOGLE_API_KEY",
    "GEMINI_API_KEYS",
    "GROQ_API_KEY",
    "GROQ_API_KEYS",
    "TAVUS_API_KEY",
    "TAVILY_API_KEY",
    "TAVILY_API_KEYS",
    "STRIPE_SECRET_KEY",
  ];
  const geminiSnap = scalableKeyPool.getPoolSnapshot("gemini", getGeminiKeyPool());
  const groqSnap = scalableKeyPool.getPoolSnapshot("groq", getGroqKeyPool());
  const tavilySnap = scalableKeyPool.getPoolSnapshot("tavily", getTavilyKeyPool());

  const summary = {} as Record<
    ManagedProviderKeyName,
    { configured: boolean; count: number; healthyCount?: number; coolingCount?: number; source: "env" | "vault" | "none" }
  >;
  for (const name of names) {
    const envVal = process.env[name]?.trim() || "";
    const vaultVal = vault[name]?.trim() || "";
    const effective = envVal || vaultVal;
    const isPool = name.endsWith("_KEYS");
    const count = isPool ? parseKeyPool(effective).length : effective ? 1 : 0;
    const snap =
      name === "GEMINI_API_KEYS"
        ? geminiSnap
        : name === "GROQ_API_KEYS"
          ? groqSnap
          : name === "TAVILY_API_KEYS"
            ? tavilySnap
            : null;
    summary[name] = {
      configured: Boolean(effective) || Boolean(snap && snap.totalKeys > 0),
      count: snap ? Math.max(count, snap.totalKeys) : count,
      ...(snap ? { healthyCount: snap.healthyKeys, coolingCount: snap.coolingKeys } : {}),
      source: envVal ? "env" : vaultVal ? "vault" : "none",
    };
  }
  return summary;
}
