import { Check, Pencil, ShieldAlert, X } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { IntegrationIcon } from "@/components/IntegrationIcons";
import { getAuthHeaders } from "@/lib/firebase";

export type PendingActionField = {
  key: string;
  label: string;
  value: string;
  multiline?: boolean;
};

export type ClientPendingAction = {
  id: string;
  functionName: string;
  toolkit: string;
  title: string;
  summary: string;
  args: Record<string, unknown>;
  previewFields: PendingActionField[];
  status: "pending" | "executed" | "discarded";
};

type ActionConfirmCardProps = {
  action: ClientPendingAction;
  onUpdated: (next: ClientPendingAction) => void;
  onEditInChat: (seedPrompt: string) => void;
};

export function ActionConfirmCard({
  action,
  onUpdated,
  onEditInChat,
}: ActionConfirmCardProps) {
  const getInitial = (key: string) =>
    action.previewFields.find(f => f.key === key)?.value ?? "";

  const [toDraft, setToDraft] = useState(() => getInitial("to"));
  const [subjectDraft, setSubjectDraft] = useState(() => getInitial("subject"));
  const [bodyDraft, setBodyDraft] = useState(() => getInitial("body"));
  const [busy, setBusy] = useState<"confirm" | "discard" | null>(null);

  const hasStandardFields =
    action.previewFields.some(f => f.key === "to" || f.key === "subject" || f.key === "body");

  const handleDecision = async (decision: "confirm" | "discard") => {
    if (busy || action.status !== "pending") return;
    setBusy(decision);
    try {
      const res = await fetch("/api/chat/confirm-action", {
        method: "POST",
        credentials: "include",
        headers: {
          "content-type": "application/json",
          ...(await getAuthHeaders()),
        },
        body: JSON.stringify({
          actionId: action.id,
          decision,
          ...(decision === "confirm" && hasStandardFields
            ? {
                editedFields: {
                  ...(toDraft.trim() ? { to: toDraft.trim() } : {}),
                  ...(subjectDraft.trim() ? { subject: subjectDraft.trim() } : {}),
                  ...(bodyDraft.trim() ? { body: bodyDraft.trim() } : {}),
                },
              }
            : {}),
        }),
      });
      const data = (await res.json().catch(() => null)) as {
        status?: "executed" | "discarded";
        action?: ClientPendingAction;
        message?: string;
      } | null;
      if (!res.ok) {
        throw new Error(data?.message || "Could not process confirmation.");
      }
      const updatedAction: ClientPendingAction = data?.action ?? {
        ...action,
        status: decision === "confirm" ? "executed" : "discarded",
      };
      onUpdated(updatedAction);
      toast.success(
        updatedAction.status === "executed"
          ? `${action.title.replace(/^Confirm\s+/i, "")} completed.`
          : "Action discarded without sending."
      );
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : "Could not complete action."
      );
    } finally {
      setBusy(null);
    }
  };

  const isEmail =
    action.toolkit === "gmail" ||
    /mail|email/i.test(action.functionName) ||
    action.previewFields.some(f => f.key === "to");

  return (
    <div
      className={`action-confirm-card glass-panel ${action.status}`}
      data-testid="action-confirm-card"
    >
      <div className="action-confirm-head">
        <div className="action-confirm-icon">
          <IntegrationIcon slug={action.toolkit} size={18} />
        </div>
        <div className="action-confirm-title-wrap">
          <strong>{action.title}</strong>
          <small>{action.summary}</small>
        </div>
        <span className={`action-confirm-status ${action.status}`}>
          {action.status === "executed"
            ? "Sent"
            : action.status === "discarded"
              ? "Discarded"
              : "Awaiting confirmation"}
        </span>
      </div>

      <div className="action-confirm-fields">
        {hasStandardFields ? (
          <>
            {action.previewFields.some(f => f.key === "to") && (
              <label className="action-confirm-field">
                <span>To</span>
                <input
                  value={toDraft}
                  onChange={e => setToDraft(e.target.value)}
                  disabled={action.status !== "pending" || Boolean(busy)}
                  aria-label="Recipient"
                />
              </label>
            )}
            {action.previewFields.some(f => f.key === "subject") && (
              <label className="action-confirm-field">
                <span>Subject</span>
                <input
                  value={subjectDraft}
                  onChange={e => setSubjectDraft(e.target.value)}
                  disabled={action.status !== "pending" || Boolean(busy)}
                  aria-label="Subject"
                />
              </label>
            )}
            {action.previewFields.some(f => f.key === "body") && (
              <label className="action-confirm-field">
                <span>Message</span>
                <textarea
                  value={bodyDraft}
                  onChange={e => setBodyDraft(e.target.value)}
                  disabled={action.status !== "pending" || Boolean(busy)}
                  rows={4}
                  aria-label="Message content"
                />
              </label>
            )}
          </>
        ) : (
          action.previewFields.map(field => (
            <div key={field.key} className="action-confirm-readonly-field">
              <span>{field.label}</span>
              <p>{field.value}</p>
            </div>
          ))
        )}
      </div>

      {action.status === "pending" && (
        <div className="action-confirm-footer">
          <div className="action-confirm-guard-note">
            <ShieldAlert size={13} />
            <span>Lexed pauses before executing external actions until you confirm.</span>
          </div>
          <div className="action-confirm-buttons">
            <button
              type="button"
              className="tiny-action danger"
              disabled={Boolean(busy)}
              onClick={() => void handleDecision("discard")}
            >
              <X size={13} />
              <span>{busy === "discard" ? "Discarding…" : "Discard"}</span>
            </button>
            <button
              type="button"
              className="tiny-action"
              disabled={Boolean(busy)}
              onClick={() =>
                onEditInChat(
                  isEmail
                    ? `Update the ${action.toolkit} draft${subjectDraft ? ` ("${subjectDraft}")` : ""}: `
                    : `Revise the ${action.toolkit} action (${action.summary}): `
                )
              }
            >
              <Pencil size={13} />
              <span>Type in chat</span>
            </button>
            <button
              type="button"
              className="action-confirm-send-btn"
              disabled={Boolean(busy)}
              onClick={() => void handleDecision("confirm")}
            >
              <Check size={14} />
              <span>
                {busy === "confirm"
                  ? "Sending…"
                  : isEmail
                    ? "Send email"
                    : "Confirm & Run"}
              </span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
