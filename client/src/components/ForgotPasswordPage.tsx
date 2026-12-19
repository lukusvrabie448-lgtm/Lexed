import { ArrowLeft, CheckCircle2, Clock, KeyRound, Loader2, Mail } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";

const LEXED_EMBLEM_URL = "/assets/aistudio/1797194268391_a7ff20da.jpg";
const COOLDOWN_STORAGE_KEY = "lexed:pw_reset_cooldown_until";

function readRemainingCooldown(): number {
  if (typeof window === "undefined") return 0;
  try {
    const until = Number(window.sessionStorage.getItem(COOLDOWN_STORAGE_KEY) || 0);
    if (!Number.isFinite(until) || until <= Date.now()) return 0;
    return Math.ceil((until - Date.now()) / 1000);
  } catch {
    return 0;
  }
}

export function ForgotPasswordPage({
  onNavigate,
}: {
  onNavigate: (path: string) => void;
}) {
  const [email, setEmail] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState("");
  const [confirmationMessage, setConfirmationMessage] = useState("");
  const [cooldownSeconds, setCooldownSeconds] = useState<number>(() =>
    readRemainingCooldown()
  );

  useEffect(() => {
    if (cooldownSeconds <= 0) return;
    const timer = window.setInterval(() => {
      setCooldownSeconds(prev => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [cooldownSeconds > 0]);

  const startCooldown = (seconds = 60) => {
    const clamped = Math.max(1, Math.min(3600, Math.round(seconds)));
    try {
      window.sessionStorage.setItem(
        COOLDOWN_STORAGE_KEY,
        String(Date.now() + clamped * 1000)
      );
    } catch {
      // Ignore storage errors
    }
    setCooldownSeconds(clamped);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (cooldownSeconds > 0 || submitting) return;

    const normalized = email.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized)) {
      setErrorMessage("Enter a valid email address.");
      return;
    }

    setErrorMessage("");
    setSubmitting(true);
    try {
      const res = await fetch("/api/auth/forgot-password", {
        method: "POST",
        credentials: "include",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: normalized }),
      });

      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        message?: string;
        error?: string;
        cooldownSeconds?: number;
        retryAfterSeconds?: number;
      } | null;

      if (res.status === 429) {
        const retryHeader = Number(res.headers.get("Retry-After") || 0);
        const wait = data?.retryAfterSeconds || retryHeader || 60;
        startCooldown(Math.min(wait, 300));
        setErrorMessage(
          data?.error || `Too many requests. Please wait ${wait} seconds before trying again.`
        );
        return;
      }

      if (!res.ok) {
        setErrorMessage(
          data?.error || "Could not process your password reset request."
        );
        return;
      }

      setConfirmationMessage(
        data?.message ||
          "If an account exists for that email, a password reset link is on its way. The link expires in 15 minutes."
      );
      startCooldown(data?.cooldownSeconds || 60);
      toast.success("Password reset request received.");
    } catch {
      setErrorMessage("Network error. Check your connection and try again.");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen w-full bg-[#050507] text-zinc-100 flex items-center justify-center p-4 relative overflow-hidden">
      <div className="pointer-events-none fixed inset-0 bg-[radial-gradient(ellipse_at_top,rgba(255,255,255,0.06),transparent_55%)]" />
      <main
        role="main"
        aria-labelledby="forgot-pw-heading"
        className="relative z-10 w-full max-w-[420px] rounded-2xl border border-white/[0.12] bg-zinc-950/75 backdrop-blur-2xl shadow-[0_24px_80px_rgba(0,0,0,0.85)] p-7 transition-all"
      >
        <div className="flex flex-col items-center text-center mb-6">
          <div className="lexed-login-emblem">
            <img src={LEXED_EMBLEM_URL} alt="Lexed" />
          </div>
          <h1 id="forgot-pw-heading" className="text-[22px] font-semibold tracking-tight text-white">
            Forgot your password?
          </h1>
          <p className="mt-1.5 text-[13.5px] leading-relaxed text-zinc-400">
            Enter your account email and we&apos;ll send a single-use reset link valid for 15 minutes.
          </p>
        </div>

        {confirmationMessage && (
          <div
            role="status"
            className="mb-4 flex items-start gap-2.5 rounded-xl border border-white/[0.14] bg-white/[0.04] px-3.5 py-3 text-[13px] leading-relaxed text-zinc-200"
          >
            <CheckCircle2 size={16} className="mt-0.5 shrink-0 text-white" />
            <span>{confirmationMessage}</span>
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-3.5" noValidate>
          <div className="relative flex items-center">
            <Mail
              size={15}
              aria-hidden="true"
              className="pointer-events-none absolute left-3.5 text-zinc-500"
            />
            <input
              type="email"
              value={email}
              onChange={e => setEmail(e.target.value)}
              placeholder="you@example.com"
              autoComplete="email"
              aria-label="Email address"
              required
              className="w-full rounded-xl border border-white/[0.12] bg-white/[0.04] py-3 pl-10 pr-3.5 text-[14px] text-white placeholder:text-zinc-500 outline-none transition focus:border-white/35 focus:bg-white/[0.07]"
            />
          </div>

          <button
            type="submit"
            disabled={submitting || cooldownSeconds > 0}
            className={`w-full flex items-center justify-center gap-2 rounded-xl py-3 px-4 text-[14px] font-semibold transition active:scale-[0.99] disabled:cursor-not-allowed ${
              cooldownSeconds > 0
                ? "border border-white/[0.14] bg-white/[0.08] text-zinc-200"
                : "bg-white text-zinc-950 hover:bg-zinc-200 disabled:opacity-60"
            }`}
          >
            {submitting ? (
              <Loader2 size={16} className="animate-spin" />
            ) : cooldownSeconds > 0 ? (
              <Clock size={15} />
            ) : (
              <KeyRound size={15} />
            )}
            <span>
              {cooldownSeconds > 0
                ? `Resend available in ${cooldownSeconds}s`
                : confirmationMessage
                  ? "Resend reset link"
                  : "Send reset link"}
            </span>
          </button>
        </form>

        {errorMessage && (
          <div
            role="alert"
            className="mt-4 rounded-xl border border-red-400/25 bg-red-500/[0.08] px-3.5 py-2.5 text-[12.5px] leading-relaxed text-red-200"
          >
            {errorMessage}
          </div>
        )}

        <div className="mt-5 flex items-center justify-between text-[13px] text-zinc-400">
          <button
            type="button"
            onClick={() => onNavigate("/login")}
            className="inline-flex items-center gap-1.5 transition hover:text-white"
          >
            <ArrowLeft size={14} />
            <span>Back to sign in</span>
          </button>
          <span className="text-[11.5px] text-zinc-500">15 min expiry</span>
        </div>
      </main>
    </div>
  );
}
