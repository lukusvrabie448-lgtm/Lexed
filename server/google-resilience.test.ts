import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchGoogleAIStudio, GOOGLE_RETRY_BACKOFF_MS } from "./google-resilience";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("Google AI Studio transient resilience", () => {
  it("retries 503 and 429 twice with the configured exponential backoff", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response("busy", { status: 503 }))
      .mockResolvedValueOnce(new Response("limited", { status: 429 }))
      .mockResolvedValueOnce(new Response("ok", { status: 200 }));
    const wait = vi.fn(async (_milliseconds: number, _signal?: AbortSignal | null) => {});
    vi.stubGlobal("fetch", fetchMock);

    const response = await fetchGoogleAIStudio("https://generativelanguage.googleapis.com/test", {}, wait);

    expect(response.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(wait.mock.calls.map(([milliseconds]) => milliseconds)).toEqual([1000, 2500]);
    expect(GOOGLE_RETRY_BACKOFF_MS).toEqual([1000, 2500]);
  });

  it("does not retry non-transient HTTP errors", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response("bad request", { status: 400 }));
    const wait = vi.fn(async (_milliseconds: number, _signal?: AbortSignal | null) => {});
    vi.stubGlobal("fetch", fetchMock);

    const response = await fetchGoogleAIStudio("https://generativelanguage.googleapis.com/test", {}, wait);

    expect(response.status).toBe(400);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(wait).not.toHaveBeenCalled();
  });

  it("stops retrying when the request is aborted during backoff", async () => {
    const controller = new AbortController();
    const fetchMock = vi.fn().mockResolvedValue(new Response("busy", { status: 503 }));
    const wait = vi.fn(async (_milliseconds: number, signal?: AbortSignal | null) => {
      controller.abort(new DOMException("Stopped.", "AbortError"));
      if (signal?.aborted) throw signal.reason;
    });
    vi.stubGlobal("fetch", fetchMock);

    await expect(fetchGoogleAIStudio("https://generativelanguage.googleapis.com/test", { signal: controller.signal }, wait))
      .rejects.toMatchObject({ name: "AbortError" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

