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
