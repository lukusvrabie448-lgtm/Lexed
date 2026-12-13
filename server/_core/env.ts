import { randomBytes } from "node:crypto";
import firebaseConfig from "../../firebase-applet-config.json";

const EPHEMERAL_SESSION_SECRET = randomBytes(32).toString("hex");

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
      EPHEMERAL_SESSION_SECRET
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
