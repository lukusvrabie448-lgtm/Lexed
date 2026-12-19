import {
  ArrowUpRight,
  Check,
  Coins,
  CreditCard,
  Crown,
  Loader2,
  ShieldCheck,
  Sparkles,
  X,
  Zap,
} from "lucide-react";
import { useEffect, useState } from "react";
import {
  calculateTokenPackPriceCents,
  clampTopUpTokens,
  formatUsdFromCents,
  MAX_TOPUP_TOKENS,
  MIN_TOPUP_TOKENS,
  TOKEN_TOPUP_PRESETS,
  TOPUP_STEP_TOKENS,
  type UsageSnapshotMetrics,
} from "@shared/tokenEconomy";
import type { PlanTier } from "@shared/accessTier";
import { getAuthHeaders } from "@/lib/firebase";

type TokenUsageModalProps = {
  open: boolean;
  onClose: () => void;
  isSignedIn: boolean;
  planTier: PlanTier;
  usage: UsageSnapshotMetrics | null;
  stripeConfigured?: boolean;
  onOpenUpgrade: (reason?: string) => void;
  onOpenLogin: () => void;
};

export function TokenUsageModal({
  open,
  onClose,
  isSignedIn,
  planTier,
  usage,
  stripeConfigured = false,
  onOpenUpgrade,
  onOpenLogin,
}: TokenUsageModalProps) {
  const [selectedTokens, setSelectedTokens] = useState<number>(50_000);
  const [loading, setLoading] = useState(false);
  const [checkoutUrl, setCheckoutUrl] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!open) {
      setCheckoutUrl(null);
      setErrorMsg(null);
      return;
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;

  const clampedTokens = clampTopUpTokens(selectedTokens);
  const priceCents = calculateTokenPackPriceCents(clampedTokens);
  const priceUsd = formatUsdFromCents(priceCents);
  const per1k = ((priceCents / 100) / (clampedTokens / 1000)).toFixed(3).replace(/0+$/, "").replace(/\.$/, "");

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
      // Cross-origin preview iframe restricts top navigation; keep link clickable.
    }
  };

  const handleBuyTokens = async () => {
    if (!isSignedIn) {
      onClose();
      onOpenLogin();
      return;
    }
    if (loading) return;
    setLoading(true);
    setErrorMsg(null);
    setCheckoutUrl(null);
    try {
      const res = await fetch("/api/stripe/token-pack-checkout", {
        method: "POST",
        credentials: "include",
        headers: {
          "content-type": "application/json",
          ...(await getAuthHeaders()),
        },
        body: JSON.stringify({ tokens: clampedTokens }),
      });
      const payload = (await res.json().catch(() => null)) as {
        url?: string;
        message?: string;
      } | null;
      if (!res.ok || !payload?.url) {
        setErrorMsg(payload?.message || "Could not start token pack checkout.");
        return;
      }
      setCheckoutUrl(payload.url);
      navigateSafely(payload.url);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Could not reach Stripe checkout.");
    } finally {
      setLoading(false);
    }
  };

  const dailyPct = usage?.dailyPercentUsed ?? 0;
  const weeklyPct = usage?.weeklyPercentUsed ?? 0;

  return (
    <div className="lexed-pro-backdrop" onClick={onClose}>
      <div
        className="lexed-pro-modal lexed-token-modal lexed-reflective-surface glass-panel"
        role="dialog"
        aria-modal="true"
        aria-labelledby="lexed-usage-title"
        onClick={e => e.stopPropagation()}
      >
        <div className="lexed-reflective-sheen" aria-hidden="true" />
        <div className="lexed-pro-head">
          <div className="lexed-pro-kicker">
            <Coins size={14} />
            <span>Usage &amp; Token Store</span>
          </div>
          <button
            type="button"
            className="glass-icon small"
            onClick={onClose}
            aria-label="Close usage and token store"
          >
            <X size={15} />
          </button>
        </div>

        <h2 id="lexed-usage-title" className="lexed-pro-title">
          {planTier === "owner"
            ? "Owner Workspace · Unlimited Tokens"
            : isSignedIn && usage
              ? `${usage.totalAvailable.toLocaleString()} total tokens available`
              : "Track usage & add instant tokens"}
        </h2>
        <p className="lexed-pro-sub">
          Daily allowance refreshes automatically every 24h. Purchased token packs never expire and activate automatically if you hit your daily limit.
        </p>

        {isSignedIn && usage && planTier !== "owner" && (
          <div className="lexed-usage-meters" data-testid="usage-meters">
            <div className="lexed-usage-card">
              <div className="lexed-usage-card-top">
                <span>Daily usage</span>
                <strong className="tabular-nums">
                  {dailyPct}% used ({100 - dailyPct}% left)
                </strong>
              </div>
              <div
                className="lexed-usage-bar"
                role="progressbar"
                aria-valuenow={dailyPct}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-label="Daily token usage percentage"
              >
                <span
                  className={dailyPct >= 90 ? "danger" : dailyPct >= 70 ? "warn" : ""}
                  style={{ width: `${dailyPct}%` }}
                />
              </div>
              <div className="lexed-usage-card-sub tabular-nums">
                <span>{usage.dailyUsed.toLocaleString()} burned today</span>
                <span>{usage.dailyRemaining.toLocaleString()} / {usage.dailyLimit.toLocaleString()} left</span>
              </div>
            </div>

            <div className="lexed-usage-card">
              <div className="lexed-usage-card-top">
                <span>Weekly usage</span>
                <strong className="tabular-nums">
                  {weeklyPct}% used ({100 - weeklyPct}% left)
                </strong>
              </div>
              <div
                className="lexed-usage-bar"
                role="progressbar"
                aria-valuenow={weeklyPct}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-label="Weekly token usage percentage"
              >
                <span
                  className={weeklyPct >= 90 ? "danger" : weeklyPct >= 70 ? "warn" : ""}
                  style={{ width: `${weeklyPct}%` }}
                />
              </div>
              <div className="lexed-usage-card-sub tabular-nums">
                <span>{usage.weeklyUsed.toLocaleString()} burned this week</span>
                <span>{usage.weeklyRemaining.toLocaleString()} / {usage.weeklyLimit.toLocaleString()} weekly cap</span>
              </div>
            </div>

            <div className="lexed-usage-wallet-strip">
              <div>
                <Zap size={14} />
                <span>Purchased Token Reserve (never expires)</span>
              </div>
              <strong className="tabular-nums">
                {usage.purchasedTokens.toLocaleString()} tokens
              </strong>
            </div>
          </div>
        )}

        <div className="lexed-token-store">
          <div className="lexed-token-store-head">
            <div>
              <strong>Buy instant token top-up</strong>
              <small>Choose a pack or dial any exact amount from 10,000 to 1,000,000</small>
            </div>
            <span className="lexed-token-rate-chip tabular-nums">${per1k} / 1K</span>
          </div>

          <div className="lexed-token-presets">
            {TOKEN_TOPUP_PRESETS.map(pack => {
              const active = clampedTokens === pack.tokens;
              return (
                <button
                  key={pack.id}
                  type="button"
                  className={`lexed-token-preset ${active ? "selected" : ""}`}
                  onClick={() => setSelectedTokens(pack.tokens)}
                  aria-pressed={active}
                >
                  <div className="lexed-token-preset-top">
                    <strong className="tabular-nums">
                      {pack.tokens >= 1_000_000 ? "1M" : `${pack.tokens / 1000}K`}
                    </strong>
                    {pack.badge && <span className="lexed-pro-tag">{pack.badge}</span>}
                  </div>
                  <span className="lexed-token-preset-price tabular-nums">
                    {formatUsdFromCents(pack.priceCents)}
                  </span>
                  <small>{pack.discountNote || pack.perThousandLabel}</small>
                  {active && <Check size={12} className="lexed-token-preset-check" />}
                </button>
              );
            })}
          </div>

          <div className="lexed-token-slider-box">
            <div className="lexed-token-slider-row">
              <label htmlFor="custom-token-amount">Custom amount</label>
              <div className="lexed-token-number-wrap">
                <input
                  id="custom-token-amount"
                  type="number"
                  min={MIN_TOPUP_TOKENS}
                  max={MAX_TOPUP_TOKENS}
                  step={TOPUP_STEP_TOKENS}
                  value={clampedTokens}
                  onChange={e => setSelectedTokens(Number(e.target.value) || MIN_TOPUP_TOKENS)}
                  aria-label="Custom token amount"
                />
                <span>tokens</span>
              </div>
            </div>
            <input
              type="range"
              min={MIN_TOPUP_TOKENS}
              max={MAX_TOPUP_TOKENS}
              step={TOPUP_STEP_TOKENS}
              value={clampedTokens}
              onChange={e => setSelectedTokens(Number(e.target.value))}
              aria-label="Select custom token quantity"
              className="lexed-token-range"
            />
            <div className="lexed-token-burn-note">
              <Sparkles size={12} />
              <span>
                Weighted burn: Chat starts ~2–6 tokens · Deep Research / Agent / Images ~18–30 · Live Vision ~6/interval.
              </span>
            </div>
          </div>
        </div>

        {errorMsg && (
          <div className="lexed-pro-notice" role="alert">
            <span>{errorMsg}</span>
          </div>
        )}

        {checkoutUrl && (
          <div className="lexed-pro-link-box">
            <span>Token Pack Checkout ready:</span>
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

        <div className="lexed-pro-actions">
          <div className="lexed-pro-action-split">
            <button
              type="button"
              className="lexed-pro-cta secondary"
              onClick={() => {
                onClose();
                onOpenUpgrade();
              }}
            >
              <Crown size={15} />
              <span>Compare Pro &amp; Ultra</span>
            </button>
            <button
              type="button"
              className="lexed-pro-cta lexed-reflective-cta"
              onClick={() => void handleBuyTokens()}
              disabled={loading || (!stripeConfigured && isSignedIn)}
            >
              {loading ? <Loader2 size={15} className="spin" /> : <CreditCard size={15} />}
              <span>
                {!isSignedIn
                  ? "Sign in to buy tokens"
                  : !stripeConfigured
                    ? "Stripe billing required"
                    : `Buy ${clampedTokens.toLocaleString()} tokens · ${priceUsd}`}
              </span>
            </button>
          </div>
          <div className="lexed-usage-reassure">
            <ShieldCheck size={13} />
            <span>One-time charge only when you confirm checkout. Saving a card alone never charges you.</span>
          </div>
        </div>
      </div>
    </div>
  );
}
