import {
  ArrowUpRight,
  Check,
  CreditCard,
  Crown,
  Loader2,
  LockKeyhole,
  Sparkles,
  X,
  Zap,
} from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import {
  FREE_DAILY_TOKENS,
  GUEST_MAX_USES,
  PRO_DAILY_TOKENS,
  PRO_MODELS,
  PRO_PRICE_LABEL,
  ULTRA_DAILY_TOKENS,
  ULTRA_MODELS,
  ULTRA_PRICE_LABEL,
  type PaidPlanTier,
  type PlanTier,
} from "@shared/accessTier";
import { getAuthHeaders } from "@/lib/firebase";

type UpgradeProModalProps = {
  open: boolean;
  onClose: () => void;
  isSignedIn: boolean;
  hasPro: boolean;
  hasUltra?: boolean;
  planTier: PlanTier;
  stripeConfigured?: boolean;
  reason?: string | null;
  onOpenLogin: () => void;
};

export function UpgradeProModal({
  open,
  onClose,
  isSignedIn,
  hasPro,
  hasUltra = false,
  planTier,
  stripeConfigured = false,
  reason,
  onOpenLogin,
}: UpgradeProModalProps) {
  const [selectedTier, setSelectedTier] = useState<PaidPlanTier>("ultra");
  const [loading, setLoading] = useState(false);
  const [checkoutUrl, setCheckoutUrl] = useState<string | null>(null);
  const [portalUrl, setPortalUrl] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!open) {
      setCheckoutUrl(null);
      setPortalUrl(null);
      setErrorMsg(null);
      return;
    }
    setSelectedTier(planTier === "pro" ? "ultra" : reason ? "pro" : "ultra");
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose, planTier, reason]);

  if (!open) return null;

  const navigateSafely = (url: string) => {
    if (typeof window === "undefined") return;
    if (window.self === window.top) {
      window.location.assign(url);
      return;
    }
    try {
      if (window.top) {
        window.top.location.href = url;
      }
    } catch {
      // Cross-origin preview iframe restricts top navigation; keep clickable link visible.
    }
  };

  const handleStartCheckout = async (tierToBuy: PaidPlanTier) => {
    if (loading) return;
    setErrorMsg(null);
    setCheckoutUrl(null);
    setLoading(true);
    try {
      const res = await fetch("/api/stripe/checkout", {
        method: "POST",
        credentials: "include",
        headers: {
          "content-type": "application/json",
          ...(await getAuthHeaders()),
        },
        body: JSON.stringify({ tier: tierToBuy }),
      });
      const payload = (await res.json().catch(() => null)) as {
        url?: string;
        alreadyPro?: boolean;
        alreadySubscribed?: boolean;
        tier?: PaidPlanTier;
        message?: string;
        code?: string;
      } | null;

      if (!res.ok) {
        setErrorMsg(payload?.message || "Could not start Lexed checkout.");
        return;
      }
      if (payload?.alreadySubscribed || (payload?.alreadyPro && tierToBuy === "pro")) {
        toast.success(
          tierToBuy === "ultra"
            ? "Lexed Ultra is already active on this account."
            : "Lexed Pro is already active on this account."
        );
        onClose();
        return;
      }
      if (payload?.url) {
        setCheckoutUrl(payload.url);
        navigateSafely(payload.url);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Could not reach Lexed checkout.");
    } finally {
      setLoading(false);
    }
  };

  const handleOpenPortal = async () => {
    if (loading) return;
    setErrorMsg(null);
    setPortalUrl(null);
    setLoading(true);
    try {
      const res = await fetch("/api/stripe/portal", {
        method: "POST",
        credentials: "include",
        headers: {
          "content-type": "application/json",
          ...(await getAuthHeaders()),
        },
        body: JSON.stringify({}),
      });
      const payload = (await res.json().catch(() => null)) as {
        url?: string;
        message?: string;
      } | null;
      if (!res.ok || !payload?.url) {
        setErrorMsg(payload?.message || "Could not open Lexed Billing Portal.");
        return;
      }
      setPortalUrl(payload.url);
      navigateSafely(payload.url);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Could not reach billing portal.");
    } finally {
      setLoading(false);
    }
  };

  const selectedPriceLabel =
    selectedTier === "ultra" ? ULTRA_PRICE_LABEL : PRO_PRICE_LABEL;
  const selectedPlanName = selectedTier === "ultra" ? "Lexed Ultra" : "Lexed Pro";
  const selectedDailyTokens =
    selectedTier === "ultra" ? ULTRA_DAILY_TOKENS : PRO_DAILY_TOKENS;

  return (
    <div className="lexed-pro-backdrop" onClick={onClose}>
      <div
        className="lexed-pro-modal lexed-reflective-surface glass-panel"
        role="dialog"
        aria-modal="true"
        aria-labelledby="lexed-pro-title"
        onClick={event => event.stopPropagation()}
      >
        <div className="lexed-reflective-sheen" aria-hidden="true" />
        <div className="lexed-pro-head">
          <div className="lexed-pro-kicker">
            <Crown size={14} />
            <span>Lexed Membership</span>
          </div>
          <button
            type="button"
            className="glass-icon small"
            onClick={onClose}
            aria-label="Close membership modal"
          >
            <X size={15} />
          </button>
        </div>

        <h2 id="lexed-pro-title" className="lexed-pro-title">
          {planTier === "owner"
            ? "Owner Workspace Active"
            : hasUltra
              ? "Lexed Ultra is active"
              : hasPro
                ? "Lexed Pro active · Expand to Ultra"
                : "Scale your daily intelligence"}
        </h2>
        <p className="lexed-pro-sub">
          {reason
            ? `${reason}. Choose Pro (${PRO_DAILY_TOKENS.toLocaleString()} daily tokens) or Ultra (${ULTRA_DAILY_TOKENS.toLocaleString()} daily token refresh).`
            : "Unlock flagship coding & deep-reasoning models, the full Lexed Code IDE, and high-capacity daily token refreshes."}
        </p>

        <div className="lexed-pro-grid lexed-three-tier-grid">
          <div className={`lexed-tier-card ${!hasPro ? "is-current-free" : ""}`}>
            <div className="lexed-tier-head">
              <div>
                <strong>Free</strong>
                <small className="lexed-tier-audience">For quick exploration</small>
              </div>
              <span className="lexed-price-num">$0</span>
            </div>
            <div className="lexed-token-meter">
              <Zap size={13} />
              <span>
                <strong>{FREE_DAILY_TOKENS}</strong> daily tokens after sign-in
              </span>
            </div>
            <ul>
              <li>
                <Check size={13} />
                <span>{GUEST_MAX_USES} tries without signing in</span>
              </li>
              <li>
                <Check size={13} />
                <span>Maer 3.6 &amp; Soka 5.5 free models</span>
              </li>
              <li className="muted">
                <LockKeyhole size={13} />
                <span>Pro &amp; Ultra models, Lexed Code, and Agent Mode locked</span>
              </li>
            </ul>
          </div>

          <button
            type="button"
            className={`lexed-tier-card pro ${selectedTier === "pro" ? "is-selected" : ""}`}
            onClick={() => setSelectedTier("pro")}
            aria-pressed={selectedTier === "pro"}
          >
            <div className="lexed-tier-head">
              <div>
                <div className="lexed-tier-title-wrap">
                  <strong>Lexed Pro</strong>
                  <span className="lexed-pro-tag">Pro</span>
                </div>
                <small className="lexed-tier-audience">For daily coding &amp; builds</small>
              </div>
              <span className="lexed-price-num">{PRO_PRICE_LABEL}</span>
            </div>
            <div className="lexed-token-meter highlight">
              <Zap size={13} />
              <span>
                <strong>{PRO_DAILY_TOKENS.toLocaleString()}</strong> tokens / day
              </span>
            </div>
            <ul>
              <li>
                <Sparkles size={13} />
                <span>Unlocks Pro models: {PRO_MODELS.join(", ")}</span>
              </li>
              <li>
                <Check size={13} />
                <span>Unlocks Lexed Code multi-agent IDE &amp; MCP</span>
              </li>
              <li>
                <Check size={13} />
                <span>12x Free daily token refresh</span>
              </li>
              <li>
                <Check size={13} />
                <span>Monthly subscription · cancel anytime</span>
              </li>
            </ul>
          </button>

          <button
            type="button"
            className={`lexed-tier-card ultra ${selectedTier === "ultra" ? "is-selected" : ""}`}
            onClick={() => setSelectedTier("ultra")}
            aria-pressed={selectedTier === "ultra"}
          >
            <div className="lexed-card-specular" aria-hidden="true" />
            <div className="lexed-tier-head">
              <div>
                <div className="lexed-tier-title-wrap">
                  <strong>Lexed Ultra</strong>
                  <span className="lexed-pro-tag ultra-tag">Ultra</span>
                </div>
                <small className="lexed-tier-audience">Maximum token throughput &amp; autonomy</small>
              </div>
              <span className="lexed-price-num">{ULTRA_PRICE_LABEL}</span>
            </div>
            <div className="lexed-token-meter ultra-meter">
              <Crown size={13} />
              <span>
                <strong>{ULTRA_DAILY_TOKENS.toLocaleString()}</strong> tokens refresh
              </span>
            </div>
            <ul>
              <li>
                <Sparkles size={13} />
                <span>Unlocks Ultra models: {ULTRA_MODELS.join(", ")}</span>
              </li>
              <li>
                <Sparkles size={13} />
                <span>Unlocks Agent Mode (autonomous web browse &amp; VM)</span>
              </li>
              <li>
                <Check size={13} />
                <span>All Pro models ({PRO_MODELS.join(", ")}) &amp; Lexed Code IDE</span>
              </li>
              <li>
                <Check size={13} />
                <span>{ULTRA_DAILY_TOKENS.toLocaleString()} daily token refresh (36x Free)</span>
              </li>
              <li>
                <Check size={13} />
                <span>Priority Lexed plan · cancel anytime</span>
              </li>
            </ul>
          </button>
        </div>

        {errorMsg && (
          <div className="lexed-pro-notice" role="alert">
            <span>{errorMsg}</span>
          </div>
        )}

        {checkoutUrl && (
          <div className="lexed-pro-link-box">
            <span>Lexed Checkout session ready:</span>
            <a
              href={checkoutUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="lexed-pro-external-link"
            >
              Continue to Checkout <ArrowUpRight size={14} />
            </a>
          </div>
        )}

        {portalUrl && (
          <div className="lexed-pro-link-box">
            <span>Lexed Billing Portal ready:</span>
            <a
              href={portalUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="lexed-pro-external-link"
            >
              Open Billing Portal <ArrowUpRight size={14} />
            </a>
          </div>
        )}

        <div className="lexed-pro-actions">
          {!isSignedIn ? (
            <button
              type="button"
              className="lexed-pro-cta lexed-reflective-cta"
              onClick={() => {
                onClose();
                onOpenLogin();
              }}
            >
              <span>
                Sign in to unlock {selectedPlanName} · {selectedPriceLabel}
              </span>
            </button>
          ) : planTier === "owner" ? (
            <div className="lexed-pro-active-note">
              Owner account · All Pro &amp; Ultra models, Lexed Code, and unlimited tokens unlocked
            </div>
          ) : hasUltra ? (
            <button
              type="button"
              className="lexed-pro-cta secondary"
              onClick={() => void handleOpenPortal()}
              disabled={loading}
            >
              {loading ? <Loader2 size={15} className="spin" /> : <CreditCard size={15} />}
              <span>Manage Lexed Ultra Billing</span>
            </button>
          ) : hasPro && selectedTier === "pro" ? (
            <div className="lexed-pro-action-split">
              <button
                type="button"
                className="lexed-pro-cta secondary"
                onClick={() => void handleOpenPortal()}
                disabled={loading}
              >
                {loading ? <Loader2 size={15} className="spin" /> : <CreditCard size={15} />}
                <span>Manage Pro Billing</span>
              </button>
              <button
                type="button"
                className="lexed-pro-cta lexed-reflective-cta"
                onClick={() => void handleStartCheckout("ultra")}
                disabled={loading}
              >
                {loading ? <Loader2 size={15} className="spin" /> : <Crown size={15} />}
                <span>Upgrade to Ultra · {ULTRA_PRICE_LABEL}</span>
              </button>
            </div>
          ) : (
            <button
              type="button"
              className="lexed-pro-cta lexed-reflective-cta"
              onClick={() => void handleStartCheckout(selectedTier)}
              disabled={loading}
            >
              {loading ? <Loader2 size={15} className="spin" /> : <CreditCard size={15} />}
              <span>
                {stripeConfigured
                  ? `Subscribe to ${selectedPlanName} · ${selectedPriceLabel} (${selectedDailyTokens.toLocaleString()} tokens/day)`
                  : `Continue with ${selectedPlanName} · ${selectedPriceLabel}`}
              </span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
