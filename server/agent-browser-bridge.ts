import { randomUUID } from "node:crypto";
import type { Request, Response } from "express";
import { z } from "zod";
import { sdk } from "./_core/sdk";

export type CanvasBrowserAction = "playtest" | "update";
type SendEvent = (event: Record<string, unknown>) => void;
type PendingAction = {
  userId: number;
  sessionId: string;
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  cleanup: () => void;
};

const pending = new Map<string, PendingAction>();
const actionKey = (sessionId: string, callId: string) => `${sessionId}:${callId}`;

function abortError() {
  const error = new Error("Agent Mode was stopped.");
  error.name = "AbortError";
  return error;
}

export function requestCanvasBrowserAction(options: {
  userId: number;
  sessionId: string;
  action: CanvasBrowserAction;
  payload: unknown;
  signal: AbortSignal;
  send: SendEvent;
  timeoutMs?: number;
}): Promise<unknown> {
  if (options.signal.aborted) return Promise.reject(abortError());
  const callId = randomUUID();
  const key = actionKey(options.sessionId, callId);
  return new Promise((resolve, reject) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout>;
    const cleanup = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      options.signal.removeEventListener("abort", onAbort);
      pending.delete(key);
    };
    const onAbort = () => {
      cleanup();
      reject(abortError());
    };
    timer = setTimeout(() => {
      cleanup();
      reject(new Error("The Canvas preview did not return a browser-action result in time."));
    }, options.timeoutMs ?? 45_000);
    timer.unref?.();
    pending.set(key, { userId: options.userId, sessionId: options.sessionId, resolve, reject, cleanup });
    options.signal.addEventListener("abort", onAbort, { once: true });
    if (options.signal.aborted) {
      onAbort();
      return;
    }
    options.send({ type: "canvas_action", sessionId: options.sessionId, callId, action: options.action, payload: options.payload });
  });
}

export function resolveCanvasBrowserAction(userId: number, sessionId: string, callId: string, result: unknown) {
  const key = actionKey(sessionId, callId);
  const action = pending.get(key);
  if (!action || action.userId !== userId || action.sessionId !== sessionId) return false;
  action.cleanup();
  action.resolve(result);
  return true;
}

const resultSchema = z.object({
  sessionId: z.string().uuid(),
  callId: z.string().uuid(),
  result: z.string().max(450_000),
});

export async function receiveCanvasBrowserResult(req: Request, res: Response) {
  const user = await sdk.resolveActor(req);
  const parsed = resultSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ message: "The Canvas playtest result is invalid or too large." });
  let result: unknown;
  try {
    result = JSON.parse(parsed.data.result);
  } catch {
    return res.status(400).json({ message: "The Canvas playtest result was not valid JSON." });
  }
  if (!resolveCanvasBrowserAction(user.id, parsed.data.sessionId, parsed.data.callId, result)) {
    return res.status(404).json({ message: "The browser action is no longer waiting for a result." });
  }
  return res.status(204).end();
}

