import { randomUUID } from "node:crypto";
import type { Request, Response } from "express";
import { z } from "zod";
import { sdk } from "./_core/sdk";

export type AgentTakeoverPayload = {
  requestId: string;
  sessionId: string;
  service: string;
  title: string;
  reason: string;
  targetUrl?: string;
  suggestedSteps?: string[];
};

export type AgentTakeoverResolution = {
  completed: boolean;
  userNote: string;
  service: string;
  resumedAt: string;
};

type SendEvent = (event: Record<string, unknown>) => void;

type PendingTakeover = {
  userId: number;
  sessionId: string;
  service: string;
  resolve: (value: AgentTakeoverResolution) => void;
  reject: (error: Error) => void;
  cleanup: () => void;
};

const pendingTakeovers = new Map<string, PendingTakeover>();

function makeAbortError(): Error {
  const err = new Error("Agent Mode takeover was stopped.");
  err.name = "AbortError";
  return err;
}

export function requestAgentTakeover(options: {
  userId: number;
  sessionId: string;
  service: string;
  title: string;
  reason: string;
  targetUrl?: string;
  suggestedSteps?: string[];
  signal: AbortSignal;
  send: SendEvent;
  timeoutMs?: number;
}): Promise<AgentTakeoverResolution> {
  if (options.signal.aborted) {
    return Promise.reject(makeAbortError());
  }

  const requestId = randomUUID();
  const payload: AgentTakeoverPayload = {
    requestId,
    sessionId: options.sessionId,
    service: options.service,
    title: options.title,
    reason: options.reason,
    ...(options.targetUrl ? { targetUrl: options.targetUrl } : {}),
    ...(options.suggestedSteps?.length ? { suggestedSteps: options.suggestedSteps } : {}),
  };

  return new Promise((resolve, reject) => {
    let settled = false;
    const cleanup = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      options.signal.removeEventListener("abort", onAbort);
      pendingTakeovers.delete(requestId);
    };
    const onAbort = () => {
      cleanup();
      reject(makeAbortError());
    };
    const timer = setTimeout(() => {
      cleanup();
      resolve({
        completed: false,
        userNote: "User takeover timed out before handback.",
        service: options.service,
        resumedAt: new Date().toISOString(),
      });
    }, options.timeoutMs ?? 10 * 60_000);
    timer.unref?.();

    pendingTakeovers.set(requestId, {
      userId: options.userId,
      sessionId: options.sessionId,
      service: options.service,
      resolve,
      reject,
      cleanup,
    });
    options.signal.addEventListener("abort", onAbort, { once: true });
    if (options.signal.aborted) {
      onAbort();
      return;
    }

    options.send({
      type: "agent_takeover",
      takeover: payload,
    });
  });
}

export function resolveAgentTakeover(params: {
  userId: number;
  requestId: string;
  completed: boolean;
  note?: string;
}): { ok: boolean; resolution?: AgentTakeoverResolution } {
  const entry = pendingTakeovers.get(params.requestId);
  if (!entry || entry.userId !== params.userId) {
    return { ok: false };
  }
  const cleanNote = (params.note || "").trim().slice(0, 2000);
  const resolution: AgentTakeoverResolution = {
    completed: params.completed,
    userNote:
      cleanNote ||
      (params.completed
        ? `User completed interactive ${entry.service} assistance inside Lexed VM.`
        : `User cancelled interactive ${entry.service} takeover.`),
    service: entry.service,
    resumedAt: new Date().toISOString(),
  };
  entry.cleanup();
  entry.resolve(resolution);
  return { ok: true, resolution };
}

export function hasPendingTakeoverForTest(requestId: string): boolean {
  return pendingTakeovers.has(requestId);
}

const completeSchema = z.object({
  requestId: z.string().uuid(),
  completed: z.boolean().default(true),
  note: z.string().max(2000).optional(),
});

export async function receiveAgentTakeoverComplete(req: Request, res: Response) {
  const actor = await sdk.resolveActor(req);
  const parsed = completeSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ message: "Invalid takeover handback payload." });
  }
  const result = resolveAgentTakeover({
    userId: actor.id,
    requestId: parsed.data.requestId,
    completed: parsed.data.completed,
    note: parsed.data.note,
  });
  if (!result.ok) {
    return res.status(404).json({ message: "Takeover request has already finished or expired." });
  }
  return res.status(200).json(result.resolution);
}
