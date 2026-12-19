import { createHash } from "node:crypto";
import firebaseConfig from "../../firebase-applet-config.json";

const DETERMINISTIC_FALLBACK_SEED = [
  firebaseConfig.projectId || "lexed-710ee",
  firebaseConfig.appId || "lexed-app",
  firebaseConfig.apiKey || "lexed-api",
  firebaseConfig.firestoreDatabaseId || "default",
].join(":");

const DERIVED_FALLBACK_SECRET = createHash("sha256")
  .update(`lexed-session:${DETERMINISTIC_FALLBACK_SEED}`)
  .digest("hex");

export const ENV = {
  get appId() {
    return (
      process.env.FIREBASE_PROJECT_ID?.trim() ||
      firebaseConfig.projectId ||
      "lexed-710ee"
    );
  },
  get firebaseProjectId() {
    return (
      process.env.FIREBASE_PROJECT_ID?.trim() ||
      firebaseConfig.projectId ||
      "lexed-710ee"
    );
  },
  get cookieSecret() {
    return (
      process.env.LEXED_SESSION_SECRET?.trim() ||
      process.env.SESSION_SECRET?.trim() ||
      DERIVED_FALLBACK_SECRET
    );
  },
  get vaultKeySeed() {
    return (
      process.env.LEXED_VAULT_SECRET?.trim() ||
      process.env.LEXED_SESSION_SECRET?.trim() ||
      process.env.SESSION_SECRET?.trim() ||
      createHash("sha256")
        .update(
          `vault:${DETERMINISTIC_FALLBACK_SEED}:${process.env.GOOGLE_CLIENT_SECRET ?? ""}`
        )
        .digest("hex")
    );
  },
  get databaseUrl() {
    return process.env.DATABASE_URL ?? "";
  },
  get ownerOpenId() {
    return process.env.OWNER_OPEN_ID ?? "";
  },
  get isProduction() {
    return process.env.NODE_ENV === "production";
  },
  get forgeApiUrl() {
    return process.env.MANUS_API_URL ?? "";
  },
  get forgeApiKey() {
    return process.env.MANUS_API_KEY ?? "";
  },
};
