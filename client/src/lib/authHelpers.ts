export type LoginViewMode = "signin" | "register" | "reset";

export type AuthFormValidationInput = {
  mode: LoginViewMode;
  email: string;
  password: string;
};

export type AuthFormValidationResult =
  | { valid: true; email: string }
  | { valid: false; code: string; message: string };

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function validateEmailAuthSubmission(
  input: AuthFormValidationInput
): AuthFormValidationResult {
  const email = input.email.trim();
  if (!email || !EMAIL_PATTERN.test(email)) {
    return {
      valid: false,
      code: "auth/invalid-email",
      message: "Enter a valid email address to continue.",
    };
  }

  if (input.mode !== "reset") {
    if (!input.password || input.password.length < 6) {
      return {
        valid: false,
        code: "auth/weak-password",
        message: "Password must be at least 6 characters.",
      };
    }
  }

  return { valid: true, email };
}

export function buildPasswordResetRedirectUrl(
  origin?: string | null,
  fallbackAuthDomain?: string | null
): string {
  const cleanOrigin = (origin ?? "").trim().replace(/\/+$/, "");
  if (/^https?:\/\/[^/\s]+$/i.test(cleanOrigin)) {
    return `${cleanOrigin}/login?passwordReset=1`;
  }
  const cleanDomain = (fallbackAuthDomain ?? "")
    .trim()
    .replace(/^https?:\/\//i, "")
    .replace(/\/+$/, "");
  if (cleanDomain) {
    return `https://${cleanDomain}/login?passwordReset=1`;
  }
  return "https://lexed.app/login?passwordReset=1";
}

export function parseLoginReturnQuery(search: string): {
  authError: string | null;
  authProvider: string | null;
  passwordResetCompleted: boolean;
} {
  const params = new URLSearchParams(search);
  const authError = params.get("authError");
  const authProvider = params.get("authProvider");
  const passwordResetCompleted =
    params.get("passwordReset") === "1" ||
    params.get("mode") === "resetPassword";

  return {
    authError: authError && authError.trim() ? authError.trim() : null,
    authProvider: authProvider && authProvider.trim() ? authProvider.trim() : null,
    passwordResetCompleted,
  };
}

export function extractSignedInOpenId(mePayload: unknown): string | null {
  if (!mePayload || typeof mePayload !== "object") return null;
  const result = (mePayload as { result?: unknown }).result;
  if (!result || typeof result !== "object") return null;
  const data = (result as { data?: unknown }).data;
  if (!data || typeof data !== "object") return null;
  const directOpenId = (data as { openId?: unknown }).openId;
  if (typeof directOpenId === "string" && directOpenId.trim()) {
    return directOpenId.trim();
  }
  const nestedJson = (data as { json?: unknown }).json;
  if (nestedJson && typeof nestedJson === "object") {
    const nestedOpenId = (nestedJson as { openId?: unknown }).openId;
    if (typeof nestedOpenId === "string" && nestedOpenId.trim()) {
      return nestedOpenId.trim();
    }
  }
  return null;
}

export function formatOAuthCallbackError(
  error?: string | null,
  errorDescription?: string | null
): string {
  const cleanError = (error ?? "").trim();
  if (cleanError === "access_denied" || cleanError === "user_cancelled") {
    return "Google sign-in was cancelled. No changes were made.";
  }
  const cleanDesc = (errorDescription ?? "").trim();
  return cleanDesc || cleanError || "Google sign-in could not be completed.";
}
