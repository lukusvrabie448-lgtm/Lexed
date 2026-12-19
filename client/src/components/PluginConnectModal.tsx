import { AnimatePresence, motion } from "framer-motion";
import {
  CheckCircle2,
  Loader2,
  ShieldCheck,
  X,
} from "lucide-react";
import { useEffect, useState } from "react";
import { IntegrationIcon, formatToolkitLabel } from "./IntegrationIcons";

export type PluginConnectTarget = {
  slug: string;
  name: string;
  logo?: string;
  description?: string;
  toolCount?: number;
  suggestedHandle?: string;
  dataSignalReason?: string;
  dataSignals?: string[];
  source?: "plugins" | "suggested";
};

type PluginConnectModalProps = {
  target: PluginConnectTarget | null;
  termsAccepted: boolean;
  termsSummary: string;
  userIdentity: { name: string; email: string };
  loading: boolean;
  error: string;
  isConnected: boolean;
  onClose: () => void;
  onConfirmConnect: (params: {
    slug: string;
    acceptTerms: boolean;
    accountHandle?: string;
  }) => Promise<void> | void;
};

export function PluginConnectModal({
  target,
  termsAccepted,
  termsSummary,
  userIdentity,
  loading,
  error,
  isConnected,
  onClose,
  onConfirmConnect,
}: PluginConnectModalProps) {
  const [consentChecked, setConsentChecked] = useState(termsAccepted);
  const [handleDraft, setHandleDraft] = useState("");

  useEffect(() => {
    if (!target) return;
    setConsentChecked(termsAccepted);
    setHandleDraft(
      target.suggestedHandle ||
        userIdentity.email ||
        userIdentity.name ||
        ""
    );
  }, [target, termsAccepted, userIdentity.email, userIdentity.name]);

  useEffect(() => {
    if (!target) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [target, onClose]);

  const appName = target ? target.name || formatToolkitLabel(target.slug) : "";

  return (
    <AnimatePresence>
      {target && (
        <motion.div
          className="lexed-connect-backdrop"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          role="dialog"
          aria-modal="true"
          aria-label={`Connect ${appName} using your Lexed data`}
          onClick={onClose}
        >
          <motion.div
            className="lexed-connect-overlay"
            initial={{ opacity: 0, scale: 0.96, y: 12 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.96, y: 10 }}
            transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
            onClick={event => event.stopPropagation()}
          >
            <div className="lexed-connect-head">
              <div className="lexed-connect-identity">
                <div className="lexed-connect-icon">
                  <IntegrationIcon
                    slug={target.slug}
                    logo={target.logo}
                    name={appName}
                    size={26}
                  />
                </div>
                <div>
                  <span className="lexed-connect-kicker">Lexed Account Data Sync</span>
                  <h3>{appName}</h3>
                </div>
              </div>
              <button
                type="button"
                className="glass-icon small"
                onClick={onClose}
                aria-label="Close connect screen"
              >
                <X size={15} />
              </button>
            </div>

            {target.description && (
              <p className="lexed-connect-desc">{target.description}</p>
            )}

            <div className="lexed-connect-assurance">
              <ShieldCheck size={15} />
              <span>
                {target.dataSignalReason ||
                  `Connects ${appName} directly using your existing Lexed account data — no external OAuth popups needed.`}
              </span>
            </div>

            {isConnected ? (
              <div className="lexed-connect-success">
                <CheckCircle2 size={20} />
                <div>
                  <strong>{appName} is connected</strong>
                  <p>Lexed can now use your synced {appName} tools in this workspace.</p>
                </div>
                <button
                  type="button"
                  className="lexed-white-cta"
                  onClick={onClose}
                >
                  Done
                </button>
              </div>
            ) : (
              <div className="lexed-connect-flow">
                <label className="tos-handle-field">
                  <span>Account email or handle (pre-filled from your profile)</span>
                  <input
                    type="text"
                    value={handleDraft}
                    onChange={e => setHandleDraft(e.target.value)}
                    placeholder={userIdentity.email || "@handle"}
                    aria-label="Account email or handle"
                  />
                </label>

                <div className="tos-summary-box">
                  <strong>Lexed Terms of Service</strong>
                  <p>{termsSummary}</p>
                  <label className="tos-checkbox-row">
                    <input
                      type="checkbox"
                      checked={consentChecked}
                      onChange={e => setConsentChecked(e.target.checked)}
                      data-testid="tos-consent-checkbox"
                    />
                    <span>
                      I agree to the Lexed Terms of Service and allow Lexed to connect{" "}
                      <strong>{appName}</strong> using my provided account data.
                    </span>
                  </label>
                </div>

                {error && (
                  <div className="lexed-connect-error-box">
                    <p>{error}</p>
                  </div>
                )}

                <div className="lexed-connect-actions">
                  <button
                    type="button"
                    className="lexed-white-cta lexed-connect-primary"
                    disabled={loading || !consentChecked}
                    onClick={() =>
                      void onConfirmConnect({
                        slug: target.slug,
                        acceptTerms: consentChecked,
                        accountHandle: handleDraft.trim() || undefined,
                      })
                    }
                    data-testid="tos-connect-confirm-btn"
                  >
                    {loading ? (
                      <>
                        <Loader2 size={14} className="spin" />
                        <span>Connecting {appName}…</span>
                      </>
                    ) : (
                      <span>Agree &amp; Connect {appName}</span>
                    )}
                  </button>
                </div>
              </div>
            )}
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
