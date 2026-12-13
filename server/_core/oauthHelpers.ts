export type SupportedOAuthMethod = "google" | "microsoft" | "apple" | "firebase";

export function mapFirebaseSignInProvider(
  provider?: string | null
): SupportedOAuthMethod {
  if (provider === "microsoft.com") return "microsoft";
  if (provider === "apple.com") return "apple";
  if (provider === "google.com") return "google";
  return "firebase";
}

export function resolveAppBaseUrl(
  appUrlEnv?: string,
  reqProtocol?: string,
  reqHost?: string
): string {
  const configured = appUrlEnv?.trim();
  if (configured && configured !== "MY_APP_URL" && /^https?:\/\//i.test(configured)) {
    return configured.replace(/\/+$/, "");
  }
  const host = reqHost?.trim() || "localhost:3000";
  const proto =
    reqProtocol?.split(",")[0]?.trim() ||
    (host.includes("localhost") || host.startsWith("127.0.0.1") ? "http" : "https");
  return `${proto}://${host}`.replace(/\/+$/, "");
}

export function buildMicrosoftAuthorizeUrl(params: {
  clientId: string;
  redirectUri: string;
  state: string;
  tenant?: string;
}): string {
  const tenant = params.tenant?.trim() || "common";
  const query = new URLSearchParams({
    client_id: params.clientId,
    response_type: "code",
    redirect_uri: params.redirectUri,
    response_mode: "query",
    scope: "openid profile email User.Read",
    state: params.state,
    prompt: "select_account",
  });
  return `https://login.microsoftonline.com/${encodeURIComponent(tenant)}/oauth2/v2.0/authorize?${query.toString()}`;
}

export function buildAppleAuthorizeUrl(params: {
  clientId: string;
  redirectUri: string;
  state: string;
  nonce?: string;
}): string {
  const query = new URLSearchParams({
    client_id: params.clientId,
    redirect_uri: params.redirectUri,
    response_type: "code id_token",
    response_mode: "form_post",
    scope: "name email",
    state: params.state,
    ...(params.nonce ? { nonce: params.nonce } : {}),
  });
  return `https://appleid.apple.com/auth/authorize?${query.toString()}`;
}

export function parseAppleUserPayload(
  rawUser: unknown
): { name: string | null; email: string | null } {
  if (!rawUser) return { name: null, email: null };
  try {
    const parsed =
      typeof rawUser === "string"
        ? (JSON.parse(rawUser) as Record<string, unknown>)
        : (rawUser as Record<string, unknown>);
    const nameObj = parsed.name as
      | { firstName?: unknown; lastName?: unknown }
      | undefined;
    const parts = [nameObj?.firstName, nameObj?.lastName]
      .filter((v): v is string => typeof v === "string" && v.trim().length > 0)
      .map(v => v.trim());
    const name = parts.length ? parts.join(" ") : null;
    const email =
      typeof parsed.email === "string" && parsed.email.trim()
        ? parsed.email.trim()
        : null;
    return { name, email };
  } catch {
    return { name: null, email: null };
  }
}

export function sanitizeReturnToPath(raw?: unknown): string {
  if (typeof raw !== "string") return "/";
  const trimmed = raw.trim();
  if (!trimmed.startsWith("/") || trimmed.startsWith("//") || trimmed.startsWith("/\\")) {
    return "/";
  }
  return trimmed;
}

export function buildGoogleAuthorizeUrl(params: {
  clientId: string;
  redirectUri: string;
  state: string;
  nonce?: string;
}): string {
  const query = new URLSearchParams({
    client_id: params.clientId,
    redirect_uri: params.redirectUri,
    response_type: "code",
    scope: "openid email profile",
    state: params.state,
    access_type: "online",
    include_granted_scopes: "true",
    prompt: "select_account",
    ...(params.nonce ? { nonce: params.nonce } : {}),
  });
  return `https://accounts.google.com/o/oauth2/v2/auth?${query.toString()}`;
}

export function cleanOAuthCredential(value?: string): string {
  if (!value) return "";
  return value
    .trim()
    .replace(/^["']+|["']+$/g, "")
    .replace(/\s+/g, "");
}


