import { afterEach, describe, expect, it, vi } from "vitest";
import { requestCanvasBrowserAction, resolveCanvasBrowserAction } from "./agent-browser-bridge";

afterEach(() => {
  vi.useRealTimers();
});

describe("Lexed Canvas browser-action ownership", () => {
  it("resolves a pending action only for its owning authenticated user", async () => {
    const sessionId = "6fbe5fb8-419a-4844-b072-7538a7020f75";
    const sent: Array<Record<string, unknown>> = [];
    const resultPromise = requestCanvasBrowserAction({
      userId: 41,
      sessionId,
      action: "playtest",
      payload: { goal: "Check movement", steps: [{ keys: ["w"], duration_ms: 500 }] },
      signal: new AbortController().signal,
      send: event => sent.push(event),
      timeoutMs: 2000,
    });
    const event = sent[0];
    expect(event).toMatchObject({ type: "canvas_action", sessionId, action: "playtest" });
    const callId = String(event.callId);

    expect(resolveCanvasBrowserAction(42, sessionId, callId, { snapshot: "attacker" })).toBe(false);
    expect(resolveCanvasBrowserAction(41, sessionId, callId, { snapshot: "owned result" })).toBe(true);
    await expect(resultPromise).resolves.toEqual({ snapshot: "owned result" });
    expect(resolveCanvasBrowserAction(41, sessionId, callId, { snapshot: "replay" })).toBe(false);
  });

  it("removes a pending browser action when the server-side signal is cancelled", async () => {
    const sessionId = "ac77b7e6-947a-4cb9-b9d7-51f9146a33dd";
    const callIdHolder: string[] = [];
    const controller = new AbortController();
    const resultPromise = requestCanvasBrowserAction({
      userId: 7,
      sessionId,
      action: "playtest",
      payload: { steps: [{ keys: ["a"], duration_ms: 100 }] },
      signal: controller.signal,
      send: event => callIdHolder.push(String(event.callId)),
      timeoutMs: 2000,
    });
    controller.abort();

    await expect(resultPromise).rejects.toMatchObject({ name: "AbortError" });
    expect(resolveCanvasBrowserAction(7, sessionId, callIdHolder[0], { snapshot: "late result" })).toBe(false);
  });
});

