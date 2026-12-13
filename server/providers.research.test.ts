import { afterEach, describe, expect, it, vi } from "vitest";
import { configuredProviders, generateLexedText, geminiAgentModel, geminiModel, groqModel, providerPassPlan, streamLexedText, syncGroqModels, testGoogleLiveCall, testGroqChatCompletion } from "./providers";
import { invokeLLM } from "./_core/llm";
import { searchWeb, targetedSearchFromCritique } from "./research";

vi.mock("./_core/llm", () => ({ invokeLLM: vi.fn() }));
vi.mock("./mcp", () => ({
  activeMcpPrompt: () => "Active MCP Servers: None",
  callMcpFunction: vi.fn(),
  closeMcpConnections: vi.fn(async () => {}),
  connectEnabledMcpServers: vi.fn(async () => ({ bindings: new Map() })),
  geminiFunctionDeclarations: () => [],
}));

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.mocked(invokeLLM).mockReset();
});

describe("server provider routing", () => {
  it("defaults Groq aliases to active GPT-OSS model IDs", () => {
    expect(groqModel("Jaer 4.5", {} as NodeJS.ProcessEnv)).toBe("openai/gpt-oss-20b");
    expect(groqModel("Jaer 4.8", {} as NodeJS.ProcessEnv)).toBe("openai/gpt-oss-120b");
  });

  it("uses valid free-tier Gemini defaults and honors dedicated Agent Mode model overrides", () => {
    const empty = {} as NodeJS.ProcessEnv;
    expect(geminiModel(undefined, empty)).toBe("gemini-3.1-flash-lite");
    expect(geminiModel("Nore 5.2", empty)).toBe("gemini-4-hydrogen");
    expect(geminiModel("Nore 5.2", { GEMINI_MODEL_PRO: "gemini-configured-pro" } as NodeJS.ProcessEnv)).toBe("gemini-configured-pro");
    expect(geminiAgentModel(empty)).toBe("gemini-3.1-flash-lite");
    expect(geminiAgentModel({ GEMINI_MODEL_FAST: "gemini-configured-fast" } as NodeJS.ProcessEnv)).toBe("gemini-configured-fast");
    expect(geminiAgentModel({ GEMINI_AGENT_MODEL: "gemini-configured-agent" } as NodeJS.ProcessEnv)).toBe("gemini-configured-agent");
  });

  it("uses the selected primary for Low and alternates providers for deeper modes", () => {
    const both = { GEMINI_API_KEY: "google-test", GROQ_API_KEY: "groq-test" } as NodeJS.ProcessEnv;
    expect(providerPassPlan("Jaer 4.8", "Low", both)).toEqual(["groq"]);
    expect(providerPassPlan("Maer 4.3", "Low", both)).toEqual(["google"]);
    expect(providerPassPlan("Jaer 4.8", "Medium", both)).toEqual(["groq", "google"]);
    expect(providerPassPlan("Nore 5.1", "Medium", both)).toEqual(["google", "groq"]);
    expect(providerPassPlan("Soka 5.5", "Extreme", both)).toEqual(["google", "groq", "google"]);
  });

  it("falls back to the configured provider without conflating provider key slots", () => {
    expect(configuredProviders({ GEMINI_API_KEY: "", GROQ_API_KEY: "groq-only" } as NodeJS.ProcessEnv)).toEqual(["groq"]);
    expect(providerPassPlan("Nore 5.1", "Medium", { GEMINI_API_KEY: "", GROQ_API_KEY: "groq-only" } as NodeJS.ProcessEnv)).toEqual(["groq", "groq"]);
    expect(providerPassPlan("Jaer 4.5", "Extreme", { GEMINI_API_KEY: "google-only", GROQ_API_KEY: "" } as NodeJS.ProcessEnv)).toEqual(["google", "google", "google"]);
    expect(providerPassPlan("Jaer 4.5", "Low", {} as NodeJS.ProcessEnv)).toEqual([]);
  });

  it("syncs Groq model ids with bearer auth and returns no credential material", async () => {
    vi.stubEnv("GROQ_API_KEY", "groq-secret-unit-value");
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ data: [{ id: "llama-test", owned_by: "groq" }] }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const result = await syncGroqModels();
    expect(fetchMock).toHaveBeenCalledWith("https://api.groq.com/openai/v1/models", expect.objectContaining({ headers: expect.objectContaining({ authorization: "Bearer groq-secret-unit-value" }) }));
    expect(result).toEqual({ models: [{ id: "llama-test", ownedBy: "groq" }], count: 1 });
    expect(JSON.stringify(result)).not.toContain("groq-secret-unit-value");
  });

  it("tests live provider calls but never returns keys or model completion text", async () => {
    vi.stubEnv("GROQ_API_KEY", "groq-secret-unit-value");
    vi.stubEnv("GEMINI_API_KEY", "google-secret-unit-value");
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ choices: [{ message: { content: "OK" } }] }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: "OK" }] } }] }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const groq = await testGroqChatCompletion();
    const google = await testGoogleLiveCall();
    expect(groq.ok).toBe(true);
    expect(google.ok).toBe(true);
    expect(JSON.stringify([groq, google])).not.toMatch(/groq-secret-unit-value|google-secret-unit-value|\bOK\b/);
    expect(fetchMock.mock.calls[0][0]).toBe("https://api.groq.com/openai/v1/chat/completions");
    expect(String(fetchMock.mock.calls[1][0])).toContain("generativelanguage.googleapis.com/v1beta/models/");
  });

  it("retries transient Google failures, then fails over Google-only generation to Groq 120B with a status badge", async () => {
    vi.stubEnv("GEMINI_API_KEY", "google-secret-unit-value");
    vi.stubEnv("GROQ_API_KEY", "groq-secret-unit-value");
    const fetchMock = vi.fn(async (input: unknown, _init?: RequestInit) => {
      const url = String(input);
      if (url.includes("generativelanguage.googleapis.com")) return new Response("temporarily unavailable", { status: 503 });
      if (url.includes("api.groq.com/openai/v1/chat/completions")) {
        return new Response(JSON.stringify({ choices: [{ message: { content: "Recovered through Groq." } }] }), { status: 200 });
      }
      throw new Error(`Unexpected request: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);
    const onStatus = vi.fn();
    const onText = vi.fn();

    const result = await streamLexedText({
      ownerUserId: 1,
      alias: "Nore 5.2",
      thinking: "Low",
      maxTokens: 65536,
      messages: [{ role: "user", content: "Build a complete application." }],
    }, { onStatus, onText });

    const googleRequests = fetchMock.mock.calls.filter(([url]) => String(url).includes("generativelanguage.googleapis.com"));
    const groqRequest = fetchMock.mock.calls.find(([url]) => String(url).includes("api.groq.com/openai/v1/chat/completions"));
    expect(googleRequests).toHaveLength(3);
    expect(groqRequest).toBeDefined();
    expect(JSON.parse(String(groqRequest?.[1]?.body))).toMatchObject({ model: "openai/gpt-oss-120b" });
    expect(onStatus).toHaveBeenCalledWith("Switched to Groq failover");
    expect(onText).toHaveBeenCalledWith("Recovered through Groq.");
    expect(result.text).toBe("Recovered through Groq.");
  }, 10000);

  it("caps Groq output and bounds the prompt to the system message plus six recent messages", async () => {
    vi.stubEnv("GROQ_API_KEY", "groq-secret-unit-value");
    vi.stubEnv("GEMINI_API_KEY", "");
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ choices: [{ message: { content: "Groq answer" } }] }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const messages = [
      { role: "system" as const, content: "Keep the answer focused." },
      ...Array.from({ length: 10 }, (_, index) => ({ role: "user" as const, content: `conversation ${index} ${"x".repeat(1800)}` })),
    ];

    await generateLexedText({ ownerUserId: 1, alias: "Jaer 4.5", thinking: "Low", maxTokens: 4000, messages });

    const body = JSON.parse(String(fetchMock.mock.calls[0][1].body));
    expect(body.max_tokens).toBe(2500);
    expect(body.messages).toHaveLength(7);
    expect(body.messages.some((message: { content: string }) => message.content.includes("conversation 3"))).toBe(false);
    expect(body.messages.at(-1).content).toContain("conversation 9");
    expect(new TextEncoder().encode(JSON.stringify({ messages: body.messages })).length).toBeLessThanOrEqual(5000);
  });

  it("retries the current Groq bucket once when retry-after is at most three seconds", async () => {
    vi.stubEnv("GROQ_API_KEY", "groq-secret-unit-value");
    vi.stubEnv("GEMINI_API_KEY", "");
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response("{}", { status: 429, headers: { "retry-after": "0" } }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ choices: [{ message: { content: "Retried answer" } }] }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    await expect(generateLexedText({ ownerUserId: 1, alias: "Jaer 4.8", thinking: "Low", messages: [{ role: "user", content: "Hello" }] })).resolves.toBe("Retried answer");

    const models = fetchMock.mock.calls.map(([, request]) => JSON.parse(String(request.body)).model);
    expect(models).toEqual(["openai/gpt-oss-120b", "openai/gpt-oss-120b"]);
  });

  it("rotates Groq buckets after a longer retry-after and then fails over to Google", async () => {
    vi.stubEnv("GROQ_API_KEY", "groq-secret-unit-value");
    vi.stubEnv("GEMINI_API_KEY", "google-secret-unit-value");
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response("{}", { status: 429, headers: { "retry-after": "9" } }))
      .mockResolvedValueOnce(new Response("{}", { status: 429 }))
      .mockResolvedValueOnce(new Response("{}", { status: 429 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: "Google fallback answer" }] } }] }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    await expect(generateLexedText({ ownerUserId: 1, alias: "Jaer 4.8", thinking: "Low", messages: [{ role: "user", content: "Hello" }] })).resolves.toBe("Google fallback answer");

    const models = fetchMock.mock.calls.slice(0, 3).map(([, request]) => JSON.parse(String(request.body)).model);
    expect(models).toEqual(["openai/gpt-oss-120b", "openai/gpt-oss-20b", "qwen/qwen3.8-27b"]);
    expect(String(fetchMock.mock.calls[3][0])).toContain("generativelanguage.googleapis.com/v1beta/models/");
  });

  it("uses the managed provider rather than surfacing Groq 429 when Google is not configured", async () => {
    vi.stubEnv("GROQ_API_KEY", "groq-secret-unit-value");
    vi.stubEnv("GEMINI_API_KEY", "");
    vi.mocked(invokeLLM).mockResolvedValue({ choices: [{ message: { content: "Managed fallback answer" } }] } as any);
    const fetchMock = vi.fn().mockResolvedValue(new Response("{}", { status: 429 }));
    vi.stubGlobal("fetch", fetchMock);

    await expect(generateLexedText({ ownerUserId: 1, alias: "Jaer 4.5", thinking: "Low", messages: [{ role: "user", content: "Hello" }] })).resolves.toBe("Managed fallback answer");
    const models = fetchMock.mock.calls.map(([, request]) => JSON.parse(String(request.body)).model);
    expect(models).toEqual(["openai/gpt-oss-20b", "openai/gpt-oss-120b", "qwen/qwen3.8-27b"]);
    expect(invokeLLM).toHaveBeenCalledTimes(1);
  });

  it("includes the original prompt and non-empty draft in Critic and Synthesizer payloads", async () => {
    vi.stubEnv("GROQ_API_KEY", "groq-secret-unit-value");
    vi.stubEnv("GEMINI_API_KEY", "google-secret-unit-value");
    const groqText = (content: string) => new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status: 200 });
    const googleText = (text: string) => new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text }] } }] }), { status: 200 });
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(groqText("Initial non-empty draft"))
      .mockResolvedValueOnce(googleText("Critique notes"))
      .mockResolvedValueOnce(groqText("Synthesized final"));
    vi.stubGlobal("fetch", fetchMock);

    await expect(generateLexedText({ ownerUserId: 1, alias: "Jaer 4.8", thinking: "High", messages: [{ role: "user", content: "Explain the requested behavior." }] })).resolves.toBe("Synthesized final");

    const criticPayload = JSON.stringify(JSON.parse(String(fetchMock.mock.calls[1][1].body)));
    const synthesisPayload = JSON.stringify(JSON.parse(String(fetchMock.mock.calls[2][1].body)));
    for (const payload of [criticPayload, synthesisPayload]) {
      expect(payload).toContain("Original User Request (verbatim):\\nExplain the requested behavior.");
      expect(payload).toContain("Verify that the draft completely fulfills EVERY requirement of the Original User Request.");
      expect(payload).toContain("Previous non-empty draft:\\nInitial non-empty draft");
    }
  });

  it("retries a blank first draft directly on Google and keeps it if the Critic throws", async () => {
    vi.stubEnv("GROQ_API_KEY", "groq-secret-unit-value");
    vi.stubEnv("GEMINI_API_KEY", "google-secret-unit-value");
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ choices: [{ message: { content: "   " } }] }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: "Recovered draft" }] } }] }), { status: 200 }))
      .mockResolvedValueOnce(new Response("{}", { status: 500 }))
      .mockResolvedValueOnce(new Response("{}", { status: 500 }));
    vi.stubGlobal("fetch", fetchMock);

    await expect(generateLexedText({ ownerUserId: 1, alias: "Jaer 4.8", thinking: "High", messages: [{ role: "user", content: "Original request" }] })).resolves.toBe("Recovered draft");
    expect(String(fetchMock.mock.calls[1][0])).toContain("generativelanguage.googleapis.com/v1beta/models/");
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it("retries a thrown Pass 1 directly on Google after configured-provider fallback fails", async () => {
    vi.stubEnv("GROQ_API_KEY", "groq-secret-unit-value");
    vi.stubEnv("GEMINI_API_KEY", "google-secret-unit-value");
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response("{}", { status: 500 }))
      .mockResolvedValueOnce(new Response("{}", { status: 500 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: "Recovered draft" }] } }] }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: "Critique" }] } }] }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ choices: [{ message: { content: "Final answer" } }] }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    await expect(generateLexedText({ ownerUserId: 1, alias: "Jaer 4.8", thinking: "High", messages: [{ role: "user", content: "Original request" }] })).resolves.toBe("Final answer");
    expect(String(fetchMock.mock.calls[2][0])).toContain("generativelanguage.googleapis.com/v1beta/models/");
    expect(fetchMock).toHaveBeenCalledTimes(5);
  });

  it("does not pass an empty Critic result to the Synthesizer", async () => {
    vi.stubEnv("GROQ_API_KEY", "groq-secret-unit-value");
    vi.stubEnv("GEMINI_API_KEY", "google-secret-unit-value");
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ choices: [{ message: { content: "Last valid draft" } }] }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: "  \n" }] } }] }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    await expect(generateLexedText({ ownerUserId: 1, alias: "Jaer 4.8", thinking: "High", messages: [{ role: "user", content: "Original request" }] })).resolves.toBe("Last valid draft");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("returns the last valid draft when the Synthesizer throws", async () => {
    vi.stubEnv("GROQ_API_KEY", "groq-secret-unit-value");
    vi.stubEnv("GEMINI_API_KEY", "google-secret-unit-value");
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ choices: [{ message: { content: "Last valid draft" } }] }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: "Critique notes" }] } }] }), { status: 200 }))
      .mockResolvedValueOnce(new Response("{}", { status: 500 }))
      .mockResolvedValueOnce(new Response("{}", { status: 500 }));
    vi.stubGlobal("fetch", fetchMock);

    await expect(generateLexedText({ ownerUserId: 1, alias: "Jaer 4.8", thinking: "High", messages: [{ role: "user", content: "Original request" }] })).resolves.toBe("Last valid draft");
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it("keeps the Drafter output when the Medium Verifier returns no text", async () => {
    vi.stubEnv("GROQ_API_KEY", "groq-secret-unit-value");
    vi.stubEnv("GEMINI_API_KEY", "google-secret-unit-value");
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ choices: [{ message: { content: "Valid draft" } }] }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: "   " }] } }] }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    await expect(generateLexedText({ ownerUserId: 1, alias: "Jaer 4.8", thinking: "Medium", messages: [{ role: "user", content: "Original request" }] })).resolves.toBe("Valid draft");
    const verifierPayload = JSON.stringify(JSON.parse(String(fetchMock.mock.calls[1][1].body)));
    expect(verifierPayload).toContain("Original User Request (verbatim):\\nOriginal request");
    expect(verifierPayload).toContain("Verify that the draft completely fulfills EVERY requirement of the Original User Request.");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("routes every pass of full app/game generation to Google with 65,536 output tokens", async () => {
    vi.stubEnv("GROQ_API_KEY", "groq-secret-unit-value");
    vi.stubEnv("GEMINI_API_KEY", "google-secret-unit-value");
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: "Initial code draft" }] } }] }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: "Code review notes" }] } }] }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: "```tsx\\nexport default function App() { return <main />; }\\n```" }] } }] }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    await generateLexedText({ ownerUserId: 1, alias: "Jaer 4.8", thinking: "Extreme", messages: [{ role: "user", content: "Build a complete browser game from scratch." }] });

    expect(fetchMock).toHaveBeenCalledTimes(3);
    for (const [url, request] of fetchMock.mock.calls) {
      expect(String(url)).toContain("generativelanguage.googleapis.com/v1beta/models/");
      expect(JSON.parse(String(request.body)).generationConfig.maxOutputTokens).toBe(65536);
    }
    const synthesisText = JSON.parse(String(fetchMock.mock.calls[2][1].body)).systemInstruction.parts[0].text;
    expect(synthesisText).toContain("exactly one complete, clean, self-contained code block");
    expect(synthesisText).toContain("no trailing characters remain after the closing fence");
  });

  it("routes all passes to Google when the requested maxTokens exceeds 4,000", async () => {
    vi.stubEnv("GROQ_API_KEY", "groq-secret-unit-value");
    vi.stubEnv("GEMINI_API_KEY", "google-secret-unit-value");
    const fetchMock = vi.fn().mockImplementation(() => new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: "Google pass" }] } }] }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    await generateLexedText({ ownerUserId: 1, alias: "Jaer 4.8", maxTokens: 5001, thinking: "High", messages: [{ role: "user", content: "Explain a concept." }] });

    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(fetchMock.mock.calls.every(([url]) => String(url).includes("generativelanguage.googleapis.com/v1beta/models/"))).toBe(true);
  });

  it("retries Google 503s then falls back to Groq for a full-code streaming request", async () => {
    vi.stubEnv("GROQ_API_KEY", "groq-secret-unit-value");
    vi.stubEnv("GEMINI_API_KEY", "google-secret-unit-value");
    const fetchMock = vi.fn(async (input: unknown, _init?: RequestInit) => String(input).includes("generativelanguage.googleapis.com")
      ? new Response("{}", { status: 503 })
      : new Response(JSON.stringify({ choices: [{ message: { content: "Groq recovered the code response." } }] }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const onStatus = vi.fn();
    const onText = vi.fn();

    const result = await streamLexedText({
      ownerUserId: 1,
      alias: "Jaer 4.8",
      thinking: "Low",
      messages: [{ role: "user", content: "Build a complete browser game from scratch." }],
    }, { onStatus, onText });

    const googleRequests = fetchMock.mock.calls.filter(([url]) => String(url).includes("generativelanguage.googleapis.com"));
    const groqRequest = fetchMock.mock.calls.find(([url]) => String(url).includes("api.groq.com/openai/v1/chat/completions"));
    expect(googleRequests).toHaveLength(3);
    expect(JSON.parse(String(groqRequest?.[1]?.body))).toMatchObject({ model: "openai/gpt-oss-120b" });
    expect(onStatus).toHaveBeenCalledWith("Switched to Groq failover");
    expect(onText).toHaveBeenCalledWith("Groq recovered the code response.");
    expect(result.text).toBe("Groq recovered the code response.");
  }, 10000);
});

describe("Deep Research search controls", () => {
  it("only emits a targeted query when the critic explicitly flags a material gap", () => {
    expect(targetedSearchFromCritique('{"search_required":true,"targeted_query":"independent study on claim X"}')).toBe("independent study on claim X");
    expect(targetedSearchFromCritique('{"search_required":false,"targeted_query":""}')).toBeNull();
    expect(targetedSearchFromCritique("The evidence seems incomplete; perhaps search more.")).toBeNull();
    expect(targetedSearchFromCritique('{"search_required":true,"targeted_query":"no"}')).toBeNull();
  });

  it("sends Tavily's key as a bearer token, not in the request body", async () => {
    vi.stubEnv("TAVILY_API_KEY", "tavily-secret-unit-value");
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ results: [{ url: "https://source.example/page", title: "Page", content: "Evidence" }] }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const results = await searchWeb("evidence query", 4);
    const [, request] = fetchMock.mock.calls[0];
    expect(fetchMock.mock.calls[0][0]).toBe("https://api.tavily.com/search");
    expect(request.headers).toMatchObject({ authorization: "Bearer tavily-secret-unit-value" });
    expect(request.body).not.toContain("tavily-secret-unit-value");
    expect(JSON.stringify(results)).not.toContain("tavily-secret-unit-value");
  });
});

