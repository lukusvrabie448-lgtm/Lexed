import {
  ArrowLeft,
  Ban,
  ExternalLink,
  Loader2,
  Mail,
  Play,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  Trash2,
  X,
} from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";

type ProviderQuota = {
  id: string;
  configured: boolean;
  usedToday: number;
  dailyLimit: number;
};

type OutboxJob = {
  id: string;
  recipientEmail: string;
  subject: string;
  templateType: string;
  status: "pending" | "sending" | "sent" | "failed" | "dead_letter";
  attempts: number;
  maxAttempts: number;
  providerUsed: string | null;
  lastError: string | null;
  nextAttemptAt: string;
  createdAt: string;
  sentAt: string | null;
  previewHtml?: string;
  previewText?: string;
  previewResetUrl?: string | null;
};

type SuppressedItem = {
  id: number;
  email: string;
  reason: string;
  provider: string;
  createdAt: string;
};

type EmailHealthPayload = {
  mode: "preview" | "live";
  effectiveMode: "preview" | "live";
  domain: string;
  fromHeader: string;
  utcDate: string;
  queueDepth: number;
  suppressedCount: number;
  suppressions: SuppressedItem[];
  turnstileEnabled: boolean;
  webhookConfigured: boolean;
  stats: {
    pending: number;
    sending: number;
    sent: number;
    failed: number;
    dead_letter: number;
    total: number;
  };
  providers: ProviderQuota[];
  previewUsedToday: number;
  jobs: OutboxJob[];
};

export function AdminEmailHealthPage({
  onNavigate,
}: {
  onNavigate: (path: string) => void;
}) {
  const [data, setData] = useState<EmailHealthPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<{ status: number; message: string } | null>(null);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [previewJob, setPreviewJob] = useState<OutboxJob | null>(null);

  const loadHealth = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/admin/email-health", {
        credentials: "include",
        cache: "no-store",
      });
      const json = (await res.json().catch(() => null)) as
        | (EmailHealthPayload & { error?: string })
        | null;
      if (!res.ok) {
        setData(null);
        setError({
          status: res.status,
          message:
            json?.error ||
            (res.status === 401
              ? "Sign in with an admin account to view email health."
              : res.status === 403
                ? "Admin permissions are required."
                : "Email admin health view is unavailable."),
        });
        return;
      }
      setData(json);
    } catch {
      setError({ status: 500, message: "Could not load email health metrics." });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadHealth();
  }, [loadHealth]);

  const handleDrain = async () => {
    setBusyAction("drain");
    try {
      const res = await fetch("/api/admin/email-health/drain", {
        method: "POST",
        credentials: "include",
      });
      if (!res.ok) throw new Error("Failed to drain queue.");
      toast.success("Outbox drain triggered.");
      await loadHealth();
    } catch {
      toast.error("Could not trigger outbox drain.");
    } finally {
      setBusyAction(null);
    }
  };

  const handleRequeue = async (jobId: string) => {
    setBusyAction(`requeue:${jobId}`);
    try {
      const res = await fetch(`/api/admin/email-health/requeue/${encodeURIComponent(jobId)}`, {
        method: "POST",
        credentials: "include",
      });
      if (!res.ok) throw new Error("Could not requeue job.");
      toast.success("Job requeued.");
      await loadHealth();
    } catch {
      toast.error("Could not requeue job.");
    } finally {
      setBusyAction(null);
    }
  };

  const handleUnsuppress = async (email: string) => {
    setBusyAction(`unsup:${email}`);
    try {
      const res = await fetch(
        `/api/admin/email-health/suppressions/${encodeURIComponent(email)}`,
        { method: "DELETE", credentials: "include" }
      );
      if (!res.ok) throw new Error("Could not remove suppression.");
      toast.success(`Removed ${email} from suppression list.`);
      await loadHealth();
    } catch {
      toast.error("Could not remove suppression.");
    } finally {
      setBusyAction(null);
    }
  };

  return (
    <div className="min-h-screen w-full bg-[#050507] text-zinc-100 px-4 py-8 md:px-8">
      <div className="mx-auto max-w-5xl space-y-6">
        <header className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-white/[0.1] bg-zinc-950/70 backdrop-blur-2xl px-6 py-4">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => onNavigate("/")}
              className="rounded-lg border border-white/[0.1] bg-white/[0.04] p-2 text-zinc-300 transition hover:text-white hover:bg-white/[0.08]"
              aria-label="Back to workspace"
            >
              <ArrowLeft size={15} />
            </button>
            <div>
              <h1 className="text-[18px] font-semibold tracking-tight text-white flex items-center gap-2">
                <Mail size={17} className="text-zinc-300" />
                <span>Email Pipeline Health</span>
              </h1>
              <p className="text-[12px] text-zinc-400">
                {data
                  ? `${data.fromHeader} · Mode: ${data.effectiveMode.toUpperCase()} · UTC ${data.utcDate}`
                  : "Transactional outbox, failover quotas & suppression list"}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void handleDrain()}
              disabled={!data || busyAction !== null}
              className="inline-flex items-center gap-1.5 rounded-xl border border-white/[0.14] bg-white/[0.05] px-3.5 py-2 text-[12.5px] font-medium text-white transition hover:bg-white/[0.1] disabled:opacity-50"
            >
              {busyAction === "drain" ? <Loader2 size={14} className="animate-spin" /> : <Play size={13} />}
              <span>Drain Queue</span>
            </button>
            <button
              type="button"
              onClick={() => void loadHealth()}
              disabled={loading}
              className="inline-flex items-center gap-1.5 rounded-xl bg-white px-3.5 py-2 text-[12.5px] font-semibold text-zinc-950 transition hover:bg-zinc-200 disabled:opacity-50"
            >
              <RefreshCw size={13} className={loading ? "animate-spin" : ""} />
              <span>Refresh</span>
            </button>
          </div>
        </header>

        {loading && !data ? (
          <div className="flex items-center justify-center gap-2.5 rounded-2xl border border-white/[0.1] bg-zinc-950/60 py-20 text-zinc-400">
            <Loader2 size={18} className="animate-spin text-white" />
            <span>Loading email health metrics…</span>
          </div>
        ) : error ? (
          <div className="rounded-2xl border border-red-400/25 bg-red-500/[0.06] p-8 text-center space-y-4">
            <ShieldAlert size={28} className="mx-auto text-red-300" />
            <div className="space-y-1">
              <h2 className="text-[16px] font-semibold text-white">Access restricted</h2>
              <p className="text-[13.5px] text-zinc-300">{error.message}</p>
            </div>
            {error.status === 401 && (
              <button
                type="button"
                onClick={() => onNavigate("/login")}
                className="rounded-xl bg-white px-5 py-2.5 text-[13.5px] font-semibold text-zinc-950 hover:bg-zinc-200"
              >
                Sign in
              </button>
            )}
          </div>
        ) : data ? (
          <>
            <section className="grid grid-cols-2 md:grid-cols-5 gap-3">
              {[
                { label: "Queue Depth", value: data.queueDepth },
                { label: "Sent", value: data.stats.sent },
                { label: "Failed (Retrying)", value: data.stats.failed },
                { label: "Dead Letter", value: data.stats.dead_letter },
                { label: "Suppressed", value: data.suppressedCount },
              ].map(card => (
                <div
                  key={card.label}
                  className="rounded-2xl border border-white/[0.1] bg-zinc-950/65 backdrop-blur-xl px-4 py-3.5"
                >
                  <p className="text-[11.5px] text-zinc-400">{card.label}</p>
                  <p className="mt-1 text-[24px] font-semibold tracking-tight text-white">
                    {card.value}
                  </p>
                </div>
              ))}
            </section>

            <section className="rounded-2xl border border-white/[0.1] bg-zinc-950/65 backdrop-blur-xl p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-[14px] font-semibold text-white">
                  Provider Daily Quotas (UTC {data.utcDate})
                </h2>
                <div className="text-[11.5px] text-zinc-400 flex items-center gap-3">
                  <span>Turnstile: {data.turnstileEnabled ? "Enabled" : "Off"}</span>
                  <span>Webhook: {data.webhookConfigured ? "Secured" : "Unset"}</span>
                  {data.effectiveMode === "preview" && (
                    <span className="text-zinc-200 font-medium">
                      Preview captured: {data.previewUsedToday}
                    </span>
                  )}
                </div>
              </div>
              <div className="grid md:grid-cols-3 gap-3.5">
                {data.providers.map(p => {
                  const pct = Math.min(100, Math.round((p.usedToday / Math.max(1, p.dailyLimit)) * 100));
                  return (
                    <div
                      key={p.id}
                      className="rounded-xl border border-white/[0.08] bg-white/[0.025] p-3.5 space-y-2"
                    >
                      <div className="flex items-center justify-between text-[12.5px]">
                        <span className="font-semibold uppercase tracking-wide text-white">
                          {p.id}
                        </span>
                        <span className="text-zinc-400">
                          {p.configured ? `${p.usedToday} / ${p.dailyLimit}` : "Not configured"}
                        </span>
                      </div>
                      <div className="h-1.5 w-full rounded-full bg-white/[0.08] overflow-hidden">
                        <div
                          className={`h-full rounded-full transition-all ${
                            pct >= 90 ? "bg-red-400" : pct >= 70 ? "bg-amber-300" : "bg-white"
                          }`}
                          style={{ width: `${p.configured ? pct : 0}%` }}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>

            <section className="rounded-2xl border border-white/[0.1] bg-zinc-950/65 backdrop-blur-xl p-5 space-y-3">
              <div className="flex items-center justify-between">
                <h2 className="text-[14px] font-semibold text-white">
                  Recent Outbox Jobs ({data.jobs.length})
                </h2>
                {data.effectiveMode === "preview" && (
                  <span className="text-[11.5px] text-zinc-300">
                    Preview mode: click a job to inspect reset link
                  </span>
                )}
              </div>
              {data.jobs.length === 0 ? (
                <p className="text-[13px] text-zinc-500 py-6 text-center">
                  No outbound emails queued yet. Submit Forgot Password to test the pipeline.
                </p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-[12.5px]">
                    <thead className="text-zinc-400 border-b border-white/[0.08]">
                      <tr>
                        <th className="py-2 pr-3 font-medium">Recipient</th>
                        <th className="py-2 pr-3 font-medium">Template</th>
                        <th className="py-2 pr-3 font-medium">Status</th>
                        <th className="py-2 pr-3 font-medium">Provider</th>
                        <th className="py-2 pr-3 font-medium">Attempts</th>
                        <th className="py-2 pr-3 font-medium">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-white/[0.06]">
                      {data.jobs.map(job => (
                        <tr key={job.id} className="hover:bg-white/[0.02]">
                          <td className="py-2.5 pr-3 text-zinc-200">{job.recipientEmail}</td>
                          <td className="py-2.5 pr-3 text-zinc-400">{job.templateType}</td>
                          <td className="py-2.5 pr-3">
                            <span
                              className={`uppercase text-[10.5px] tracking-wide font-semibold ${
                                job.status === "sent"
                                  ? "text-white"
                                  : job.status === "dead_letter" || job.status === "failed"
                                    ? "text-red-300"
                                    : "text-zinc-300"
                              }`}
                            >
                              {job.status}
                            </span>
                            {job.lastError && (
                              <p className="text-[11px] text-red-300/80 max-w-[260px] truncate" title={job.lastError}>
                                {job.lastError}
                              </p>
                            )}
                          </td>
                          <td className="py-2.5 pr-3 text-zinc-300">{job.providerUsed || "—"}</td>
                          <td className="py-2.5 pr-3 text-zinc-400">
                            {job.attempts}/{job.maxAttempts}
                          </td>
                          <td className="py-2.5 pr-3">
                            <div className="flex items-center gap-2">
                              {data.effectiveMode === "preview" && job.previewText && (
                                <button
                                  type="button"
                                  onClick={() => setPreviewJob(job)}
                                  className="inline-flex items-center gap-1 rounded-lg border border-white/[0.14] bg-white/[0.05] px-2.5 py-1 text-[11px] text-white hover:bg-white/[0.1]"
                                >
                                  <ExternalLink size={11} />
                                  <span>Preview</span>
                                </button>
                              )}
                              {(job.status === "dead_letter" || job.status === "failed") && (
                                <button
                                  type="button"
                                  onClick={() => void handleRequeue(job.id)}
                                  disabled={busyAction === `requeue:${job.id}`}
                                  className="inline-flex items-center gap-1 rounded-lg border border-white/[0.14] bg-white/[0.05] px-2.5 py-1 text-[11px] text-white hover:bg-white/[0.1] disabled:opacity-50"
                                >
                                  <RotateCcw size={11} />
                                  <span>Requeue</span>
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>

            <section className="rounded-2xl border border-white/[0.1] bg-zinc-950/65 backdrop-blur-xl p-5 space-y-3">
              <h2 className="text-[14px] font-semibold text-white flex items-center gap-2">
                <Ban size={15} className="text-zinc-400" />
                <span>Suppressed Addresses ({data.suppressedCount})</span>
              </h2>
              {data.suppressions.length === 0 ? (
                <p className="text-[13px] text-zinc-500">
                  No suppressed addresses. Hard bounces and spam complaints appear here automatically via webhook.
                </p>
              ) : (
                <div className="divide-y divide-white/[0.06]">
                  {data.suppressions.map(item => (
                    <div
                      key={item.email}
                      className="flex items-center justify-between gap-3 py-2.5 text-[12.5px]"
                    >
                      <div>
                        <span className="text-zinc-100">{item.email}</span>
                        <span className="ml-2 text-[11px] uppercase text-zinc-400">
                          {item.reason} · {item.provider}
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => void handleUnsuppress(item.email)}
                        disabled={busyAction === `unsup:${item.email}`}
                        className="inline-flex items-center gap-1 rounded-lg border border-white/[0.12] px-2.5 py-1 text-[11px] text-zinc-300 hover:text-white hover:bg-white/[0.06] disabled:opacity-50"
                      >
                        <Trash2 size={11} />
                        <span>Remove</span>
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </section>
          </>
        ) : null}
      </div>

      {previewJob && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-sm p-4"
          onClick={() => setPreviewJob(null)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Preview outbound email"
            onClick={e => e.stopPropagation()}
            className="w-full max-w-xl rounded-2xl border border-white/[0.14] bg-zinc-950 p-5 shadow-2xl space-y-4"
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="text-[15px] font-semibold text-white">{previewJob.subject}</h3>
                <p className="text-[12px] text-zinc-400">To: {previewJob.recipientEmail}</p>
              </div>
              <button
                type="button"
                onClick={() => setPreviewJob(null)}
                aria-label="Close preview"
                className="rounded-lg border border-white/[0.12] p-1.5 text-zinc-400 hover:text-white"
              >
                <X size={14} />
              </button>
            </div>

            {previewJob.previewResetUrl && (
              <div className="rounded-xl border border-white/[0.14] bg-white/[0.04] p-3 flex items-center justify-between gap-3">
                <div className="min-w-0 flex-1">
                  <p className="text-[11px] uppercase tracking-wider text-zinc-400">
                    Reset link (preview mode only)
                  </p>
                  <p className="text-[12px] text-zinc-200 truncate">{previewJob.previewResetUrl}</p>
                </div>
                <a
                  href={previewJob.previewResetUrl}
                  className="shrink-0 inline-flex items-center gap-1.5 rounded-lg bg-white px-3 py-1.5 text-[12px] font-semibold text-zinc-950 hover:bg-zinc-200"
                >
                  <span>Open reset link</span>
                  <ExternalLink size={12} />
                </a>
              </div>
            )}

            <div className="space-y-2">
              <p className="text-[11px] uppercase tracking-wider text-zinc-400">Plain text body</p>
              <pre className="max-h-56 overflow-auto rounded-xl border border-white/[0.1] bg-black/50 p-3 text-[12px] leading-relaxed text-zinc-200 whitespace-pre-wrap">
                {previewJob.previewText}
              </pre>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
