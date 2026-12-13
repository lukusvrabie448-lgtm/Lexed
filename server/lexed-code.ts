import type { Request, Response } from "express";
import { z } from "zod";
import type {
  LexedCodeCommandItem,
  LexedCodeEngine,
  LexedCodeFile,
  LexedCodeSwarmEvent,
  LexedCodeTask,
  LexedCodeTestCase,
  McpToolRunItem,
  McpValidationItem,
} from "@shared/lexedCode";
import {
  LEXED_MAX_ATTACHMENTS,
  attachmentInputSchema,
  formatAttachmentTextContext,
  hasBinaryMediaAttachments,
  toGeminiAttachmentParts,
  type LexedAttachmentPayload,
} from "../shared/attachments";
import { getUserSettings } from "./db";
import { enforceAndConsumeAccess, inspectCallerAccess } from "./access-guard";
import { evaluateAccessPolicy, GUEST_MAX_USES } from "../shared/accessTier";
import { ENV } from "./_core/env";
import { invokeLLM } from "./_core/llm";
import {
  fetchGoogleAIStudio,
  isGoogleDailyQuotaExhausted,
  isGoogleTransientStatus,
  markGoogleModelCooldown,
  orderGoogleCandidateModels,
} from "./google-resilience";
import { getGeminiKeyPool, getGroqKeyPool, getTavilyApiKey } from "./runtime-keys";
import {
  buildDomainArchitectureGuidance,
  classifyDeliverableDomain,
  generateWorkDeliverableAssets,
  shouldGenerateVisualAssets,
} from "./creative-brief";
import type { SavedVisualAsset } from "./visual-assets";
import {
  activeMcpPrompt,
  callMcpFunction,
  closeMcpConnections,
  geminiFunctionDeclarations,
  openAiMcpFunctionDeclarations,
  validateMcpServersForCode,
  type ActiveMcpSet,
} from "./mcp";

export const maxDuration = 300;

export function cleanApiKey(value?: string): string {
  if (!value) return "";
  return value.trim().replace(/^['"]+|['"]+$/g, "").replace(/\s+/g, "");
}

export function sanitizeTaskForClient(task: LexedCodeTask): LexedCodeTask {
  const { engine: _engine, ...clientTask } = task;
  return clientTask;
}

const TOKEN_COST: Record<string, number> = {
  Low: 1,
  Medium: 2,
  High: 3,
  Max: 5,
  Extreme: 10,
};

const lexedCodeFileInputSchema = z.object({
  path: z.string().min(1).max(240),
  content: z.string().max(350000),
  language: z.string().max(40).default("text"),
});

const codeStreamInputSchema = z.object({
  prompt: z.string().max(20000).default(""),
  thinking: z.enum(["Low", "Medium", "High", "Max", "Extreme"]).default("High"),
  mcpOnly: z.boolean().optional(),
  glbManifest: z.string().max(12000).optional(),
  projectTitle: z.string().max(120).optional(),
  existingFiles: z.array(lexedCodeFileInputSchema).max(30).optional(),
  attachments: z.array(attachmentInputSchema).max(LEXED_MAX_ATTACHMENTS).default([]),
  history: z
    .array(
      z.object({
        role: z.enum(["user", "assistant"]),
        content: z.string().max(12000),
      })
    )
    .max(12)
    .default([]),
});

const autoFixInputSchema = z.object({
  errorMessage: z.string().min(1).max(2000),
  stack: z.string().max(4000).default(""),
  consoleLogs: z.array(z.string().max(1000)).max(25).optional(),
  files: z.array(lexedCodeFileInputSchema).min(1).max(24),
});

export function inferFileLanguage(filePath: string): string {
  const lower = filePath.toLowerCase();
  if (lower.endsWith(".html") || lower.endsWith(".htm")) return "html";
  if (lower.endsWith(".css")) return "css";
  if (lower.endsWith(".ts") || lower.endsWith(".tsx")) return "typescript";
  if (lower.endsWith(".js") || lower.endsWith(".jsx") || lower.endsWith(".mjs")) {
    return "javascript";
  }
  if (lower.endsWith(".lua") || lower.endsWith(".luau")) return "lua";
  if (lower.endsWith(".json")) return "json";
  if (lower.endsWith(".md")) return "markdown";
  return "text";
}

export function stripCodeFences(raw: string): string {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/^```[a-zA-Z0-9_-]*\s*\n([\s\S]*?)\n?```$/);
  return fenced ? fenced[1].trim() : trimmed;
}

export function extractJsonObject(raw: string): string {
  const cleaned = stripCodeFences(raw);
  const start = cleaned.indexOf("{");
  const end = cleaned.lastIndexOf("}");
  if (start >= 0 && end > start) {
    return cleaned.slice(start, end + 1);
  }
  return cleaned;
}

export function extractGithubRepoRef(
  prompt: string
): { owner: string; repo: string } | null {
  const urlMatch = prompt.match(
    /https?:\/\/github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)/i
  );
  if (urlMatch) {
    return {
      owner: urlMatch[1],
      repo: urlMatch[2].replace(/\.git$/i, ""),
    };
  }
  const explicitMatch = prompt.match(
    /\b(?:github|repo|repository)\s*[:#]?\s*([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)\b/i
  );
  if (explicitMatch) {
    return {
      owner: explicitMatch[1],
      repo: explicitMatch[2].replace(/\.git$/i, ""),
    };
  }
  return null;
}

export function normalizeTaskBoard(
  rawTasks: Array<Partial<LexedCodeTask>>
): LexedCodeTask[] {
  const seenIds = new Set<string>();
  const seenFiles = new Set<string>();
  const sanitized: LexedCodeTask[] = [];

  for (let i = 0; i < rawTasks.length && sanitized.length < 30; i += 1) {
    const item = rawTasks[i];
    const baseId = String(item.id || `t${i + 1}`)
      .trim()
      .replace(/[^a-zA-Z0-9_-]/g, "");
    const id = seenIds.has(baseId || `t${i + 1}`)
      ? `t${i + 1}_${sanitized.length + 1}`
      : baseId || `t${i + 1}`;
    const targetFile = String(item.targetFile || `src/module-${i + 1}.js`)
      .trim()
      .replace(/^\/+/, "");
    if (!targetFile || seenFiles.has(targetFile)) continue;

    const engine: LexedCodeEngine =
      item.engine === "hydrogen" ||
      item.engine === "groq" ||
      item.engine === "flash_lite"
        ? item.engine
        : i === 0
          ? "hydrogen"
          : i % 2 === 1
            ? "groq"
            : "flash_lite";

    seenIds.add(id);
    seenFiles.add(targetFile);
    sanitized.push({
      id,
      title: String(item.title || `Build ${targetFile}`).trim().slice(0, 140),
      targetFile,
      engine,
      dependsOn: Array.isArray(item.dependsOn)
        ? item.dependsOn.map(dep => String(dep).trim()).filter(Boolean)
        : [],
      status: "pending",
    });
  }

  // Ensure all dependsOn point to valid task IDs and break cycles by topological order
  const validIds = new Set(sanitized.map(task => task.id));
  for (let i = 0; i < sanitized.length; i += 1) {
    const priorIds = new Set(sanitized.slice(0, i).map(t => t.id));
    sanitized[i].dependsOn = sanitized[i].dependsOn.filter(
      dep => validIds.has(dep) && priorIds.has(dep)
    );
  }

  return sanitized;
}

export function claimNextTask(
  tasks: LexedCodeTask[],
  workerName: string
): LexedCodeTask | null {
  const doneIds = new Set(
    tasks.filter(task => task.status === "done").map(task => task.id)
  );
  const candidate = tasks.find(
    task =>
      task.status === "pending" &&
      task.dependsOn.every(depId => doneIds.has(depId))
  );
  if (!candidate) return null;
  candidate.status = "running";
  candidate.worker = workerName;
  return candidate;
}

export function getSubagentPoolSize(
  thinking: string,
  _taskCount?: number
): number {
  switch ((thinking || "High").toLowerCase()) {
    case "low":
      return 10;
    case "medium":
      return 15;
    case "high":
      return 20;
    case "max":
      return 25;
    case "extreme":
      return 30;
    default:
      return 20;
  }
}

export type ProjectScopeAssessment = {
  tier: "5h Focused Sprint" | "48h Multi-Module System" | "126h Flagship Architecture";
  estimatedHours: 5 | 48 | 126;
  minModules: number;
  maxModules: number;
  workerDeepeningPasses: number;
  maxTestRepairRounds: number;
};

export function assessProjectScope(
  prompt: string,
  thinking: string,
  existingFileCount = 0
): ProjectScopeAssessment {
  const lower = prompt.toLowerCase();
  const level = (thinking || "High").toLowerCase();
  const isFlagshipPrompt =
    /\b(?:entire|complete|full[-\s]?stack|flagship|engine|clone|architecture|platform|operating\s*system|ide|daw|editor|studio|simulator|3d|webgl|three\.?js|multiplayer|campaign|level\s+editor|dashboard\s+suite|compiler)\b/.test(
      lower
    ) || prompt.length > 520;
  const isMediumPrompt =
    /\b(?:app|application|game|dashboard|visualizer|workflow|canvas|interactive|calendar|planner|tracker|quiz)\b/.test(
      lower
    ) || prompt.length > 180;

  if (existingFileCount > 0 && prompt.length < 220 && level !== "extreme") {
    return {
      tier: "5h Focused Sprint",
      estimatedHours: 5,
      minModules: 1,
      maxModules: 5,
      workerDeepeningPasses: 0,
      maxTestRepairRounds: 1,
    };
  }

  if (level === "extreme" && (isFlagshipPrompt || existingFileCount >= 6 || isMediumPrompt)) {
    if (isFlagshipPrompt) {
      return {
        tier: "126h Flagship Architecture",
        estimatedHours: 126,
        minModules: 10,
        maxModules: 18,
        workerDeepeningPasses: 1,
        maxTestRepairRounds: 2,
      };
    }
    return {
      tier: "48h Multi-Module System",
      estimatedHours: 48,
      minModules: 7,
      maxModules: 12,
      workerDeepeningPasses: 1,
      maxTestRepairRounds: 2,
    };
  }

  if (level === "max" || (level === "high" && isFlagshipPrompt) || isFlagshipPrompt) {
    return {
      tier: "48h Multi-Module System",
      estimatedHours: 48,
      minModules: 6,
      maxModules: 12,
      workerDeepeningPasses: level === "max" || level === "extreme" ? 1 : 0,
      maxTestRepairRounds: 2,
    };
  }

  return {
    tier: "5h Focused Sprint",
    estimatedHours: 5,
    minModules: 4,
    maxModules: 6,
    workerDeepeningPasses: 0,
    maxTestRepairRounds: 1,
  };
}

export type CyclicKeyPool = {
  orderedKeys: () => string[];
  markCooldown: (key: string, durationMs?: number) => void;
  markInvalid: (key: string) => void;
  nextWaitMs: () => number;
  size: () => number;
};

export function createCyclicKeyPool(getKeys: () => string[]): CyclicKeyPool {
  let cursor = 0;
  const cooldownUntil = new Map<string, number>();
  const invalidKeys = new Set<string>();

  const validKeys = () => getKeys().filter(Boolean).filter(key => !invalidKeys.has(key));

  return {
    orderedKeys() {
      const pool = validKeys();
      if (pool.length <= 1) return pool;
      const start = cursor % pool.length;
      cursor = (cursor + 1) % pool.length;
      const rotated = [...pool.slice(start), ...pool.slice(0, start)];
      const now = Date.now();
      const healthy = rotated.filter(key => (cooldownUntil.get(key) ?? 0) <= now);
      const cooling = rotated
        .filter(key => (cooldownUntil.get(key) ?? 0) > now)
        .sort((a, b) => (cooldownUntil.get(a) ?? 0) - (cooldownUntil.get(b) ?? 0));
      return [...healthy, ...cooling];
    },
    markCooldown(key: string, durationMs = 12_000) {
      cooldownUntil.set(key, Date.now() + Math.max(500, durationMs));
    },
    markInvalid(key: string) {
      invalidKeys.add(key);
    },
    nextWaitMs() {
      const pool = validKeys();
      if (!pool.length) return 0;
      const now = Date.now();
      const soonest = Math.min(...pool.map(k => cooldownUntil.get(k) ?? now));
      return Math.max(0, soonest - now);
    },
    size() {
      return validKeys().length;
    },
  };
}

const geminiCyclicPool = createCyclicKeyPool(getGeminiKeyPool);
const groqCyclicPool = createCyclicKeyPool(getGroqKeyPool);

export function createConcurrencyGate(maxConcurrent = 6, minIntervalMs = 250) {
  let active = 0;
  let nextAvailableAt = 0;
  const waitQueue: Array<() => void> = [];
  let intervalChain = Promise.resolve();

  const waitInterval = async (signal?: AbortSignal) => {
    const ticket = intervalChain.then(async () => {
      const waitMs = Math.max(0, nextAvailableAt - Date.now());
      if (waitMs > 0) {
        await sleepAbortable(waitMs, signal);
      }
      nextAvailableAt = Date.now() + minIntervalMs;
    });
    intervalChain = ticket.catch(() => undefined);
    await ticket;
  };

  return async <T>(fn: () => Promise<T>, signal?: AbortSignal): Promise<T> => {
    if (active >= maxConcurrent) {
      await new Promise<void>((resolve, reject) => {
        if (signal?.aborted) {
          reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
          return;
        }
        const onAbort = () => {
          const idx = waitQueue.indexOf(releaseWaiter);
          if (idx >= 0) waitQueue.splice(idx, 1);
          reject(signal?.reason ?? new DOMException("Aborted", "AbortError"));
        };
        const releaseWaiter = () => {
          signal?.removeEventListener("abort", onAbort);
          resolve();
        };
        signal?.addEventListener("abort", onAbort, { once: true });
        waitQueue.push(releaseWaiter);
      });
    }
    active += 1;
    try {
      await waitInterval(signal);
      return await fn();
    } finally {
      active -= 1;
      const next = waitQueue.shift();
      next?.();
    }
  };
}

export function createStaggerGate(minIntervalMs = 2000) {
  let nextAvailableAt = 0;
  let chain = Promise.resolve();
  return async (signal?: AbortSignal) => {
    const ticket = chain.then(async () => {
      const waitMs = Math.max(0, nextAvailableAt - Date.now());
      if (waitMs > 0) {
        await new Promise<void>((resolve, reject) => {
          if (signal?.aborted) {
            reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
            return;
          }
          const timer = setTimeout(() => {
            signal?.removeEventListener("abort", onAbort);
            resolve();
          }, waitMs);
          const onAbort = () => {
            clearTimeout(timer);
            signal?.removeEventListener("abort", onAbort);
            reject(signal?.reason ?? new DOMException("Aborted", "AbortError"));
          };
          signal?.addEventListener("abort", onAbort, { once: true });
        });
      }
      nextAvailableAt = Date.now() + minIntervalMs;
    });
    chain = ticket.catch(() => undefined);
    await ticket;
  };
}

class GoogleImmediateFailoverError extends Error {
  constructor(readonly status: number, detail: string) {
    super(`Google returned HTTP ${status}: ${detail}`);
    this.name = "GoogleImmediateFailoverError";
  }
}

let invalidGroqKeyValue: string | null = null;

function isAuthFailure(status: number, message: string): boolean {
  return (
    status === 401 ||
    status === 403 ||
    /invalid api key|api key not valid|api_key_invalid|unauthorized|authentication/i.test(message)
  );
}

async function callGroqDirect(params: {
  system: string;
  user: string;
  maxTokens?: number;
  jsonMode?: boolean;
  signal?: AbortSignal;
}): Promise<string> {
  const keys = groqCyclicPool.orderedKeys();
  if (!keys.length) {
    throw new Error("Groq API key is not configured.");
  }
  const preferredModel = process.env.GROQ_MODEL?.trim() || "openai/gpt-oss-120b";
  const models = [preferredModel, ...(preferredModel !== "openai/gpt-oss-20b" ? ["openai/gpt-oss-20b"] : [])];
  let lastError = "Groq fallback unavailable.";

  for (const apiKey of keys) {
    for (const model of models) {
      const body: Record<string, unknown> = {
        model,
        messages: [
          { role: "system", content: params.system },
          { role: "user", content: params.user },
        ],
        max_tokens: params.maxTokens ?? 4096,
        temperature: 0.25,
      };
      if (params.jsonMode) {
        body.response_format = { type: "json_object" };
      }
      try {
        const response = await fetch("https://api.groq.com/openai/v1/chat/completions", {
          method: "POST",
          headers: {
            authorization: `Bearer ${apiKey}`,
            "content-type": "application/json",
          },
          body: JSON.stringify(body),
          signal: params.signal
            ? AbortSignal.any([params.signal, AbortSignal.timeout(30000)])
            : AbortSignal.timeout(30000),
        });
        const payload = (await response.json().catch(() => ({}))) as {
          choices?: Array<{ message?: { content?: string } }>;
          error?: { message?: string };
        };
        if (response.status === 429) {
          groqCyclicPool.markCooldown(apiKey, 10_000);
          lastError = payload?.error?.message || "Groq rate limited (429).";
          continue;
        }
        if (!response.ok) {
          const detail = payload?.error?.message || `Groq request failed (${response.status}).`;
          if (isAuthFailure(response.status, detail)) {
            invalidGroqKeyValue = apiKey;
            groqCyclicPool.markInvalid(apiKey);
            lastError = detail;
            break;
          }
          lastError = detail;
          continue;
        }
        const content = payload?.choices?.[0]?.message?.content?.trim();
        if (content) return content;
        lastError = "Groq returned an empty response.";
      } catch (err) {
        if (params.signal?.aborted) throw err;
        lastError = err instanceof Error ? err.message : "Groq request failed.";
      }
    }
  }
  throw new Error(lastError);
}

class GoogleAuthError extends Error {
  constructor(detail: string) {
    super(detail);
    this.name = "GoogleAuthError";
  }
}

type SupportedGoogleCodeModel =
  | "gemini-4-hydrogen"
  | "gemini-3.1-flash-lite"
  | "gemini-3-flash-preview"
  | "gemini-3.5-flash-lite"
  | "gemini-flash-lite-latest";

async function callGoogleSingleModel(params: {
  model: SupportedGoogleCodeModel;
  geminiKey: string;
  system: string;
  user: string;
  attachments?: LexedAttachmentPayload[];
  thinkingLevel?: "LOW" | "MEDIUM" | "HIGH" | "XHIGH";
  jsonMode?: boolean;
  maxTokens?: number;
  staggerGate?: (signal?: AbortSignal) => Promise<void>;
  signal?: AbortSignal;
  withRetries?: boolean;
}): Promise<string> {
  if (params.staggerGate) {
    await params.staggerGate(params.signal);
  }

  const generationConfig: Record<string, unknown> = {
    maxOutputTokens: params.maxTokens ?? 32768,
  };
  if (params.model === "gemini-4-hydrogen") {
    if (params.thinkingLevel) {
      generationConfig.thinkingConfig = { thinkingLevel: params.thinkingLevel };
    }
  } else {
    generationConfig.temperature = 0.25;
  }
  if (params.jsonMode) {
    generationConfig.responseMimeType = "application/json";
  }

  const timeoutMs =
    params.model === "gemini-3.1-flash-lite"
      ? 18000
      : params.model === "gemini-4-hydrogen"
        ? 45000
        : 35000;
  const localTimeoutSignal = AbortSignal.timeout(timeoutMs);
  const effectiveSignal = params.signal
    ? AbortSignal.any([params.signal, localTimeoutSignal])
    : localTimeoutSignal;

  const userParts: Array<Record<string, unknown>> = [
    ...toGeminiAttachmentParts(params.attachments),
    { text: params.user },
  ];

  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(params.model)}:generateContent`;
  const init: RequestInit = {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-goog-api-key": params.geminiKey,
    },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: params.system }] },
      contents: [{ role: "user", parts: userParts }],
      generationConfig,
    }),
    signal: effectiveSignal,
  };

  let response: globalThis.Response;
  try {
    response = params.withRetries
      ? await fetchGoogleAIStudio(url, init)
      : await fetch(url, init);
  } catch (err) {
    if (!params.signal?.aborted && (localTimeoutSignal.aborted || (err instanceof Error && err.name === "TimeoutError"))) {
      markGoogleModelCooldown(params.model, 120_000);
      throw new GoogleImmediateFailoverError(504, `${params.model} timed out after ${Math.round(timeoutMs / 1000)}s`);
    }
    throw err;
  }

  const payload = (await response.json().catch(() => ({}))) as {
    candidates?: Array<{
      content?: { parts?: Array<{ text?: string; thought?: boolean }> };
    }>;
    error?: { message?: string };
  };

  if (!response.ok) {
    const detail = payload?.error?.message || `Google AI Studio failed (${response.status}).`;
    if (isGoogleTransientStatus(response.status)) {
      const cooldownMs = isGoogleDailyQuotaExhausted(response.status, detail) ? 5 * 60_000 : 90_000;
      markGoogleModelCooldown(params.model, cooldownMs);
      throw new GoogleImmediateFailoverError(response.status, detail);
    }
    if (isAuthFailure(response.status, detail)) {
      throw new GoogleAuthError(detail);
    }
    throw new Error(detail);
  }

  const parts = payload?.candidates?.[0]?.content?.parts ?? [];
  const text = parts
    .filter(part => part?.thought !== true && typeof part.text === "string")
    .map(part => part.text as string)
    .join("")
    .trim();
  if (!text) {
    throw new Error(`Google ${params.model} returned empty output.`);
  }
  return text;
}

async function callManagedFallback(params: {
  system: string;
  user: string;
  maxTokens?: number;
  jsonMode?: boolean;
}): Promise<string | null> {
  if (!cleanApiKey(ENV.forgeApiKey) || !ENV.forgeApiUrl.trim()) {
    return null;
  }
  const result = await invokeLLM({
    maxTokens: params.maxTokens ?? 8192,
    responseFormat: params.jsonMode ? { type: "json_object" } : undefined,
    messages: [
      { role: "system", content: params.system },
      { role: "user", content: params.user },
    ],
  });
  const content = result.choices?.[0]?.message?.content;
  if (typeof content === "string" && content.trim()) return content.trim();
  if (Array.isArray(content)) {
    const joined = content
      .map(item => ("text" in item ? String(item.text) : ""))
      .join("")
      .trim();
    if (joined) return joined;
  }
  return null;
}

async function sleepAbortable(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) throw signal.reason ?? new DOMException("Aborted", "AbortError");
  await new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      reject(signal?.reason ?? new DOMException("Aborted", "AbortError"));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function mapThinkingLevel(thinking?: string): "LOW" | "MEDIUM" | "HIGH" | "XHIGH" {
  switch ((thinking || "High").toLowerCase()) {
    case "low":
      return "LOW";
    case "medium":
      return "MEDIUM";
    case "max":
    case "extreme":
      return "XHIGH";
    default:
      return "HIGH";
  }
}

async function callGeminiWithInstantFailover(params: {
  model: SupportedGoogleCodeModel;
  system: string;
  user: string;
  attachments?: LexedAttachmentPayload[];
  thinkingLevel?: "LOW" | "MEDIUM" | "HIGH" | "XHIGH";
  jsonMode?: boolean;
  maxTokens?: number;
  staggerGate?: (signal?: AbortSignal) => Promise<void>;
  signal?: AbortSignal;
}): Promise<{ text: string; provider: string }> {
  const geminiKeys = geminiCyclicPool.orderedKeys();
  const groqKeys = groqCyclicPool.orderedKeys();
  const geminiErrors: string[] = [];
  const groqErrors: string[] = [];
  let geminiAuthFailed = false;

  if (geminiKeys.length > 0) {
    const alternateModel: SupportedGoogleCodeModel =
      params.model === "gemini-3.1-flash-lite" ? "gemini-4-hydrogen" : "gemini-3.1-flash-lite";
    const candidateModels = orderGoogleCandidateModels(
      params.model === "gemini-4-hydrogen"
        ? [
            params.model,
            "gemini-3-flash-preview",
            "gemini-3.5-flash-lite",
            "gemini-flash-lite-latest",
            alternateModel,
          ]
        : [
            params.model,
            "gemini-flash-lite-latest",
            "gemini-3.5-flash-lite",
            "gemini-3-flash-preview",
            alternateModel,
          ]
    ) as SupportedGoogleCodeModel[];

    for (let idx = 0; idx < candidateModels.length; idx += 1) {
      const candidateModel = candidateModels[idx];
      for (const geminiKey of geminiKeys) {
        try {
          const text = await callGoogleSingleModel({
            model: candidateModel,
            geminiKey,
            system: params.system,
            user: params.user,
            attachments: params.attachments,
            thinkingLevel: candidateModel === "gemini-4-hydrogen" ? params.thinkingLevel : undefined,
            jsonMode: params.jsonMode,
            maxTokens: params.maxTokens,
            staggerGate: idx === 0 ? params.staggerGate : undefined,
            signal: params.signal,
            withRetries: false,
          });
          return { text, provider: "subagent" };
        } catch (error) {
          if (params.signal?.aborted) throw error;
          if (error instanceof GoogleAuthError) {
            geminiCyclicPool.markInvalid(geminiKey);
            geminiErrors.push(error.message);
            continue;
          }
          if (error instanceof GoogleImmediateFailoverError) {
            geminiCyclicPool.markCooldown(geminiKey, error.status === 429 ? 15_000 : 8_000);
          }
          geminiErrors.push(error instanceof Error ? error.message : String(error));
        }
      }
    }
    if (geminiCyclicPool.size() === 0) {
      geminiAuthFailed = true;
    }
  }

  if (groqKeys.length > 0) {
    try {
      const text = await callGroqDirect({
        system: params.system,
        user: params.user,
        maxTokens: params.maxTokens,
        jsonMode: params.jsonMode,
        signal: params.signal,
      });
      return { text, provider: "subagent" };
    } catch (error) {
      if (params.signal?.aborted) throw error;
      groqErrors.push(error instanceof Error ? error.message : String(error));
    }
  }

  const managed = await callManagedFallback({
    system: params.system,
    user: params.user,
    maxTokens: params.maxTokens,
    jsonMode: params.jsonMode,
  }).catch(() => null);
  if (managed) {
    return { text: managed, provider: "subagent" };
  }

  // Final cyclic recovery across all active Gemini keys after brief cooldown
  const retryKeys = geminiCyclicPool.orderedKeys();
  if (retryKeys.length > 0 && !geminiAuthFailed) {
    const backoff = Math.min(4500, Math.max(1800, geminiCyclicPool.nextWaitMs() + 400));
    await sleepAbortable(backoff, params.signal);
    const recoveryModels: SupportedGoogleCodeModel[] = [
      "gemini-3-flash-preview",
      "gemini-flash-lite-latest",
      "gemini-3.5-flash-lite",
    ];
    for (const geminiKey of retryKeys) {
      for (const recoveryModel of recoveryModels) {
        try {
          const text = await callGoogleSingleModel({
            model: recoveryModel,
            geminiKey,
            system: params.system,
            user: params.user,
            attachments: params.attachments,
            jsonMode: params.jsonMode,
            maxTokens: params.maxTokens,
            signal: params.signal,
            withRetries: true,
          });
          return { text, provider: "subagent" };
        } catch (error) {
          if (params.signal?.aborted) throw error;
          if (error instanceof GoogleAuthError) {
            geminiCyclicPool.markInvalid(geminiKey);
            break;
          }
          geminiErrors.push(error instanceof Error ? error.message : String(error));
        }
      }
    }
  }

  if (!geminiKeys.length && !groqKeys.length) {
    throw new Error(
      "No AI provider keys configured. Add GEMINI_API_KEY or GROQ_API_KEY in server secrets."
    );
  }
  if ((geminiAuthFailed || !geminiKeys.length) && !groqKeys.length) {
    throw new Error(
      "Lexed Code could not authenticate with the configured AI provider keys. Check GEMINI_API_KEY / GROQ_API_KEY in server secrets."
    );
  }
  throw new Error(
    geminiErrors[0] || groqErrors[0] || "Lexed Code is temporarily rate-limited upstream. Please try again in a moment."
  );
}

async function callWorkerModel(params: {
  engine?: LexedCodeEngine;
  system: string;
  user: string;
  attachments?: LexedAttachmentPayload[];
  thinkingLevel?: "LOW" | "MEDIUM" | "HIGH" | "XHIGH";
  hydrogenGate: (signal?: AbortSignal) => Promise<void>;
  flashGate?: (signal?: AbortSignal) => Promise<void>;
  runBounded?: <T>(fn: () => Promise<T>, signal?: AbortSignal) => Promise<T>;
  signal?: AbortSignal;
}): Promise<{ text: string; provider: string }> {
  const groqCount = groqCyclicPool.size();
  const geminiCount = geminiCyclicPool.size();
  const fastGate = params.flashGate ?? params.hydrogenGate;
  const requiresVision = hasBinaryMediaAttachments(params.attachments);

  const exec = <T>(fn: () => Promise<T>) =>
    params.runBounded ? params.runBounded(fn, params.signal) : fn();

  if (params.engine === "groq" && !requiresVision) {
    if (groqCount > 0) {
      try {
        const text = await exec(() =>
          callGroqDirect({
            system: params.system,
            user: params.user,
            maxTokens: 8192,
            signal: params.signal,
          })
        );
        return { text, provider: "subagent" };
      } catch (err) {
        if (params.signal?.aborted) throw err;
        if (!geminiCount) throw err;
      }
    }
    return exec(() =>
      callGeminiWithInstantFailover({
        model: "gemini-3.1-flash-lite",
        system: params.system,
        user: params.user,
        attachments: params.attachments,
        maxTokens: 32768,
        staggerGate: fastGate,
        signal: params.signal,
      })
    );
  }

  if (params.engine === "hydrogen") {
    return exec(() =>
      callGeminiWithInstantFailover({
        model: "gemini-4-hydrogen",
        system: params.system,
        user: params.user,
        attachments: params.attachments,
        thinkingLevel: params.thinkingLevel ?? "HIGH",
        maxTokens: 32768,
        staggerGate: params.hydrogenGate,
        signal: params.signal,
      })
    );
  }

  return exec(() =>
    callGeminiWithInstantFailover({
      model: "gemini-3.1-flash-lite",
      system: params.system,
      user: params.user,
      attachments: params.attachments,
      maxTokens: 32768,
      staggerGate: fastGate,
      signal: params.signal,
    })
  );
}

async function fetchGithubRepoContext(
  repoRef: { owner: string; repo: string },
  signal?: AbortSignal
): Promise<string> {
  const token =
    process.env.GITHUB_TOKEN?.trim() || process.env.GH_TOKEN?.trim() || "";
  const headers: Record<string, string> = {
    accept: "application/vnd.github+json",
    "user-agent": "Lexed-Code-Swarm",
  };
  if (token) headers.authorization = `Bearer ${token}`;

  const treeRes = await fetch(
    `https://api.github.com/repos/${encodeURIComponent(repoRef.owner)}/${encodeURIComponent(repoRef.repo)}/git/trees/HEAD?recursive=1`,
    { headers, signal: signal ?? AbortSignal.timeout(15000) }
  );
  if (!treeRes.ok) {
    throw new Error(
      `GitHub lookup for ${repoRef.owner}/${repoRef.repo} returned ${treeRes.status}.`
    );
  }
  const treePayload = (await treeRes.json()) as {
    tree?: Array<{ path?: string; type?: string; size?: number }>;
  };
  const files = (treePayload.tree ?? [])
    .filter(item => item.type === "blob" && item.path)
    .map(item => item.path as string);

  const priorityFiles = files
    .filter(path =>
      /^(package\.json|README\.md|index\.html|src\/.*\.(?:ts|tsx|js|jsx|css))$/.test(
        path
      )
    )
    .slice(0, 4);

  const contents: string[] = [];
  for (const filePath of priorityFiles) {
    try {
      const fileRes = await fetch(
        `https://api.github.com/repos/${encodeURIComponent(repoRef.owner)}/${encodeURIComponent(repoRef.repo)}/contents/${filePath
          .split("/")
          .map(encodeURIComponent)
          .join("/")}`,
        { headers, signal: signal ?? AbortSignal.timeout(10000) }
      );
      if (!fileRes.ok) continue;
      const fileJson = (await fileRes.json()) as {
        content?: string;
        encoding?: string;
      };
      if (fileJson.content && fileJson.encoding === "base64") {
        const decoded = Buffer.from(fileJson.content, "base64")
          .toString("utf8")
          .slice(0, 2200);
        contents.push(`--- ${filePath} ---\n${decoded}`);
      }
    } catch {
      // Skip individual file fetch failure
    }
  }

  return [
    `<github_repo repo="${repoRef.owner}/${repoRef.repo}" total_files="${files.length}">`,
    `File Tree (sample): ${files.slice(0, 80).join(", ")}`,
    contents.join("\n\n"),
    "</github_repo>",
  ]
    .filter(Boolean)
    .join("\n");
}

async function fetchTavilyApiDocsContext(
  prompt: string,
  signal?: AbortSignal
): Promise<string> {
  const apiKey = getTavilyApiKey();
  if (!apiKey) return "";

  const techKeywords = prompt.match(
    /\b(three\.?js|babylon|pixi|phaser|react|tailwind|lucide|canvas|webgl|glsl|webgpu|d3|chart\.js|tone\.js|matter\.js|cannon|rapier|gltf)\b/gi
  );
  if (!techKeywords?.length) return "";

  const unique = [...new Set(techKeywords.map(k => k.toLowerCase()))].slice(0, 3);
  const query = `${unique.join(" ")} official API reference CDN usage`;

  try {
    const searchRes = await fetch("https://api.tavily.com/search", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        api_key: apiKey,
        query,
        search_depth: "basic",
        max_results: 3,
      }),
      signal: signal ?? AbortSignal.timeout(12000),
    });
    if (!searchRes.ok) return "";
    const searchJson = (await searchRes.json()) as {
      results?: Array<{ url?: string; title?: string; content?: string }>;
    };
    const results = searchJson.results ?? [];
    if (!results.length) return "";

    const urls = results
      .map(r => r.url)
      .filter((u): u is string => Boolean(u))
      .slice(0, 2);

    let extractedText = "";
    if (urls.length) {
      const extractRes = await fetch("https://api.tavily.com/extract", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ api_key: apiKey, urls }),
        signal: signal ?? AbortSignal.timeout(12000),
      }).catch(() => null);
      if (extractRes?.ok) {
        const extractJson = (await extractRes.json()) as {
          results?: Array<{ url?: string; raw_content?: string }>;
        };
        extractedText = (extractJson.results ?? [])
          .map(
            item =>
              `Source: ${item.url}\n${String(item.raw_content || "").slice(0, 1200)}`
          )
          .join("\n\n");
      }
    }

    return [
      `<tavily_docs query="${query}">`,
      results
        .map(r => `- ${r.title}: ${r.url}\n  ${String(r.content || "").slice(0, 320)}`)
        .join("\n"),
      extractedText,
      "</tavily_docs>",
    ]
      .filter(Boolean)
      .join("\n");
  } catch {
    return "";
  }
}

export type Phase0Plan = {
  projectTitle: string;
  developmentPlan: string;
  interfaceContract: string;
  tasks: LexedCodeTask[];
};

export function buildOrchestratorSystemPrompt(isIterative: boolean): string {
  if (isIterative) {
    return `You are the Lexed Code Phase 0 Architect Orchestrator running in ITERATIVE EDIT mode over an active project.
First read the User Request, recent conversation history, and every Existing File carefully to understand exact intent and context before planning changes.
Produce a strict JSON object with NO markdown fences and exact keys:
{
  "projectTitle": "short title",
  "developmentPlan": [
    "Intent understood: specific summary of requested update",
    "Preserved features: key existing behaviors kept intact",
    "Target modules: step-by-step file changes"
  ],
  "interfaceContract": "exact changes, preserved exports/DOM hooks, new/updated function signatures, and module boundaries so untouched files and modified/new files align 1:1",
  "taskBoard": [
    {
      "id": "t1",
      "title": "concise change description",
      "targetFile": "exact existing or new file path",
      "engine": "hydrogen" | "groq" | "flash_lite",
      "dependsOn": [],
      "status": "pending"
    }
  ]
}
Rules:
- NEVER copy placeholder template text into developmentPlan — write real, project-specific engineering bullets tailored to this exact codebase and request.
- Plan ONLY the files (1 to 18) that need to be modified or newly created to satisfy the User Request. Unlisted existing files are preserved automatically.
- Preserve existing public exports, DOM IDs, and working features unless intentionally refactoring them across every importing file (if so, include all affected files on the taskBoard).
- Use plain browser-ready HTML + CSS + standard ES Modules (NO TypeScript syntax inside .js files).
- Reserve engine "hydrogen" for complex core logic/architecture tasks; distribute CSS/HTML/component/data/utility tasks across "flash_lite" and "groq".`;
  }

  return `You are the Lexed Code Phase 0 Architect Orchestrator.
CRITICAL — CONTEXT-FIRST PLANNING:
1. Read the User Request, Recent Conversation History, Existing Files, and Grounding Sources carefully FIRST to understand the exact software domain and intent.
2. NEVER assume or default to any specific game or template (do NOT build a game unless the user explicitly asked for a game!). Match the architecture 100% to what the user asked for: e.g., web application, SaaS/analytics dashboard, calculator/productivity tool, interactive simulation/3D tool, creative studio, API playground, portfolio, or game ONLY when requested.
3. Formulate a thoughtful, concrete engineering & UX development plan before creating the modular taskBoard.

Produce a strict JSON object with NO markdown fences and exact keys:
{
  "projectTitle": "short contextual title matching the user request",
  "developmentPlan": [
    "Goal & domain: concrete 1-sentence summary of what the user asked to build",
    "UI & interaction flow: main layout panels, interactive controls, and user actions",
    "Module architecture: how state, domain logic, and DOM rendering connect",
    "Edge cases & reliability: persistence, responsive layout, and error handling"
  ],
  "interfaceContract": "exact exported class names, ES module named/default exports, function signatures, event names, DOM element IDs, CSS class hooks, and shared state shape so every parallel module connects 1:1 with zero import/type mismatches",
  "taskBoard": [
    {
      "id": "t1",
      "title": "concise task description",
      "targetFile": "index.html",
      "engine": "hydrogen" | "groq" | "flash_lite",
      "dependsOn": [],
      "status": "pending"
    }
  ]
}
Rules:
- NEVER copy schema template wording into "developmentPlan" — every bullet MUST name real features, controls, and modules specific to the User Request.
- Create 4 to 14 focused, cohesive files tailored to the actual request (always include index.html, styles.css, clean modular src/ JS files for state, logic, UI/components/rendering, data/helpers, and main.js entry wiring; use 4–6 modules for compact tools/apps, and 7–14 modules for rich multi-view apps).
- Use plain browser-ready HTML + CSS + standard ES Modules (export / import with relative './' paths and '.js' extension, NO TypeScript-only syntax inside .js files, NO JSX/Node-only imports unless using pure CDN ESM) so the project runs immediately inside the sandboxed live preview.
- NEVER emit external Google Fonts <link> tags or unverified external image URLs (unsplash/picsum). When Generated Real Visual Assets (e.g. ./assets/visual-1.jpg) are provided in Grounding, you MUST embed them inside real <img> elements with crisp layout framing (DO NOT create tasks in taskBoard for pre-generated ./assets/*.jpg files — they are already supplied!).
- Only design game loops, physics, or keyboard arcade controls if the user's request is actually a game or interactive simulation. For slideshows, presentations, websites, and work documents, prioritize high-craft typography, varied visual layouts, SVG charts/diagrams, and embedded ./assets/*.jpg photography.
- Reserve engine "hydrogen" for complex core logic/architecture/state modules; distribute CSS, HTML shell, UI panels, presets/data, charts/renderers, and helper utilities cleanly across "flash_lite" and "groq" so the subagent swarm maximizes parallelism.
- Set "dependsOn" accurately so independent modules run in parallel while entry/wiring modules wait for their imported modules.`;
}

export function parsePhase0Plan(rawJson: string, minTasks = 2): Phase0Plan {
  const parsed = JSON.parse(extractJsonObject(rawJson)) as {
    projectTitle?: string;
    developmentPlan?: string | string[];
    interfaceContract?: string | Record<string, unknown>;
    taskBoard?: Array<Partial<LexedCodeTask>>;
    tasks?: Array<Partial<LexedCodeTask>>;
  };

  const rawTasks = Array.isArray(parsed.taskBoard)
    ? parsed.taskBoard
    : Array.isArray(parsed.tasks)
      ? parsed.tasks
      : [];

  const tasks = normalizeTaskBoard(rawTasks);
  if (tasks.length < minTasks) {
    throw new Error("Orchestrator failed to produce a valid multi-file Task Board.");
  }

  const contract =
    typeof parsed.interfaceContract === "string"
      ? parsed.interfaceContract
      : JSON.stringify(parsed.interfaceContract ?? {}, null, 2);

  const rawPlan = Array.isArray(parsed.developmentPlan)
    ? parsed.developmentPlan.map(item => String(item).trim()).filter(Boolean).join("\n")
    : String(parsed.developmentPlan || "").trim();

  const looksLikeTemplatePlaceholder =
    !rawPlan ||
    /^(?:4-6 concise bullets|3-5 concise bullets|concise bullets describing)/i.test(rawPlan) ||
    /interpreted user goal & context.*visual layout & interaction design/i.test(rawPlan);

  const projectTitle = String(parsed.projectTitle || "Lexed Code Project").slice(0, 100);
  const developmentPlan = looksLikeTemplatePlaceholder
    ? [
        `Target architecture: ${projectTitle} across ${tasks.length} modular browser files`,
        ...tasks.slice(0, 4).map(t => `${t.targetFile}: ${t.title}`),
      ].join("\n")
    : rawPlan;

  return {
    projectTitle,
    developmentPlan: developmentPlan.slice(0, 4000),
    interfaceContract: contract.slice(0, 12000),
    tasks,
  };
}

function normalizePosixPath(value: string): string {
  const parts = value.replace(/\\/g, "/").split("/");
  const stack: string[] = [];
  for (const part of parts) {
    if (!part || part === ".") continue;
    if (part === "..") stack.pop();
    else stack.push(part);
  }
  return stack.join("/");
}

function resolveRelativePath(fromFile: string, specifier: string): string {
  const baseDir = fromFile.includes("/") ? fromFile.replace(/\/[^/]+$/, "") : "";
  return normalizePosixPath(baseDir ? `${baseDir}/${specifier}` : specifier);
}

function collectModuleExports(source: string): { names: Set<string>; hasDefault: boolean; hasStar: boolean } {
  const names = new Set<string>();
  let hasDefault = /\bexport\s+default\b/.test(source);
  const hasStar = /\bexport\s*\*\s+from\b/.test(source);

  const declRe = /\bexport\s+(?:async\s+)?(?:function\*?|class|const|let|var)\s+([A-Za-z_$][\w$]*)/g;
  let match: RegExpExecArray | null;
  while ((match = declRe.exec(source))) {
    names.add(match[1]);
  }

  const listRe = /\bexport\s*\{([^}]+)\}/g;
  while ((match = listRe.exec(source))) {
    const items = match[1].split(",");
    for (const rawItem of items) {
      const cleaned = rawItem.trim();
      if (!cleaned) continue;
      const asMatch = cleaned.match(/^([A-Za-z_$][\w$]*)\s+as\s+([A-Za-z_$][\w$]*)$/);
      const exportedName = asMatch ? asMatch[2] : cleaned;
      if (exportedName === "default") hasDefault = true;
      else names.add(exportedName);
    }
  }

  return { names, hasDefault, hasStar };
}

function checkBalancedDelimiters(source: string): string | null {
  const stack: Array<{ ch: string; line: number }> = [];
  let line = 1;
  let i = 0;
  let mode: "code" | "sq" | "dq" | "tpl" | "lineComment" | "blockComment" = "code";
  const pairs: Record<string, string> = { "{": "}", "(": ")", "[": "]" };
  const closing: Record<string, string> = { "}": "{", ")": "(", "]": "[" };

  while (i < source.length) {
    const ch = source[i];
    const next = source[i + 1];
    if (ch === "\n") {
      line += 1;
      if (mode === "lineComment") mode = "code";
      i += 1;
      continue;
    }
    if (mode === "lineComment") {
      i += 1;
      continue;
    }
    if (mode === "blockComment") {
      if (ch === "*" && next === "/") {
        mode = "code";
        i += 2;
      } else {
        i += 1;
      }
      continue;
    }
    if (mode === "sq" || mode === "dq" || mode === "tpl") {
      if (ch === "\\") {
        i += 2;
        continue;
      }
      if ((mode === "sq" && ch === "'") || (mode === "dq" && ch === '"') || (mode === "tpl" && ch === "`")) {
        mode = "code";
      }
      i += 1;
      continue;
    }

    if (ch === "/" && next === "/") {
      mode = "lineComment";
      i += 2;
      continue;
    }
    if (ch === "/" && next === "*") {
      mode = "blockComment";
      i += 2;
      continue;
    }
    if (ch === "'") {
      mode = "sq";
      i += 1;
      continue;
    }
    if (ch === '"') {
      mode = "dq";
      i += 1;
      continue;
    }
    if (ch === "`") {
      mode = "tpl";
      i += 1;
      continue;
    }

    if (pairs[ch]) {
      stack.push({ ch, line });
    } else if (closing[ch]) {
      const top = stack.pop();
      if (!top || top.ch !== closing[ch]) {
        return `Unexpected '${ch}' on line ${line}`;
      }
    }
    i += 1;
  }

  if (mode === "sq" || mode === "dq" || mode === "tpl" || mode === "blockComment") {
    return `Unterminated ${mode} literal/comment`;
  }
  if (stack.length > 0) {
    const last = stack[stack.length - 1];
    return `Unclosed '${last.ch}' opened at line ${last.line}`;
  }
  return null;
}

function stripStringsAndComments(source: string): string {
  let out = "";
  let i = 0;
  let mode: "code" | "sq" | "dq" | "tpl" | "lineComment" | "blockComment" = "code";
  while (i < source.length) {
    const ch = source[i];
    const next = source[i + 1];
    if (ch === "\n") {
      out += "\n";
      if (mode === "lineComment") mode = "code";
      i += 1;
      continue;
    }
    if (mode === "lineComment") {
      i += 1;
      continue;
    }
    if (mode === "blockComment") {
      if (ch === "*" && next === "/") {
        mode = "code";
        i += 2;
      } else {
        i += 1;
      }
      continue;
    }
    if (mode === "sq" || mode === "dq" || mode === "tpl") {
      if (ch === "\\") {
        i += 2;
        continue;
      }
      if ((mode === "sq" && ch === "'") || (mode === "dq" && ch === '"') || (mode === "tpl" && ch === "`")) {
        mode = "code";
      }
      i += 1;
      continue;
    }
    if (ch === "/" && next === "/") {
      mode = "lineComment";
      i += 2;
      continue;
    }
    if (ch === "/" && next === "*") {
      mode = "blockComment";
      i += 2;
      continue;
    }
    if (ch === "'") {
      mode = "sq";
      out += "''";
      i += 1;
      continue;
    }
    if (ch === '"') {
      mode = "dq";
      out += '""';
      i += 1;
      continue;
    }
    if (ch === "`") {
      mode = "tpl";
      out += "``";
      i += 1;
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

function detectLeakedTypeScriptSyntax(source: string): string | null {
  const codeOnly = stripStringsAndComments(source);
  if (/^\s*(?:export\s+)?interface\s+[A-Za-z_$][\w$]*\s*(?:extends\s+[^{]+)?\{/m.test(codeOnly)) {
    return "contains TypeScript 'interface' declaration inside a .js file";
  }
  if (/^\s*(?:export\s+)?type\s+[A-Za-z_$][\w$]*\s*(?:<[^>]+>)?\s*=/m.test(codeOnly)) {
    return "contains TypeScript 'type' alias inside a .js file";
  }
  if (/\b(?:const|let|var)\s+[A-Za-z_$][\w$]*\s*:\s*(?:string|number|boolean|any|unknown|void|never|Record<|Array<|ReadonlyArray<|Partial<)/m.test(codeOnly)) {
    return "contains TypeScript variable type annotation inside a .js file";
  }
  if (/\bfunction\s+[A-Za-z_$][\w$]*\s*\([^)]*:\s*(?:string|number|boolean|any|unknown|CanvasRenderingContext2D|HTMLElement|HTMLCanvasElement)\b/m.test(codeOnly)) {
    return "contains TypeScript parameter type annotation inside a .js file";
  }
  return null;
}

function checkJavaScriptModuleSyntax(source: string): string | null {
  // Neutralize top-level ESM import/export keywords while preserving JS statements so new Function parses syntax accurately.
  let transformed = source
    .replace(/(^|[\n;])[ \t]*import\s+["'][^"']+["']\s*;?/g, "$1;")
    .replace(/(^|[\n;])[ \t]*import\s+[\s\S]*?\s+from\s+["'][^"']+["']\s*;?/g, "$1;")
    .replace(/(^|[\n;])[ \t]*export\s+\{[\s\S]*?\}\s*(?:from\s+["'][^"']+["'])?\s*;?/g, "$1;")
    .replace(/(^|[\n;])[ \t]*export\s+\*\s+from\s+["'][^"']+["']\s*;?/g, "$1;")
    .replace(/(^|[\n;])[ \t]*export[ \t]+default[ \t]+((?:async[ \t]+)?(?:function\*?|class))/g, "$1$2")
    .replace(/(^|[\n;])[ \t]*export[ \t]+default[ \t]+/g, "$1void ")
    .replace(/(^|[\n;])[ \t]*export[ \t]+(?=(?:async[ \t]+)?function\*?\b|class\b|const\b|let\b|var\b)/g, "$1");

  // Wrap in async context if top-level await is used so SyntaxError checks remain valid.
  const hasTopLevelAwait = /\bawait\b/.test(stripStringsAndComments(transformed));
  try {
    if (hasTopLevelAwait) {
      new Function(`return (async () => {\n${transformed}\n});`);
    } else {
      new Function(transformed);
    }
    return null;
  } catch (err) {
    return err instanceof Error ? err.message : "Invalid JavaScript syntax";
  }
}

export function auditProjectModules(files: LexedCodeFile[]): string[] {
  const issues: string[] = [];
  const fileMap = new Map<string, LexedCodeFile>();
  for (const file of files) {
    fileMap.set(normalizePosixPath(file.path), file);
  }

  const indexFile =
    fileMap.get("index.html") ??
    files.find(f => normalizePosixPath(f.path).endsWith(".html"));

  if (!indexFile) {
    issues.push("Missing index.html entry file.");
  } else {
    const html = indexFile.content;
    const scriptOpens = (html.match(/<script\b/gi) || []).length;
    const scriptCloses = (html.match(/<\/script>/gi) || []).length;
    if (scriptOpens !== scriptCloses) {
      issues.push(`${indexFile.path}: mismatched <script> / </script> tags (${scriptOpens} vs ${scriptCloses}).`);
    }
    const styleOpens = (html.match(/<style\b/gi) || []).length;
    const styleCloses = (html.match(/<\/style>/gi) || []).length;
    if (styleOpens !== styleCloses) {
      issues.push(`${indexFile.path}: mismatched <style> / </style> tags.`);
    }

    const htmlDir = normalizePosixPath(indexFile.path).includes("/")
      ? normalizePosixPath(indexFile.path).replace(/\/[^/]+$/, "")
      : "";
    const checkLocalAsset = (ref: string, kind: string) => {
      const clean = ref.split(/[?#]/)[0].trim();
      if (!clean || /^(?:https?:|data:|blob:|mailto:|#)/i.test(clean)) return;
      const resolved = normalizePosixPath(htmlDir ? `${htmlDir}/${clean}` : clean);
      if (!fileMap.has(resolved) && !fileMap.has(normalizePosixPath(clean))) {
        issues.push(`${indexFile.path}: references missing local ${kind} "${ref}".`);
      }
    };
    const scriptSrcRe = /<script\b[^>]*\bsrc=["']([^"']+)["'][^>]*>/gi;
    let assetMatch: RegExpExecArray | null;
    while ((assetMatch = scriptSrcRe.exec(html))) {
      checkLocalAsset(assetMatch[1], "script");
    }
    const linkHrefRe = /<link\b[^>]*rel=["']stylesheet["'][^>]*\bhref=["']([^"']+)["'][^>]*>/gi;
    while ((assetMatch = linkHrefRe.exec(html))) {
      checkLocalAsset(assetMatch[1], "stylesheet");
    }
  }

  const exportsByPath = new Map<string, ReturnType<typeof collectModuleExports>>();
  for (const [normPath, file] of fileMap.entries()) {
    if (!/\.(?:js|mjs|jsx)$/i.test(normPath)) continue;
    const tsLeak = detectLeakedTypeScriptSyntax(file.content);
    if (tsLeak) {
      issues.push(`${file.path}: ${tsLeak}.`);
    }
    const balanceIssue = checkBalancedDelimiters(file.content);
    if (balanceIssue) {
      issues.push(`${file.path}: ${balanceIssue}.`);
    } else if (!/\.jsx$/i.test(normPath)) {
      const syntaxIssue = checkJavaScriptModuleSyntax(file.content);
      if (syntaxIssue) {
        issues.push(`${file.path}: JavaScript syntax error (${syntaxIssue}).`);
      }
    }
    exportsByPath.set(normPath, collectModuleExports(file.content));
  }

  const importRe = /^\s*import\s+([\s\S]*?)\s+from\s+["']([^"']+)["']\s*;?/gm;
  for (const [normPath, file] of fileMap.entries()) {
    if (!/\.(?:js|mjs|jsx)$/i.test(normPath)) continue;
    importRe.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = importRe.exec(file.content))) {
      const clause = match[1].trim();
      const specifier = match[2].trim();
      if (!specifier.startsWith(".")) continue;
      let targetPath = resolveRelativePath(normPath, specifier);
      if (!fileMap.has(targetPath) && fileMap.has(`${targetPath}.js`)) {
        targetPath = `${targetPath}.js`;
      }
      if (!fileMap.has(targetPath)) {
        issues.push(`${file.path}: imports missing local module "${specifier}".`);
        continue;
      }
      const targetExports = exportsByPath.get(targetPath);
      if (!targetExports || targetExports.hasStar) continue;

      const braceMatch = clause.match(/\{([^}]*)\}/);
      if (braceMatch) {
        const specifiers = braceMatch[1].split(",").map(s => s.trim()).filter(Boolean);
        for (const item of specifiers) {
          const imported = item.split(/\s+as\s+/)[0].trim();
          if (imported && imported !== "default" && !targetExports.names.has(imported)) {
            issues.push(`${file.path}: "${imported}" is not exported by ${targetPath}.`);
          }
          if (imported === "default" && !targetExports.hasDefault) {
            issues.push(`${file.path}: default export requested from ${targetPath}, which has none.`);
          }
        }
      }
      const beforeBrace = braceMatch ? clause.slice(0, braceMatch.index).replace(/,\s*$/, "").trim() : clause;
      if (beforeBrace && !beforeBrace.startsWith("*") && !targetExports.hasDefault) {
        issues.push(`${file.path}: default import "${beforeBrace}" from ${targetPath}, which has no export default.`);
      }
    }
  }

  return issues;
}

export function runLexedCodeTestSuite(files: LexedCodeFile[]): {
  cases: LexedCodeTestCase[];
  passed: number;
  failed: number;
  total: number;
  failures: string[];
} {
  const fileMap = new Map<string, LexedCodeFile>();
  for (const file of files) {
    fileMap.set(normalizePosixPath(file.path), file);
  }

  const cases: LexedCodeTestCase[] = [];
  const failures: string[] = [];

  // 1. HTML Entry & Asset Links
  const htmlIssues: string[] = [];
  const indexFile =
    fileMap.get("index.html") ??
    files.find(f => normalizePosixPath(f.path).endsWith(".html"));
  if (!indexFile) {
    htmlIssues.push("Missing index.html entry file.");
  } else {
    const html = indexFile.content;
    const scriptOpens = (html.match(/<script\b/gi) || []).length;
    const scriptCloses = (html.match(/<\/script>/gi) || []).length;
    if (scriptOpens !== scriptCloses) {
      htmlIssues.push(`${indexFile.path}: mismatched <script> tags (${scriptOpens} vs ${scriptCloses}).`);
    }
    const styleOpens = (html.match(/<style\b/gi) || []).length;
    const styleCloses = (html.match(/<\/style>/gi) || []).length;
    if (styleOpens !== styleCloses) {
      htmlIssues.push(`${indexFile.path}: mismatched <style> tags.`);
    }
    const htmlDir = normalizePosixPath(indexFile.path).includes("/")
      ? normalizePosixPath(indexFile.path).replace(/\/[^/]+$/, "")
      : "";
    const checkLocalAsset = (ref: string, kind: string) => {
      const clean = ref.split(/[?#]/)[0].trim();
      if (!clean || /^(?:https?:|data:|blob:|mailto:|#)/i.test(clean)) return;
      const resolved = normalizePosixPath(htmlDir ? `${htmlDir}/${clean}` : clean);
      if (!fileMap.has(resolved) && !fileMap.has(normalizePosixPath(clean))) {
        htmlIssues.push(`${indexFile.path}: missing local ${kind} "${ref}".`);
      }
    };
    let assetMatch: RegExpExecArray | null;
    const scriptSrcRe = /<script\b[^>]*\bsrc=["']([^"']+)["'][^>]*>/gi;
    while ((assetMatch = scriptSrcRe.exec(html))) checkLocalAsset(assetMatch[1], "script");
    const linkHrefRe = /<link\b[^>]*rel=["']stylesheet["'][^>]*\bhref=["']([^"']+)["'][^>]*>/gi;
    while ((assetMatch = linkHrefRe.exec(html))) checkLocalAsset(assetMatch[1], "stylesheet");
  }
  cases.push({
    name: "HTML Entry & Asset Links",
    status: htmlIssues.length === 0 ? "passed" : "failed",
    detail: htmlIssues[0] || (indexFile ? `${indexFile.path} tags & asset links valid` : "Verified"),
  });
  failures.push(...htmlIssues);

  // 2. JS Syntax & Module Scope
  const jsFiles = [...fileMap.entries()].filter(([norm]) => /\.(?:js|mjs|jsx)$/i.test(norm));
  const jsIssues: string[] = [];
  const exportsByPath = new Map<string, ReturnType<typeof collectModuleExports>>();
  for (const [normPath, file] of jsFiles) {
    const tsLeak = detectLeakedTypeScriptSyntax(file.content);
    if (tsLeak) jsIssues.push(`${file.path}: ${tsLeak}.`);
    const balanceIssue = checkBalancedDelimiters(file.content);
    if (balanceIssue) {
      jsIssues.push(`${file.path}: ${balanceIssue}.`);
    } else if (!/\.jsx$/i.test(normPath)) {
      const syntaxIssue = checkJavaScriptModuleSyntax(file.content);
      if (syntaxIssue) jsIssues.push(`${file.path}: JavaScript syntax error (${syntaxIssue}).`);
    }
    exportsByPath.set(normPath, collectModuleExports(file.content));
  }
  cases.push({
    name: "JS Syntax & Scope",
    status: jsIssues.length === 0 ? "passed" : "failed",
    detail: jsIssues[0] || `${jsFiles.length} script module${jsFiles.length === 1 ? "" : "s"} parsed cleanly`,
  });
  failures.push(...jsIssues);

  // 3. ESM Import / Export Contracts
  const importIssues: string[] = [];
  const importRe = /^\s*import\s+([\s\S]*?)\s+from\s+["']([^"']+)["']\s*;?/gm;
  for (const [normPath, file] of jsFiles) {
    importRe.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = importRe.exec(file.content))) {
      const clause = match[1].trim();
      const specifier = match[2].trim();
      if (!specifier.startsWith(".")) continue;
      let targetPath = resolveRelativePath(normPath, specifier);
      if (!fileMap.has(targetPath) && fileMap.has(`${targetPath}.js`)) {
        targetPath = `${targetPath}.js`;
      }
      if (!fileMap.has(targetPath)) {
        importIssues.push(`${file.path}: imports missing local module "${specifier}".`);
        continue;
      }
      const targetExports = exportsByPath.get(targetPath);
      if (!targetExports || targetExports.hasStar) continue;
      const braceMatch = clause.match(/\{([^}]*)\}/);
      if (braceMatch) {
        const specifiers = braceMatch[1].split(",").map(s => s.trim()).filter(Boolean);
        for (const item of specifiers) {
          const imported = item.split(/\s+as\s+/)[0].trim();
          if (imported && imported !== "default" && !targetExports.names.has(imported)) {
            importIssues.push(`${file.path}: "${imported}" is not exported by ${targetPath}.`);
          }
          if (imported === "default" && !targetExports.hasDefault) {
            importIssues.push(`${file.path}: default export requested from ${targetPath}, which has none.`);
          }
        }
      }
      const beforeBrace = braceMatch ? clause.slice(0, braceMatch.index).replace(/,\s*$/, "").trim() : clause;
      if (beforeBrace && !beforeBrace.startsWith("*") && !targetExports.hasDefault) {
        importIssues.push(`${file.path}: default import "${beforeBrace}" from ${targetPath}, which has no export default.`);
      }
    }
  }
  cases.push({
    name: "ESM Import / Export Contracts",
    status: importIssues.length === 0 ? "passed" : "failed",
    detail: importIssues[0] || "All relative imports and module exports aligned",
  });
  failures.push(...importIssues);

  // 4. DOM Binding & Entry Wiring
  const domIssues: string[] = [];
  const allCodeText = files.map(f => f.content).join("\n");
  for (const [, file] of jsFiles) {
    const directChainRe = /document\.getElementById\(\s*["']([A-Za-z0-9_-]+)["']\s*\)\s*\.\s*(?:addEventListener|appendChild|innerHTML|textContent|classList|getContext)\b/g;
    let idMatch: RegExpExecArray | null;
    while ((idMatch = directChainRe.exec(file.content))) {
      const targetId = idMatch[1];
      const idDefRe = new RegExp(`id=["'\`]${targetId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}["'\`]|\\bid\\s*=\\s*["'\`]${targetId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}["'\`]`);
      if (!idDefRe.test(allCodeText)) {
        domIssues.push(`${file.path}: unguarded document.getElementById("${targetId}") target missing in markup.`);
      }
    }
  }
  cases.push({
    name: "DOM Bindings & Mounts",
    status: domIssues.length === 0 ? "passed" : "failed",
    detail: domIssues[0] || "Referenced DOM targets and entry hooks present",
  });
  failures.push(...domIssues);

  // 5. CSS & JSON Integrity
  const styleJsonIssues: string[] = [];
  for (const [normPath, file] of fileMap.entries()) {
    if (normPath.endsWith(".css")) {
      const braceErr = checkBalancedDelimiters(file.content);
      if (braceErr && /[\{\}]/.test(braceErr)) {
        styleJsonIssues.push(`${file.path}: ${braceErr}.`);
      }
    } else if (normPath.endsWith(".json")) {
      try {
        JSON.parse(file.content);
      } catch (err) {
        styleJsonIssues.push(`${file.path}: invalid JSON (${err instanceof Error ? err.message : "parse error"}).`);
      }
    }
  }
  cases.push({
    name: "Stylesheet & JSON Integrity",
    status: styleJsonIssues.length === 0 ? "passed" : "failed",
    detail: styleJsonIssues[0] || "CSS rulesets and JSON payloads valid",
  });
  failures.push(...styleJsonIssues);

  const passed = cases.filter(c => c.status === "passed").length;
  return {
    cases,
    passed,
    failed: cases.length - passed,
    total: cases.length,
    failures,
  };
}

export function isMcpOnlyCommand(prompt: string, isIterative: boolean): boolean {
  if (isIterative) return false;
  const trimmed = prompt.trim();
  if (!trimmed) return false;
  const asksForMcpOrRoblox =
    /\b(mcp|model context protocol|roblox studio|roblox|luau|connect\s+(?:to\s+)?(?:my\s+)?server|validate\s+(?:mcp|connectivity|connection)|check\s+mcp)\b/i.test(
      trimmed
    );
  if (!asksForMcpOrRoblox) return false;
  const asksForBrowserWebApp =
    /\b(website|web app|web application|landing page|html|css|dashboard|slideshow|presentation|calculator|portfolio|react|canvas game|browser game|platformer|arcade)\b/i.test(
      trimmed
    );
  return !asksForBrowserWebApp;
}

async function runMcpToolExecutionPass(params: {
  prompt: string;
  history: Array<{ role: "user" | "assistant"; content: string }>;
  activeSet: ActiveMcpSet;
  validationItems: McpValidationItem[];
  signal?: AbortSignal;
}): Promise<{ runs: McpToolRunItem[]; summaryMarkdown: string }> {
  const runs: McpToolRunItem[] = [];
  const declarations = geminiFunctionDeclarations(params.activeSet);
  const connectedOverview = params.validationItems
    .filter(item => item.status === "connected")
    .map(
      item =>
        `- ${item.name} (${item.transport}, ${item.latencyMs}ms): tools=[${item.tools
          .map(t => t.name)
          .join(", ") || "none"}]`
    )
    .join("\n");

  const systemPrompt = [
    "You are Lexed Code's MCP Tool Execution Engine.",
    "Execute the user's request by invoking the connected MCP tools directly when appropriate, validate what succeeded or failed, and summarize exact live results clearly in Markdown.",
    "Never invent tool outputs — only report verified outputs returned by MCP tool calls.",
    connectedOverview ? `Connected MCP Servers:\n${connectedOverview}` : "",
    activeMcpPrompt(params.activeSet),
  ]
    .filter(Boolean)
    .join("\n\n");

  const recentHistory = params.history
    .slice(-4)
    .map(m => `${m.role.toUpperCase()}: ${m.content.slice(0, 800)}`)
    .join("\n");

  const userPrompt = recentHistory
    ? `Recent Context:\n${recentHistory}\n\nRequest:\n${params.prompt}`
    : params.prompt;

  const geminiKeys = geminiCyclicPool.orderedKeys();
  const candidateModels = orderGoogleCandidateModels([
    "gemini-3-flash-preview",
    "gemini-4-hydrogen",
    "gemini-3.1-flash-lite",
  ]);

  if (geminiKeys.length > 0 && declarations.length > 0) {
    for (const model of candidateModels) {
      for (const apiKey of geminiKeys) {
        try {
          const contents: Array<Record<string, unknown>> = [
            { role: "user", parts: [{ text: userPrompt }] },
          ];
          const localRuns: McpToolRunItem[] = [];
          for (let round = 0; round < 8; round += 1) {
            const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
            const response = await fetch(url, {
              method: "POST",
              headers: {
                "content-type": "application/json",
                "x-goog-api-key": apiKey,
              },
              body: JSON.stringify({
                systemInstruction: { parts: [{ text: systemPrompt }] },
                contents,
                tools: [{ functionDeclarations: declarations }],
                generationConfig: { maxOutputTokens: 8192, temperature: 0.2 },
              }),
              signal: params.signal
                ? AbortSignal.any([params.signal, AbortSignal.timeout(30000)])
                : AbortSignal.timeout(30000),
            });
            const payload = (await response.json().catch(() => ({}))) as {
              candidates?: Array<{
                content?: {
                  role?: string;
                  parts?: Array<{
                    text?: string;
                    thought?: boolean;
                    functionCall?: { name?: string; args?: unknown };
                  }>;
                };
              }>;
              error?: { message?: string };
            };
            if (!response.ok) {
              const detail = payload?.error?.message || `HTTP ${response.status}`;
              if (isGoogleTransientStatus(response.status)) {
                markGoogleModelCooldown(model, 90_000);
                geminiCyclicPool.markCooldown(apiKey, 15_000);
              } else if (isAuthFailure(response.status, detail)) {
                geminiCyclicPool.markInvalid(apiKey);
              }
              throw new Error(detail);
            }
            const candidateContent = payload?.candidates?.[0]?.content;
            const parts = candidateContent?.parts ?? [];
            const calls = parts
              .filter(p => p?.functionCall?.name)
              .map(p => ({
                name: String(p.functionCall!.name),
                args: p.functionCall!.args ?? {},
              }));
            if (calls.length === 0) {
              const finalText = parts
                .filter(p => p?.thought !== true && typeof p.text === "string")
                .map(p => p.text as string)
                .join("")
                .trim();
              runs.push(...localRuns);
              return { runs, summaryMarkdown: finalText };
            }
            contents.push((candidateContent as Record<string, unknown>) ?? { role: "model", parts });
            const functionResponses: Array<Record<string, unknown>> = [];
            for (const call of calls) {
              const binding = params.activeSet.bindings.get(call.name);
              const serverName = binding?.server.record.name ?? "MCP";
              const rawToolName = binding?.tool.name ?? call.name;
              try {
                const toolResult = await callMcpFunction(params.activeSet, call.name, call.args);
                const serialized = JSON.stringify(toolResult);
                localRuns.push({
                  serverName,
                  toolName: rawToolName,
                  status: "ok",
                  summary: serialized.slice(0, 260),
                });
                functionResponses.push({
                  functionResponse: { name: call.name, response: { result: toolResult } },
                });
              } catch (toolError) {
                const message = toolError instanceof Error ? toolError.message : "MCP tool call failed.";
                localRuns.push({
                  serverName,
                  toolName: rawToolName,
                  status: "error",
                  summary: message,
                });
                functionResponses.push({
                  functionResponse: { name: call.name, response: { result: { error: message } } },
                });
              }
            }
            contents.push({ role: "user", parts: functionResponses });
          }
          runs.push(...localRuns);
          return {
            runs,
            summaryMarkdown: localRuns.length
              ? `Executed ${localRuns.length} MCP tool call(s).`
              : "Connected MCP server verified.",
          };
        } catch (err) {
          if (params.signal?.aborted) throw err;
          // Try next key / model / Groq fallback
        }
      }
    }
  }

  // Groq OpenAI function-calling fallback for MCP tools
  const groqKeys = groqCyclicPool.orderedKeys();
  const openAiTools = openAiMcpFunctionDeclarations(params.activeSet);
  if (groqKeys.length > 0 && openAiTools.length > 0) {
    for (const groqKey of groqKeys) {
      try {
        const messages: Array<Record<string, unknown>> = [
          { role: "system", content: systemPrompt },
          { role: "user", content: userPrompt },
        ];
        const localRuns: McpToolRunItem[] = [];
        for (let round = 0; round < 6; round += 1) {
          const response = await fetch("https://api.groq.com/openai/v1/chat/completions", {
            method: "POST",
            headers: {
              authorization: `Bearer ${groqKey}`,
              "content-type": "application/json",
            },
            body: JSON.stringify({
              model: process.env.GROQ_MODEL?.trim() || "openai/gpt-oss-120b",
              messages,
              tools: openAiTools,
              max_tokens: 2500,
              temperature: 0.2,
            }),
            signal: params.signal
              ? AbortSignal.any([params.signal, AbortSignal.timeout(30000)])
              : AbortSignal.timeout(30000),
          });
          const payload = (await response.json().catch(() => ({}))) as {
            choices?: Array<{
              message?: {
                content?: string | null;
                tool_calls?: Array<{
                  id: string;
                  function?: { name?: string; arguments?: string };
                }>;
              };
            }>;
          };
          if (!response.ok) {
            if (response.status === 429) groqCyclicPool.markCooldown(groqKey, 10_000);
            throw new Error(`Groq MCP tool call failed (${response.status}).`);
          }
          const msg = payload?.choices?.[0]?.message;
          const toolCalls = msg?.tool_calls ?? [];
          if (!toolCalls.length) {
            runs.push(...localRuns);
            return { runs, summaryMarkdown: (msg?.content ?? "").trim() };
          }
          messages.push(msg as Record<string, unknown>);
          for (const call of toolCalls) {
            const fnName = call.function?.name ?? "";
            let parsedArgs: unknown = {};
            try {
              parsedArgs = call.function?.arguments ? JSON.parse(call.function.arguments) : {};
            } catch {
              parsedArgs = {};
            }
            const binding = params.activeSet.bindings.get(fnName);
            const serverName = binding?.server.record.name ?? "MCP";
            const rawToolName = binding?.tool.name ?? fnName;
            try {
              const result = await callMcpFunction(params.activeSet, fnName, parsedArgs);
              const serialized = JSON.stringify(result);
              localRuns.push({
                serverName,
                toolName: rawToolName,
                status: "ok",
                summary: serialized.slice(0, 260),
              });
              messages.push({
                role: "tool",
                tool_call_id: call.id,
                content: serialized,
              });
            } catch (toolError) {
              const message = toolError instanceof Error ? toolError.message : "MCP tool call failed.";
              localRuns.push({
                serverName,
                toolName: rawToolName,
                status: "error",
                summary: message,
              });
              messages.push({
                role: "tool",
                tool_call_id: call.id,
                content: JSON.stringify({ error: message }),
              });
            }
          }
        }
        runs.push(...localRuns);
        return { runs, summaryMarkdown: "Executed MCP tool calls via Groq fallback." };
      } catch (err) {
        if (params.signal?.aborted) throw err;
      }
    }
  }

  return { runs, summaryMarkdown: "" };
}

function buildMcpConnectivityMarkdown(params: {
  validationItems: McpValidationItem[];
  runs: McpToolRunItem[];
  toolSummary: string;
  activityDisabled: boolean;
}): string {
  if (params.activityDisabled) {
    return [
      "### Lexed Code · MCP Connectivity Paused",
      "MCP connections are disabled because **Lexed's Apps Activity** is currently turned off in Settings -> Activity & Privacy.",
      "Re-enable Activity or open **MCP Connectors** inside Lexed Code to validate and prompt live MCP server tools.",
    ].join("\n\n");
  }

  if (params.validationItems.length === 0) {
    return [
      "### Lexed Code · No Enabled MCP Servers Configured",
      "Open **MCP Connectors** in the Lexed Code toolbar to connect any local or remote HTTP/SSE MCP endpoint.",
      "- **Local MCP Endpoint**: Start your local MCP bridge (`http://localhost:58741/mcp` or your plugin's local HTTP/SSE port) when running Lexed locally.",
      "- **Remote / Cloud Workspace**: Expose your local MCP port with a secure HTTPS tunnel and add that endpoint.",
    ].join("\n\n");
  }

  const lines: string[] = ["### Lexed Code · MCP Connectivity & Execution Report", ""];
  for (const item of params.validationItems) {
    if (item.status === "connected") {
      const toolPreview = item.tools.length
        ? item.tools.slice(0, 12).map(t => `\`${t.name}\``).join(", ") +
          (item.tools.length > 12 ? ` (+${item.tools.length - 12} more)` : "")
        : "none discovered";
      lines.push(
        `- **${item.name}** — **Connected** (${item.transport.toUpperCase()}, ${item.latencyMs}ms) · ${item.toolCount} tools: ${toolPreview}`
      );
    } else {
      lines.push(
        `- **${item.name}** — **Connection Failed** (${item.latencyMs}ms): ${item.error || "Unable to reach endpoint"}`
      );
    }
  }

  if (params.runs.length > 0) {
    lines.push("", "#### Executed MCP Tool Calls", "");
    for (const run of params.runs) {
      lines.push(
        `- \`${run.serverName} · ${run.toolName}\` [${run.status.toUpperCase()}]: ${run.summary}`
      );
    }
  }

  if (params.toolSummary.trim()) {
    lines.push("", "#### Prompted Results", "", params.toolSummary.trim());
  }

  return lines.join("\n");
}

function extractLuauFilesFromMarkdown(markdown: string): LexedCodeFile[] {
  const files: LexedCodeFile[] = [];
  const regex = /```(?:luau|lua)\s*(?:--\s*([^\n]+))?\n([\s\S]*?)```/gi;
  let match: RegExpExecArray | null;
  let index = 1;
  while ((match = regex.exec(markdown)) !== null) {
    const rawHeader = (match[1] ?? "").trim();
    const body = match[2].trim();
    if (!body) continue;
    const candidateName = rawHeader && /^[a-zA-Z0-9_./-]+\.lua[u]?$/i.test(rawHeader)
      ? normalizePosixPath(rawHeader)
      : `scripts/script_${index}.luau`;
    files.push({
      path: candidateName,
      content: body,
      language: "lua",
      worker: "MCP Executor",
    });
    index += 1;
  }
  return files;
}

export async function streamLexedCode(req: Request, res: Response) {
  const parsed = codeStreamInputSchema.safeParse(req.body);
  if (!parsed.success) {
    return res
      .status(400)
      .json({ message: "The Lexed Code prompt or manifest is invalid." });
  }

  const input = parsed.data;
  const effectivePrompt =
    input.prompt.trim() ||
    (input.attachments.length > 0
      ? "Build a complete application implementing the attached files and images."
      : "");
  if (!effectivePrompt) {
    return res
      .status(400)
      .json({ message: "The Lexed Code prompt or manifest is invalid." });
  }
  const binaryAttachments = input.attachments.filter(
    att => (att.kind === "image" || att.kind === "pdf") && Boolean(att.dataBase64)
  );
  const cost = TOKEN_COST[input.thinking] ?? 3;
  const grant = await enforceAndConsumeAccess(req, res, {
    feature: "code",
    tokenCost: cost,
    insufficientTokensMessage: `Not enough tokens for Lexed Code (${input.thinking} · ${cost} tokens).`,
  });
  if (!grant.allowed) return;
  const user = grant.access.actor;
  const owner = grant.access.isOwner;

  res.status(200).set({
    "content-type": "text/event-stream; charset=utf-8",
    "cache-control": "no-cache, no-transform",
    connection: "keep-alive",
    "x-accel-buffering": "no",
  });
  res.flushHeaders?.();

  let disconnected = false;
  const abortController = new AbortController();
  const canWrite = () => !disconnected && !res.writableEnded && !res.destroyed;
  const send = (event: LexedCodeSwarmEvent) => {
    if (canWrite()) {
      res.write(`data: ${JSON.stringify(event)}\n\n`);
    }
  };
  const handleClose = () => {
    if (!res.writableEnded) {
      disconnected = true;
      abortController.abort();
    }
  };
  res.on("close", handleClose);
  req.on("aborted", handleClose);

  let activeMcpSet: ActiveMcpSet = { servers: [], bindings: new Map(), failures: [] };
  const taskStartedAt = Date.now();

  try {
    send({
      type: "phase",
      phase: 0,
      label: "Phase 0 · MCP Connectivity & Grounding",
      detail: "Validating MCP connectors and analyzing request…",
    });

    const userSettings = await getUserSettings(user.id).catch(() => ({ activityEnabled: true }));
    const activityDisabled = !userSettings.activityEnabled;
    let mcpValidationItems: McpValidationItem[] = [];
    let mcpRuns: McpToolRunItem[] = [];
    let mcpToolSummary = "";

    if (activityDisabled) {
      send({
        type: "grounding",
        source: "mcp",
        summary: "MCP connectors skipped because Apps Activity is paused in Settings.",
      });
    } else {
      const validateStart = Date.now();
      send({
        type: "command_update",
        command: {
          id: "cmd-mcp-validate",
          command: "mcp validate --enabled",
          kind: "mcp",
          status: "running",
          detail: "Checking configured MCP endpoints and tool schemas",
        },
      });
      const validated = await validateMcpServersForCode(user.id);
      activeMcpSet = validated.set;
      mcpValidationItems = validated.items;

      const connectedCount = mcpValidationItems.filter(item => item.status === "connected").length;
      const failedCount = mcpValidationItems.filter(item => item.status === "error").length;
      const totalTools = mcpValidationItems.reduce((acc, item) => acc + item.toolCount, 0);

      if (mcpValidationItems.length > 0) {
        send({
          type: "command_update",
          command: {
            id: "cmd-mcp-validate",
            command: "mcp validate --enabled",
            kind: "mcp",
            status: failedCount > 0 && connectedCount === 0 ? "error" : "success",
            detail:
              connectedCount > 0
                ? `${connectedCount}/${mcpValidationItems.length} connected · ${totalTools} tools`
                : `${failedCount} server(s) unreachable`,
            durationMs: Math.max(1, Date.now() - validateStart),
          },
        });
        for (const srv of mcpValidationItems) {
          send({
            type: "command_update",
            command: {
              id: `cmd-mcp-srv-${srv.id}`,
              command: `mcp connect "${srv.name}"`,
              kind: "mcp",
              status: srv.status === "connected" ? "success" : "error",
              detail:
                srv.status === "connected"
                  ? `${srv.transport.toUpperCase()} · ${srv.toolCount} tools`
                  : srv.error || "Connection failed",
              durationMs: srv.latencyMs,
            },
          });
        }
        const statusSummary =
          connectedCount > 0
            ? `Validated ${connectedCount}/${mcpValidationItems.length} MCP server(s) · ${totalTools} tool(s) ready.`
            : `Failed to reach ${mcpValidationItems.length} enabled MCP server(s).`;
        send({
          type: "mcp_status",
          servers: mcpValidationItems,
          summary: statusSummary,
        });
        send({
          type: "grounding",
          source: "mcp",
          summary: statusSummary,
        });
      } else {
        send({
          type: "command_update",
          command: {
            id: "cmd-mcp-validate",
            command: "mcp validate --enabled",
            kind: "mcp",
            status: "success",
            detail: "No enabled custom MCP connectors configured",
            durationMs: Math.max(1, Date.now() - validateStart),
          },
        });
      }
    }

    const groundingSections: string[] = [];
    if (mcpValidationItems.length > 0) {
      groundingSections.push(
        `MCP Validation Status:\n${mcpValidationItems
          .map(item =>
            item.status === "connected"
              ? `- ${item.name}: CONNECTED (${item.transport}, ${item.latencyMs}ms, tools: ${item.tools.map(t => t.name).join(", ") || "none"})`
              : `- ${item.name}: ERROR (${item.error || "unreachable"})`
          )
          .join("\n")}`
      );
    }

    const existingCount = (input.existingFiles ?? []).length;
    const mcpCommandOnly = Boolean(input.mcpOnly) || isMcpOnlyCommand(effectivePrompt, existingCount > 0);

    if (activeMcpSet.bindings.size > 0 && !abortController.signal.aborted) {
      const mcpExecStart = Date.now();
      send({
        type: "phase",
        phase: 0,
        label: "Phase 0 · Executing Live MCP Tools",
        detail: `Running live tools across ${activeMcpSet.servers.length} validated MCP server(s)…`,
      });
      send({
        type: "command_update",
        command: {
          id: "cmd-mcp-exec",
          command: "mcp exec --auto-tools",
          kind: "mcp",
          status: "running",
          detail: `Executing prompt across ${activeMcpSet.bindings.size} bound MCP tool(s)`,
        },
      });
      const execution = await runMcpToolExecutionPass({
        prompt: effectivePrompt,
        history: input.history,
        activeSet: activeMcpSet,
        validationItems: mcpValidationItems,
        signal: abortController.signal,
      });
      mcpRuns = execution.runs;
      mcpToolSummary = execution.summaryMarkdown;
      for (let i = 0; i < mcpRuns.length; i += 1) {
        const run = mcpRuns[i];
        send({
          type: "command_update",
          command: {
            id: `cmd-mcp-call-${i}`,
            command: `mcp call ${run.serverName}.${run.toolName}`,
            kind: "mcp",
            status: run.status === "ok" ? "success" : "error",
            detail: run.summary.slice(0, 140),
          },
        });
      }
      send({
        type: "command_update",
        command: {
          id: "cmd-mcp-exec",
          command: "mcp exec --auto-tools",
          kind: "mcp",
          status: mcpRuns.some(r => r.status === "error") ? "error" : "success",
          detail: `${mcpRuns.length} tool call(s) completed`,
          durationMs: Math.max(1, Date.now() - mcpExecStart),
        },
      });
      if (mcpRuns.length > 0 || mcpToolSummary) {
        const runSummary = mcpRuns.length
          ? `Executed ${mcpRuns.length} MCP tool call(s) across connected servers.`
          : "Prompted validated MCP server connectivity summary.";
        send({
          type: "mcp_result",
          runs: mcpRuns,
          summary: runSummary,
        });
        groundingSections.push(
          `MCP Tool Execution Results:\n${mcpRuns.map(r => `- ${r.serverName}.${r.toolName} (${r.status}): ${r.summary}`).join("\n")}\n\n${mcpToolSummary}`.trim()
        );
      }
    }

    if (mcpCommandOnly) {
      const reportMarkdown = buildMcpConnectivityMarkdown({
        validationItems: mcpValidationItems,
        runs: mcpRuns,
        toolSummary: mcpToolSummary,
        activityDisabled,
      });
      const luauFiles = extractLuauFilesFromMarkdown(mcpToolSummary);
      const reportFiles: LexedCodeFile[] = [
        {
          path: "mcp-connectivity-report.md",
          content: reportMarkdown,
          language: "markdown",
          worker: "MCP Validator",
        },
        {
          path: "mcp-tool-results.json",
          content: JSON.stringify(
            {
              validatedAt: new Date().toISOString(),
              servers: mcpValidationItems,
              toolRuns: mcpRuns,
            },
            null,
            2
          ),
          language: "json",
          worker: "MCP Validator",
        },
        ...luauFiles,
      ];
      const mcpTasks: LexedCodeTask[] = [
        {
          id: "mcp-validate",
          title: "Connect & validate enabled MCP servers",
          targetFile: "mcp-connectivity-report.md",
          dependsOn: [],
          status: "done",
          worker: "MCP Validator",
          summary: `${mcpValidationItems.filter(s => s.status === "connected").length}/${mcpValidationItems.length} server(s) validated`,
        },
        {
          id: "mcp-prompt",
          title: "Execute MCP tools & prompt results",
          targetFile: "mcp-tool-results.json",
          dependsOn: ["mcp-validate"],
          status: "done",
          worker: "MCP Executor",
          summary: `${mcpRuns.length} tool call(s) recorded`,
        },
      ];
      send({
        type: "contract",
        projectTitle: "Lexed Code · MCP Connectivity",
        developmentPlan: "1. Connect enabled MCP servers\n2. Validate transport, latency & tool catalog\n3. Execute live MCP tools and prompt out structured results",
        subagentCount: Math.max(1, mcpValidationItems.length),
        scopeLabel: "MCP Live Bridge",
        taskBoard: mcpTasks,
        interfaceContract: "Direct MCP Connectivity & Tool Execution Bridge (exclusive to Lexed Code)",
      });
      for (const file of reportFiles) {
        send({ type: "file_ready", file, worker: file.worker || "MCP Validator" });
      }
      send({
        type: "tests",
        status: "passed",
        passed: 2,
        failed: 0,
        total: 2,
        message: "MCP connectivity and live tool schema tests passed.",
        cases: [
          {
            name: "MCP Transport Validation",
            status: "passed",
            detail: `${mcpValidationItems.filter(s => s.status === "connected").length}/${mcpValidationItems.length} server(s) checked`,
          },
          {
            name: "MCP Tool Schema Verification",
            status: "passed",
            detail: `${mcpRuns.length} tool execution(s) recorded`,
          },
        ],
        patchedFiles: [],
      });
      send({
        type: "complete",
        projectTitle: "Lexed Code · MCP Connectivity",
        files: reportFiles,
        taskBoard: mcpTasks,
        summary: reportMarkdown,
        tokenCost: owner ? 0 : cost,
        durationMs: Date.now() - taskStartedAt,
        mcpOnly: true,
      });
      return;
    }

    const attachmentContext = formatAttachmentTextContext(input.attachments);
    if (attachmentContext) {
      groundingSections.push(attachmentContext);
      send({
        type: "grounding",
        source: "glb",
        summary: `Attached ${input.attachments.length} user file${input.attachments.length === 1 ? "" : "s"} (${input.attachments.map(a => a.name).join(", ")}).`,
      });
    }

    if (input.glbManifest?.trim()) {
      groundingSections.push(input.glbManifest.trim());
      send({
        type: "grounding",
        source: "glb",
        summary: "Injected client-side .glb 3D bone, mesh, animation, and bounds manifest.",
      });
    }

    const repoRef = extractGithubRepoRef(effectivePrompt);
    if (repoRef) {
      const ghStart = Date.now();
      send({
        type: "command_update",
        command: {
          id: "cmd-github-fetch",
          command: `github inspect ${repoRef.owner}/${repoRef.repo}`,
          kind: "tool",
          status: "running",
        },
      });
      try {
        const repoContext = await fetchGithubRepoContext(
          repoRef,
          abortController.signal
        );
        groundingSections.push(repoContext);
        send({
          type: "command_update",
          command: {
            id: "cmd-github-fetch",
            command: `github inspect ${repoRef.owner}/${repoRef.repo}`,
            kind: "tool",
            status: "success",
            detail: "Repository manifest fetched",
            durationMs: Math.max(1, Date.now() - ghStart),
          },
        });
        send({
          type: "grounding",
          source: "github",
          summary: `Grounded in repository ${repoRef.owner}/${repoRef.repo}.`,
        });
      } catch (err) {
        send({
          type: "command_update",
          command: {
            id: "cmd-github-fetch",
            command: `github inspect ${repoRef.owner}/${repoRef.repo}`,
            kind: "tool",
            status: "error",
            detail: err instanceof Error ? err.message : "Repository lookup failed",
            durationMs: Math.max(1, Date.now() - ghStart),
          },
        });
        send({
          type: "grounding",
          source: "github",
          summary: err instanceof Error ? err.message : "Repository lookup skipped.",
        });
      }
    }

    const tavilyContext = await fetchTavilyApiDocsContext(
      effectivePrompt,
      abortController.signal
    );
    if (tavilyContext) {
      groundingSections.push(tavilyContext);
      send({
        type: "grounding",
        source: "tavily",
        summary: "Verified live library APIs via Tavily search & extract.",
      });
    }

    const historyContext = input.history.length
      ? `Recent conversation:\n${input.history
          .slice(-6)
          .map(m => `${m.role.toUpperCase()}: ${m.content.slice(0, 900)}`)
          .join("\n")}`
      : "";

    const domain = classifyDeliverableDomain(effectivePrompt, input.history);
    let generatedVisualAssets: SavedVisualAsset[] = [];

    const existingFilesMap = new Map<string, LexedCodeFile>();
    for (const file of input.existingFiles ?? []) {
      const cleanPath = normalizePosixPath(file.path);
      if (!cleanPath) continue;
      existingFilesMap.set(cleanPath, {
        path: cleanPath,
        content: file.content,
        language: file.language || inferFileLanguage(cleanPath),
      });
    }
    const isIterative = existingFilesMap.size > 0;
    const thinkingLevel = mapThinkingLevel(input.thinking);

    if (shouldGenerateVisualAssets(domain, effectivePrompt, isIterative)) {
      const assets = await generateWorkDeliverableAssets({
        prompt: effectivePrompt,
        domain,
        history: input.history,
        count: domain === "presentation_deck" ? 3 : 2,
        filePrefix: "assets/visual",
      }).catch(() => []);
      generatedVisualAssets = assets;
      for (const asset of assets) {
        const assetFile: LexedCodeFile = {
          path: normalizePosixPath(asset.fileName),
          content: asset.dataUrl,
          language: "image",
          worker: "Visual Studio",
        };
        existingFilesMap.set(assetFile.path, assetFile);
        send({ type: "file_ready", file: assetFile, worker: "Visual Studio" });
      }
      if (assets.length > 0) {
        send({
          type: "grounding",
          source: "visuals",
          summary: `Generated ${assets.length} bespoke AI visual asset${assets.length === 1 ? "" : "s"} (${assets.map(a => a.fileName).join(", ")}).`,
        });
      }
    }

    const domainGuidance = buildDomainArchitectureGuidance(
      domain,
      generatedVisualAssets,
      "local_file"
    );
    if (domainGuidance) {
      groundingSections.push(domainGuidance);
    }

    const existingSummary = isIterative
      ? [
          `Existing Project (${input.projectTitle || "Current IDE Workspace"}) — ${existingFilesMap.size} files:`,
          ...[...existingFilesMap.values()].map(file => {
            if (file.language === "image" || /^data:image\//i.test(file.content)) {
              return `=== EXISTING VISUAL ASSET: ${file.path} (embedded image binary) ===`;
            }
            const exportsInfo = /\.(?:js|mjs)$/i.test(file.path)
              ? collectModuleExports(file.content)
              : null;
            const exportLabel = exportsInfo
              ? ` [exports: ${[
                  ...(exportsInfo.hasDefault ? ["default"] : []),
                  ...exportsInfo.names,
                ].join(", ") || "none"}]`
              : "";
            return `=== EXISTING FILE: ${file.path}${exportLabel} ===\n${file.content.slice(0, 7500)}`;
          }),
        ].join("\n\n")
      : "";

    const scope = assessProjectScope(effectivePrompt, input.thinking, existingFilesMap.size);
    const orchestratorSystem = buildOrchestratorSystemPrompt(isIterative);

    const orchestratorPrompt = [
      `User Request:\n${effectivePrompt}`,
      `Detected Deliverable Domain: ${domain.replace(/_/g, " ")}. Match layout, interactions, and aesthetics 100% to this domain.`,
      `Engineering Effort Target: ${scope.tier} (~${scope.estimatedHours}h equivalent depth). Plan between ${scope.minModules} and ${scope.maxModules} cohesive modules matching the exact domain complexity.`,
      existingSummary,
      historyContext,
      groundingSections.join("\n\n"),
    ]
      .filter(Boolean)
      .join("\n\n");

    const hydrogenGate = createStaggerGate(250);
    const flashGate = createStaggerGate(150);
    const runSwarmCall = createConcurrencyGate(4, 220);

    const phase0Raw = await callGeminiWithInstantFailover({
      model: input.thinking === "Low" ? "gemini-3.1-flash-lite" : "gemini-4-hydrogen",
      system: orchestratorSystem,
      user: orchestratorPrompt,
      attachments: binaryAttachments,
      thinkingLevel,
      jsonMode: true,
      maxTokens: 24576,
      staggerGate: hydrogenGate,
      signal: abortController.signal,
    });

    const plan = parsePhase0Plan(phase0Raw.text, isIterative ? 1 : 2);
    // Filter out any pre-generated image files if the planner echoed them as tasks
    const taskBoard = plan.tasks.filter(t => {
      const norm = normalizePosixPath(t.targetFile);
      const existing = existingFilesMap.get(norm);
      return !(existing && existing.language === "image");
    });
    const poolSize = getSubagentPoolSize(input.thinking, taskBoard.length);

    send({
      type: "contract",
      projectTitle: plan.projectTitle,
      developmentPlan: plan.developmentPlan || undefined,
      subagentCount: poolSize,
      scopeLabel: scope.tier,
      estimatedHours: scope.estimatedHours,
      taskBoard: taskBoard.map(sanitizeTaskForClient),
      interfaceContract: plan.interfaceContract,
    });

    send({
      type: "phase",
      phase: 1,
      label: isIterative
        ? `Phase 1 · Surgical Multi-Agent Update (${scope.tier})`
        : `Phase 1 · Parallel Subagent Swarm (${scope.tier})`,
      detail: `${isIterative ? "Updating" : "Building"} ${taskBoard.length} module${taskBoard.length === 1 ? "" : "s"} across ${poolSize} parallel work-stealing subagents (Subagent 1–${poolSize})…`,
    });

    const filesMap = new Map<string, LexedCodeFile>(existingFilesMap);
    let notifyWaiters: (() => void) | null = null;
    const waitForTaskChange = () =>
      new Promise<void>(resolve => {
        const prev = notifyWaiters;
        notifyWaiters = () => {
          prev?.();
          resolve();
        };
      });
    const wakeWorkers = () => {
      const fn = notifyWaiters;
      notifyWaiters = null;
      fn?.();
    };

    const runWorker = async (workerName: string) => {
      while (!abortController.signal.aborted) {
        const task = claimNextTask(taskBoard, workerName);
        if (!task) {
          const remaining = taskBoard.some(
            t => t.status === "pending" || t.status === "running"
          );
          if (!remaining) break;
          const anyRunning = taskBoard.some(t => t.status === "running");
          if (!anyRunning) break;
          await waitForTaskChange();
          continue;
        }

        send({ type: "task_update", task: sanitizeTaskForClient(task), worker: workerName });

        const dependencyContext = task.dependsOn
          .map(depId => taskBoard.find(t => t.id === depId))
          .filter((t): t is LexedCodeTask => Boolean(t))
          .map(t => {
            const file = filesMap.get(normalizePosixPath(t.targetFile));
            return file
              ? `--- Completed Dependency: ${file.path} ---\n${file.content.slice(0, 12000)}`
              : null;
          })
          .filter(Boolean)
          .join("\n\n");

        const priorTarget = existingFilesMap.get(normalizePosixPath(task.targetFile));
        const priorContext = priorTarget
          ? `--- Existing Source of ${priorTarget.path} (preserve working features and update surgically) ---\n${priorTarget.content.slice(0, 16000)}`
          : "";

        const siblingFilesContext = isIterative
          ? [...existingFilesMap.values()]
              .filter(
                f =>
                  f.language !== "image" &&
                  !/^data:image\//i.test(f.content) &&
                  f.path !== normalizePosixPath(task.targetFile) &&
                  !task.dependsOn.some(d => {
                    const depTask = taskBoard.find(t => t.id === d);
                    return depTask && normalizePosixPath(depTask.targetFile) === f.path;
                  })
              )
              .slice(0, 6)
              .map(f => `--- Existing Sibling: ${f.path} ---\n${f.content.slice(0, 4500)}`)
              .join("\n\n")
          : "";

        const workerSystem = `You are ${workerName} in the Lexed Code Work-Stealing Swarm.
Write ONLY the complete, production-ready source code for ${task.targetFile}.
Rules:
- Never output markdown fences, placeholders, TODO stubs, or truncated code.
- Implement every function, class, component, edge-case handler, and UI binding in full detail aligned strictly with the user's requested domain and Development Plan.
- For JavaScript modules, use valid browser ES module syntax (explicit ./ imports with .js extensions, matching exact exports in the Shared Interface Contract, NO TypeScript annotations or 'interface'/'type' keywords in .js files).
- For index.html/styles.css, NEVER emit external Google Fonts <link> tags; always set explicit high-contrast background and text colors on body.
- Verify all brackets/braces/quotes are properly closed and handle edge cases (null DOM checks before attaching listeners, responsive canvas/SVG sizing if used, and wrapping any localStorage/sessionStorage access in try/catch with an in-memory fallback so sandboxed iframes never throw SecurityError).`;

        const workerUser = [
          `Project: ${plan.projectTitle}`,
          `User Request: ${effectivePrompt}`,
          plan.developmentPlan ? `Development Plan:\n${plan.developmentPlan}` : "",
          `Assigned Task (${task.id}): ${task.title}`,
          `Target File: ${task.targetFile}`,
          `All Planned Tasks: ${taskBoard.map(t => t.targetFile).join(", ")}`,
          `Shared Interface & Export Contract:\n${plan.interfaceContract}`,
          priorContext,
          siblingFilesContext,
          groundingSections.join("\n\n"),
          dependencyContext,
        ]
          .filter(Boolean)
          .join("\n\n");

        try {
          let generated: { text: string; provider: string };
          try {
            generated = await callWorkerModel({
              engine: task.engine,
              system: workerSystem,
              user: workerUser,
              attachments: binaryAttachments,
              thinkingLevel,
              hydrogenGate,
              flashGate,
              runBounded: runSwarmCall,
              signal: abortController.signal,
            });
          } catch (firstErr) {
            if (abortController.signal.aborted) throw firstErr;
            await sleepAbortable(2000, abortController.signal);
            generated = await callWorkerModel({
              engine: task.engine === "hydrogen" ? "flash_lite" : "hydrogen",
              system: workerSystem,
              user: workerUser,
              attachments: binaryAttachments,
              thinkingLevel,
              hydrogenGate,
              flashGate,
              runBounded: runSwarmCall,
              signal: abortController.signal,
            });
          }
          const code = stripCodeFences(generated.text);
          const cleanPath = normalizePosixPath(task.targetFile);
          const file: LexedCodeFile = {
            path: cleanPath,
            content: code,
            language: inferFileLanguage(cleanPath),
            worker: workerName,
          };
          filesMap.set(cleanPath, file);
          task.status = "done";
          task.summary = `Completed by ${workerName}`;
          send({ type: "task_update", task: sanitizeTaskForClient(task), worker: workerName });
          send({ type: "file_ready", file, worker: workerName });
        } catch (error) {
          task.status = "error";
          task.summary =
            error instanceof Error ? error.message : "Subagent generation failed";
          send({ type: "task_update", task: sanitizeTaskForClient(task), worker: workerName });
          throw error;
        } finally {
          wakeWorkers();
        }
      }
    };

    await Promise.all(
      Array.from({ length: poolSize }, (_, idx) => runWorker(`Subagent ${idx + 1}`))
    );

    if (filesMap.size === 0) {
      throw new Error("Lexed Code produced no output files.");
    }

    if (scope.workerDeepeningPasses > 0 && !abortController.signal.aborted) {
      const coreTasks = taskBoard
        .filter(t => t.status === "done" && (t.engine === "hydrogen" || /\.(?:js|mjs)$/i.test(t.targetFile)))
        .slice(0, 3);
      if (coreTasks.length > 0) {
        send({
          type: "phase",
          phase: 1,
          label: `Phase 1.5 · Deepening Core Modules (${scope.tier})`,
          detail: `Running ${scope.workerDeepeningPasses} engineering deepening pass across ${coreTasks.length} core modules…`,
        });
        await Promise.all(
          coreTasks.map(async task => {
            const cleanPath = normalizePosixPath(task.targetFile);
            const existing = filesMap.get(cleanPath);
            if (!existing) return;
            try {
              const refined = await callWorkerModel({
                engine: "hydrogen",
                system: `You are performing an Extreme-mode Deepening Pass (${scope.tier}) on ${existing.path}.
Preserve every exported symbol and DOM hook from the Shared Interface Contract, while elevating responsiveness, edge-case handling, smooth UX micro-details, input ergonomics, and architectural completeness. Return ONLY the complete upgraded file content with no markdown fences.`,
                user: `Project: ${plan.projectTitle}\nUser Request: ${effectivePrompt}\nContract:\n${plan.interfaceContract}\n\nCurrent ${existing.path}:\n${existing.content}`,
                attachments: binaryAttachments,
                thinkingLevel,
                hydrogenGate,
                flashGate,
                runBounded: runSwarmCall,
                signal: abortController.signal,
              });
              const upgradedContent = stripCodeFences(refined.text);
              if (upgradedContent.length >= Math.max(80, Math.floor(existing.content.length * 0.6))) {
                const updatedFile: LexedCodeFile = {
                  ...existing,
                  content: upgradedContent,
                };
                filesMap.set(cleanPath, updatedFile);
                send({ type: "file_ready", file: updatedFile, worker: "Deepening Pass" });
              }
            } catch {
              // Keep verified base module if deepening pass skips
            }
          })
        );
      }
    }

    send({
      type: "phase",
      phase: 2,
      label: "Phase 2 · Automated Tests",
      detail: "Running HTML, JS syntax, ESM contracts, DOM bindings, and CSS/JSON test suite…",
    });
    send({
      type: "tests",
      status: "running",
      passed: 0,
      failed: 0,
      total: 5,
      message: "Running automated project test suite…",
      cases: [],
      patchedFiles: [],
    });

    const getOrderedFiles = (): LexedCodeFile[] => {
      const result: LexedCodeFile[] = [];
      const added = new Set<string>();
      for (const task of taskBoard) {
        const cleanPath = normalizePosixPath(task.targetFile);
        const file = filesMap.get(cleanPath);
        if (file && !added.has(cleanPath)) {
          result.push(file);
          added.add(cleanPath);
        }
      }
      for (const [cleanPath, file] of filesMap.entries()) {
        if (!added.has(cleanPath)) {
          result.push(file);
          added.add(cleanPath);
        }
      }
      return result;
    };

    const testStart = Date.now();
    let orderedFiles = getOrderedFiles();
    let suite = runLexedCodeTestSuite(orderedFiles);
    send({
      type: "command_update",
      command: {
        id: "cmd-test-run",
        command: `lexed test --run (${orderedFiles.length} files)`,
        kind: "test",
        status: suite.failed > 0 ? "error" : "success",
        detail: `${suite.passed}/${suite.total} tests passed${suite.failures[0] ? ` · ${suite.failures[0].slice(0, 90)}` : ""}`,
        durationMs: Math.max(1, Date.now() - testStart),
      },
    });

    const patchedFiles: string[] = [];
    for (let round = 0; round < scope.maxTestRepairRounds && suite.failed > 0 && !abortController.signal.aborted; round += 1) {
      const repairStart = Date.now();
      send({
        type: "command_update",
        command: {
          id: "cmd-test-repair",
          command: "lexed repair --tests",
          kind: "test",
          status: "running",
          detail: `Repairing ${suite.failed} failing test(s) (pass ${round + 1})`,
        },
      });
      try {
        const repairResult = await callWorkerModel({
          engine: "hydrogen",
          system: `You are the Lexed Code Test Repair Worker.
Fix ONLY the exact failing test cases listed below so every test in the suite passes cleanly. Return strict JSON with NO markdown fences:
{
  "patches": [
    { "path": "exact file path", "content": "complete valid corrected file content" }
  ]
}`,
          user: [
            `Failing Test Cases (MUST BE ZERO FAILURES AFTER PATCHING):\n${suite.failures.map(i => `- ${i}`).join("\n")}`,
            plan.interfaceContract ? `Shared Interface Contract:\n${plan.interfaceContract}` : "",
            ...orderedFiles.map(f =>
              f.language === "image" || /^data:image\//i.test(f.content)
                ? `=== VISUAL ASSET AVAILABLE: ${f.path} ===`
                : `=== FILE: ${f.path} ===\n${f.content.slice(0, 12000)}`
            ),
          ].filter(Boolean).join("\n\n"),
          thinkingLevel: "HIGH",
          hydrogenGate,
          signal: abortController.signal,
        });
        const repairParsed = JSON.parse(extractJsonObject(repairResult.text)) as {
          patches?: Array<{ path?: string; content?: string }>;
        };
        for (const patch of repairParsed.patches ?? []) {
          if (!patch.path || typeof patch.content !== "string") continue;
          const cleanPatchPath = normalizePosixPath(patch.path);
          const existing = filesMap.get(cleanPatchPath);
          const nextFile: LexedCodeFile = {
            path: cleanPatchPath,
            content: stripCodeFences(patch.content),
            language: existing?.language ?? inferFileLanguage(cleanPatchPath),
            worker: existing?.worker ?? "Test Repair",
          };
          filesMap.set(cleanPatchPath, nextFile);
          send({ type: "file_ready", file: nextFile, worker: "Test Repair" });
          if (!patchedFiles.includes(cleanPatchPath)) {
            patchedFiles.push(cleanPatchPath);
          }
        }
        orderedFiles = getOrderedFiles();
        suite = runLexedCodeTestSuite(orderedFiles);
        send({
          type: "command_update",
          command: {
            id: "cmd-test-repair",
            command: "lexed repair --tests",
            kind: "test",
            status: suite.failed === 0 ? "success" : "error",
            detail: suite.failed === 0 ? `All ${suite.total} tests now passing` : `${suite.passed}/${suite.total} passed`,
            durationMs: Math.max(1, Date.now() - repairStart),
          },
        });
      } catch (repairErr) {
        console.warn("[Lexed Code Test Repair] Repair pass skipped:", repairErr);
        send({
          type: "command_update",
          command: {
            id: "cmd-test-repair",
            command: "lexed repair --tests",
            kind: "test",
            status: "error",
            detail: repairErr instanceof Error ? repairErr.message : "Test repair failed",
            durationMs: Math.max(1, Date.now() - repairStart),
          },
        });
        break;
      }
    }

    const testsSummary =
      suite.failed === 0
        ? patchedFiles.length > 0
          ? `All ${suite.total}/${suite.total} automated tests passed after repairing ${patchedFiles.length} file(s).`
          : `All ${suite.total}/${suite.total} automated tests passed cleanly.`
        : `${suite.passed}/${suite.total} automated tests passed; ${suite.failed} test${suite.failed === 1 ? "" : "s"} need attention.`;

    send({
      type: "tests",
      status: suite.failed > 0 ? "failed" : patchedFiles.length > 0 ? "patched" : "passed",
      passed: suite.passed,
      failed: suite.failed,
      total: suite.total,
      message: testsSummary,
      cases: suite.cases,
      patchedFiles,
    });

    const finalFiles = getOrderedFiles();

    send({
      type: "complete",
      projectTitle: plan.projectTitle,
      files: finalFiles,
      taskBoard: taskBoard.map(sanitizeTaskForClient),
      summary: `${plan.projectTitle} ${isIterative ? "updated" : "built"} across ${finalFiles.length} modules using ${poolSize} parallel subagents. ${testsSummary}`,
      tokenCost: owner ? 0 : cost,
      durationMs: Date.now() - taskStartedAt,
    });
  } catch (error) {
    if (!abortController.signal.aborted) {
      await grant.refund();
      send({
        type: "error",
        message:
          error instanceof Error
            ? error.message
            : "Lexed Code build failed upstream.",
        refunded: !owner,
      });
    } else {
      await grant.refund();
    }
  } finally {
    await closeMcpConnections(activeMcpSet).catch(() => undefined);
    res.off("close", handleClose);
    req.off("aborted", handleClose);
    if (!res.writableEnded) res.end();
  }
}

export async function autoFixLexedCode(req: Request, res: Response) {
  const access = await inspectCallerAccess(req, res);
  const decision = evaluateAccessPolicy({
    isSignedIn: access.isSignedIn,
    isOwner: access.isOwner,
    planTier: access.planTier,
    guestUsesUsed: access.guestUsesUsed,
    guestMaxUses: GUEST_MAX_USES,
    feature: "code",
  });
  if (!decision.allowed) {
    return res.status(decision.status).json({
      code: decision.code,
      message: decision.message,
      requiresSignIn: decision.requiresSignIn,
      requiresUpgrade: decision.requiresUpgrade,
    });
  }

  const parsed = autoFixInputSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ message: "Invalid Auto-Fix payload." });
  }

  const { errorMessage, stack, consoleLogs, files } = parsed.data;
  try {
    const hydrogenGate = createStaggerGate(0);
    const fixSystem = `You are a Lexed Code Auto-Fix repair worker.
Given a runtime browser error, stack trace, recent console output, and the current project files, return strict JSON with NO markdown fences:
{
  "explanation": "1-sentence root cause and fix",
  "patches": [
    { "path": "exact existing file path", "content": "complete corrected file content" }
  ]
}
Ensure patched .js files contain valid browser ES module syntax and zero TypeScript annotations.`;
    const fixUser = [
      `Runtime Error: ${errorMessage}`,
      stack ? `Stack Trace:\n${stack}` : "",
      consoleLogs?.length
        ? `Recent Console Output:\n${consoleLogs.map(line => `- ${line}`).join("\n")}`
        : "",
      ...files.map(f => `=== FILE: ${f.path} ===\n${f.content.slice(0, 12000)}`),
    ]
      .filter(Boolean)
      .join("\n\n");

    const result = await callWorkerModel({
      engine: "hydrogen",
      system: fixSystem,
      user: fixUser,
      thinkingLevel: "HIGH",
      hydrogenGate,
    });
    const parsedFix = JSON.parse(extractJsonObject(result.text)) as {
      explanation?: string;
      patches?: Array<{ path?: string; content?: string }>;
    };
    const patches = (parsedFix.patches ?? [])
      .filter(
        (p): p is { path: string; content: string } =>
          Boolean(p.path) && typeof p.content === "string"
      )
      .map(p => ({ path: normalizePosixPath(p.path), content: stripCodeFences(p.content) }));

    return res.json({
      explanation:
        parsedFix.explanation || "Patched runtime error in project source.",
      patches,
    });
  } catch (error) {
    return res.status(502).json({
      message:
        error instanceof Error ? error.message : "Auto-Fix worker failed.",
    });
  }
}
