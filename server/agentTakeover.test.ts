import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  hasPendingTakeoverForTest,
  requestAgentTakeover,
  resolveAgentTakeover,
} from "./agentTakeover";

describe("agentTakeover bridge", () => {
  it("emits agent_takeover event and resolves with the user note upon handback", async () => {
    const controller = new AbortController();
    const emitted: Array<Record<string, unknown>> = [];

    const takeoverPromise = requestAgentTakeover({
      userId: 501,
      sessionId: "sess-takeover-1",
      service: "instagram",
      title: "Sign in to Instagram",
      reason: "Enter your username and 2FA code inside the VM.",
      targetUrl: "https://www.instagram.com/accounts/login/",
      suggestedSteps: ["Log in", "Leave a note for Lexed"],
      signal: controller.signal,
      send: ev => emitted.push(ev),
    });

    assert.equal(emitted.length, 1);
    assert.equal(emitted[0]?.type, "agent_takeover");
    const payload = emitted[0]?.takeover as { requestId: string; service: string };
    assert.ok(payload?.requestId);
    assert.equal(payload.service, "instagram");
    assert.equal(hasPendingTakeoverForTest(payload.requestId), true);

    // Wrong user cannot resolve another user's takeover
    const wrongUser = resolveAgentTakeover({
      userId: 999,
      requestId: payload.requestId,
      completed: true,
      note: "Hijack attempt",
    });
    assert.equal(wrongUser.ok, false);
    assert.equal(hasPendingTakeoverForTest(payload.requestId), true);

    // Owner hands back with a detailed note
    const rightUser = resolveAgentTakeover({
      userId: 501,
      requestId: payload.requestId,
      completed: true,
      note: "Signed into @creator and navigated to Direct Messages.",
    });
    assert.equal(rightUser.ok, true);
    assert.equal(hasPendingTakeoverForTest(payload.requestId), false);

    const resolution = await takeoverPromise;
    assert.equal(resolution.completed, true);
    assert.equal(resolution.service, "instagram");
    assert.equal(
      resolution.userNote,
      "Signed into @creator and navigated to Direct Messages."
    );
  });

  it("supports cancellation with fallback note and cleans up on AbortSignal", async () => {
    const controller = new AbortController();
    const emitted: Array<Record<string, unknown>> = [];

    const takeoverPromise = requestAgentTakeover({
      userId: 502,
      sessionId: "sess-takeover-2",
      service: "x",
      title: "Sign in to X",
      reason: "Manual verification required.",
      signal: controller.signal,
      send: ev => emitted.push(ev),
    });

    const payload = emitted[0]?.takeover as { requestId: string };
    const cancelled = resolveAgentTakeover({
      userId: 502,
      requestId: payload.requestId,
      completed: false,
    });
    assert.equal(cancelled.ok, true);
    const res = await takeoverPromise;
    assert.equal(res.completed, false);
    assert.match(res.userNote, /cancelled interactive x takeover/i);

    // AbortSignal rejects and cleans up cleanly
    const abortCtrl = new AbortController();
    const emittedAbort: Array<Record<string, unknown>> = [];
    const abortedPromise = requestAgentTakeover({
      userId: 503,
      sessionId: "sess-takeover-3",
      service: "linkedin",
      title: "Sign in",
      reason: "2FA check",
      signal: abortCtrl.signal,
      send: ev => emittedAbort.push(ev),
    });
    const abortPayload = emittedAbort[0]?.takeover as { requestId: string };
    assert.equal(hasPendingTakeoverForTest(abortPayload.requestId), true);
    abortCtrl.abort();
    await assert.rejects(abortedPromise, /stopped/i);
    assert.equal(hasPendingTakeoverForTest(abortPayload.requestId), false);
  });
});
