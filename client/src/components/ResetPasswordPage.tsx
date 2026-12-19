import {
  AlertTriangle,
  ArrowLeft,
  Check,
  CheckCircle2,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  Lock,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";

const LEXED_EMBLEM_URL = "/assets/aistudio/1797194268391_a7ff20da.jpg";

function evaluatePasswordStrength(password: string): {
  score: number;
  label: string;
  barColor: string;
  checks: Array<{ label: string; met: boolean }>;
} {
  const checks = [
    { label: "At least 8 characters", met: password.length >= 8 },
    { label: "Uppercase letter", met: /[A-Z]/.test(password) },
    { label: "Lowercase letter", met: /[a-z]/.test(password) },
    { label: "Number or symbol", met: /[^A-Za-z0-9]|\d/.test(password) },
  ];
  const score = checks.filter(c => c.met).length;
  if (!password) {
    return { score: 0, label: "Enter a password", barColor: "bg-zinc-700", checks };
  }
  if (score <= 1 || password.length < 6) {
    return { score: 1, label: "Weak", barColor: "bg-red-400", checks };
  }
  if (score === 2) {
    return { score: 2, label: "Fair", barColor: "bg-amber-300", checks };
  }
  if (score === 3) {
    return { score: 3, label: "Good", barColor: "bg-zinc-200", checks };
  }
  return { score: 4, label: "Strong", barColor: "bg-white", checks };
}

export function ResetPasswordPage({
  onNavigate,
}: {
  onNavigate: (path: string) => void;
}) {
  const [token] = useState(() => {
    if (typeof window === "undefined") return "";
    return new URLSearchParams(window.location.search).get("token")?.trim() || "";
  });

  const [checking, setChecking] = useState(true);
  const [tokenValid, setTokenValid] = useState(false);
  const [maskedEmail, setMaskedEmail] = useState("");
  const [errorMessage, setErrorMessage] = useState("");

  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [completed, setCompleted] = useState(false);

  const strength = useMemo(() => evaluatePasswordStrength(password), [password]);
  const passwordsMatch =
    confirmPassword.length > 0 && password === confirmPassword;
  const passwordsMismatch =
    confirmPassword.length > 0 && password !== confirmPassword;

  useEffect(() => {
    let cancelled = false;
    if (!token) {
      setChecking(false);
      setTokenValid(false);
      setErrorMessage(
        "Missing password reset token. Request a fresh link to continue."
      );
      return;
    }

    fetch(`/api/auth/reset-password/verify?token=${encodeURIComponent(token)}`, {
      credentials: "include",
      cache: "no-store",
    })
      .then(async res => {
        const data = (await res.json().catch(() => null)) as {
          valid?: boolean;
          maskedEmail?: string;
          error?: string;
        } | null;
        if (cancelled) return;
        if (!res.ok || !data?.valid) {
          setTokenValid(false);
          setErrorMessage(
            data?.error || "This password reset link is invalid or has expired."
          );
        } else {
          setTokenValid(true);
          setMaskedEmail(data.maskedEmail || "");
        }
      })
      .catch(() => {
        if (cancelled) return;
        setTokenValid(false);
        setErrorMessage("Could not verify your reset link right now. Please try again.");
      })
      .finally(() => {
        if (!cancelled) setChecking(false);
      });

    return () => {
      cancelled = true;
    };
  }, [token]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (password.length < 6) {
      setErrorMessage("Password must be at least 6 characters long.");
      return;
    }
    if (password !== confirmPassword) {
      setErrorMessage("Passwords do not match.");
      return;
    }

    setErrorMessage("");
    setSubmitting(true);
    try {
      const res = await fetch("/api/auth/reset-password", {
        method: "POST",
        credentials: "include",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token, password }),
      });
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        error?: string;
      } | null;
      if (!res.ok || !data?.ok) {
        setErrorMessage(data?.error || "Could not update your password.");
        return;
      }
      setCompleted(true);
      toast.success("Password updated. Previous sessions were signed out.");
      window.setTimeout(() => {
        onNavigate("/login?passwordReset=1");
      }, 1300);
    } catch {
      setErrorMessage("Network error while updating your password.");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen w-full bg-[#050507] text-zinc-100 flex items-center justify-center p-4 relative overflow-hidden">
      <div className="pointer-events-none fixed inset-0 bg-[radial-gradient(ellipse_at_top,rgba(255,255,255,0.06),transparent_55%)]" />
      <main
        role="main"
        aria-labelledby="reset-pw-heading"
        className="relative z-10 w-full max-w-[430px] rounded-2xl border border-white/[0.12] bg-zinc-950/75 backdrop-blur-2xl shadow-[0_24px_80px_rgba(0,0,0,0.85)] p-7 transition-all"
      >
        <div className="flex flex-col items-center text-center mb-6">
          <div className="lexed-login-emblem">
            <img src={LEXED_EMBLEM_URL} alt="Lexed" />
          </div>
          <h1 id="reset-pw-heading" className="text-[22px] font-semibold tracking-tight text-white">
            Set a new password
          </h1>
          <p className="mt-1.5 text-[13.5px] leading-relaxed text-zinc-400">
            {maskedEmail
              ? `Choose a new password for ${maskedEmail}.`
              : "Verify your reset link and set a new password."}
          </p>
        </div>

        {checking ? (
          <div
            role="status"
            className="flex items-center justify-center gap-2.5 rounded-xl border border-white/[0.1] bg-white/[0.03] py-6 text-[13.5px] text-zinc-300"
          >
            <Loader2 size={16} className="animate-spin text-white" />
            <span>Verifying reset link…</span>
          </div>
        ) : completed ? (
          <div
            role="status"
            className="flex items-start gap-2.5 rounded-xl border border-white/[0.16] bg-white/[0.05] px-4 py-3.5 text-[13.5px] text-zinc-100"
          >
            <CheckCircle2 size={18} className="mt-0.5 shrink-0 text-white" />
            <span>
              Password updated and previous sessions revoked. Redirecting you to sign in…
            </span>
          </div>
        ) : tokenValid ? (
          <form onSubmit={handleSubmit} className="space-y-4" noValidate>
            <div className="space-y-2">
              <div className="relative flex items-center">
                <Lock
                  size={15}
                  aria-hidden="true"
                  className="pointer-events-none absolute left-3.5 text-zinc-500"
                />
                <input
                  type={showPassword ? "text" : "password"}
                  placeholder="New password (6+ characters)"
                  value={password}
                  onChange={e => setPassword(e.target.value)}
                  autoComplete="new-password"
                  aria-label="New password"
                  required
                  minLength={6}
                  className="w-full rounded-xl border border-white/[0.12] bg-white/[0.04] py-3 pl-10 pr-10 text-[14px] text-white placeholder:text-zinc-500 outline-none transition focus:border-white/35 focus:bg-white/[0.07]"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword(v => !v)}
                  aria-label={showPassword ? "Hide password" : "Show password"}
                  className="absolute right-3 text-zinc-500 transition hover:text-white"
                >
                  {showPassword ? <EyeOff size={15} /> : <Eye size={15} />}
                </button>
              </div>

              <div className="px-0.5 space-y-2">
                <div className="flex items-center justify-between text-[11.5px]">
                  <span className="text-zinc-500">Password strength</span>
                  <span className="font-medium text-zinc-200">{strength.label}</span>
                </div>
                <div className="grid grid-cols-4 gap-1.5">
                  {[1, 2, 3, 4].map(level => (
                    <div
                      key={level}
                      className={`h-1 rounded-full transition-colors ${
                        strength.score >= level ? strength.barColor : "bg-white/[0.08]"
                      }`}
                    />
                  ))}
                </div>
                <div className="grid grid-cols-2 gap-x-3 gap-y-1 pt-0.5">
                  {strength.checks.map(check => (
                    <div
                      key={check.label}
                      className={`flex items-center gap-1.5 text-[11px] ${
                        check.met ? "text-zinc-200" : "text-zinc-500"
                      }`}
                    >
                      <Check size={11} className={check.met ? "text-white" : "text-zinc-600"} />
                      <span>{check.label}</span>
                    </div>
                  ))}
                </div>
              </div>
            </div>

            <div className="space-y-1.5">
              <div className="relative flex items-center">
                <KeyRound
                  size={15}
                  aria-hidden="true"
                  className="pointer-events-none absolute left-3.5 text-zinc-500"
                />
                <input
                  type={showPassword ? "text" : "password"}
                  placeholder="Confirm new password"
                  value={confirmPassword}
                  onChange={e => setConfirmPassword(e.target.value)}
                  autoComplete="new-password"
                  aria-label="Confirm new password"
                  required
                  minLength={6}
                  className="w-full rounded-xl border border-white/[0.12] bg-white/[0.04] py-3 pl-10 pr-3.5 text-[14px] text-white placeholder:text-zinc-500 outline-none transition focus:border-white/35 focus:bg-white/[0.07]"
                />
              </div>
              {passwordsMatch && (
                <p className="flex items-center gap-1.5 px-1 text-[11.5px] text-zinc-200">
                  <CheckCircle2 size={12} className="text-white" />
                  <span>Passwords match</span>
                </p>
              )}
              {passwordsMismatch && (
                <p className="flex items-center gap-1.5 px-1 text-[11.5px] text-red-300">
                  <AlertTriangle size={12} />
                  <span>Passwords do not match</span>
                </p>
              )}
            </div>

            <button
              type="submit"
              disabled={submitting || passwordsMismatch}
              className="w-full flex items-center justify-center gap-2 rounded-xl bg-white py-3 px-4 text-[14px] font-semibold text-zinc-950 transition hover:bg-zinc-200 active:scale-[0.99] disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {submitting ? (
                <Loader2 size={16} className="animate-spin" />
              ) : (
                <KeyRound size={15} />
              )}
              <span>Update password</span>
            </button>
          </form>
        ) : (
          <div className="space-y-4">
            <div
              role="alert"
              className="flex items-start gap-2.5 rounded-xl border border-red-400/25 bg-red-500/[0.08] px-3.5 py-3 text-[13px] leading-relaxed text-red-200"
            >
              <AlertTriangle size={16} className="mt-0.5 shrink-0" />
              <span>
                {errorMessage || "This password reset link is invalid or has expired."}
              </span>
            </div>
            <button
              type="button"
              onClick={() => onNavigate("/forgot-password")}
              className="w-full flex items-center justify-center gap-2 rounded-xl bg-white py-3 px-4 text-[14px] font-semibold text-zinc-950 transition hover:bg-zinc-200"
            >
              <KeyRound size={15} />
              <span>Request a new reset link</span>
            </button>
          </div>
        )}

        {errorMessage && tokenValid && (
          <div
            role="alert"
            className="mt-4 rounded-xl border border-red-400/25 bg-red-500/[0.08] px-3.5 py-2.5 text-[12.5px] leading-relaxed text-red-200"
          >
            {errorMessage}
          </div>
        )}

        <div className="mt-5 flex items-center justify-center">
          <button
            type="button"
            onClick={() => onNavigate("/login")}
            className="inline-flex items-center gap-1.5 text-[13px] text-zinc-400 transition hover:text-white"
          >
            <ArrowLeft size={14} />
            <span>Back to sign in</span>
          </button>
        </div>
      </main>
    </div>
  );
}
