import { invokeLLM } from "./_core/llm";
import { activeMcpPrompt, closeMcpConnections, connectEnabledMcpServers, geminiFunctionDeclarations, openAiMcpFunctionDeclarations, type ActiveMcpSet } from "./mcp";
import { interceptToolCallForConfirmation } from "./action-confirmation";
import type { PendingActionRecord } from "./db";
import {
  fetchGoogleAIStudio,
  GoogleTransientError,
  isGoogleDailyQuotaExhausted,
  isGoogleTransientStatus,
  markGoogleModelCooldown,
  orderGoogleCandidateModels,
} from "./google-resilience";
import { getGeminiKeyPool, getGroqApiKey, getGroqKeyPool, getTavilyApiKey, getTavusApiKey, markGeminiApiKeyInvalid } from "./runtime-keys";
import { scalableKeyPool } from "./scalableKeyPool";
import {
  formatAttachmentTextContext,
  hasBinaryMediaAttachments,
  toGeminiAttachmentParts,
  type LexedAttachmentPayload,
} from "../shared/attachments";

type ChatRole = "system" | "user" | "assistant";
export type ChatMessage = { role: ChatRole; content: string; attachments?: LexedAttachmentPayload[] };
type ProviderOptions = {
  ownerUserId: number;
  messages: ChatMessage[];
  alias?: string;
  maxTokens?: number;
  thinking?: string;
  enableMcp?: boolean;
  onPluginThinking?: (info: { toolkit: string; label: string }) => void;
  onConfirmAction?: (action: PendingActionRecord) => void;
};
type ExternalProvider = "google" | "groq";
export type LexedStreamHandlers = {
  onText: (text: string) => void;
  onStatus?: (text: string) => void;
  onPluginThinking?: (info: { toolkit: string; label: string }) => void;
  onConfirmAction?: (action: PendingActionRecord) => void;
};
export type LexedStreamResult = { text: string; finishReason: string; streamed: boolean };

function injectMcpStatus(messages: ChatMessage[], set: ActiveMcpSet): ChatMessage[] {
  const status = activeMcpPrompt(set);
  const firstSystem = messages.findIndex(message => message.role === "system");
  if (firstSystem < 0) return [{ role: "system", content: status }, ...messages];
  return messages.map((message, index) => index === firstSystem ? { ...message, content: `${message.content}\n\n${status}` } : message);
}

export const DEFAULT_GEMINI_MODEL = "gemini-4-hydrogen";
export const DEFAULT_FAST_GEMINI_MODEL = "gemini-3.1-flash-lite";

function normalizeGeminiTextModel(candidate: string | undefined, fallback: string) {
  const trimmed = candidate?.trim();
  if (!trimmed) return fallback;
  if (
    trimmed === "gemini-3.8-flash" ||
    trimmed === "gemini-4-neon" ||
    trimmed === "gemini-4-carbon" ||
    trimmed === "gemini-4-argon" ||
    /^gemini-(1\.5|2\.0|2\.5)-/.test(trimmed)
  ) {
    return fallback;
  }
  return trimmed;
}

export function geminiModel(alias?: string, env: NodeJS.ProcessEnv = process.env) {
  if (
    alias === "Nore 5.2" ||
    alias === "Nore 5.1" ||
    alias === "Soka 5.5" ||
    alias === "Jaer 4.8"
  ) {
    return normalizeGeminiTextModel(env.GEMINI_MODEL_PRO, DEFAULT_GEMINI_MODEL);
  }
  return normalizeGeminiTextModel(env.GEMINI_MODEL_FAST, DEFAULT_FAST_GEMINI_MODEL);
}

export function geminiAgentModel(env: NodeJS.ProcessEnv = process.env) {
  return normalizeGeminiTextModel(
    env.GEMINI_AGENT_MODEL?.trim() || env.GEMINI_MODEL_FAST?.trim(),
    DEFAULT_FAST_GEMINI_MODEL
  );
}

export function groqModel(alias?: string, env: NodeJS.ProcessEnv = process.env) {
  if (alias === "Jaer 4.5") return env.GROQ_MODEL_FAST?.trim() || "openai/gpt-oss-20b";
  return env.GROQ_MODEL?.trim() || "openai/gpt-oss-120b";
}

const GROQ_MODEL_BUCKETS = ["openai/gpt-oss-120b", "openai/gpt-oss-20b"];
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

const invalidGroqApiKeys = new Set<string>();

function orderedGeminiKeys(): string[] {
  return scalableKeyPool.orderKeys("gemini", getGeminiKeyPool());
}

function orderedGroqKeys(): string[] {
  const pool = getGroqKeyPool().filter(key => !invalidGroqApiKeys.has(key));
  return scalableKeyPool.orderKeys("groq", pool);
}

function isGroqAuthFailure(status: number, detail = "") {
  return (
    status === 401 ||
    status === 403 ||
    /invalid api key|unauthorized|authentication/i.test(detail)
  );
}

function groqChatFailure(model: string, status: number, detail?: string) {
  if (status === 404) {
    return new Error(`Groq model "${model}" is unavailable (404). Use Admin Vault → Sync Models to select a current model.`);
  }
  return new Error(detail ? `Groq request failed (${status}): ${detail}` : `Groq request failed (${status}).`);
}

export function configuredProviders(env: NodeJS.ProcessEnv = process.env): ExternalProvider[] {
  if (env === process.env) {
    return [
      ...(getGeminiKeyPool().length > 0 ? ["google" as const] : []),
      ...(orderedGroqKeys().length > 0 ? ["groq" as const] : []),
    ];
  }
  const groqKey = env.GROQ_API_KEY?.trim();
  const groqUsable = Boolean(groqKey && !invalidGroqApiKeys.has(groqKey));
  const hasGoogle = Boolean(env.GEMINI_API_KEY?.trim() || env.GOOGLE_API_KEY?.trim());
  return [ ...(hasGoogle ? ["google" as const] : []), ...(groqUsable ? ["groq" as const] : []) ];
}

export function messagesHaveBinaryMedia(messages: ChatMessage[]): boolean {
  return messages.some(message => hasBinaryMediaAttachments(message.attachments));
}

export function providerPassPlan(
  alias: string | undefined,
  thinking: string,
  env: NodeJS.ProcessEnv = process.env,
  hasMedia = false
): ExternalProvider[] {
  const available = configuredProviders(env);
  if (!available.length) return [];
  const preferred: ExternalProvider = alias === "Jaer 4.5" && !hasMedia ? "groq" : "google";
  const first = available.includes(preferred) ? preferred : available[0];
  if (thinking === "Low") return [first];
  const second = available.find(provider => provider !== first) ?? first;
  if (thinking === "Medium") return [first, second];
  return [first, second, first];
}

export function geminiThinkingConfig(model: string, thinking?: string) {
  if (model !== "gemini-4-hydrogen") return undefined;
  const normalized = (thinking || "High").toLowerCase();
  const thinkingLevel =
    normalized === "low"
      ? "LOW"
      : normalized === "medium"
        ? "MEDIUM"
        : normalized === "max" || normalized === "extreme"
          ? "XHIGH"
          : "HIGH";
  return { thinkingLevel };
}

export function extractGeminiOutputText(parts: unknown[]): string {
  if (!Array.isArray(parts)) return "";
  return parts
    .filter((part: any) => part && part.thought !== true && typeof part.text === "string")
    .map((part: any) => part.text as string)
    .join("")
    .trim();
}

export function toGeminiContents(messages: ChatMessage[]) {
  return messages
    .filter(message => message.role !== "system")
    .map(message => {
      const parts: Array<Record<string, unknown>> = [];
      if (message.content) {
        parts.push({ text: message.content });
      }
      if (message.attachments?.length) {
        parts.push(...toGeminiAttachmentParts(message.attachments));
      }
      if (parts.length === 0) {
        parts.push({ text: "" });
      }
      return {
        role: message.role === "assistant" ? "model" : "user",
        parts,
      };
    });
}

function firstSystemMessage(messages: ChatMessage[]) {
  return messages.filter(message => message.role === "system").map(message => message.content).join("\n\n");
}

function isGoogleInvalidKeyError(status: number, detail = "") {
  if (status === 401) return true;
  if (status !== 400 && status !== 403) return false;
  return /api[_ ]?key[_ ]?not[_ ]?valid|api_key_invalid|invalid.*api[_ ]?key|api[_ ]?key.*expired/i.test(detail);
}

async function requestGemini(messages: ChatMessage[], set: ActiveMcpSet, options: ProviderOptions) {
  const keys = orderedGeminiKeys();
  if (!keys.length) throw new Error("Google provider is not configured.");
  const model = geminiModel(options.alias);
  const contents = toGeminiContents(messages);
  const declarations = geminiFunctionDeclarations(set);
  const maxRounds = 8;

  const candidateModels = orderGoogleCandidateModels([
    model,
    model === DEFAULT_FAST_GEMINI_MODEL ? DEFAULT_GEMINI_MODEL : DEFAULT_FAST_GEMINI_MODEL,
    "gemini-3-flash-preview",
    "gemini-3.5-flash-lite",
    "gemini-2.5-flash",
    "gemini-2.5-flash-lite",
    "gemini-flash-lite-latest",
  ]);
  let activeModel = candidateModels[0] || model;

  for (let round = 0; round <= maxRounds; round += 1) {
    const requestBody: Record<string, unknown> = {
      systemInstruction: { parts: [{ text: firstSystemMessage(messages) }] },
      contents,
    };
    if (declarations.length) requestBody.tools = [{ functionDeclarations: declarations }];
    let response: Response | undefined;
    let payload: any = {};
    let lastNonTransientStatus = 0;
    let lastNonTransientDetail = "";
    const tryOrder = orderGoogleCandidateModels([activeModel, ...candidateModels]);
    outerLoop: for (const candidateModel of tryOrder) {
      activeModel = candidateModel;
      const baseThinking = geminiThinkingConfig(candidateModel, options.thinking);
      const configsToTry = baseThinking
        ? [
            { maxOutputTokens: 65536, thinkingConfig: baseThinking },
            { maxOutputTokens: 65536 },
          ]
        : [{ maxOutputTokens: 65536 }];

      for (const generationConfig of configsToTry) {
        const bodyWithModelConfig = { ...requestBody, generationConfig };
        let sawModelError = false;
        for (const apiKey of orderedGeminiKeys()) {
          try {
            response = await fetchGoogleAIStudio(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(candidateModel)}:generateContent`, {
              method: "POST",
              headers: { "content-type": "application/json", "x-goog-api-key": apiKey },
              body: JSON.stringify(bodyWithModelConfig),
              signal: AbortSignal.timeout(candidateModel === DEFAULT_FAST_GEMINI_MODEL ? 18000 : 90000),
            });
          } catch (err) {
            if (err instanceof Error && err.name === "TimeoutError") {
              continue;
            }
            throw err;
          }
          payload = await response.json().catch(() => ({})) as any;
          if (response.ok) break outerLoop;
          const detail = typeof payload?.error?.message === "string" ? payload.error.message : "";
          if (isGoogleInvalidKeyError(response.status, detail)) {
            markGeminiApiKeyInvalid(apiKey);
            lastNonTransientStatus = response.status;
            lastNonTransientDetail = detail || "API key not valid";
            continue;
          }
          if (isGoogleTransientStatus(response.status)) {
            continue;
          }
          lastNonTransientStatus = response.status;
          lastNonTransientDetail = detail;
          if (response.status === 400 || response.status === 404) {
            sawModelError = true;
            break;
          }
          throw new Error(`Google request failed (${response.status}).`);
        }
        if (!sawModelError) break;
      }
      markGoogleModelCooldown(candidateModel, 90_000);
    }
    if (!response || !response.ok) {
      if (lastNonTransientStatus && !isGoogleTransientStatus(lastNonTransientStatus)) {
        throw new Error(
          lastNonTransientDetail
            ? `Google request failed (${lastNonTransientStatus}): ${lastNonTransientDetail}`
            : `Google request failed (${lastNonTransientStatus}).`
        );
      }
      throw new GoogleTransientError((response?.status === 503 ? 503 : 429), "Google request");
    }
    const candidate = payload?.candidates?.[0];
    const parts = Array.isArray(candidate?.content?.parts) ? candidate.content.parts : [];
    const calls = parts.filter((part: any) => part?.functionCall?.name);
    if (!calls.length) {
      const output = extractGeminiOutputText(parts);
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
        result = await interceptToolCallForConfirmation({
          userId: options.ownerUserId,
          functionName: String(functionCall.name),
          args: functionCall.args,
          set,
          onPluginThinking: options.onPluginThinking,
          onConfirmAction: options.onConfirmAction,
        });
      } catch (error) {
        result = { error: error instanceof Error ? error.message : "MCP tool execution failed." };
      }
      functionResponses.push({ functionResponse: { name: String(functionCall.name), response: { result } } });
    }
    contents.push({ role: "user", parts: functionResponses } as any);
  }
  throw new Error("Google returned no final answer after MCP execution.");
}

async function requestGroq(messages: ChatMessage[], set: ActiveMcpSet, options: ProviderOptions, modelOverride?: string) {
  const keys = orderedGroqKeys();
  if (!keys.length) throw new Error("Groq provider is not configured.");
  const declarations = openAiMcpFunctionDeclarations(set);
  const chatMessages: any[] = messages.map(message => {
    const attachmentContext = formatAttachmentTextContext(message.attachments);
    const mergedContent = [message.content, attachmentContext].filter(Boolean).join("\n\n");
    return {
      role: message.role === "assistant" ? "assistant" : message.role,
      content: mergedContent,
    };
  });
  const modelCandidates = modelOverride ? [modelOverride] : groqRotationModels(groqModel(options.alias));
  for (let round = 0; round <= 8; round += 1) {
    const requestMessages = boundedGroqMessages(chatMessages, declarations);
    const maxTokens = Math.max(1, Math.min(options.maxTokens ?? 2500, GROQ_MAX_COMPLETION_TOKENS));
    const send = (model: string, apiKey: string) => fetch("https://api.groq.com/openai/v1/chat/completions", {
      method: "POST",
      headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
      body: JSON.stringify({ model, messages: requestMessages, max_tokens: maxTokens, ...(declarations.length ? { tools: declarations, tool_choice: "auto" } : {}) }),
      signal: AbortSignal.timeout(90000),
    });

    let response: Response | undefined;
    let responseModel = modelCandidates[0];
    let usedKey = keys[0];
    outerGroq: for (let modelIndex = 0; modelIndex < modelCandidates.length; modelIndex += 1) {
      responseModel = modelCandidates[modelIndex];
      for (const apiKey of keys) {
        usedKey = apiKey;
        response = await send(responseModel, apiKey);
        if (response.status === 429 && modelIndex === 0) {
          const retryAfter = retryAfterSeconds(response);
          if (retryAfter !== null && retryAfter <= 2.5) {
            await new Promise(resolve => setTimeout(resolve, Math.max(0, retryAfter) * 1000));
            response = await send(responseModel, apiKey);
          }
        }
        if (response.status !== 429) break outerGroq;
      }
    }
    if (!response) throw new Error("Groq returned no response.");
    const payload = await response.json().catch(() => ({})) as any;
    if (response.status === 429) throw new GroqRateLimitError();
    if (!response.ok) {
      const detail = typeof payload?.error?.message === "string" ? payload.error.message : "";
      if (isGroqAuthFailure(response.status, detail)) {
        invalidGroqApiKeys.add(usedKey);
      }
      throw groqChatFailure(responseModel, response.status, detail);
    }
    const message = payload?.choices?.[0]?.message;
    const calls = Array.isArray(message?.tool_calls) ? message.tool_calls : [];
    if (!calls.length) return typeof message?.content === "string" ? message.content : "Lexed completed the pass but returned no text.";
    if (round === 8) throw new Error("Groq exceeded the MCP tool-call limit for this turn.");
    chatMessages.push(message);
    for (const call of calls) {
      const functionName = String(call?.function?.name || "");
      let result: unknown;
      try {
        result = await interceptToolCallForConfirmation({
          userId: options.ownerUserId,
          functionName,
          args: JSON.parse(call?.function?.arguments || "{}"),
          set,
          onPluginThinking: options.onPluginThinking,
          onConfirmAction: options.onConfirmAction,
        });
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

async function requestGoogleWithGroqFallback(messages: ChatMessage[], set: ActiveMcpSet, options: ProviderOptions, onStatus?: (text: string) => void) {
  try {
    return await requestGemini(messages, set, options);
  } catch (error) {
    if (!(error instanceof GoogleTransientError)) throw error;
    onStatus?.("Contemplating…");
    if (getGroqKeyPool().length > 0) {
      try {
        return await requestGroq(messages, set, options, "openai/gpt-oss-120b");
      } catch {
        // Fall through to fast Google route if Groq credentials or limits fail.
      }
    }
    if (geminiModel(options.alias) !== DEFAULT_FAST_GEMINI_MODEL && getGeminiKeyPool().length > 0) {
      return requestGemini(messages, set, { ...options, alias: "Maer 3.6" });
    }
    throw error;
  }
}

async function requestManaged(messages: ChatMessage[], options: ProviderOptions) {
  if (!process.env.MANUS_API_URL?.trim() || !process.env.MANUS_API_KEY?.trim()) {
    throw new Error("Configure GEMINI_API_KEY or GROQ_API_KEY on the server to run Lexed responses.");
  }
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

async function requestWithFallback(preferred: ExternalProvider, messages: ChatMessage[], set: ActiveMcpSet, options: ProviderOptions, onStatus?: (text: string) => void) {
  const providers = configuredProviders();
  const order = [preferred, ...providers.filter(provider => provider !== preferred)].filter((provider, index, values) => providers.includes(provider) && values.indexOf(provider) === index);
  if (!order.length) return requestManaged(messages, options);
  let lastError: unknown;
  let groqNeedsFallback = false;
  for (const provider of order) {
    try {
      return provider === "google"
        ? await requestGoogleWithGroqFallback(messages, set, options, onStatus)
        : await requestExternal(provider, messages, set, options);
    }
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

const PASS_VALIDATION_INSTRUCTION = "Verify that the draft completely fulfills EVERY requirement and domain context of the Original User Request. Never replace a full working application, presentation deck, or deliverable with a summary, cheat sheet, pseudo-code, or mismatched game/canvas.";

function anchorReviewPass(messages: ChatMessage[], passInstruction: string, originalPrompt = originalUserPrompt(messages)): ChatMessage[] {
  const anchor = `Original User Request (verbatim):\n${originalPrompt}\n\nStrict instruction: ${PASS_VALIDATION_INSTRUCTION}\n\n${passInstruction}`;
  return [{ role: "system", content: anchor }, ...messages];
}

export function isCodingIntent(prompt: string, alias?: string) {
  if (alias === "Jaer 4.8") return true;
  return (
    isFullCodeGenerationRequest(prompt) ||
    /\b(?:debug|fix|refactor|typescript|javascript|react|node\.?js|express|python|sql|css|html|api|endpoint|function|class|component|algorithm|regex|shader|canvas|bug|stack trace|syntax error|type error|unit test)\b/i.test(prompt) ||
    /```[\s\S]+```/.test(prompt)
  );
}

function isFullCodeGenerationRequest(prompt: string) {
  const action = /\b(?:build|create|generate|write|implement|scaffold|develop|make|code|convert|turn|design|program|craft)\b/i.test(prompt);
  if (!action) return false;
  const appOrGame = /\b(?:app(?:lication)?|game|website|web app|dashboard|calculator|editor|canvas|simulator|widget|landing page|slideshow|slide\s*deck|slides|presentation|pitch\s*deck|keynote|report|proposal|portfolio|brochure|briefing|showcase|deliverable)\b/i.test(prompt);
  const codeArtifact = /\b(?:code|source|script|program|file|codebase|component|module|html|react|typescript|javascript|python|shader)\b/i.test(prompt);
  const longForm = /\b(?:full|complete|entire|whole|long|self-contained|from scratch|production|interactive|working)\b|\b\d{2,}\s*(?:lines|loc|slides)\b/i.test(prompt);
  return appOrGame || codeArtifact || longForm;
}

function isSingleHtmlArtifactPrompt(prompt: string) {
  return /\bself-contained (?:interactive )?html\b|no markdown fences|inline css and javascript/i.test(prompt);
}

function isNonEmptyResponse(response: string) {
  const trimmed = response.trim();
  return trimmed.length > 0 && !trimmed.startsWith("Lexed completed the pass but returned no text.");
}

async function generateByPasses(messages: ChatMessage[], set: ActiveMcpSet, options: ProviderOptions, onStatus?: (text: string) => void) {
  const prompt = originalUserPrompt(messages);
  const codeGeneration = isCodingIntent(prompt, options.alias);
  const singleHtmlArtifact = isSingleHtmlArtifactPrompt(prompt);
  const hasMedia = messagesHaveBinaryMedia(messages);
  const hasPluginOrMcpTools = set.bindings.size > 0 || (set.connectorBindings?.size ?? 0) > 0;
  const emptyToolSet: ActiveMcpSet = { servers: [], bindings: new Map(), failures: [] };
  const googleOnly = (hasMedia || codeGeneration || hasPluginOrMcpTools || (options.maxTokens ?? 0) > 4000) && getGeminiKeyPool().length > 0;
  const plan = providerPassPlan(options.alias, options.thinking ?? "Low", process.env, hasMedia);
  if (!plan.length && !googleOnly) return requestManaged(messages, options);
  const run = (index: number, passMessages: ChatMessage[], passTools: ActiveMcpSet = emptyToolSet) => googleOnly
    ? requestGoogleWithGroqFallback(passMessages, passTools, options, onStatus)
    : requestWithFallback(plan[index] ?? plan[0], passMessages, passTools, options, onStatus);
  if ((options.thinking ?? "Low") === "Low" || hasPluginOrMcpTools) return run(0, messages, set);

  const drafterMessages = addSystemInstruction(messages, "Drafter A: produce a complete, visually refined, context-accurate answer or interactive deliverable matching the user's exact request. Embed all provided visual asset URLs cleanly via <img> elements where applicable. Do not mention internal review steps.");
  let draft = "";
  try {
    draft = await run(0, drafterMessages, set);
  } catch { /* A failed draft is retried directly on Google below. */ }
  if (!isNonEmptyResponse(draft)) {
    try {
      draft = await requestGoogleWithGroqFallback(drafterMessages, set, options, onStatus);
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
    const verifierMessages = anchorReviewPass(appendPass(messages, "assistant", draft), "Verifier B: independently verify visual craft, domain alignment (e.g. widescreen slide deck layouts and real <img> assets for presentations—never blocky canvas games), every edge case, import, null check, and interactive control against the user's request. Fix any defects or omissions and return the polished complete final answer only.", prompt);
    try {
      const verified = await run(1, verifierMessages, emptyToolSet);
      return isNonEmptyResponse(verified) ? verified : draft;
    } catch { return draft; }
  }

  const critiqueMessages = anchorReviewPass(appendDraftContext(appendPass(messages, "assistant", draft), draft), "Adversarial Critic: scrutinize the draft for domain mismatch (e.g., building a blocky canvas game when asked for a slideshow or report), missing embedded visual assets, weak typography/spacing, syntax bugs, missing imports/exports, incomplete stubs/placeholders, and omissions. Return concise actionable critique only; do not answer the user.", prompt);
  let critique = "";
  try { critique = await run(1, critiqueMessages, emptyToolSet); }
  catch { return draft; }
  if (!isNonEmptyResponse(critique)) return draft;

  const synthesisInstruction = singleHtmlArtifact
    ? "Final Synthesizer: resolve every issue found in the adversarial review. Preserve all provided real image URLs (<img>), elevate editorial typography, layout variety, and visual hierarchy, and return ONLY the complete, self-contained HTML5 document with inline CSS and JavaScript, zero Markdown fences or extra prose, closed tags/braces, and full interactive functionality."
    : codeGeneration
      ? "Final Synthesizer: resolve every bug, missing edge case, visual/layout weakness, or omission identified in the adversarial review. Provide complete, runnable, syntax-verified code with zero TODO stubs or ellipsis truncation, plus concise engineering notes when helpful."
      : "Final Synthesizer: resolve the user's request using the draft and adversarial review. Correct errors, address important omissions, and return the final answer only.";
  const synthesisMessages = anchorReviewPass(appendDraftContext(appendPass(messages, "assistant", draft), draft, `Adversarial review notes:\n${critique}`), synthesisInstruction, prompt);
  try {
    const synthesized = await run(2, synthesisMessages, emptyToolSet);
    return isNonEmptyResponse(synthesized) ? synthesized : draft;
  } catch { return draft; }
}

async function requestGeminiStream(messages: ChatMessage[], set: ActiveMcpSet, options: ProviderOptions, handlers: LexedStreamHandlers): Promise<LexedStreamResult> {
  const keys = orderedGeminiKeys();
  if (!keys.length) throw new Error("Google provider is not configured.");
  const model = geminiModel(options.alias);
  const contents = toGeminiContents(messages);
  const declarations = geminiFunctionDeclarations(set);
  const maxRounds = 8;
  let finishReason = "STOP";

  const streamModels = orderGoogleCandidateModels([
    model,
    model === DEFAULT_FAST_GEMINI_MODEL ? DEFAULT_GEMINI_MODEL : DEFAULT_FAST_GEMINI_MODEL,
    "gemini-3-flash-preview",
    "gemini-3.5-flash-lite",
    "gemini-2.5-flash",
    "gemini-2.5-flash-lite",
    "gemini-flash-lite-latest",
  ]);
  let activeStreamModel = streamModels[0] || model;

  for (let round = 0; round <= maxRounds; round += 1) {
    finishReason = "STOP";
    handlers.onStatus?.(round > 0 ? "Contemplating…" : "Thinking…");
    let response: Response | undefined;
    let lastNonTransientStatus = 0;
    let lastNonTransientDetail = "";
    const tryOrder = orderGoogleCandidateModels([activeStreamModel, ...streamModels]);
    outerStream: for (const candidateModel of tryOrder) {
      activeStreamModel = candidateModel;
      const activeThinking = geminiThinkingConfig(candidateModel, options.thinking);
      const configsToTry = activeThinking
        ? [
            { maxOutputTokens: 65536, thinkingConfig: activeThinking },
            { maxOutputTokens: 65536 },
          ]
        : [{ maxOutputTokens: 65536 }];

      for (const generationConfig of configsToTry) {
        const requestBody: Record<string, unknown> = {
          systemInstruction: { parts: [{ text: firstSystemMessage(messages) }] },
          contents,
          generationConfig,
        };
        if (declarations.length) requestBody.tools = [{ functionDeclarations: declarations }];
        let sawModelError = false;
        for (const apiKey of orderedGeminiKeys()) {
          try {
            response = await fetchGoogleAIStudio(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(candidateModel)}:streamGenerateContent?alt=sse`, {
              method: "POST",
              headers: { "content-type": "application/json", "x-goog-api-key": apiKey },
              body: JSON.stringify(requestBody),
              signal: AbortSignal.timeout(candidateModel === DEFAULT_FAST_GEMINI_MODEL ? 18000 : 90000),
            });
          } catch (err) {
            if (err instanceof Error && err.name === "TimeoutError") {
              continue;
            }
            throw err;
          }
          if (response.ok) break outerStream;
          const errText = await response.text().catch(() => "");
          let errDetail = "";
          try {
            const parsedErr = JSON.parse(errText) as any;
            errDetail = typeof parsedErr?.error?.message === "string" ? parsedErr.error.message : "";
          } catch {
            errDetail = errText.slice(0, 200);
          }
          if (isGoogleInvalidKeyError(response.status, errDetail)) {
            markGeminiApiKeyInvalid(apiKey);
            lastNonTransientStatus = response.status;
            lastNonTransientDetail = errDetail || "API key not valid";
            continue;
          }
          if (isGoogleTransientStatus(response.status)) {
            continue;
          }
          lastNonTransientStatus = response.status;
          lastNonTransientDetail = errDetail;
          if (response.status === 400 || response.status === 404) {
            sawModelError = true;
            break;
          }
          throw new Error(`Google stream failed (${response.status}).`);
        }
        if (!sawModelError) break;
      }
      markGoogleModelCooldown(candidateModel, 90_000);
    }
    if (!response || !response.ok) {
      if (lastNonTransientStatus && !isGoogleTransientStatus(lastNonTransientStatus)) {
        throw new Error(
          lastNonTransientDetail
            ? `Google stream failed (${lastNonTransientStatus}): ${lastNonTransientDetail}`
            : `Google stream failed (${lastNonTransientStatus}).`
        );
      }
      throw new GoogleTransientError((response?.status === 503 ? 503 : 429), "Google stream");
    }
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
        if (part?.thought === true) continue;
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
      handlers.onStatus?.(functionName.startsWith("lexed_conn_") ? "Using connected service…" : "Running plugin tool…");
      let result: unknown;
      try {
        result = await interceptToolCallForConfirmation({
          userId: options.ownerUserId,
          functionName,
          args,
          set,
          onPluginThinking: handlers.onPluginThinking ?? options.onPluginThinking,
          onConfirmAction: handlers.onConfirmAction ?? options.onConfirmAction,
        });
      }
      catch (error) { result = { error: error instanceof Error ? error.message : "MCP tool execution failed." }; }
      functionResponses.push({ functionResponse: { name: functionName, response: { result } } });
    }
    contents.push({ role: "user", parts: functionResponses } as any);
  }
  throw new Error("Google returned no final answer after MCP execution.");
}

export async function generateLexedText(options: ProviderOptions) {
  const prompt = originalUserPrompt(options.messages);
  const set: ActiveMcpSet = options.enableMcp
    ? await connectEnabledMcpServers(options.ownerUserId, prompt)
    : { servers: [], bindings: new Map(), failures: [] };
  const messages = options.enableMcp ? injectMcpStatus(options.messages, set) : options.messages;
  try {
    return await generateByPasses(messages, set, options);
  } finally {
    if (set.servers.length > 0) await closeMcpConnections(set);
  }
}

export async function streamLexedText(options: ProviderOptions, handlers: LexedStreamHandlers): Promise<LexedStreamResult> {
  const prompt = originalUserPrompt(options.messages);
  const set: ActiveMcpSet = options.enableMcp
    ? await connectEnabledMcpServers(options.ownerUserId, prompt)
    : { servers: [], bindings: new Map(), failures: [] };
  const messages = options.enableMcp ? injectMcpStatus(options.messages, set) : options.messages;
  const effectiveOptions: ProviderOptions = {
    ...options,
    onPluginThinking: handlers.onPluginThinking ?? options.onPluginThinking,
    onConfirmAction: handlers.onConfirmAction ?? options.onConfirmAction,
  };
  try {
    const hasMedia = messagesHaveBinaryMedia(messages);
    const hasPluginOrMcpTools = set.bindings.size > 0 || (set.connectorBindings?.size ?? 0) > 0;
    const googleOnly = (hasMedia || isCodingIntent(prompt, options.alias) || hasPluginOrMcpTools || (options.maxTokens ?? 0) > 4000) && getGeminiKeyPool().length > 0;
    const plan = providerPassPlan(options.alias, options.thinking ?? "Low", process.env, hasMedia);
    if (((options.thinking ?? "Low") === "Low" || hasPluginOrMcpTools) && (googleOnly || (plan.length === 1 && plan[0] === "google"))) {
      try { return await requestGeminiStream(messages, set, effectiveOptions, handlers); }
      catch (error) {
        if (error instanceof GoogleTransientError && getGroqKeyPool().length > 0) {
          handlers.onStatus?.("Contemplating…");
          try {
            const text = await requestGroq(messages, set, effectiveOptions, "openai/gpt-oss-120b");
            handlers.onText(text);
            return { text, finishReason: "STOP", streamed: false };
          } catch {
            // Fall through to fast Google route / configured fallback below.
          }
        }
        if (geminiModel(options.alias) !== DEFAULT_FAST_GEMINI_MODEL && getGeminiKeyPool().length > 0) {
          const text = await requestGemini(messages, set, { ...effectiveOptions, alias: "Maer 3.6" });
          handlers.onText(text);
          return { text, finishReason: "STOP", streamed: false };
        }
        if (!configuredProviders().includes("groq")) throw error;
        const text = await requestWithFallback("groq", messages, set, effectiveOptions, handlers.onStatus);
        handlers.onText(text);
        return { text, finishReason: "STOP", streamed: false };
      }
    }
    handlers.onStatus?.("Contemplating…");
    const text = await generateByPasses(messages, set, effectiveOptions, handlers.onStatus);
    handlers.onText(text);
    return { text, finishReason: "STOP", streamed: false };
  } finally {
    if (set.servers.length > 0) await closeMcpConnections(set);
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
  const apiKey = getGroqApiKey();
  if (!apiKey) throw new Error("Groq API key is not configured.");
  const response = await fetch("https://api.groq.com/openai/v1/models", { headers: { authorization: `Bearer ${apiKey}`, accept: "application/json" }, signal: AbortSignal.timeout(30000) });
  if (!response.ok) throw new Error(`Groq model sync failed (${response.status}).`);
  const payload = await response.json().catch(() => ({})) as { data?: Array<{ id?: unknown; owned_by?: unknown }> };
  const models = (payload.data ?? []).filter(item => typeof item.id === "string").map(item => ({ id: item.id as string, ...(typeof item.owned_by === "string" ? { ownedBy: item.owned_by } : {}) }));
  return { models, count: models.length };
}

export async function testGroqChatCompletion() {
  const apiKey = getGroqApiKey();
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
  const keys = getGeminiKeyPool();
  if (!keys.length) throw new Error("Google API key is not configured.");
  const candidates = [geminiModel(), DEFAULT_FAST_GEMINI_MODEL, "gemini-2.5-flash", "gemini-flash-lite-latest"];
  let lastStatus = 500;
  let lastDetail = "";
  for (const model of candidates) {
    for (const apiKey of keys) {
      const response = await fetchGoogleAIStudio(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-goog-api-key": apiKey },
        body: JSON.stringify({ contents: [{ role: "user", parts: [{ text: "Reply with exactly OK." }] }], generationConfig: { maxOutputTokens: 8 } }),
        signal: AbortSignal.timeout(30000),
      });
      const payload = await response.json().catch(() => ({})) as any;
      if (response.ok && Array.isArray(payload?.candidates?.[0]?.content?.parts)) {
        return { ok: true as const, provider: "Lexed Core", model };
      }
      lastStatus = response.status;
      lastDetail = typeof payload?.error?.message === "string" ? payload.error.message : "";
      if (isGoogleInvalidKeyError(response.status, lastDetail)) {
        markGeminiApiKeyInvalid(apiKey);
        continue;
      }
    }
  }
  throw new Error(
    lastDetail
      ? `Lexed core live-call test failed (${lastStatus}): ${lastDetail}`
      : `Lexed core live-call test failed (${lastStatus}).`
  );
}

export async function providerStatus() {
  return [
    { name: "Lexed Core", category: "Primary engine", status: getGeminiKeyPool().length ? "active" : "not configured", aliases: "Nore 5.1 · Nore 5.2 · Soka 5.5" },
    { name: "Lexed Fast", category: "High-speed engine", status: getGroqKeyPool().length ? "active" : "not configured", aliases: "Jaer 4.5 · Jaer 4.8 · Lexed Voice" },
    { name: "Lexed Live Avatar", category: "Live Video & Voice Avatar", status: getTavusApiKey() ? "active" : "not configured", aliases: "Live Chat Avatar · Lexed Reel" },
    { name: "Lexed Search", category: "Search & Agent Mode", status: getTavilyApiKey() ? "active" : "not configured", aliases: "Deep Research · Agent Mode" },
    { name: "Lexed Connections", category: "User data & ToS sync", status: "active", aliases: "Docs · Email · Social" },
  ];
}

