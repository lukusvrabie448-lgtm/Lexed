import { ArrowUp, CheckCircle2, KeyRound, Loader2, Lock, Mail, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import {
  parseLoginReturnQuery,
  validateEmailAuthSubmission,
  type LoginViewMode,
} from "@/lib/authHelpers";
import {
  describeFirebaseAuthError,
  isEmbeddedPreviewFrame,
  sendPasswordReset,
  signInWithEmailPassword,
  signUpWithEmailPassword,
  startDirectGoogleOAuth,
  type AuthUiErrorDetail,
  type OAuthProviderName,
} from "@/lib/firebase";

const LEXED_EMBLEM_URL = "/assets/aistudio/1797194268391_a7ff20da.jpg";

function GoogleIcon() {
  return (
    <svg width="17" height="17" viewBox="0 0 24 24" aria-hidden="true">
      <path
        fill="#4285F4"
        d="M23.745 12.27c0-.7-.06-1.4-.19-2.07H12v4.51h6.6c-.29 1.52-1.14 2.82-2.4 3.68v3.05h3.88c2.27-2.09 3.665-5.17 3.665-9.17Z"
      />
      <path
        fill="#34A853"
        d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.88-3.05c-1.08.72-2.45 1.16-4.05 1.16-3.12 0-5.77-2.11-6.72-4.96H1.29v3.14C3.26 21.3 7.31 24 12 24Z"
      />
      <path
        fill="#FBBC05"
        d="M5.28 14.24c-.24-.72-.38-1.49-.38-2.24s.14-1.52.38-2.24V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.99-3.14Z"
      />
      <path
        fill="#EA4335"
        d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.99 3.14c.95-2.85 3.6-4.96 6.72-4.96Z"
      />
    </svg>
  );
}

export function LexedLoginScreen({
  onClose,
  onSuccess,
}: {
  onClose?: () => void;
  onSuccess?: () => void;
}) {
  const [loadingProvider, setLoadingProvider] =
    useState<OAuthProviderName | null>(null);
  const [errorDetail, setErrorDetail] = useState<AuthUiErrorDetail | null>(null);

  const [mode, setMode] = useState<LoginViewMode>("signin");
  const [emailInput, setEmailInput] = useState("");
  const [passwordInput, setPasswordInput] = useState("");
  const [resetSentTo, setResetSentTo] = useState<string | null>(null);
  const [resetCompletedNotice, setResetCompletedNotice] = useState(false);
  const [resetCooldown, setResetCooldown] = useState(0);

  useEffect(() => {
    if (resetCooldown <= 0) return;
    const timer = window.setInterval(() => {
      setResetCooldown(prev => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [resetCooldown > 0]);

  const onSuccessRef = useRef(onSuccess);
  onSuccessRef.current = onSuccess;

  useEffect(() => {
    if (typeof window !== "undefined") {
      const parsed = parseLoginReturnQuery(window.location.search);
      const params = new URLSearchParams(window.location.search);
      let modified = false;

      if (parsed.authError) {
        setErrorDetail({
          provider: "google",
          code: parsed.authError,
          origin: window.location.origin,
          isFramed: isEmbeddedPreviewFrame(),
          message: parsed.authError,
        });
        params.delete("authError");
        params.delete("authProvider");
        modified = true;
      }

      if (parsed.passwordResetCompleted) {
        setResetCompletedNotice(true);
        params.delete("passwordReset");
        modified = true;
      }

      if (modified) {
        const nextSearch = params.toString();
        const cleanedUrl = `${window.location.pathname}${nextSearch ? `?${nextSearch}` : ""}${window.location.hash}`;
        window.history.replaceState({}, "", cleanedUrl);
      }
    }
  }, []);

  useEffect(() => {
    if (loadingProvider !== "google") return;
    let cancelled = false;

    const checkSessionCompleted = async () => {
      if (cancelled) return;
      try {
        const res = await fetch("/api/trpc/auth.me", {
          credentials: "include",
          cache: "no-store",
        });
        if (!res.ok) return;
        const json = (await res.json().catch(() => null)) as {
          result?: {
            data?: {
              json?: { openId?: string } | null;
              openId?: string;
            } | null;
          };
        } | null;
        const openId =
          json?.result?.data?.json?.openId ?? json?.result?.data?.openId;
        if (openId) {
          setLoadingProvider(null);
          toast.success("Signed in to Lexed.");
          onSuccessRef.current?.();
        }
      } catch {
        // Ignore transient network errors
      }
    };

    const onFocusOrVisible = () => {
      if (document.visibilityState === "hidden") return;
      void checkSessionCompleted();
    };
    const onStorage = (e: StorageEvent) => {
      if (e.key === "lexed:auth_sync_ts") {
        void checkSessionCompleted();
      }
    };
    let channel: BroadcastChannel | null = null;
    try {
      if ("BroadcastChannel" in window) {
        channel = new BroadcastChannel("lexed_auth_sync");
        channel.onmessage = () => {
          void checkSessionCompleted();
        };
      }
    } catch {
      channel = null;
    }

    const pollTimer = window.setInterval(() => {
      void checkSessionCompleted();
    }, 800);

    const fallbackResetTimer = window.setTimeout(() => {
      if (!cancelled) {
        setLoadingProvider(prev => {
          if (prev !== "google") return prev;
          setErrorDetail({
            provider: "google",
            code: "oauth/timeout",
            origin: typeof window !== "undefined" ? window.location.origin : "",
            isFramed: isEmbeddedPreviewFrame(),
            needsNewTab: isEmbeddedPreviewFrame(),
            message:
              "Google sign-in did not complete in time. If you cancelled or closed the Google tab, try again.",
          });
          return null;
        });
      }
    }, 30000);

    window.addEventListener("focus", onFocusOrVisible);
    document.addEventListener("visibilitychange", onFocusOrVisible);
    window.addEventListener("storage", onStorage);

    return () => {
      cancelled = true;
      window.clearInterval(pollTimer);
      window.clearTimeout(fallbackResetTimer);
      window.removeEventListener("focus", onFocusOrVisible);
      document.removeEventListener("visibilitychange", onFocusOrVisible);
      window.removeEventListener("storage", onStorage);
      try {
        channel?.close();
      } catch {
        // Ignore close error
      }
    };
  }, [loadingProvider]);

  const handleGoogleClick = async () => {
    if (loadingProvider) return;
    setErrorDetail(null);
    setLoadingProvider("google");

    try {
      const returnPath =
        typeof window !== "undefined" && window.location.pathname !== "/login"
          ? `${window.location.pathname}${window.location.search}`
          : "/";
      const outcome = await startDirectGoogleOAuth(returnPath);
      if (!outcome.redirected && outcome.detail) {
        setErrorDetail(outcome.detail);
        setLoadingProvider(null);
      }
    } catch (err) {
      setErrorDetail({
        provider: "google",
        code: "oauth/google-init-failed",
        origin: typeof window !== "undefined" ? window.location.origin : "",
        isFramed: isEmbeddedPreviewFrame(),
        message:
          err instanceof Error
            ? err.message
            : "Could not start Google OAuth sign-in.",
      });
      setLoadingProvider(null);
    }
  };

  const handleEmailAuthSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const validation = validateEmailAuthSubmission({
      mode,
      email: emailInput,
      password: passwordInput,
    });

    if (!validation.valid) {
      setErrorDetail({
        provider: "email",
        code: validation.code,
        message: validation.message,
        origin: typeof window !== "undefined" ? window.location.origin : "",
        isFramed: isEmbeddedPreviewFrame(),
      });
      return;
    }

    setErrorDetail(null);
    setLoadingProvider("email");

    try {
      if (mode === "reset") {
        const res = await sendPasswordReset(validation.email);
        setResetSentTo(res.message || validation.email);
        setResetCooldown(res.cooldownSeconds || 60);
        toast.success("Password reset request received.");
      } else if (mode === "register") {
        await signUpWithEmailPassword(validation.email, passwordInput);
        toast.success("Account created.");
        onSuccessRef.current?.();
      } else {
        await signInWithEmailPassword(validation.email, passwordInput);
        toast.success("Signed in to Lexed.");
        onSuccessRef.current?.();
      }
    } catch (err) {
      const detail = describeFirebaseAuthError(err, "email");
      setErrorDetail(detail);
    } finally {
      setLoadingProvider(null);
    }
  };

  useEffect(() => {
    if (!onClose) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  const headingText =
    mode === "reset"
      ? "Reset password"
      : mode === "register"
        ? "Create your account"
        : "Sign in to Lexed";

  const subtitleText =
    mode === "reset"
      ? "Enter your email to receive a reset link that redirects back to Lexed."
      : mode === "register"
        ? "Set up your Lexed workspace account."
        : "Continue with your email or Google account.";

  return (
    <div
      className={`lexed-login-screen${onClose ? " is-modal" : ""}`}
      onClick={onClose ? () => onClose() : undefined}
    >
      <div
        className="lexed-login-card"
        role={onClose ? "dialog" : "main"}
        aria-modal={onClose ? true : undefined}
        aria-labelledby="lexed-login-heading"
        onClick={event => event.stopPropagation()}
      >
        {onClose && (
          <button
            type="button"
            className="lexed-login-close"
            onClick={onClose}
            aria-label="Close sign in"
          >
            <X size={15} />
          </button>
        )}

        <div className="lexed-login-header">
          <div className="lexed-login-emblem">
            <img src={LEXED_EMBLEM_URL} alt="Lexed" />
          </div>
          <h1 id="lexed-login-heading" className="lexed-login-title">
            {headingText}
          </h1>
          <p className="lexed-login-subtitle">{subtitleText}</p>
        </div>

        {loadingProvider === "google" && (
          <div className="lexed-firebase-activating" role="status" aria-live="polite">
            <div className="lexed-activating-emblem">
              <img src={LEXED_EMBLEM_URL} alt="Lexed" />
            </div>
            <div className="lexed-activating-copy">
              <strong>Lexed</strong>
              <span className="lexed-activating-sub">
                <GoogleIcon />
                <span>Signing in with Google…</span>
              </span>
            </div>
            <button
              type="button"
              className="lexed-text-link"
              onClick={() => {
                setLoadingProvider(null);
                setErrorDetail(null);
              }}
              aria-label="Cancel Google sign in"
              style={{ marginRight: 6, fontSize: 12 }}
            >
              Cancel
            </button>
            <Loader2 size={16} className="spin" />
          </div>
        )}

        {resetCompletedNotice && mode !== "reset" && (
          <div className="lexed-reset-sent-notice" role="status">
            <CheckCircle2 size={15} />
            <span>Password updated. Sign in below with your new password.</span>
          </div>
        )}

        <form onSubmit={handleEmailAuthSubmit} className="lexed-email-form" noValidate>
          <div className="lexed-input-group">
            <Mail size={15} className="lexed-input-icon" aria-hidden="true" />
            <input
              type="email"
              placeholder="Email address"
              value={emailInput}
              onChange={e => setEmailInput(e.target.value)}
              autoComplete="email"
              required
              aria-label="Email address"
            />
          </div>

          {mode !== "reset" && (
            <div className="lexed-input-group">
              <Lock size={15} className="lexed-input-icon" aria-hidden="true" />
              <input
                type="password"
                placeholder="Password"
                value={passwordInput}
                onChange={e => setPasswordInput(e.target.value)}
                autoComplete={mode === "register" ? "new-password" : "current-password"}
                required
                minLength={6}
                aria-label="Password"
              />
            </div>
          )}

          {mode === "reset" && resetSentTo ? (
            <div className="lexed-reset-sent-notice" role="status">
              <CheckCircle2 size={15} />
              <span>{resetSentTo}</span>
            </div>
          ) : (
            <button
              type="submit"
              className="lexed-primary-submit-btn"
              disabled={loadingProvider !== null}
            >
              {loadingProvider === "email" ? (
                <Loader2 size={15} className="spin" />
              ) : mode === "reset" ? (
                <KeyRound size={15} />
              ) : null}
              <span>
                {mode === "reset"
                  ? "Send reset link"
                  : mode === "register"
                    ? "Create account"
                    : "Sign in"}
              </span>
            </button>
          )}
        </form>

        {mode !== "reset" ? (
          <>
            <div className="lexed-auth-switch-row">
              <button
                type="button"
                className="lexed-text-link"
                onClick={() => {
                  setMode(prev => (prev === "register" ? "signin" : "register"));
                  setErrorDetail(null);
                }}
              >
                {mode === "register"
                  ? "Already have an account? Sign in"
                  : "New to Lexed? Create account"}
              </button>
            </div>

            <div className="lexed-auth-divider" aria-hidden="true">
              <span>or</span>
            </div>

            <div className="lexed-login-providers">
              <button
                type="button"
                className="lexed-oauth-btn lexed-google-light-btn"
                onClick={() => void handleGoogleClick()}
                disabled={loadingProvider !== null}
              >
                {loadingProvider === "google" ? (
                  <Loader2 size={16} className="spin" />
                ) : (
                  <GoogleIcon />
                )}
                <span>Continue with Google</span>
              </button>

              <button
                type="button"
                className="lexed-forgot-under-google-btn"
                onClick={() => {
                  setMode("reset");
                  setResetSentTo(null);
                  setErrorDetail(null);
                }}
              >
                Forgot password?
              </button>
            </div>
          </>
        ) : (
          <div className="lexed-auth-switch-row">
            {resetSentTo && (
              <button
                type="button"
                className="lexed-text-link"
                disabled={resetCooldown > 0}
                onClick={() => {
                  if (resetCooldown > 0) return;
                  setResetSentTo(null);
                  setErrorDetail(null);
                }}
              >
                {resetCooldown > 0
                  ? `Resend in ${resetCooldown}s`
                  : "Send another link"}
              </button>
            )}
            <button
              type="button"
              className="lexed-text-link"
              onClick={() => {
                setMode("signin");
                setResetSentTo(null);
                setErrorDetail(null);
              }}
            >
              Back to sign in
            </button>
          </div>
        )}

        {errorDetail && (
          <div className="lexed-login-notice" role="alert">
            <div className="lexed-login-notice-head">
              <strong>{errorDetail.code}</strong>
              <button
                type="button"
                onClick={() => setErrorDetail(null)}
                aria-label="Dismiss auth error"
              >
                <X size={12} />
              </button>
            </div>
            <p>{errorDetail.message}</p>
            {errorDetail.needsNewTab && (
              <a
                className="lexed-white-cta lexed-login-newtab"
                href={
                  errorDetail.directStartUrl ||
                  (typeof window !== "undefined" ? window.location.href : "/")
                }
                target="_blank"
                rel="noopener noreferrer"
              >
                {errorDetail.directStartUrl
                  ? "Continue to Google in New Tab"
                  : "Open in New Tab to Sign in"}
                <ArrowUp size={13} className="arrow-up" />
              </a>
            )}
          </div>
        )}

        {onClose && (
          <div className="lexed-auth-switch-row" style={{ marginTop: 12 }}>
            <button
              type="button"
              className="lexed-text-link"
              onClick={onClose}
            >
              Continue as guest / Return to chat
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
