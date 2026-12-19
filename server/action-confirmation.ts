import type { ActiveMcpSet } from "./mcp";
import { callMcpFunction, connectEnabledMcpServers, closeMcpConnections } from "./mcp";
import {
  createPendingAction,
  getPendingAction,
  updatePendingActionStatus,
  type PendingActionPreviewField,
  type PendingActionRecord,
} from "./db";

const READ_ONLY_PATTERNS =
  /\b(?:GET|LIST|SEARCH|FETCH|READ|FIND|VIEW|CHECK|LOOKUP|INSPECT|QUERY|DISCOVER)\b/i;

const WRITE_ACTION_PATTERNS =
  /\b(?:SEND|PREPARE|DRAFT|REPLY|FORWARD|CREATE|UPDATE|EDIT|DELETE|REMOVE|POST|PUBLISH|INVITE|SCHEDULE|APPEND|INSERT|MODIFY|ADD|ASSIGN|CLOSE|MERGE|DISPATCH|TRIGGER|WRITE)\b/i;

export function inferToolkitSlugFromFunctionName(functionName: string): {
  toolkit: string;
  actionLabel: string;
} {
  if (functionName.startsWith("lexed_conn_")) {
    const raw = functionName.slice("lexed_conn_".length);
    const parts = raw.split("_").filter(Boolean);
    const toolkit = (parts[0] || "connector").toLowerCase();
    const actionLabel = raw.replace(/_/g, " ").toLowerCase();
    return { toolkit, actionLabel };
  }
  return { toolkit: "mcp", actionLabel: functionName.replace(/^mcp_\d+_/, "").replace(/_/g, " ") };
}

export function isExternalWriteAction(functionName: string): boolean {
  if (!functionName.startsWith("lexed_conn_") && !functionName.startsWith("mcp_")) {
    return false;
  }
  const normalized = functionName
    .replace(/^lexed_conn_/, "")
    .replace(/^mcp_\d+_/, "")
    .replace(/_/g, " ");
  if (WRITE_ACTION_PATTERNS.test(normalized)) {
    return true;
  }
  if (READ_ONLY_PATTERNS.test(normalized)) {
    return false;
  }
  // Ambiguous external calls default to safe confirmation if they carry email/message/event payloads
  return false;
}

export function buildPendingActionPreview(
  functionName: string,
  rawArgs: unknown
): {
  toolkit: string;
  title: string;
  summary: string;
  previewFields: PendingActionPreviewField[];
  args: Record<string, unknown>;
} {
  const args =
    rawArgs && typeof rawArgs === "object" && !Array.isArray(rawArgs)
      ? ({ ...(rawArgs as Record<string, unknown>) })
      : {};
  const { toolkit, actionLabel } = inferToolkitSlugFromFunctionName(functionName);
  const prettyToolkit = toolkit.charAt(0).toUpperCase() + toolkit.slice(1);

  const previewFields: PendingActionPreviewField[] = [];
  const recipient = args.recipient_email ?? args.to ?? args.recipient ?? args.email;
  const subject = args.subject ?? args.title ?? args.summary;
  const body = args.body ?? args.content ?? args.text ?? args.message ?? args.description;

  if (typeof recipient === "string" && recipient.trim()) {
    previewFields.push({
      key: "to",
      label: "To",
      value: recipient.trim().slice(0, 320),
      multiline: false,
    });
  }
  if (typeof subject === "string" && subject.trim()) {
    previewFields.push({
      key: "subject",
      label: "Subject",
      value: subject.trim().slice(0, 320),
      multiline: false,
    });
  }
  if (typeof body === "string" && body.trim()) {
    previewFields.push({
      key: "body",
      label: "Message",
      value: body.trim().slice(0, 6000),
      multiline: true,
    });
  }

  if (previewFields.length === 0) {
    for (const [k, v] of Object.entries(args).slice(0, 6)) {
      if (v === undefined || v === null) continue;
      const textVal =
        typeof v === "string" ? v.slice(0, 1200) : JSON.stringify(v).slice(0, 1200);
      previewFields.push({
        key: k,
        label: k.replace(/_/g, " ").replace(/\b\w/g, c => c.toUpperCase()),
        value: textVal,
        multiline: textVal.length > 90 || textVal.includes("\n"),
      });
    }
  }

  const isEmailAction =
    toolkit === "gmail" ||
    /mail|email|draft/i.test(actionLabel) ||
    Boolean(recipient && subject);
  const title = isEmailAction
    ? /draft/i.test(actionLabel)
      ? "Review email before saving or sending"
      : "Confirm email before sending"
    : `Confirm ${prettyToolkit} action`;

  const summary =
    typeof subject === "string" && subject.trim()
      ? `${prettyToolkit}: ${subject.trim().slice(0, 120)}`
      : `${prettyToolkit}: ${actionLabel}`.slice(0, 140);

  return { toolkit, title, summary, previewFields, args };
}

export async function interceptToolCallForConfirmation(params: {
  userId: number;
  functionName: string;
  args: unknown;
  set: ActiveMcpSet;
  onPluginThinking?: (info: { toolkit: string; label: string }) => void;
  onConfirmAction?: (action: PendingActionRecord) => void;
}): Promise<unknown> {
  const { toolkit, actionLabel } = inferToolkitSlugFromFunctionName(
    params.functionName
  );
  params.onPluginThinking?.({
    toolkit,
    label: `Using ${toolkit.toUpperCase()} · ${actionLabel}`,
  });

  if (params.onConfirmAction && isExternalWriteAction(params.functionName)) {
    const preview = buildPendingActionPreview(params.functionName, params.args);
    const pending = await createPendingAction({
      userId: params.userId,
      functionName: params.functionName,
      toolkit: preview.toolkit,
      title: preview.title,
      summary: preview.summary,
      args: preview.args,
      previewFields: preview.previewFields,
    });
    params.onConfirmAction(pending);
    return {
      awaitingConfirmation: true,
      actionId: pending.id,
      status: "awaiting_user_confirmation",
      summary: pending.summary,
      instruction:
        "A confirmation widget is now visible to the user with Send/Confirm, Edit, and Discard buttons. Do NOT state that the action was already completed. Briefly summarize what you prepared and wait for the user to confirm, discard, or request edits.",
    };
  }

  return callMcpFunction(params.set, params.functionName, params.args);
}

export async function executeOrDiscardPendingAction(params: {
  userId: number;
  actionId: string;
  decision: "confirm" | "discard";
  editedFields?: { to?: string; subject?: string; body?: string };
}): Promise<{
  status: "executed" | "discarded";
  action: PendingActionRecord;
  result?: unknown;
}> {
  const pending = await getPendingAction(params.actionId, params.userId);
  if (!pending) {
    throw new Error("Pending confirmation action was not found or expired.");
  }
  if (pending.status !== "pending") {
    return {
      status: pending.status,
      action: pending,
    };
  }

  if (params.decision === "discard") {
    const updated = await updatePendingActionStatus(
      params.actionId,
      params.userId,
      "discarded"
    );
    return {
      status: "discarded",
      action: updated ?? { ...pending, status: "discarded" },
    };
  }

  const finalArgs = { ...pending.args };
  if (params.editedFields) {
    if (typeof params.editedFields.to === "string" && params.editedFields.to.trim()) {
      const targetKey =
        "recipient_email" in finalArgs
          ? "recipient_email"
          : "to" in finalArgs
            ? "to"
            : "recipient" in finalArgs
              ? "recipient"
              : "recipient_email";
      finalArgs[targetKey] = params.editedFields.to.trim();
    }
    if (typeof params.editedFields.subject === "string" && params.editedFields.subject.trim()) {
      const subjKey = "subject" in finalArgs ? "subject" : "title" in finalArgs ? "title" : "subject";
      finalArgs[subjKey] = params.editedFields.subject.trim();
    }
    if (typeof params.editedFields.body === "string" && params.editedFields.body.trim()) {
      const bodyKey =
        "body" in finalArgs
          ? "body"
          : "content" in finalArgs
            ? "content"
            : "message" in finalArgs
              ? "message"
              : "body";
      finalArgs[bodyKey] = params.editedFields.body.trim();
    }
  }

  const set = await connectEnabledMcpServers(params.userId, pending.summary);
  try {
    const result = await callMcpFunction(set, pending.functionName, finalArgs);
    const updated = await updatePendingActionStatus(
      params.actionId,
      params.userId,
      "executed",
      finalArgs
    );
    return {
      status: "executed",
      action: updated ?? { ...pending, status: "executed", args: finalArgs },
      result,
    };
  } finally {
    if (set.servers.length > 0) {
      await closeMcpConnections(set).catch(() => undefined);
    }
  }
}
