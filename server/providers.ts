import { invokeLLM } from "./_core/llm";
import { activeMcpPrompt, callMcpFunction, closeMcpConnections, connectEnabledMcpServers, geminiFunctionDeclarations, type ActiveMcpSet } from "./mcp";

type ChatRole = "system" | "user" | "assistant";
type ChatMessage = { role: ChatRole; content: string };
type ProviderOptions = { ownerUserId: number; messages: ChatMessage[]; alias?: string; maxTokens?: number; thinking?: string };
type ExternalProvider = "google" | "groq";
export type LexedCodeEngine = "ai_studio" | "groq";
export type LexedStreamHandlers = { onText: (text: string) => void; onStatus?: (text: string) => void };
export type LexedStreamResult = { text: string; finishReason: string; streamed: boolean };

function injectMcpStatus(messages: ChatMessage[], set: ActiveMcpSet): ChatMessage[] {
  const status = activeMcpPrompt(set);
  const firstSystem = messages.findIndex(message => message.role === "system");
  if (firstSystem < 0) return [{ role: "system", content: status }, ...messages];
  return messages.map((message, index) => index === firstSystem ? { ...message, content: `${message.content}\n\n${status}` } : message);
}

function geminiModel(alias?: string) {
  if (alias === "Nore 5.2") return process.env.GEMINI_MODEL_PRO?.trim() || "gemini-2.5-pro";
  return process.env.GEMINI_MODEL_FAST?.trim() || "gemini-2.5-flash";
}

export function groqModel(alias?: string, env: NodeJS.ProcessEnv = process.env) {
  if (alias === "Jaer 4.5") return env.GROQ_MODEL_FAST?.trim() || "openai/gpt-oss-20b";
  return env.GROQ_MODEL?.trim() || "openai/gpt-oss-120b";
}

const GROQ_MODEL_BUCKETS = ["openai/gpt-oss-120b", "openai/gpt-oss-20b", "qwen/qwen3.8-27b"];
const GROQ_MAX_COMPLETION_TOKENS = 2500;
const GROQ_MAX_INPUT_BYTES = 5000;

class GroqRateLimitError extends Error {
  constructor() {
    super("Groq rate-limited this pass after trying the available model buckets.");
    this.name = "GroqRateLimitError";
  }
}

class GroqInputBudgetError extends Error {
  constructor() {
    super("Groq tool declarations exceed the safe request budget; using another provider.");
    this.name = "GroqInputBudgetError";
  }
}

function groqRotationModels(model: string) {
  return [model, ...GROQ_MODEL_BUCKETS.filter(candidate => candidate !== model)];
}

function utf8Bytes(value: string) {
  return new TextEncoder().encode(value).length;
}

function truncateUtf8(value: string, maxBytes: number, keepEnd: boolean) {
  const points = [...value];
  let used = 0;
  const kept: string[] = [];
  const sequence = keepEnd ? points.reverse() : points;
  for (const point of sequence) {
    const size = utf8Bytes(point);
    if (used + size > maxBytes) break;
    kept.push(point);
    used += size;
  }
  return (keepEnd ? kept.reverse() : kept).join("");
}

function boundedGroqMessages(messages: ChatMessage[], declarations: unknown[]) {
  const bounded = [
    ...messages.filter(message => message.role === "system"),
    ...messages.filter(message => message.role !== "system").slice(-6),
  ].map(message => ({ ...message }));
  const serializedSize = () => utf8Bytes(JSON.stringify({ messages: bounded, ...(declarations.length ? { tools: declarations } : {}) }));

  while (serializedSize() > GROQ_MAX_INPUT_BYTES) {
    const oldestConversation = bounded.find(message => message.role !== "system" && message.content.length > 0);
    const target = oldestConversation ?? bounded.find(message => message.role === "system" && message.content.length > 0);
    if (!target) break;
    const currentBytes = utf8Bytes(target.content);
    const excess = serializedSize() - GROQ_MAX_INPUT_BYTES;
    const keepBytes = Math.max(0, currentBytes - Math.max(1, excess));
    target.content = truncateUtf8(target.content, keepBytes, target.role !== "system");
  }
  if (serializedSize() > GROQ_MAX_INPUT_BYTES) throw new GroqInputBudgetError();
  return bounded;
}

function retryAfterSeconds(response: Response) {
  const value = response.headers.get("retry-after");
  if (!value?.trim()) return null;
  const seconds = Number(value);
  if (Number.isFinite(seconds)) return seconds;
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? (timestamp - Date.now()) / 1000 : null;
}

function groqChatFailure(model: string, status: number) {
  return status === 404
    ? new Error(`Groq model "${model}" is unavailable (404). Use Admin Vault → Sync Models to select a current model.`)
    : new Error(`Groq request failed (${status}).`);
}

export function configuredProviders(env: NodeJS.ProcessEnv = process.env): ExternalProvider[] {
  return [ ...(env.GEMINI_API_KEY?.trim() ? ["google" as const] : []), ...(env.GROQ_API_KEY?.trim() ? ["groq" as const] : []) ];
}

export function providerPassPlan(alias: string | undefined, thinking: string, env: NodeJS.ProcessEnv = process.env): ExternalProvider[] {
  const available = configuredProviders(env);
  if (!available.length) return [];
  const preferred: ExternalProvider = alias?.startsWith("Jaer") ? "groq" : "google";
  const first = available.includes(preferred) ? preferred : available[0];
  if (thinking === "Low") return [first];
  const second = available.find(provider => provider !== first) ?? first;
  if (thinking === "Medium") return [first, second];
  return [first, second, first];
}

function toGeminiContents(messages: ChatMessage[]) {
  return messages.filter(message => message.role !== "system").map(message => ({
    role: message.role === "assistant" ? "model" : "user",
    parts: [{ text: message.content }],
  }));
}

function firstSystemMessage(messages: ChatMessage[]) {
  return messages.filter(message => message.role === "system").map(message => message.content).join("\n\n");
}

async function requestGemini(messages: ChatMessage[], set: ActiveMcpSet, options: ProviderOptions) {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) throw new Error("Google provider is not configured.");
  const model = geminiModel(options.alias);
  const contents = toGeminiContents(messages);
  const declarations = geminiFunctionDeclarations(set);
  const maxRounds = 8;

  for (let round = 0; round <= maxRounds; round += 1) {
    const requestBody: Record<string, unknown> = {
      systemInstruction: { parts: [{ text: firstSystemMessage(messages) }] },
      contents,
      generationConfig: { maxOutputTokens: 65536, ...(options.thinking === "High" || options.thinking === "Max" || options.thinking === "Extreme" ? { thinkingConfig: { thinkingBudget: 24576 } } : {}) },
    };
    if (declarations.length) requestBody.tools = [{ functionDeclarations: declarations }];
    const response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-goog-api-key": apiKey },
      body: JSON.stringify(requestBody),
      signal: AbortSignal.timeout(300000),
    });
    const payload = await response.json().catch(() => ({})) as any;
    if (!response.ok) throw new Error(`Google request failed (${response.status}).`);
    const candidate = payload?.candidates?.[0];
    const parts = Array.isArray(candidate?.content?.parts) ? candidate.content.parts : [];
    const calls = parts.filter((part: any) => part?.functionCall?.name);
    if (!calls.length) {
      const output = parts.map((part: any) => typeof part?.text === "string" ? part.text : "").join("").trim();
      if (output) return output;
      if (round === maxRounds) break;
      return "Lexed completed the pass but returned no text. Try the same prompt again.";
    }
    if (round === maxRounds) throw new Error("Google exceeded the MCP tool-call limit for this turn.");
    contents.push(candidate.content);
    const functionResponses = [];
    for (const part of calls) {
      const functionCall = part.functionCall;
      let result: unknown;
      try {
        result = await callMcpFunction(set, String(functionCall.name), functionCall.args);
      } catch (error) {
        result = { error: error instanceof Error ? error.message : "MCP tool execution failed." };
      }
      functionResponses.push({ functionResponse: { name: String(functionCall.name), response: { result } } });
    }
    contents.push({ role: "user", parts: functionResponses } as any);
  }
  throw new Error("Google returned no final answer after MCP execution.");
}

async function requestGroq(messages: ChatMessage[], set: ActiveMcpSet, options: ProviderOptions) {
  const apiKey = process.env.GROQ_API_KEY?.trim();
  if (!apiKey) throw new Error("Groq provider is not configured.");
  const declarations = [...set.bindings.values()].map(({ functionName, server, tool }) => ({
    type: "function",
    function: { name: functionName, description: `${server.record.name} — ${tool.description || tool.name}`.slice(0, 1000), parameters: sanitizeOpenAIJsonSchema(tool.inputSchema) },
  }));
  const chatMessages: any[] = messages.map(message => ({ role: message.role === "assistant" ? "assistant" : message.role, content: message.content }));
  const modelCandidates = groqRotationModels(groqModel(options.alias));
  for (let round = 0; round <= 8; round += 1) {
    const requestMessages = boundedGroqMessages(chatMessages, declarations);
    const maxTokens = Math.max(1, Math.min(options.maxTokens ?? 1400, GROQ_MAX_COMPLETION_TOKENS));
    const send = (model: string) => fetch("https://api.groq.com/openai/v1/chat/completions", {
      method: "POST",
      headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
      body: JSON.stringify({ model, messages: requestMessages, max_tokens: maxTokens, ...(declarations.length ? { tools: declarations, tool_choice: "auto" } : {}) }),
      signal: AbortSignal.timeout(90000),
    });

    let response: Response | undefined;
    let responseModel = modelCandidates[0];
    for (let modelIndex = 0; modelIndex < modelCandidates.length; modelIndex += 1) {
      responseModel = modelCandidates[modelIndex];
      response = await send(responseModel);
      if (response.status === 429 && modelIndex === 0) {
        const retryAfter = retryAfterSeconds(response);
        if (retryAfter !== null && retryAfter <= 3) {
          await new Promise(resolve => setTimeout(resolve, Math.max(0, retryAfter) * 1000));
          response = await send(responseModel);
        }
      }
      if (response.status !== 429) break;
    }
    if (!response) throw new Error("Groq returned no response.");
    const payload = await response.json().catch(() => ({})) as any;
    if (response.status === 429) throw new GroqRateLimitError();
    if (!response.ok) throw groqChatFailure(responseModel, response.status);
    const message = payload?.choices?.[0]?.message;
    const calls = Array.isArray(message?.tool_calls) ? message.tool_calls : [];
    if (!calls.length) return typeof message?.content === "string" ? message.content : "Lexed completed the pass but returned no text.";
    if (round === 8) throw new Error("Groq exceeded the MCP tool-call limit for this turn.");
    chatMessages.push(message);
    for (const call of calls) {
      const functionName = String(call?.function?.name || "");
      let result: unknown;
      try {
        result = await callMcpFunction(set, functionName, JSON.parse(call?.function?.arguments || "{}"));
      } catch (error) {
        result = { error: error instanceof Error ? error.message : "MCP tool execution failed." };
      }
      chatMessages.push({ role: "tool", tool_call_id: call.id, content: JSON.stringify(result).slice(0, 20000) });
    }
  }
  throw new Error("Groq returned no final answer after MCP execution.");
}

async function requestExternal(provider: ExternalProvider, messages: ChatMessage[], set: ActiveMcpSet, options: ProviderOptions) {
  return provider === "google" ? requestGemini(messages, set, options) : requestGroq(messages, set, options);
}

async function requestManaged(messages: ChatMessage[], options: ProviderOptions) {
  const result = await invokeLLM({
    model: undefined,
    maxTokens: options.maxTokens ?? 1400,
    thinking: options.thinking && options.thinking !== "Low" ? { budget_tokens: 768 } : undefined,
    messages: messages as any,
  });
  const content = result.choices?.[0]?.message?.content;
  if (typeof content === "string") return content;
  if (Array.isArray(content)) return content.map(item => typeof item === "string" ? item : item && typeof item === "object" && "text" in item ? String((item as { text: unknown }).text) : "").join("");
  return "Lexed completed the pass but returned no text. Try the same prompt again.";
}

async function requestWithFallback(preferred: ExternalProvider, messages: ChatMessage[], set: ActiveMcpSet, options: ProviderOptions) {
  const providers = configuredProviders();
  const order = [preferred, ...providers.filter(provider => provider !== preferred)].filter((provider, index, values) => providers.includes(provider) && values.indexOf(provider) === index);
  if (!order.length) return requestManaged(messages, options);
  let lastError: unknown;
  let groqNeedsFallback = false;
  for (const provider of order) {
    try { return await requestExternal(provider, messages, set, options); }
    catch (error) {
      lastError = error;
      if (error instanceof GroqRateLimitError || error instanceof GroqInputBudgetError) groqNeedsFallback = true;
    }
  }
  if (groqNeedsFallback) return requestManaged(messages, options);
  throw lastError instanceof Error ? lastError : new Error("No configured provider completed the request.");
}

function addSystemInstruction(messages: ChatMessage[], instruction: string): ChatMessage[] {
  const index = messages.findIndex(message => message.role === "system");
  if (index < 0) return [{ role: "system", content: instruction }, ...messages];
  return messages.map((message, i) => i === index ? { ...message, content: `${message.content}\n\n${instruction}` } : message);
}

function appendPass(messages: ChatMessage[], role: "assistant" | "user", content: string): ChatMessage[] {
  return [...messages, { role, content }];
}

function appendDraftContext(messages: ChatMessage[], draft: string, additionalContext?: string): ChatMessage[] {
  const context = [
    `Previous non-empty draft:\n${draft}`,
    additionalContext,
  ].filter(Boolean).join("\n\n");
  return appendPass(messages, "user", context);
}

function originalUserPrompt(messages: ChatMessage[]) {
  return [...messages].reverse().find(message => message.role === "user")?.content ?? "";
}

const PASS_VALIDATION_INSTRUCTION = "Verify that the draft completely fulfills EVERY requirement of the Original User Request. Never replace a full working application/game with a summary, cheat sheet, or pseudo-code.";

function anchorReviewPass(messages: ChatMessage[], passInstruction: string, originalPrompt = originalUserPrompt(messages)): ChatMessage[] {
  const anchor = `Original User Request (verbatim):\n${originalPrompt}\n\nStrict instruction: ${PASS_VALIDATION_INSTRUCTION}\n\n${passInstruction}`;
  return [{ role: "system", content: anchor }, ...messages];
}

function isFullCodeGenerationRequest(prompt: string) {
  const action = /\b(?:build|create|generate|write|implement|scaffold|develop|make|code|convert|turn)\b/i.test(prompt);
  if (!action) return false;
  const appOrGame = /\b(?:app(?:lication)?|game|website|web app)\b/i.test(prompt);
  const codeArtifact = /\b(?:code|source|script|program|file|codebase)\b/i.test(prompt);
  const longForm = /\b(?:full|complete|entire|whole|long|self-contained|from scratch)\b|\b\d{2,}\s*(?:lines|loc)\b/i.test(prompt);
  return appOrGame || (codeArtifact && longForm);
}

function isNonEmptyResponse(response: string) {
  const trimmed = response.trim();
  return trimmed.length > 0 && !trimmed.startsWith("Lexed completed the pass but returned no text.");
}

async function generateByPasses(messages: ChatMessage[], set: ActiveMcpSet, options: ProviderOptions) {
  const prompt = originalUserPrompt(messages);
  const codeGeneration = isFullCodeGenerationRequest(prompt);
  const googleOnly = codeGeneration || (options.maxTokens ?? 0) > 4000;
  const plan = providerPassPlan(options.alias, options.thinking ?? "Low");
  if (!plan.length && !googleOnly) return requestManaged(messages, options);
  const run = (index: number, passMessages: ChatMessage[]) => googleOnly
    ? requestGemini(passMessages, set, options)
    : requestWithFallback(plan[index] ?? plan[0], passMessages, set, options);
  if ((options.thinking ?? "Low") === "Low") return run(0, messages);

  const drafterMessages = addSystemInstruction(messages, "Drafter A: produce a complete, useful answer to the user. Do not mention internal review steps.");
  let draft = "";
  try {
    draft = await run(0, drafterMessages);
  } catch { /* A failed draft is retried directly on Google below. */ }
  if (!isNonEmptyResponse(draft)) {
    try {
      draft = await requestGemini(drafterMessages, set, options);
    } catch { /* Use the managed provider if Google cannot recover the draft. */ }
  }
  if (!isNonEmptyResponse(draft)) {
    if (!googleOnly) {
      try { draft = await requestManaged(drafterMessages, options); }
      catch { /* Return a non-empty user-facing fallback below. */ }
    }
  }
  if (!isNonEmptyResponse(draft)) return "I couldn't produce a reliable draft this time. Please try again.";

  if (options.thinking === "Medium") {
    const verifierMessages = anchorReviewPass(appendPass(messages, "assistant", draft), "Verifier B: independently check the draft against the user's request, correct errors and omissions, and return the polished final answer only.", prompt);
    try {
      const verified = await run(1, verifierMessages);
      return isNonEmptyResponse(verified) ? verified : draft;
    } catch { return draft; }
  }

  const critiqueMessages = anchorReviewPass(appendDraftContext(appendPass(messages, "assistant", draft), draft), "Adversarial Critic: scrutinize the draft for factual errors, unsupported assumptions, ambiguity, omissions, and counterarguments. Return concise actionable critique only; do not answer the user.", prompt);
  let critique = "";
  try { critique = await run(1, critiqueMessages); }
  catch { return draft; }
  if (!isNonEmptyResponse(critique)) return draft;

  const synthesisInstruction = codeGeneration
    ? "Final Synthesizer: resolve the user's request using the draft and adversarial review. Emit exactly one complete, clean, self-contained code block containing the full application or file from scratch. Do not add prose or Markdown outside that code block; ensure closing tags/braces appear exactly once and no trailing characters remain after the closing fence."
    : "Final Synthesizer: resolve the user's request using the draft and adversarial review. Correct errors, address important omissions, and return the final answer only.";
  const synthesisMessages = anchorReviewPass(appendDraftContext(appendPass(messages, "assistant", draft), draft, `Adversarial review notes:\n${critique}`), synthesisInstruction, prompt);
  try {
    const synthesized = await run(2, synthesisMessages);
    return isNonEmptyResponse(synthesized) ? synthesized : draft;
  } catch { return draft; }
}

async function requestGeminiStream(messages: ChatMessage[], set: ActiveMcpSet, options: ProviderOptions, handlers: LexedStreamHandlers): Promise<LexedStreamResult> {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) throw new Error("Google provider is not configured.");
  const model = geminiModel(options.alias);
  const contents = toGeminiContents(messages);
  const declarations = geminiFunctionDeclarations(set);
  const maxRounds = 8;
  let finishReason = "STOP";

  for (let round = 0; round <= maxRounds; round += 1) {
    finishReason = "STOP";
    handlers.onStatus?.(round > 0 ? `Running MCP follow-up pass ${round + 1}...` : "Generating response...");
    const requestBody: Record<string, unknown> = {
      systemInstruction: { parts: [{ text: firstSystemMessage(messages) }] },
      contents,
      generationConfig: { maxOutputTokens: 65536 },
    };
    if (declarations.length) requestBody.tools = [{ functionDeclarations: declarations }];
    const response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:streamGenerateContent?alt=sse`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-goog-api-key": apiKey },
      body: JSON.stringify(requestBody),
      signal: AbortSignal.timeout(300000),
    });
    if (!response.ok) throw new Error(`Google stream failed (${response.status}).`);
    if (!response.body) throw new Error("Google returned no streaming response body.");

    let buffer = "";
    let passText = "";
    let candidateContent: any = null;
    const callsByName = new Map<string, unknown>();
    const consumeData = (line: string) => {
      if (!line.startsWith("data:")) return;
      const data = line.slice(5).trim();
      if (!data || data === "[DONE]") return;
      let payload: any;
      try { payload = JSON.parse(data); } catch { throw new Error("Google returned malformed stream data."); }
      if (payload?.error?.message) throw new Error("Google stream request failed.");
      const candidate = payload?.candidates?.[0];
      if (!candidate) return;
      if (typeof candidate.finishReason === "string") finishReason = candidate.finishReason;
      if (candidate.content && typeof candidate.content === "object") {
        candidateContent = { ...(candidateContent ?? {}), ...candidate.content, parts: [...(candidateContent?.parts ?? []), ...(Array.isArray(candidate.content.parts) ? candidate.content.parts : [])] };
      }
      for (const part of Array.isArray(candidate.content?.parts) ? candidate.content.parts : []) {
        if (typeof part?.text === "string" && part.text.length) {
          passText += part.text;
          handlers.onText(part.text);
        }
        if (part?.functionCall?.name) {
          const name = String(part.functionCall.name);
          const nextArgs = part.functionCall.args ?? {};
          const previousArgs = callsByName.get(name);
          callsByName.set(name, previousArgs && typeof previousArgs === "object" && typeof nextArgs === "object" ? { ...previousArgs as object, ...nextArgs as object } : nextArgs);
        }
      }
    };
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    while (true) {
      const { value, done } = await reader.read();
      buffer += decoder.decode(value ?? new Uint8Array(), { stream: !done });
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";
      for (const rawLine of lines) consumeData(rawLine.replace(/\r$/, ""));
      if (done) break;
    }
    if (buffer.trim()) consumeData(buffer.replace(/\r$/, ""));

    const calls = [...callsByName.entries()];
    if (!calls.length) {
      if (passText.trim()) return { text: passText, finishReason, streamed: true };
      if (round === maxRounds) break;
      return { text: "Lexed completed the pass but returned no text. Try the same prompt again.", finishReason, streamed: true };
    }
    if (round === maxRounds) throw new Error("Google exceeded the MCP tool-call limit for this turn.");
    contents.push(candidateContent ?? { role: "model", parts: [] });
    const functionResponses = [];
    for (const [functionName, args] of calls) {
      let result: unknown;
      try { result = await callMcpFunction(set, functionName, args); }
      catch (error) { result = { error: error instanceof Error ? error.message : "MCP tool execution failed." }; }
      functionResponses.push({ functionResponse: { name: functionName, response: { result } } });
    }
    contents.push({ role: "user", parts: functionResponses } as any);
  }
  throw new Error("Google returned no final answer after MCP execution.");
}

export async function generateLexedText(options: ProviderOptions) {
  const set = await connectEnabledMcpServers(options.ownerUserId);
  const messages = injectMcpStatus(options.messages, set);
  try {
    return await generateByPasses(messages, set, options);
  } finally {
    await closeMcpConnections(set);
  }
}

export async function generateLexedCodePass(options: ProviderOptions & { engine: LexedCodeEngine }) {
  const set = await connectEnabledMcpServers(options.ownerUserId);
  const messages = injectMcpStatus(options.messages, set);
  const providerOptions: ProviderOptions = { ...options, messages };
  try {
    return options.engine === "ai_studio"
      ? await requestGemini(messages, set, providerOptions)
      : await requestWithFallback("groq", messages, set, providerOptions);
  } finally {
    await closeMcpConnections(set);
  }
}

export async function streamLexedText(options: ProviderOptions, handlers: LexedStreamHandlers): Promise<LexedStreamResult> {
  const set = await connectEnabledMcpServers(options.ownerUserId);
  const messages = injectMcpStatus(options.messages, set);
  try {
    const plan = providerPassPlan(options.alias, options.thinking ?? "Low");
    if ((options.thinking ?? "Low") === "Low" && plan.length === 1 && plan[0] === "google") {
      try { return await requestGeminiStream(messages, set, options, handlers); }
      catch (error) {
        if (!configuredProviders().includes("groq")) throw error;
        const text = await requestWithFallback("groq", messages, set, options);
        handlers.onText(text);
        return { text, finishReason: "STOP", streamed: false };
      }
    }
    handlers.onStatus?.("Running the selected reasoning passes...");
    const text = await generateByPasses(messages, set, options);
    handlers.onText(text);
    return { text, finishReason: "STOP", streamed: false };
  } finally {
    await closeMcpConnections(set);
  }
}

const OPENAI_SCHEMA_KEYS = new Set(["type", "description", "enum", "properties", "items", "required", "minimum", "maximum", "minItems", "maxItems", "minLength", "maxLength", "pattern", "format"]);
function sanitizeOpenAIJsonSchema(value: unknown, depth = 0): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value) || depth > 10) return { type: "object", properties: {} };
  const result: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    if (!OPENAI_SCHEMA_KEYS.has(key)) continue;
    if (key === "properties" && item && typeof item === "object" && !Array.isArray(item)) result.properties = Object.fromEntries(Object.entries(item as Record<string, unknown>).slice(0, 100).map(([name, schema]) => [name, sanitizeOpenAIJsonSchema(schema, depth + 1)]));
    else if (key === "items") result.items = sanitizeOpenAIJsonSchema(item, depth + 1);
    else if (key === "type" && typeof item === "string") result.type = item.toLowerCase();
    else if (key === "required" && Array.isArray(item)) result.required = item.filter((entry): entry is string => typeof entry === "string").slice(0, 100);
    else if (key === "enum" && Array.isArray(item)) result.enum = item.slice(0, 100);
    else if (typeof item === "string" || typeof item === "number") result[key] = item;
  }
  if (!result.type) result.type = "object";
  if (result.type === "object" && !result.properties) result.properties = {};
  return result;
}

export async function syncGroqModels() {
  const apiKey = process.env.GROQ_API_KEY?.trim();
  if (!apiKey) throw new Error("Groq API key is not configured.");
  const response = await fetch("https://api.groq.com/openai/v1/models", { headers: { authorization: `Bearer ${apiKey}`, accept: "application/json" }, signal: AbortSignal.timeout(30000) });
  if (!response.ok) throw new Error(`Groq model sync failed (${response.status}).`);
  const payload = await response.json().catch(() => ({})) as { data?: Array<{ id?: unknown; owned_by?: unknown }> };
  const models = (payload.data ?? []).filter(item => typeof item.id === "string").map(item => ({ id: item.id as string, ...(typeof item.owned_by === "string" ? { ownedBy: item.owned_by } : {}) }));
  return { models, count: models.length };
}

export async function testGroqChatCompletion() {
  const apiKey = process.env.GROQ_API_KEY?.trim();
  if (!apiKey) throw new Error("Groq API key is not configured.");
  const model = groqModel();
  const response = await fetch("https://api.groq.com/openai/v1/chat/completions", {
    method: "POST",
    headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
    body: JSON.stringify({ model, messages: [{ role: "user", content: "Reply with exactly OK." }], max_tokens: 8 }),
    signal: AbortSignal.timeout(30000),
  });
  if (!response.ok) throw groqChatFailure(model, response.status);
  const payload = await response.json().catch(() => ({})) as any;
  if (typeof payload?.choices?.[0]?.message?.content !== "string") throw new Error("Groq returned no chat completion.");
  return { ok: true as const, provider: "Groq", model };
}

export async function testGoogleLiveCall() {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) throw new Error("Google API key is not configured.");
  const model = geminiModel();
  const response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-goog-api-key": apiKey },
    body: JSON.stringify({ contents: [{ role: "user", parts: [{ text: "Reply with exactly OK." }] }], generationConfig: { maxOutputTokens: 8 } }),
    signal: AbortSignal.timeout(30000),
  });
  if (!response.ok) throw new Error(`Google live-call test failed (${response.status}).`);
  const payload = await response.json().catch(() => ({})) as any;
  if (!Array.isArray(payload?.candidates?.[0]?.content?.parts)) throw new Error("Google returned no live completion.");
  return { ok: true as const, provider: "Google", model };
}

export async function providerStatus() {
  return [
    { name: "Gemini", category: "External provider", status: process.env.GEMINI_API_KEY?.trim() ? "active" : "not configured", aliases: "Nore 5.1 · Nore 5.2" },
    { name: "Groq", category: "External provider", status: process.env.GROQ_API_KEY?.trim() ? "active" : "not configured", aliases: "Jaer 4.5 · Jaer 4.8" },
    { name: "Composio", category: "Plugins and connections", status: process.env.COMPOSIO_API_KEY?.trim() ? "active" : "not configured", aliases: "Toolkits · connected accounts" },
    { name: "Manus Managed LLM", category: "Text intelligence", status: "active", aliases: "Fallback" },
  ];
}
