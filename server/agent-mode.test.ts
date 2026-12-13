import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { lookup } from "node:dns/promises";
import { assertSafeAgentTargetUrl } from "./network-safety";
import { isCanvasWASDGame, MAX_AGENT_STEPS, runAgentMode } from "./agent-mode";

vi.mock("node:dns/promises", () => ({
  lookup: vi.fn(async () => [{ address: "93.184.216.34", family: 4 }]),
}));

const prompt = "Research the topic and cite reliable primary sources.";
const makeToolResponse = (name: string, args: Record<string, unknown>) => new Response(JSON.stringify({
  candidates: [{ content: { role: "model", parts: [{ functionCall: { name, args } }] } }],
}), { status: 200 });
const makeFinalResponse = (text = "A source-grounded answer.") => new Response(JSON.stringify({
  candidates: [{ content: { role: "model", parts: [{ text }] }, finishReason: "STOP" }],
}), { status: 200 });
const publicResults = (endpoint: string) => endpoint === "map"
  ? { base_url: "https://source.example", results: ["https://source.example/a", "https://source.example/b"] }
  : { results: [{ url: "https://source.example/page", title: "Source page", raw_content: "# Verified evidence\n\nA useful detail." }] };

beforeEach(() => {
  vi.stubEnv("GEMINI_API_KEY", "google-agent-test-key");
  vi.stubEnv("TAVILY_API_KEY", "tavily-agent-test-key");
  vi.stubEnv("GEMINI_AGENT_MODEL", "");
  vi.stubEnv("GEMINI_MODEL_FAST", "");
  vi.mocked(lookup).mockResolvedValue([{ address: "93.184.216.34", family: 4 }] as never);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.mocked(lookup).mockReset();
});

describe("Agent Mode Tavily tools", () => {
  it("allows Canvas playtesting only for sources with a keyboard handler and game semantics", () => {
    const game = `const player = { x: 0, y: 0 }; window.addEventListener("keydown", event => { if (event.key === "w") player.y -= 1; });`;
    const shortcutPage = `document.addEventListener("keydown", event => { if (event.key === "Escape") closeDialog(); }); <canvas id="chart"></canvas>`;
    const arrowOnly = `const player = {}; window.addEventListener("keydown", event => { if (event.key === "ArrowUp") player.y -= 1; });`;
    expect(isCanvasWASDGame(game)).toBe(true);
    expect(isCanvasWASDGame(shortcutPage)).toBe(false);
    expect(isCanvasWASDGame(arrowOnly)).toBe(false);
    expect(isCanvasWASDGame(`<h1>Game</h1><canvas></canvas>`)).toBe(false);
  });

  it("calls search, extract, map, and crawl with bearer auth and Markdown where requested", async () => {
    const tools = [
      { name: "tavily_search", args: { query: "official source details", max_results: 4 } },
      { name: "tavily_extract", args: { urls: ["https://source.example/page"], query: "primary-source details" } },
      { name: "tavily_map", args: { url: "https://source.example", limit: 7, max_depth: 2 } },
      { name: "tavily_crawl", args: { url: "https://source.example", instructions: "Find the official policy", limit: 3 } },
    ];
    let googleCalls = 0;
    const fetchMock = vi.fn(async (input: unknown, init?: RequestInit) => {
      const url = String(input);
      if (url.startsWith("https://api.tavily.com/")) {
        const endpoint = url.split("/").at(-1)!;
        return new Response(JSON.stringify(publicResults(endpoint)), { status: 200 });
      }
      const tool = tools[googleCalls++];
      return tool ? makeToolResponse(tool.name, tool.args) : makeFinalResponse();
    });
    vi.stubGlobal("fetch", fetchMock);

    const result = await runAgentMode({
      alias: "Soka 5.5",
      originalPrompt: prompt,
      messages: [{ role: "user", content: prompt }],
      signal: new AbortController().signal,
      onStep: vi.fn(),
    });

    expect(String(fetchMock.mock.calls[0][0])).toContain("/models/gemini-3.8-flash:generateContent");
    const tavilyCalls = fetchMock.mock.calls.filter(([url]) => String(url).startsWith("https://api.tavily.com/"));
    expect(tavilyCalls.map(([url]) => String(url))).toEqual([
      "https://api.tavily.com/search",
      "https://api.tavily.com/extract",
      "https://api.tavily.com/map",
      "https://api.tavily.com/crawl",
    ]);
    for (const [, init] of tavilyCalls) {
      expect(init?.headers).toMatchObject({ authorization: "Bearer tavily-agent-test-key" });
      expect(String(init?.body)).not.toContain("tavily-agent-test-key");
    }
    const extractBody = JSON.parse(String(tavilyCalls[1][1]?.body));
    const crawlBody = JSON.parse(String(tavilyCalls[3][1]?.body));
    expect(extractBody).toMatchObject({ format: "markdown", extract_depth: "advanced", urls: ["https://source.example/page"] });
    expect(crawlBody).toMatchObject({ format: "markdown", extract_depth: "advanced", allow_external: false });
    expect(result).toMatchObject({ text: "A source-grounded answer.", toolSteps: 4 });
    const firstGoogleBody = JSON.parse(String(fetchMock.mock.calls[0][1]?.body));
    expect(firstGoogleBody.tools[0].functionDeclarations.map((tool: { name: string }) => tool.name)).toEqual([
      "tavily_search", "tavily_extract", "tavily_map", "tavily_crawl",
    ]);
    expect(firstGoogleBody.systemInstruction.parts[0].text).toContain("Original User Request (verbatim):\n" + prompt);
    expect(firstGoogleBody.systemInstruction.parts[0].text).toContain("Verify that the draft completely fulfills EVERY requirement of the Original User Request.");
    expect(JSON.stringify(result)).not.toContain("tavily-agent-test-key");
  });

  it("uses the Agent Mode model environment override instead of the selected chat alias", async () => {
    vi.stubEnv("GEMINI_AGENT_MODEL", "gemini-agent-override-test");
    const fetchMock = vi.fn().mockResolvedValue(makeFinalResponse("Override model answered."));
    vi.stubGlobal("fetch", fetchMock);

    await runAgentMode({
      alias: "Nore 5.2",
      originalPrompt: prompt,
      messages: [{ role: "user", content: prompt }],
      signal: new AbortController().signal,
      onStep: vi.fn(),
    });

    expect(String(fetchMock.mock.calls[0][0])).toContain("/models/gemini-agent-override-test:generateContent");
  });

  it("retries Google 503s then continues Agent Mode through Groq function calls and Tavily", async () => {
    vi.stubEnv("GROQ_API_KEY", "groq-agent-test-key");
    const groqBodies: Array<Record<string, any>> = [];
    const fetchMock = vi.fn(async (input: unknown, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("generativelanguage.googleapis.com")) return new Response("temporarily unavailable", { status: 503 });
      if (url.startsWith("https://api.tavily.com/")) return new Response(JSON.stringify({ query: "official source", results: [{ title: "Source", url: "https://source.example/page", content: "Verified detail." }] }), { status: 200 });
      if (url === "https://api.groq.com/openai/v1/chat/completions") {
        const body = JSON.parse(String(init?.body)) as Record<string, any>;
        groqBodies.push(body);
        if (groqBodies.length === 1) {
          return new Response(JSON.stringify({ choices: [{ message: { role: "assistant", content: null, tool_calls: [{ id: "groq-call-1", type: "function", function: { name: "tavily_search", arguments: JSON.stringify({ query: "official source details" }) } }] }, finish_reason: "tool_calls" }] }), { status: 200 });
        }
        return new Response(JSON.stringify({ choices: [{ message: { role: "assistant", content: "Answer from Groq failover." }, finish_reason: "stop" }] }), { status: 200 });
      }
      throw new Error(`Unexpected request: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);
    const onStep = vi.fn();

    const result = await runAgentMode({
      alias: "Soka 5.5",
      originalPrompt: prompt,
      messages: [{ role: "user", content: prompt }],
      signal: new AbortController().signal,
      onStep,
    });

    const googleRequests = fetchMock.mock.calls.filter(([url]) => String(url).includes("generativelanguage.googleapis.com"));
    const tavilyRequests = fetchMock.mock.calls.filter(([url]) => String(url).startsWith("https://api.tavily.com/"));
    expect(googleRequests).toHaveLength(3);
    expect(tavilyRequests).toHaveLength(1);
    expect(groqBodies).toHaveLength(2);
    expect(groqBodies[0]).toMatchObject({ model: "openai/gpt-oss-120b" });
    expect(groqBodies[0].tools.map((tool: any) => tool.function.name)).toEqual(["tavily_search", "tavily_extract", "tavily_map", "tavily_crawl"]);
    expect(groqBodies[0].tools[0].function.parameters.properties.query.type).toBe("string");
    const assistantToolCall = groqBodies[1].messages.find((message: any) => message.role === "assistant" && message.tool_calls);
    const toolResult = groqBodies[1].messages.find((message: any) => message.role === "tool");
    expect(assistantToolCall.tool_calls[0].function.name).toBe("tavily_search");
    expect(toolResult.tool_call_id).toBe(assistantToolCall.tool_calls[0].id);
    expect(JSON.parse(toolResult.content).results[0].title).toBe("Source");
    expect(onStep).toHaveBeenCalledWith(expect.objectContaining({ tool: "groq_failover", status: "complete", text: "Switched to Groq failover" }));
    expect(result).toMatchObject({ text: "Answer from Groq failover.", toolSteps: 1 });
    expect(JSON.stringify(result)).not.toContain("groq-agent-test-key");
  }, 10000);

  it("rejects loopback, private, and DNS-rebinding-to-private Tavily targets", async () => {
    await expect(assertSafeAgentTargetUrl("http://127.0.0.1/admin")).rejects.toThrow(/private|reserved|link-local/i);
    await expect(assertSafeAgentTargetUrl("https://localhost/secret")).rejects.toThrow(/local network/i);
    vi.mocked(lookup).mockResolvedValueOnce([{ address: "10.20.30.40", family: 4 }] as never);
    await expect(assertSafeAgentTargetUrl("https://private.example/page")).rejects.toThrow(/public IP/i);
  });

  it("enforces the eight-tool ceiling and disables further function calls after step eight", async () => {
    expect(MAX_AGENT_STEPS).toBe(8);
    let googleCalls = 0;
    let tavilyCalls = 0;
    const fetchMock = vi.fn(async (input: unknown, _init?: RequestInit) => {
      const url = String(input);
      if (url.startsWith("https://api.tavily.com/")) {
        tavilyCalls += 1;
        return new Response(JSON.stringify({ results: [] }), { status: 200 });
      }
      const index = googleCalls++;
      return index < MAX_AGENT_STEPS
        ? makeToolResponse("tavily_search", { query: `bounded query ${index + 1}` })
        : makeFinalResponse("Finished within the step budget.");
    });
    vi.stubGlobal("fetch", fetchMock);

    const result = await runAgentMode({
      alias: "Nore 5.2",
      originalPrompt: prompt,
      messages: [{ role: "user", content: prompt }],
      signal: new AbortController().signal,
      onStep: vi.fn(),
    });

    const googleRequests = fetchMock.mock.calls.filter(([url]) => String(url).includes("generativelanguage.googleapis.com"));
    const finalGoogleBody = JSON.parse(String(googleRequests.at(-1)?.[1]?.body));
    expect(tavilyCalls).toBe(8);
    expect(result.toolSteps).toBe(8);
    expect(googleRequests).toHaveLength(9);
    expect(finalGoogleBody.toolConfig.functionCallingConfig.mode).toBe("NONE");
  });

  it("honors cancellation between function calls and makes no later Tavily request", async () => {
    const controller = new AbortController();
    let tavilyCalls = 0;
    const fetchMock = vi.fn(async (input: unknown) => {
      const url = String(input);
      if (url.startsWith("https://api.tavily.com/")) {
        tavilyCalls += 1;
        return new Response(JSON.stringify({ results: [] }), { status: 200 });
      }
      return new Response(JSON.stringify({ candidates: [{ content: { role: "model", parts: [
        { functionCall: { name: "tavily_search", args: { query: "first query" } } },
        { functionCall: { name: "tavily_search", args: { query: "must not run" } } },
      ] } }] }), { status: 200 });
    });
    vi.stubGlobal("fetch", fetchMock);
    const onStep = vi.fn((event: { status: string }) => {
      if (event.status === "complete") controller.abort(new DOMException("Stopped in test.", "AbortError"));
    });

    await expect(runAgentMode({ alias: "Jaer 4.8", originalPrompt: prompt, messages: [{ role: "user", content: prompt }], signal: controller.signal, onStep }))
      .rejects.toMatchObject({ name: "AbortError" });
    expect(tavilyCalls).toBe(1);
    expect(onStep.mock.calls.filter(([event]) => event.status === "running")).toHaveLength(1);
  });
});

