import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { ENV } from "./_core/env";

export type ManagedProviderKeyName =
  | "GEMINI_API_KEY"
  | "GEMINI_API_KEYS"
  | "GROQ_API_KEY"
  | "GROQ_API_KEYS"
  | "TAVUS_API_KEY"
  | "TAVILY_API_KEY";

const VAULT_DIR = path.resolve(process.cwd(), ".lexed-data");
const VAULT_PATH = path.join(VAULT_DIR, "provider-vault.json");

let cachedVault: Partial<Record<ManagedProviderKeyName, string>> | null = null;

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

export function setManagedProviderKey(name: ManagedProviderKeyName, value: string): void {
  const vault = { ...loadVault() };
  const cleaned = value.trim();
  if (cleaned) {
    vault[name] = cleaned;
  } else {
    delete vault[name];
  }
  cachedVault = vault;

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

export function getManagedKey(name: ManagedProviderKeyName): string {
  const fromEnv = cleanRuntimeKey(process.env[name]);
  if (fromEnv) return fromEnv;
  const fromVault = loadVault()[name];
  return cleanRuntimeKey(fromVault);
}

export function getGeminiKeyPool(): string[] {
  const vault = loadVault();
  return [
    ...new Set([
      ...parseKeyPool(process.env.GEMINI_API_KEY),
      ...parseKeyPool(process.env.GEMINI_API_KEYS),
      ...parseKeyPool(vault.GEMINI_API_KEY),
      ...parseKeyPool(vault.GEMINI_API_KEYS),
    ]),
  ];
}

export function getGroqKeyPool(): string[] {
  const vault = loadVault();
  return [
    ...new Set([
      ...parseKeyPool(process.env.GROQ_API_KEY),
      ...parseKeyPool(process.env.GROQ_API_KEYS),
      ...parseKeyPool(vault.GROQ_API_KEY),
      ...parseKeyPool(vault.GROQ_API_KEYS),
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
  return getManagedKey("TAVILY_API_KEY");
}

export function getManagedKeySummary(): Record<
  ManagedProviderKeyName,
  { configured: boolean; count: number; source: "env" | "vault" | "none" }
> {
  const vault = loadVault();
  const names: ManagedProviderKeyName[] = [
    "GEMINI_API_KEY",
    "GEMINI_API_KEYS",
    "GROQ_API_KEY",
    "GROQ_API_KEYS",
    "TAVUS_API_KEY",
    "TAVILY_API_KEY",
  ];
  const summary = {} as Record<
    ManagedProviderKeyName,
    { configured: boolean; count: number; source: "env" | "vault" | "none" }
  >;
  for (const name of names) {
    const envVal = process.env[name]?.trim() || "";
    const vaultVal = vault[name]?.trim() || "";
    const effective = envVal || vaultVal;
    const isPool = name.endsWith("_KEYS");
    const count = isPool ? parseKeyPool(effective).length : effective ? 1 : 0;
    summary[name] = {
      configured: Boolean(effective),
      count,
      source: envVal ? "env" : vaultVal ? "vault" : "none",
    };
  }
  return summary;
}
