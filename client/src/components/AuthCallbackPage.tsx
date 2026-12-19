import { AlertCircle, ArrowLeft, Loader2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { extractSignedInOpenId } from "@/lib/authHelpers";
import { completeDirectGoogleCallback } from "@/lib/firebase";

const LEXED_EMBLEM_URL = "/assets/aistudio/1797194268391_a7ff20da.jpg";

export function AuthCallbackPage({
  onSuccess,
  onNavigate,
}: {
  onSuccess?: (returnTo: string) => void | Promise<void>;
  onNavigate?: (path: string) => void;
}) {
  const [statusMessage, setStatusMessage] = useState(
    "Verifying Google sign-in…"
  );
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const startedRef = useRef(false);
  const onSuccessRef = useRef(onSuccess);
  const onNavigateRef = useRef(onNavigate);
  onSuccessRef.current = onSuccess;
  onNavigateRef.current = onNavigate;

  useEffect(() => {
    if (startedRef.current) return;
    startedRef.current = true;

    const params = new URLSearchParams(window.location.search);
    const code = params.get("code");
    const state = params.get("state");
    const error = params.get("error");
    const errorDescription = params.get("error_description");

    if (window.location.search) {
      window.history.replaceState({}, "", "/auth/callback");
    }

    let cancelled = false;
    const timeoutTimer = window.setTimeout(() => {
      if (cancelled) return;
      cancelled = true;
      setErrorMessage(
        "Google sign-in timed out before completing. Please try signing in again."
      );
    }, 15000);

    const navigateTo = (target: string) => {
      if (onNavigateRef.current) {
        onNavigateRef.current(target);
      } else {
        window.location.replace(target);
      }
    };

    void (async () => {
      try {
        if (!code && !state && !error) {
          const meRes = await fetch("/api/trpc/auth.me", {
            credentials: "include",
            cache: "no-store",
          }).catch(() => null);
          const meJson = await meRes?.json().catch(() => null);
          const authedOpenId = extractSignedInOpenId(meJson);
          if (meRes?.ok && authedOpenId) {
            if (cancelled) return;
            window.clearTimeout(timeoutTimer);
            if (onSuccessRef.current) {
              await onSuccessRef.current("/");
            } else {
              navigateTo("/");
            }
            return;
          }
          throw new Error(
            "Missing OAuth verification parameters. Please start sign-in again."
          );
        }

        setStatusMessage("Signing in…");
        const result = await completeDirectGoogleCallback({
          code,
          state,
          error,
          errorDescription,
        });
        if (cancelled) return;
        window.clearTimeout(timeoutTimer);
        toast.success("Signed in to Lexed.");
        if (onSuccessRef.current) {
          await onSuccessRef.current(result.returnTo);
        } else {
          window.location.replace(result.returnTo || "/");
        }
      } catch (err) {
        if (cancelled) return;
        window.clearTimeout(timeoutTimer);
        setErrorMessage(
          err instanceof Error
            ? err.message
            : "Could not complete Google sign-in."
        );
      }
    })();

    return () => {
      cancelled = true;
      window.clearTimeout(timeoutTimer);
    };
  }, []);

  const goToLogin = () => {
    if (onNavigateRef.current) {
      onNavigateRef.current("/login");
    } else {
      window.location.assign("/login");
    }
  };

  const goToChat = () => {
    if (onNavigateRef.current) {
      onNavigateRef.current("/");
    } else {
      window.location.assign("/");
    }
  };

  return (
    <div className="lexed-login-screen">
      <div className="lexed-login-card" role="main" aria-labelledby="lexed-callback-heading">
        <div className="lexed-login-header">
          <div className="lexed-login-emblem">
            <img src={LEXED_EMBLEM_URL} alt="Lexed" />
          </div>
          <h1 id="lexed-callback-heading" className="lexed-login-title">
            {errorMessage ? "Sign-in could not be completed" : "Signing in to Lexed"}
          </h1>
          <p className="lexed-login-subtitle">
            {errorMessage
              ? "Your Google OAuth session was not completed."
              : statusMessage}
          </p>
        </div>

        {errorMessage ? (
          <div className="lexed-login-notice" role="alert">
            <div className="lexed-login-notice-head">
              <strong>auth/oauth-callback</strong>
              <AlertCircle size={14} aria-hidden="true" />
            </div>
            <p>{errorMessage}</p>
            <button
              type="button"
              className="lexed-primary-submit-btn"
              onClick={goToLogin}
            >
              <ArrowLeft size={15} />
              <span>Back to sign in</span>
            </button>
            <div className="lexed-auth-switch-row" style={{ marginTop: 10 }}>
              <button
                type="button"
                className="lexed-text-link"
                onClick={goToChat}
              >
                Return to chat as guest
              </button>
            </div>
          </div>
        ) : (
          <div className="lexed-firebase-activating" role="status" aria-live="polite">
            <div className="lexed-activating-emblem">
              <img src={LEXED_EMBLEM_URL} alt="Lexed" />
            </div>
            <div className="lexed-activating-copy">
              <strong>Lexed</strong>
              <span className="lexed-activating-sub">
                <span>{statusMessage}</span>
              </span>
            </div>
            <Loader2 size={16} className="spin" />
          </div>
        )}
      </div>
    </div>
  );
}
