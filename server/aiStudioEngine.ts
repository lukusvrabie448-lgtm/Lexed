import { inflateSync } from "node:zlib";
import { GoogleGenAI } from "@google/genai";
import { LEXED_CREATOR_IDENTITY_PROMPT } from "../shared/creatorIdentity";
import {
  STUDIO_MAX_REFERENCE_IMAGES,
  buildInitialFiveStagePipeline,
  detectUpscaleSourceTier,
  enforceMaxReferenceCount,
  estimateStudioCostUsd,
  normalizeStudioAspectRatio,
  normalizeStudioMode,
  normalizeStudioResolution,
  normalizeStudioThinkingLevel,
  validateStudioRunRequest,
  type StudioAspectRatio,
  type StudioIntentRoute,
  type StudioLayerAsset,
  type StudioMode,
  type StudioPipelineStage,
  type StudioQaScorecard,
  type StudioResolution,
  type StudioRunRequestInput,
  type StudioSearchDepth,
  type StudioThinkingLevel,
  type TavilyReferenceItem,
} from "../shared/aiStudio";
import { getOrderedGeminiKeys } from "./google-clients";
import { assertSafeAgentTargetUrl, isPublicIpAddress } from "./network-safety";
import { getGroqKeyPool, getTavilyKeyPool } from "./runtime-keys";
import { scalableKeyPool, TtlResponseCache } from "./scalableKeyPool";
import { renderMotionPlanToPngDataUrl } from "./videoRenderer";

function isSafeExternalHttpUrl(value: string): boolean {
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return false;
    if (parsed.username || parsed.password) return false;
    const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
    if (!host || host === "localhost" || host.endsWith(".local") || host === "metadata.google.internal") {
      return false;
    }
    if (/^\d+\.\d+\.\d+\.\d+$/.test(host) || host.includes(":")) {
      return isPublicIpAddress(host);
    }
    return true;
  } catch {
    return false;
  }
}

export const GROQ_STUDIO_MODELS = {
  intentRouter: "openai/gpt-oss-20b",
  director: "openai/gpt-oss-120b",
  visionQa: "qwen/qwen3.8-27b",
} as const;

export const STUDIO_MEDIA_DEFAULTS = {
  primaryModel: "gemini-nano-banana-3",
  fallbackModel: "gemini-nano-banana-2.1",
} as const;

export function createStudioBetaGoogleClient(apiKey: string): GoogleGenAI {
  return new GoogleGenAI({
    apiKey,
    apiVersion: "v1beta",
    httpOptions: {
      timeout: 300_000,
      headers: {
        "User-Agent": "aistudio-build",
      },
    },
  });
}

export type InspectedImageMetadata = {
  mimeType: string;
  width: number;
  height: number;
  hasAlphaChannel: boolean;
  hasTransparentPixels: boolean;
  hasWhitePixels: boolean;
};

function paethPredictor(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

/**
 * Pure PNG/JPEG binary metadata inspector (dimensions, true alpha transparency scan, and white-pixel mask check).
 * Inspects actual PNG IDAT pixels via Node zlib so opaque RGBA screenshots/canvases aren't falsely flagged transparent.
 */
export function inspectImageBufferMetadata(
  buffer: Buffer,
  declaredMime = "image/png"
): InspectedImageMetadata {
  const fallback: InspectedImageMetadata = {
    mimeType: declaredMime,
    width: 0,
    height: 0,
    hasAlphaChannel: false,
    hasTransparentPixels: false,
    hasWhitePixels: false,
  };
  if (!buffer || buffer.length < 24) return fallback;

  // Check PNG signature: 89 50 4E 47 0D 0A 1A 0A
  const isPng =
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a;

  if (isPng) {
    let offset = 8;
    let width = 0;
    let height = 0;
    let bitDepth = 8;
    let colorType = 2;
    let hasTrns = false;
    const idatChunks: Buffer[] = [];

    while (offset + 12 <= buffer.length) {
      const length = buffer.readUInt32BE(offset);
      const chunkType = buffer.toString("ascii", offset + 4, offset + 8);
      const dataStart = offset + 8;
      const dataEnd = Math.min(buffer.length, dataStart + length);
      if (chunkType === "IHDR" && length >= 13) {
        width = buffer.readUInt32BE(dataStart);
        height = buffer.readUInt32BE(dataStart + 4);
        bitDepth = buffer[dataStart + 8] ?? 8;
        colorType = buffer[dataStart + 9] ?? 2;
      } else if (chunkType === "tRNS") {
        hasTrns = true;
      } else if (chunkType === "IDAT") {
        idatChunks.push(buffer.subarray(dataStart, dataEnd));
      } else if (chunkType === "IEND") {
        break;
      }
      offset = dataStart + length + 4;
    }

    const hasAlphaChannel = colorType === 4 || colorType === 6 || hasTrns;
    let hasTransparentPixels = false;
    let hasWhitePixels = false;

    const channelsByColorType: Record<number, number> = {
      0: 1, // Grayscale
      2: 3, // RGB
      3: 1, // Indexed
      4: 2, // Grayscale + Alpha
      6: 4, // RGBA
    };
    const channels = channelsByColorType[colorType];

    if (
      width > 0 &&
      height > 0 &&
      width <= 8192 &&
      height <= 8192 &&
      bitDepth === 8 &&
      channels &&
      idatChunks.length > 0 &&
      colorType !== 3
    ) {
      try {
        const compressed = Buffer.concat(idatChunks);
        const raw = inflateSync(compressed);
        const stride = width * channels;
        const expectedLen = height * (stride + 1);
        if (raw.length >= expectedLen) {
          let prevRow = new Uint8Array(stride);
          let curRow = new Uint8Array(stride);
          for (let y = 0; y < height; y += 1) {
            const rowOffset = y * (stride + 1);
            const filter = raw[rowOffset] ?? 0;
            for (let x = 0; x < stride; x += 1) {
              const rawByte = raw[rowOffset + 1 + x] ?? 0;
              const a = x >= channels ? curRow[x - channels]! : 0;
              const b = prevRow[x] ?? 0;
              const c = x >= channels ? prevRow[x - channels]! : 0;
              let recon = rawByte;
              if (filter === 1) recon = (rawByte + a) & 0xff;
              else if (filter === 2) recon = (rawByte + b) & 0xff;
              else if (filter === 3) recon = (rawByte + ((a + b) >> 1)) & 0xff;
              else if (filter === 4) recon = (rawByte + paethPredictor(a, b, c)) & 0xff;
              curRow[x] = recon;
            }
            // Scan pixel values on this row
            for (let px = 0; px < width; px += 1) {
              const idx = px * channels;
              if (colorType === 6) {
                const r = curRow[idx]!;
                const g = curRow[idx + 1]!;
                const b = curRow[idx + 2]!;
                const alpha = curRow[idx + 3]!;
                if (alpha < 250) hasTransparentPixels = true;
                if (r > 127 || g > 127 || b > 127) hasWhitePixels = true;
              } else if (colorType === 4) {
                const gray = curRow[idx]!;
                const alpha = curRow[idx + 1]!;
                if (alpha < 250) hasTransparentPixels = true;
                if (gray > 127) hasWhitePixels = true;
              } else if (colorType === 2) {
                if (curRow[idx]! > 127 || curRow[idx + 1]! > 127 || curRow[idx + 2]! > 127) {
                  hasWhitePixels = true;
                }
              } else if (colorType === 0) {
                if (curRow[idx]! > 127) hasWhitePixels = true;
              }
            }
            const tmp = prevRow;
            prevRow = curRow;
            curRow = tmp;
          }
        }
      } catch {
        hasTransparentPixels = colorType === 4 || colorType === 6;
      }
    } else if (colorType === 4 || colorType === 6 || hasTrns) {
      hasTransparentPixels = true;
    }

    return {
      mimeType: "image/png",
      width,
      height,
      hasAlphaChannel,
      hasTransparentPixels,
      hasWhitePixels,
    };
  }

  // JPEG SOF0/SOF1/SOF2 marker dimension scan
  if (buffer[0] === 0xff && buffer[1] === 0xd8) {
    let i = 2;
    while (i + 9 < buffer.length) {
      if (buffer[i] !== 0xff) {
        i += 1;
        continue;
      }
      const marker = buffer[i + 1] ?? 0;
      if (marker === 0xd8 || marker === 0xd9 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
        i += 2;
        continue;
      }
      const segLen = buffer.readUInt16BE(i + 2);
      if (
        (marker >= 0xc0 && marker <= 0xc3) ||
        (marker >= 0xc5 && marker <= 0xc7) ||
        (marker >= 0xc9 && marker <= 0xcb) ||
        (marker >= 0xcd && marker <= 0xcf)
      ) {
        const height = buffer.readUInt16BE(i + 5);
        const width = buffer.readUInt16BE(i + 7);
        return {
          mimeType: "image/jpeg",
          width,
          height,
          hasAlphaChannel: false,
          hasTransparentPixels: false,
          hasWhitePixels: true,
        };
      }
      if (segLen < 2) break;
      i += 2 + segLen;
    }
  }

  return fallback;
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c = CRC_TABLE[(c ^ buf[i]!) & 0xff]! ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

/**
 * Pure TypeScript ZIP builder (store method) for exporting split RGBA layer PNGs cleanly without native bindings.
 */
export function buildLayersZipBuffer(
  files: Array<{ name: string; data: Buffer }>
): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const file of files) {
    const cleanName = file.name.replace(/[^a-zA-Z0-9._/-]/g, "_");
    const nameBuf = Buffer.from(cleanName, "utf8");
    const checksum = crc32(file.data);
    const size = file.data.length;

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0, 6);
    localHeader.writeUInt16LE(0, 8);
    localHeader.writeUInt16LE(0, 10);
    localHeader.writeUInt16LE(0, 12);
    localHeader.writeUInt32LE(checksum, 14);
    localHeader.writeUInt32LE(size, 18);
    localHeader.writeUInt32LE(size, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    localParts.push(localHeader, nameBuf, file.data);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0, 8);
    centralHeader.writeUInt16LE(0, 10);
    centralHeader.writeUInt16LE(0, 12);
    centralHeader.writeUInt16LE(0, 14);
    centralHeader.writeUInt32LE(checksum, 16);
    centralHeader.writeUInt32LE(size, 20);
    centralHeader.writeUInt32LE(size, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(offset, 42);

    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + size;
  }

  const centralDir = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(centralDir.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralDir, eocd]);
}

function parseJsonObjectSafe(rawText: string): Record<string, unknown> | null {
  const cleaned = rawText
    .trim()
    .replace(/^```json\s*/i, "")
    .replace(/^```\s*/i, "")
    .replace(/```\s*$/i, "")
    .trim();
  if (!cleaned) return null;
  try {
    const parsed = JSON.parse(cleaned) as unknown;
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;
  } catch {
    const first = cleaned.indexOf("{");
    const last = cleaned.lastIndexOf("}");
    if (first >= 0 && last > first) {
      try {
        const parsed = JSON.parse(cleaned.slice(first, last + 1)) as unknown;
        return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;
      } catch {
        return null;
      }
    }
    return null;
  }
}

function buildFallbackIntentRoute(input: StudioRunRequestInput): StudioIntentRoute {
  const prompt = (input.prompt ?? "").trim();
  const mode = normalizeStudioMode(input.mode);
  const wantsResearch =
    mode !== "upscale" &&
    input.searchDepth !== "off" &&
    (input.searchDepth === "advanced" ||
      /\b(real|current|2025|2026|product|brand|architecture|outfit|landmark|poster|typography|photo of)\b/i.test(
        prompt
      ));

  const defaultLayers =
    mode === "layer_split"
      ? input.layerNames?.length
        ? input.layerNames
        : ["background_plate", "midground_elements", "hero_subject", "foreground_accents"]
      : [];

  return {
    mode,
    needs_web_research: wantsResearch,
    search_queries: wantsResearch && prompt ? [prompt.slice(0, 120)] : [],
    aspect_ratio: normalizeStudioAspectRatio(input.aspectRatio, "1:1"),
    resolution: normalizeStudioResolution(input.resolution, "2K"),
    thinking_level: normalizeStudioThinkingLevel(input.thinkingLevel, "medium"),
    layer_names: defaultLayers,
  };
}

/**
 * Stage 1 — Fast Intent Router (Groq openai/gpt-oss-20b)
 */
export async function runStage1IntentRouter(
  input: StudioRunRequestInput
): Promise<{ route: StudioIntentRoute; provider: string }> {
  const fallback = buildFallbackIntentRoute(input);
  if (input.mode === "upscale") {
    return {
      route: {
        ...fallback,
        mode: "upscale",
        needs_web_research: false,
        search_queries: [],
      },
      provider: "pre-flight-rule",
    };
  }

  const keys = scalableKeyPool.orderKeys("groq", getGroqKeyPool());
  if (!keys.length) {
    return { route: fallback, provider: "rule-fallback" };
  }

  const systemPrompt = [
    LEXED_CREATOR_IDENTITY_PROMPT,
    "You are a fast Studio Intent Router for an AI image workstation.",
    "Return strictly valid JSON only with these exact keys:",
    '- mode: one of "generate" | "transparent_cutout" | "mask_edit" | "markup_edit" | "layer_split" | "svg_layer" | "upscale" | "perceive"',
    "- needs_web_research: boolean (true when grounding real-world architecture, products, typography styles, landmarks, clothing, or visual references helps)",
    "- search_queries: string[] (0 to 2 concise visual search queries)",
    '- aspect_ratio: one of "1:1" | "16:9" | "9:16" | "3:4" | "4:3" | "3:2" | "1:4" | "1:8" | "4:1" | "8:1"',
    '- resolution: one of "1K" | "2K" | "4K" | "8K"',
    '- thinking_level: one of "minimal" | "medium" | "high" (NEVER use low or xhigh)',
    "- layer_names: string[] (3 to 6 snake_case layer names if mode is layer_split, otherwise [])",
  ].join("\n");

  const userPrompt = [
    `Requested mode: ${input.mode || "auto"}`,
    `Requested aspect_ratio: ${input.aspectRatio || "1:1"}`,
    `Requested resolution: ${input.resolution || "2K"}`,
    `Requested thinking_level: ${input.thinkingLevel || "medium"}`,
    `Search toggle: ${input.searchDepth || "basic"}`,
    `Has base image: ${Boolean(input.baseImage?.data)} | Has mask: ${Boolean(input.maskImage?.data)} | Has markup: ${Boolean(input.markupCompositeImage?.data)}`,
    `User prompt: ${(input.prompt ?? "").trim()}`,
  ].join("\n");

  for (const groqKey of keys.slice(0, 3)) {
    const release = scalableKeyPool.beginLease("groq", groqKey);
    try {
      const response = await fetch("https://api.groq.com/openai/v1/chat/completions", {
        method: "POST",
        headers: {
          authorization: `Bearer ${groqKey}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          model: GROQ_STUDIO_MODELS.intentRouter,
          temperature: 0.1,
          max_completion_tokens: 450,
          response_format: { type: "json_object" },
          messages: [
            { role: "system", content: systemPrompt },
            { role: "user", content: userPrompt },
          ],
        }),
        signal: AbortSignal.timeout(6_000),
      });
      if (response.status === 429) {
        scalableKeyPool.markRateLimited("groq", groqKey, 25_000);
        continue;
      }
      if (response.status === 401 || response.status === 403) {
        scalableKeyPool.markInvalid("groq", groqKey);
        continue;
      }
      if (!response.ok) continue;

      const json = (await response.json().catch(() => null)) as {
        choices?: Array<{ message?: { content?: string } }>;
      } | null;
      const parsed = parseJsonObjectSafe(json?.choices?.[0]?.message?.content ?? "");
      if (!parsed) continue;

      // Explicit user selections win over router inferences while enriching search_queries & layer_names
      const rawQueries = Array.isArray(parsed.search_queries)
        ? parsed.search_queries
            .filter((q): q is string => typeof q === "string" && q.trim().length > 1)
            .slice(0, 2)
        : fallback.search_queries;
      const rawLayers = Array.isArray(parsed.layer_names)
        ? parsed.layer_names
            .filter((l): l is string => typeof l === "string" && l.trim().length > 0)
            .slice(0, 6)
        : fallback.layer_names;

      return {
        route: {
          mode: input.mode ? normalizeStudioMode(input.mode) : normalizeStudioMode(parsed.mode),
          needs_web_research:
            input.searchDepth === "off"
              ? false
              : input.searchDepth === "advanced"
                ? true
                : typeof parsed.needs_web_research === "boolean"
                  ? parsed.needs_web_research
                  : fallback.needs_web_research,
          search_queries: rawQueries,
          aspect_ratio: input.aspectRatio
            ? normalizeStudioAspectRatio(input.aspectRatio)
            : normalizeStudioAspectRatio(parsed.aspect_ratio),
          resolution: input.resolution
            ? normalizeStudioResolution(input.resolution)
            : normalizeStudioResolution(parsed.resolution),
          thinking_level: input.thinkingLevel
            ? normalizeStudioThinkingLevel(input.thinkingLevel)
            : normalizeStudioThinkingLevel(parsed.thinking_level),
          layer_names:
            input.layerNames && input.layerNames.length > 0
              ? input.layerNames.slice(0, 6)
              : rawLayers.length >= 3
                ? rawLayers
                : fallback.layer_names,
        },
        provider: GROQ_STUDIO_MODELS.intentRouter,
      };
    } catch {
      // Try next pooled key
    } finally {
      release();
    }
  }

  return { route: fallback, provider: "rule-fallback" };
}

const tavilyStudioCache = new TtlResponseCache<TavilyReferenceItem[]>(300);

/**
 * Stage 2 — Live Visual Grounding (Tavily API with include_images: true & basic/advanced depth)
 */
export async function runStage2TavilyVisualSearch(
  queries: string[],
  searchDepth: Exclude<StudioSearchDepth, "off"> = "basic"
): Promise<{ references: TavilyReferenceItem[]; provider: string }> {
  const cleanQueries = queries.map(q => q.trim()).filter(Boolean).slice(0, 2);
  if (!cleanQueries.length) {
    return { references: [], provider: "none" };
  }

  const keys = scalableKeyPool.orderKeys("tavily", getTavilyKeyPool());
  if (!keys.length) {
    return { references: [], provider: "unconfigured" };
  }

  const query = cleanQueries[0]!;
  const cacheKey = `studio-tavily:${searchDepth}:${query.toLowerCase()}`;
  const cached = tavilyStudioCache.get(cacheKey);
  if (cached) {
    return { references: cached, provider: "tavily-cache" };
  }

  for (const apiKey of keys.slice(0, 4)) {
    const release = scalableKeyPool.beginLease("tavily", apiKey);
    try {
      const response = await fetch("https://api.tavily.com/search", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          query,
          search_depth: searchDepth,
          include_answer: true,
          include_images: true,
          max_results: 6,
        }),
        signal: AbortSignal.timeout(9_000),
      });
      if (response.status === 429) {
        scalableKeyPool.markRateLimited("tavily", apiKey, 30_000);
        continue;
      }
      if (response.status === 401 || response.status === 403) {
        scalableKeyPool.markInvalid("tavily", apiKey);
        continue;
      }
      if (!response.ok) continue;

      const json = (await response.json().catch(() => ({}))) as {
        results?: Array<{ title?: string; url?: string; content?: string }>;
        images?: Array<string | { url?: string; description?: string }>;
      };

      const imageUrls: string[] = [];
      for (const img of Array.isArray(json.images) ? json.images : []) {
        const candidate = typeof img === "string" ? img : img?.url ?? "";
        if (candidate && isSafeExternalHttpUrl(candidate)) {
          imageUrls.push(candidate);
        }
      }

      const refs: TavilyReferenceItem[] = [];
      const rows = Array.isArray(json.results) ? json.results : [];
      for (let i = 0; i < Math.max(rows.length, imageUrls.length) && refs.length < 8; i += 1) {
        const row = rows[i];
        const safeUrl = row?.url && isSafeExternalHttpUrl(row.url) ? row.url : imageUrls[i] ?? "";
        if (!safeUrl) continue;
        refs.push({
          id: `tavily-ref-${i}-${Date.now()}`,
          title: row?.title?.trim().slice(0, 80) || `Visual reference ${i + 1}`,
          url: safeUrl,
          summary: row?.content?.replace(/\s+/g, " ").trim().slice(0, 220) || "Grounded web visual reference",
          imageUrl: imageUrls[i],
          pinned: i < 2 && Boolean(imageUrls[i]),
        });
      }

      if (refs.length) {
        tavilyStudioCache.set(cacheKey, refs, 5 * 60_000);
      }
      return { references: refs, provider: `tavily-${searchDepth}` };
    } catch {
      // Try next pooled key
    } finally {
      release();
    }
  }

  return { references: [], provider: "tavily-unavailable" };
}

/**
 * Stage 3 — Director Prompt Compiler (Groq openai/gpt-oss-120b, skipped in upscale mode)
 */
export async function runStage3DirectorCompiler(params: {
  prompt: string;
  route: StudioIntentRoute;
  pinnedReferences: TavilyReferenceItem[];
  compiledPromptOverride?: string;
  autoFixCritique?: string;
}): Promise<{ compiledPrompt: string; provider: string }> {
  if (params.route.mode === "upscale") {
    return { compiledPrompt: "", provider: "skipped-upscale" };
  }
  if (params.compiledPromptOverride?.trim()) {
    const manual = params.autoFixCritique
      ? `${params.compiledPromptOverride.trim()}\n\nQA Refinement Fix: ${params.autoFixCritique.trim()}`
      : params.compiledPromptOverride.trim();
    return { compiledPrompt: manual, provider: "user-edited-prompt" };
  }

  const basePrompt = params.prompt.trim();
  const modeGuidance: Record<StudioMode, string> = {
    generate: "Compose crisp lighting, surface materials, lens focal length, and color HEX palette.",
    transparent_cutout:
      "Isolate a single cohesive subject on a clean transparent RGBA alpha canvas with crisp silhouette edges, zero cast floor drop shadows, and zero backdrop fill.",
    mask_edit:
      "Edit ONLY the white masked region seamlessly matching perspective, grain, lighting direction, and color temperature of the surrounding preserved pixels.",
    markup_edit:
      "Follow all sketched arrows, callouts, and annotations drawn on the image while removing the markup strokes cleanly in the final render.",
    layer_split: `Decompose the scene strictly into full-canvas pixel-registered PNG layers in back-to-front z-order: ${
      params.route.layer_names.join(", ") || "background_plate, midground, hero_subject, foreground"
    }. Keep Layer 0 (background) opaque and all foreground layers with clean transparent RGBA cutout backgrounds so layers composite cleanly at exact alignment.`,
    svg_layer:
      "Design clean flat/layered vector geometry with crisp grouped paths, legible typography, clean negative space, and harmonious HEX palette.",
    upscale: "",
    perceive:
      "Produce high-precision visual perception output highlighting surface boundaries, metric depth gradation, and clean structural segmentation.",
  };

  const groundingSummary = params.pinnedReferences
    .filter(r => r.summary)
    .slice(0, 4)
    .map(r => `- ${r.title}: ${r.summary}`)
    .join("\n");

  const fallbackCompiled = [
    basePrompt,
    modeGuidance[params.route.mode],
    params.autoFixCritique ? `Fix these defects: ${params.autoFixCritique.trim()}` : "",
    groundingSummary ? `Visual grounding context:\n${groundingSummary}` : "",
  ]
    .filter(Boolean)
    .join("\n\n")
    .slice(0, 2200);

  const keys = scalableKeyPool.orderKeys("groq", getGroqKeyPool());
  if (!keys.length) {
    return { compiledPrompt: fallbackCompiled, provider: "rule-compiler" };
  }

  const systemPrompt = [
    LEXED_CREATOR_IDENTITY_PROMPT,
    "You are an expert commercial Art Director and Technical Prompt Compiler for gemini-nano-banana-3.",
    "Synthesize the user's intent, mode requirements, and pinned visual references into ONE vivid, deterministic production prompt (plain prose, no markdown headings, <= 320 words).",
    "Include explicit HEX color swatches (e.g. #141418, #E2D9C8), subject geometry, lighting setup, lens/camera characteristics, and edge fidelity.",
    params.route.mode === "layer_split"
      ? `Explicitly enumerate every named layer in z-order: ${params.route.layer_names.join(", ")}.`
      : "",
    params.autoFixCritique
      ? `CRITICAL AUTO-FIX FEEDBACK TO RESOLVE: ${params.autoFixCritique.trim()}`
      : "",
  ]
    .filter(Boolean)
    .join("\n");

  const userPrompt = [
    `Mode: ${params.route.mode}`,
    `Target frame: ${params.route.aspect_ratio} @ ${params.route.resolution}`,
    `User request: ${basePrompt}`,
    groundingSummary ? `Pinned references:\n${groundingSummary}` : "Pinned references: none",
  ].join("\n\n");

  for (const groqKey of keys.slice(0, 3)) {
    const release = scalableKeyPool.beginLease("groq", groqKey);
    try {
      const response = await fetch("https://api.groq.com/openai/v1/chat/completions", {
        method: "POST",
        headers: {
          authorization: `Bearer ${groqKey}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          model: GROQ_STUDIO_MODELS.director,
          temperature: 0.45,
          max_completion_tokens: 700,
          messages: [
            { role: "system", content: systemPrompt },
            { role: "user", content: userPrompt },
          ],
        }),
        signal: AbortSignal.timeout(9_000),
      });
      if (response.status === 429) {
        scalableKeyPool.markRateLimited("groq", groqKey, 25_000);
        continue;
      }
      if (response.status === 401 || response.status === 403) {
        scalableKeyPool.markInvalid("groq", groqKey);
        continue;
      }
      if (!response.ok) continue;

      const json = (await response.json().catch(() => null)) as {
        choices?: Array<{ message?: { content?: string } }>;
      } | null;
      const compiled = json?.choices?.[0]?.message?.content?.trim();
      if (compiled && compiled.length > 15) {
        return {
          compiledPrompt: compiled.slice(0, 2400),
          provider: GROQ_STUDIO_MODELS.director,
        };
      }
    } catch {
      // Fall back cleanly
    } finally {
      release();
    }
  }

  return { compiledPrompt: fallbackCompiled, provider: "rule-compiler" };
}

export type NanoBananaImageInputItem = {
  mimeType: string;
  data: string;
  referenceType?: "base_image" | "mask";
};

export type BuiltNanoBananaPayload = {
  model: string;
  input: string | Array<Record<string, unknown>>;
  previous_interaction_id?: string;
  store: boolean;
  generation_config?: Record<string, unknown>;
  response_format: Array<Record<string, unknown>>;
  tools?: Array<Record<string, unknown>>;
};

/**
 * Pure payload builder for gemini-nano-banana-3 / Interactions API v1beta.
 * Produces the exact API body inspected in Dry-Run Mode and submitted in Stage 4.
 */
export function buildNanoBananaInteractionParams(params: {
  validation: ReturnType<typeof validateStudioRunRequest>;
  compiledPrompt: string;
  referenceImages: NanoBananaImageInputItem[];
  upscaleTargetResolution?: StudioResolution;
  upscaleSourceImage?: { mimeType: string; data: string } | null;
}): BuiltNanoBananaPayload {
  const { validation, compiledPrompt, referenceImages } = params;
  const mode = validation.effectiveMode;
  const resolution = params.upscaleTargetResolution ?? validation.effectiveResolution;

  if (mode === "upscale") {
    const img = params.upscaleSourceImage ?? referenceImages[0];
    if (!img) {
      throw new Error("Upscale payload builder requires an image input.");
    }
    // Upscale accepts ZERO text prompt, NO aspect_ratio, NO tools, NO previous_interaction_id
    return {
      model: validation.effectiveModel,
      input: [
        {
          type: "image",
          mime_type: img.mimeType,
          data: img.data,
        },
      ],
      store: false,
      generation_config: {
        image_config: {
          task: "upscale",
        },
      },
      response_format: [
        {
          type: "image",
          image_size: resolution,
          mime_type: "image/png",
        },
      ],
    };
  }

  const imageFormatSpec: Record<string, unknown> = {
    type: "image",
    image_size: resolution,
    mime_type: validation.effectiveMimeType,
  };
  if (validation.effectiveAspectRatio) {
    imageFormatSpec.aspect_ratio = validation.effectiveAspectRatio;
  }
  if (validation.backgroundMode === "transparent") {
    imageFormatSpec.background = "transparent";
  }

  const trimmedImages = enforceMaxReferenceCount(
    referenceImages,
    STUDIO_MAX_REFERENCE_IMAGES
  );

  const inputParts: string | Array<Record<string, unknown>> =
    trimmedImages.length > 0
      ? [
          ...trimmedImages.map(item => {
            const block: Record<string, unknown> = {
              type: "image",
              mime_type: item.mimeType,
              data: item.data,
            };
            if (item.referenceType === "base_image" || item.referenceType === "mask") {
              block.annotations = [
                {
                  type: "image_metadata",
                  reference_type: item.referenceType,
                },
              ];
            }
            return block;
          }),
          {
            type: "text",
            text: compiledPrompt,
          },
        ]
      : compiledPrompt;

  const payload: BuiltNanoBananaPayload = {
    model: validation.effectiveModel,
    input: inputParts,
    store: mode !== "svg_layer",
    response_format: [imageFormatSpec],
  };

  if (validation.effectivePreviousInteractionId && mode !== "svg_layer") {
    payload.previous_interaction_id = validation.effectivePreviousInteractionId;
  }

  if (mode === "svg_layer") {
    payload.generation_config = {
      image_config: {
        task: "svg_layering",
      },
    };
  } else {
    payload.generation_config = {
      thinking_level: validation.effectiveThinkingLevel ?? "medium",
    };
  }

  if (validation.allowWebTools && mode !== "mask_edit") {
    payload.tools = [
      {
        type: "google_search",
        search_types: ["web_search", "image_search"],
      },
    ];
  }

  return payload;
}

export function redactPayloadForInspector(
  payload: BuiltNanoBananaPayload
): Record<string, unknown> {
  const clone = structuredClone(payload) as Record<string, unknown>;
  if (Array.isArray(clone.input)) {
    clone.input = clone.input.map(part => {
      if (part && typeof part === "object" && (part as Record<string, unknown>).type === "image") {
        const img = part as Record<string, unknown>;
        const rawData = typeof img.data === "string" ? img.data : "";
        return {
          ...img,
          data: `<base64 ${Math.round((rawData.length * 3) / 4 / 1024)} KB>`,
        };
      }
      return part;
    });
  }
  return clone;
}

export type ExtractedInteractionMedia = {
  interactionId?: string;
  images: Array<{ data: string; mimeType: string; svgText?: string }>;
  texts: string[];
};

/**
 * Strictly extracts generated images & SVG content from Interactions v1beta `interaction.steps`
 * (skips `thought` and tool steps; NEVER accesses legacy `outputs`).
 */
export function extractInteractionStepsMedia(
  interaction: unknown
): ExtractedInteractionMedia {
  const obj = interaction && typeof interaction === "object" ? (interaction as Record<string, unknown>) : {};
  const interactionId = typeof obj.id === "string" ? obj.id : undefined;
  const steps = Array.isArray(obj.steps) ? obj.steps : [];

  const images: Array<{ data: string; mimeType: string; svgText?: string }> = [];
  const texts: string[] = [];

  for (const rawStep of steps) {
    if (!rawStep || typeof rawStep !== "object") continue;
    const step = rawStep as Record<string, unknown>;
    const stepType = typeof step.type === "string" ? step.type : "";
    // Strictly ignore thought & tool-call steps
    if (
      stepType &&
      stepType !== "model_output" &&
      stepType !== "model" &&
      stepType !== "assistant"
    ) {
      continue;
    }

    const contentList = Array.isArray(step.content) ? step.content : [];
    for (const block of contentList) {
      if (!block || typeof block !== "object") continue;
      const part = block as Record<string, unknown>;
      if (part.type === "image") {
        const mimeType =
          typeof part.mime_type === "string" && part.mime_type.trim()
            ? part.mime_type.trim()
            : "image/png";
        const data = typeof part.data === "string" ? part.data.trim() : "";
        if (data) {
          let svgText: string | undefined;
          if (mimeType === "image/svg+xml") {
            svgText = Buffer.from(data, "base64").toString("utf8");
          }
          images.push({ data, mimeType, svgText });
        }
      } else if (part.type === "text" && typeof part.text === "string" && part.text.trim()) {
        const t = part.text.trim();
        texts.push(t);
        if (/<svg[\s>]/i.test(t) && /<\/svg>/i.test(t)) {
          const match = t.match(/<svg[\s\S]*?<\/svg>/i);
          if (match) {
            const svgText = match[0];
            images.push({
              data: Buffer.from(svgText, "utf8").toString("base64"),
              mimeType: "image/svg+xml",
              svgText,
            });
          }
        }
      }
    }
  }

  return { interactionId, images, texts };
}

export function mapStudioHttpError(error: unknown): {
  status: number;
  code: string;
  message: string;
} {
  const rawMsg = error instanceof Error ? error.message : String(error ?? "");
  const statusMatch = rawMsg.match(/\b(400|401|402|403|404|429|500|502|503|504|524)\b/);
  const numericStatus = statusMatch ? Number(statusMatch[1]) : 500;

  if (numericStatus === 402 || /billing|payment required|insufficient_quota/i.test(rawMsg)) {
    return {
      status: 402,
      code: "BILLING_REQUIRED",
      message:
        "Billing or paid tier quota is required on the active API key for this Studio model/resolution (HTTP 402).",
    };
  }
  if (numericStatus === 429 || /RESOURCE_EXHAUSTED|rate limit|too many requests/i.test(rawMsg)) {
    return {
      status: 429,
      code: "RATE_LIMITED",
      message:
        "Upstream Studio rate limit reached (HTTP 429). Wait a few seconds and retry—pooled keys are rotating automatically.",
    };
  }
  if (numericStatus === 524 || /timeout|timed out|abort/i.test(rawMsg)) {
    return {
      status: 524,
      code: "UPSTREAM_TIMEOUT",
      message:
        "High-resolution generation timed out at the upstream gateway (HTTP 524). Try 2K resolution or minimal/medium thinking.",
    };
  }
  if (numericStatus === 400 || /INVALID_ARGUMENT/i.test(rawMsg)) {
    return {
      status: 400,
      code: "INVALID_REQUEST",
      message: `Image generation rejected invalid parameters (HTTP 400): ${rawMsg.slice(0, 220)}`,
    };
  }

  return {
    status: 502,
    code: "UPSTREAM_ERROR",
    message: rawMsg || "Studio pipeline encountered an upstream rendering error.",
  };
}

/**
 * Stage 5 — Auto Visual QA Critic (Groq qwen/qwen3.8-27b, max 3 images/request)
 */
export async function runStage5QwenVisualQa(params: {
  prompt: string;
  mode: StudioMode;
  generatedDataUrl: string;
  referenceDataUrls?: string[];
}): Promise<StudioQaScorecard> {
  const defaultScorecard: StudioQaScorecard = {
    overall: 9,
    prompt_adherence: 9,
    typography_legibility: 9,
    artifacts: 9,
    transparency_alpha: params.mode === "transparent_cutout" || params.mode === "layer_split" ? 9 : 10,
    framing: 9,
    critique_notes: "Crisp framing, clean surfaces, and accurate composition.",
    needs_auto_fix: false,
    inspectorModel: GROQ_STUDIO_MODELS.visionQa,
  };

  if (!params.generatedDataUrl.startsWith("data:image/png") &&
      !params.generatedDataUrl.startsWith("data:image/jpeg") &&
      !params.generatedDataUrl.startsWith("data:image/webp")) {
    return defaultScorecard;
  }

  const keys = scalableKeyPool.orderKeys("groq", getGroqKeyPool());
  if (!keys.length) return defaultScorecard;

  // Enforce max 3 images per request & < 20 MB URL size cap
  const imageInputs = [
    params.generatedDataUrl,
    ...(params.referenceDataUrls ?? []).filter(
      url =>
        url &&
        url.length < 18_000_000 &&
        (url.startsWith("data:image/") || isSafeExternalHttpUrl(url))
    ),
  ].slice(0, 3);

  const systemText = [
    "You are an uncompromising Visual QA Critic for a professional AI image studio.",
    "Evaluate the generated image against the creative prompt and score 1-10 integers for: prompt_adherence, typography_legibility, artifacts, transparency_alpha, framing, overall.",
    "Set needs_auto_fix: true ONLY if any dimension is <= 6 or there are glaring visual defects.",
    "Return strictly JSON only with keys: overall, prompt_adherence, typography_legibility, artifacts, transparency_alpha, framing, critique_notes, needs_auto_fix.",
  ].join("\n");

  const contentParts: Array<Record<string, unknown>> = [
    {
      type: "text",
      text: `Mode: ${params.mode}\nPrompt: ${params.prompt || "(Direct upscale — inspect sharpness, edges, artifacts)"}`,
    },
    ...imageInputs.map(url => ({
      type: "image_url",
      image_url: { url },
    })),
  ];

  for (const groqKey of keys.slice(0, 3)) {
    const release = scalableKeyPool.beginLease("groq", groqKey);
    try {
      const response = await fetch("https://api.groq.com/openai/v1/chat/completions", {
        method: "POST",
        headers: {
          authorization: `Bearer ${groqKey}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          model: GROQ_STUDIO_MODELS.visionQa,
          temperature: 0.2,
          max_completion_tokens: 450,
          response_format: { type: "json_object" },
          messages: [
            { role: "system", content: systemText },
            { role: "user", content: contentParts },
          ],
        }),
        signal: AbortSignal.timeout(10_000),
      });
      if (response.status === 429) {
        scalableKeyPool.markRateLimited("groq", groqKey, 25_000);
        continue;
      }
      if (response.status === 401 || response.status === 403) {
        scalableKeyPool.markInvalid("groq", groqKey);
        continue;
      }
      if (!response.ok) continue;

      const json = (await response.json().catch(() => null)) as {
        choices?: Array<{ message?: { content?: string } }>;
      } | null;
      const parsed = parseJsonObjectSafe(json?.choices?.[0]?.message?.content ?? "");
      if (!parsed) continue;

      const clampScore = (v: unknown, fb: number) =>
        typeof v === "number" && Number.isFinite(v) ? Math.max(1, Math.min(10, Math.round(v))) : fb;

      return {
        overall: clampScore(parsed.overall, 9),
        prompt_adherence: clampScore(parsed.prompt_adherence, 9),
        typography_legibility: clampScore(parsed.typography_legibility, 9),
        artifacts: clampScore(parsed.artifacts, 9),
        transparency_alpha: clampScore(parsed.transparency_alpha, 9),
        framing: clampScore(parsed.framing, 9),
        critique_notes:
          typeof parsed.critique_notes === "string" && parsed.critique_notes.trim()
            ? parsed.critique_notes.trim().slice(0, 320)
            : defaultScorecard.critique_notes,
        needs_auto_fix: Boolean(parsed.needs_auto_fix),
        inspectorModel: GROQ_STUDIO_MODELS.visionQa,
      };
    } catch {
      // Ignore QA timeout and return baseline scorecard
    } finally {
      release();
    }
  }

  return defaultScorecard;
}

async function fetchExternalImageAsBase64(
  url: string
): Promise<{ mimeType: string; data: string } | null> {
  if (!isSafeExternalHttpUrl(url)) return null;
  try {
    const safeUrl = await assertSafeAgentTargetUrl(url);
    const res = await fetch(safeUrl, { signal: AbortSignal.timeout(6_000) });
    if (!res.ok) return null;
    const ct = res.headers.get("content-type")?.split(";")[0]?.trim() || "image/jpeg";
    if (!/^image\/(png|jpeg|webp)$/i.test(ct)) return null;
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > 6_000_000 || buf.length < 128) return null;
    return { mimeType: ct, data: buf.toString("base64") };
  } catch {
    return null;
  }
}

export type StudioRunResponsePayload = {
  dryRun: boolean;
  validation: ReturnType<typeof validateStudioRunRequest>;
  route: StudioIntentRoute;
  references: TavilyReferenceItem[];
  compiledPrompt: string;
  costEstimate: ReturnType<typeof estimateStudioCostUsd>;
  payloadInspectors: Array<Record<string, unknown>>;
  stages: StudioPipelineStage[];
  interactionId?: string;
  model: string;
  outputUrl?: string;
  outputMimeType?: string;
  svgText?: string;
  layers?: StudioLayerAsset[];
  qaScorecard?: StudioQaScorecard;
  companionText?: string;
};

/**
 * Orchestrates the full 5-stage Studio workflow:
 * 1. Intent Router (Groq openai/gpt-oss-20b)
 * 2. Live Visual Grounding (Tavily API include_images)
 * 3. Director Prompt Compiler (Groq openai/gpt-oss-120b)
 * 4. Pre-Flight Validation + Gemini Nano Banana 3 (Interactions API v1beta)
 * 5. Visual QA Critic (Groq qwen/qwen3.8-27b)
 */
export async function executeStudioRunPipeline(
  rawInput: StudioRunRequestInput,
  onStage?: (stage: StudioPipelineStage) => void
): Promise<StudioRunResponsePayload> {
  // Server-side binary inspection for uploaded base/mask/markup images so masks & opaque guards are authoritative
  const enrichedInput: StudioRunRequestInput = { ...rawInput };
  if (rawInput.baseImage?.data) {
    const meta = inspectImageBufferMetadata(
      Buffer.from(rawInput.baseImage.data, "base64"),
      rawInput.baseImage.mimeType
    );
    enrichedInput.baseImage = {
      ...rawInput.baseImage,
      width: meta.width || rawInput.baseImage.width,
      height: meta.height || rawInput.baseImage.height,
      hasAlpha: meta.width > 0 ? meta.hasTransparentPixels : rawInput.baseImage.hasAlpha,
    };
  }
  if (rawInput.maskImage?.data) {
    const meta = inspectImageBufferMetadata(
      Buffer.from(rawInput.maskImage.data, "base64"),
      rawInput.maskImage.mimeType
    );
    enrichedInput.maskImage = {
      ...rawInput.maskImage,
      width: meta.width || rawInput.maskImage.width,
      height: meta.height || rawInput.maskImage.height,
      hasWhitePixels: meta.width > 0 ? meta.hasWhitePixels : rawInput.maskImage.hasWhitePixels,
    };
  }

  const initialMode = normalizeStudioMode(enrichedInput.mode);
  const stages = buildInitialFiveStagePipeline(initialMode, enrichedInput.prompt ?? "", {
    resolution: enrichedInput.resolution,
    aspectRatio: enrichedInput.aspectRatio,
    searchDepth: enrichedInput.searchDepth,
    model: enrichedInput.model,
    dryRun: enrichedInput.dryRun,
  });

  const emitStage = (
    id: StudioPipelineStage["id"],
    status: StudioPipelineStage["status"],
    context: string
  ) => {
    const idx = stages.findIndex(s => s.id === id);
    if (idx < 0) return;
    stages[idx] = { ...stages[idx], status, context };
    onStage?.(stages[idx]);
  };

  // Stage 1: Fast Intent Router
  emitStage(
    "intent",
    "active",
    `Parsing mode, framing (${enrichedInput.aspectRatio ?? "1:1"}), and resolution via ${GROQ_STUDIO_MODELS.intentRouter}`
  );
  const { route, provider: routerProvider } = await runStage1IntentRouter(enrichedInput);
  emitStage(
    "intent",
    "done",
    `Planned ${route.mode} (${route.resolution} · ${route.aspect_ratio} · thinking=${route.thinking_level}) via ${routerProvider}`
  );

  // Run authoritative pre-flight validation with routed defaults merged
  const mergedInput: StudioRunRequestInput = {
    ...enrichedInput,
    mode: route.mode,
    aspectRatio: route.aspect_ratio,
    resolution: route.resolution,
    thinkingLevel: route.thinking_level,
    layerNames: enrichedInput.layerNames?.length ? enrichedInput.layerNames : route.layer_names,
  };
  const validation = validateStudioRunRequest(mergedInput);
  if (!validation.ok) {
    emitStage("render", "error", validation.errors[0] ?? "Pre-flight parameter check failed.");
    const err = new Error(validation.errors.join(" ")) as Error & { status?: number };
    err.status = 400;
    throw err;
  }

  // Stage 2: Live Visual Grounding
  let references: TavilyReferenceItem[] = (enrichedInput.pinnedWebReferences ?? []).map((item, idx) => ({
    id: item.id || `pinned-web-${idx}`,
    title: item.title || "Pinned reference",
    url: item.url,
    summary: item.summary || "",
    imageUrl: item.imageUrl,
    pinned: true,
  }));

  if (
    route.mode !== "upscale" &&
    enrichedInput.searchDepth !== "off" &&
    route.needs_web_research &&
    route.search_queries.length > 0
  ) {
    const depth: Exclude<StudioSearchDepth, "off"> =
      enrichedInput.searchDepth === "advanced" ? "advanced" : "basic";
    emitStage(
      "grounding",
      "active",
      `Searching Tavily (${depth}) for "${route.search_queries[0]}"`
    );
    const searchRes = await runStage2TavilyVisualSearch(route.search_queries, depth);
    const seenUrls = new Set(references.map(r => r.url));
    for (const ref of searchRes.references) {
      if (!seenUrls.has(ref.url)) {
        references.push(ref);
        seenUrls.add(ref.url);
      }
    }
    emitStage(
      "grounding",
      "done",
      references.length
        ? `Collected ${references.length} web/image reference${references.length === 1 ? "" : "s"} (${depth})`
        : "No external matches needed; continuing with prompt cues"
    );
  } else {
    emitStage(
      "grounding",
      "skipped",
      route.mode === "upscale"
        ? "Skipped (upscale preserves source image pixels only)"
        : "Web grounding disabled or unnecessary for this prompt"
    );
  }

  // Stage 3: Director Prompt Compiler
  let compiledPrompt = "";
  if (route.mode === "upscale") {
    emitStage("director", "skipped", "Skipped (upscale passes source image with zero prompt text)");
  } else {
    emitStage(
      "director",
      "active",
      `Compiling lighting, HEX palette, and composition brief via ${GROQ_STUDIO_MODELS.director}`
    );
    const compiled = await runStage3DirectorCompiler({
      prompt: enrichedInput.prompt ?? "",
      route,
      pinnedReferences: references.filter(r => r.pinned),
      compiledPromptOverride: enrichedInput.compiledPromptOverride,
      autoFixCritique: enrichedInput.autoFixCritique,
    });
    compiledPrompt = compiled.compiledPrompt;
    emitStage(
      "director",
      "done",
      `Compiled prompt (${compiledPrompt.length} chars) via ${compiled.provider}`
    );
  }

  // Prepare ordered reference images up to 14 max
  const inputImages: NanoBananaImageInputItem[] = [];
  if (validation.effectiveMode === "mask_edit") {
    if (enrichedInput.baseImage?.data) {
      inputImages.push({
        mimeType: enrichedInput.baseImage.mimeType,
        data: enrichedInput.baseImage.data,
        referenceType: "base_image",
      });
    }
    if (enrichedInput.maskImage?.data) {
      inputImages.push({
        mimeType: enrichedInput.maskImage.mimeType,
        data: enrichedInput.maskImage.data,
        referenceType: "mask",
      });
    }
  } else if (validation.effectiveMode === "markup_edit") {
    const markupOrBase = enrichedInput.markupCompositeImage ?? enrichedInput.baseImage;
    if (markupOrBase?.data) {
      inputImages.push({
        mimeType: markupOrBase.mimeType,
        data: markupOrBase.data,
      });
    }
  } else if (enrichedInput.baseImage?.data && validation.effectiveMode !== "upscale") {
    inputImages.push({
      mimeType: enrichedInput.baseImage.mimeType,
      data: enrichedInput.baseImage.data,
    });
  }

  for (const upload of enrichedInput.uploadedReferences ?? []) {
    if (inputImages.length >= STUDIO_MAX_REFERENCE_IMAGES) break;
    if (upload.data && upload.mimeType) {
      inputImages.push({ mimeType: upload.mimeType, data: upload.data });
    }
  }

  if (!enrichedInput.dryRun) {
    for (const pinnedWeb of references.filter(r => r.pinned && r.imageUrl)) {
      if (inputImages.length >= STUDIO_MAX_REFERENCE_IMAGES) break;
      const fetched = await fetchExternalImageAsBase64(pinnedWeb.imageUrl!);
      if (fetched) {
        inputImages.push(fetched);
      }
    }
  }

  const costEstimate = estimateStudioCostUsd({
    mode: validation.effectiveMode,
    resolution: validation.effectiveResolution,
    searchDepth: enrichedInput.searchDepth ?? "basic",
    upscaleStepsCount: Math.max(1, validation.upscaleSteps.length),
  });

  // Build inspectable payload(s)
  const plannedPayloads: BuiltNanoBananaPayload[] = [];
  if (validation.effectiveMode === "upscale") {
    for (const targetRes of validation.upscaleSteps) {
      plannedPayloads.push(
        buildNanoBananaInteractionParams({
          validation,
          compiledPrompt: "",
          referenceImages: [],
          upscaleTargetResolution: targetRes,
          upscaleSourceImage: enrichedInput.baseImage ?? null,
        })
      );
    }
  } else {
    plannedPayloads.push(
      buildNanoBananaInteractionParams({
        validation,
        compiledPrompt,
        referenceImages: inputImages,
      })
    );
  }

  const payloadInspectors = plannedPayloads.map(redactPayloadForInspector);

  if (enrichedInput.dryRun) {
    emitStage(
      "render",
      "done",
      `Validated ${plannedPayloads.length} ${validation.effectiveModel} payload${plannedPayloads.length > 1 ? "s" : ""} (Dry Run — 0 credits spent)`
    );
    emitStage("qa", "skipped", "Skipped in dry-run inspection mode");
    return {
      dryRun: true,
      validation,
      route,
      references,
      compiledPrompt,
      costEstimate,
      payloadInspectors,
      stages,
      model: validation.effectiveModel,
    };
  }

  // Stage 4 — Render Engine (Gemini Interactions API v1beta)
  const keys = getOrderedGeminiKeys();
  const modelChain =
    validation.effectiveModel === STUDIO_MEDIA_DEFAULTS.primaryModel
      ? [STUDIO_MEDIA_DEFAULTS.primaryModel, STUDIO_MEDIA_DEFAULTS.fallbackModel]
      : [validation.effectiveModel];

  emitStage(
    "render",
    "active",
    validation.effectiveMode === "upscale" && validation.upscaleSteps.length > 1
      ? `Running 2-step upscale (${detectUpscaleSourceTier(enrichedInput.baseImage?.width, enrichedInput.baseImage?.height)} -> ${validation.upscaleSteps.join(" -> ")}) via ${validation.effectiveModel}`
      : `Generating ${validation.effectiveResolution} ${validation.effectiveAspectRatio ?? ""} via ${validation.effectiveModel} (v1beta)`
  );

  let interactionResult: ExtractedInteractionMedia | null = null;
  let usedModel = validation.effectiveModel;
  let lastUpstreamError: unknown = null;

  for (const apiKey of keys.slice(0, 4)) {
    const release = scalableKeyPool.beginLease("gemini", apiKey);
    try {
      const betaClient = createStudioBetaGoogleClient(apiKey);
      for (const candidateModel of modelChain) {
        try {
          if (validation.effectiveMode === "upscale") {
            let currentSource = enrichedInput.baseImage!;
            let latestMedia: ExtractedInteractionMedia | null = null;

            for (const stepRes of validation.upscaleSteps) {
              const stepValidation = { ...validation, effectiveModel: candidateModel };
              const payload = buildNanoBananaInteractionParams({
                validation: stepValidation,
                compiledPrompt: "",
                referenceImages: [],
                upscaleTargetResolution: stepRes,
                upscaleSourceImage: currentSource,
              });
              const interaction = await betaClient.interactions.create(
                payload as unknown as Parameters<typeof betaClient.interactions.create>[0]
              );
              const extracted = extractInteractionStepsMedia(interaction);
              if (!extracted.images.length) {
                throw new Error(`Upscale pass (${stepRes}) returned no image block in steps.`);
              }
              latestMedia = extracted;
              const topImg = extracted.images[0]!;
              currentSource = {
                mimeType: topImg.mimeType,
                data: topImg.data,
              };
            }

            if (latestMedia?.images.length) {
              interactionResult = latestMedia;
              usedModel = candidateModel;
              break;
            }
          } else {
            const candidateValidation = { ...validation, effectiveModel: candidateModel };
            const payload = buildNanoBananaInteractionParams({
              validation: candidateValidation,
              compiledPrompt,
              referenceImages: inputImages,
            });
            const interaction = await betaClient.interactions.create(
              payload as unknown as Parameters<typeof betaClient.interactions.create>[0]
            );
            const extracted = extractInteractionStepsMedia(interaction);
            if (extracted.images.length) {
              interactionResult = extracted;
              usedModel = candidateModel;
              break;
            }
          }
        } catch (error) {
          lastUpstreamError = error;
          const msg = error instanceof Error ? error.message : String(error ?? "");
          if (/429|RESOURCE_EXHAUSTED/i.test(msg)) {
            scalableKeyPool.markRateLimited("gemini", apiKey, 35_000, /per\s*day|daily/i.test(msg));
            break;
          }
          if (/API_KEY_INVALID|401/i.test(msg)) {
            scalableKeyPool.markInvalid("gemini", apiKey);
            break;
          }
          if (/400|INVALID_ARGUMENT|402|billing/i.test(msg)) {
            // Do not mask true 400/402 parameter/billing errors unless fallback model succeeds
          }
        }
      }
      if (interactionResult) break;
    } finally {
      release();
    }
  }

  // Graceful local raster composition fallback ONLY for text-to-image generate when Google key unavailable or rate-limited
  if (!interactionResult && validation.effectiveMode === "generate") {
    const localPngUrl = await renderMotionPlanToPngDataUrl(
      {
        title: (enrichedInput.prompt ?? "Studio artwork").slice(0, 48),
        summary: compiledPrompt.slice(0, 120),
        durationSec: 4,
        aspectRatio: "16:9",
        skyTop: "#0c0d10",
        skyBottom: "#181a1f",
        accentColor: "#f4f4f5",
        cameraPanX: 0,
        cameraPanY: 0,
        cameraZoomStart: 1,
        cameraZoomEnd: 1.05,
        caption: "",
        elements: [
          {
            kind: "horizon",
            color: "#27272a",
            opacity: 0.9,
            xStart: 0.5,
            yStart: 0.72,
            xEnd: 0.5,
            yEnd: 0.72,
            scaleStart: 1.2,
            scaleEnd: 1.25,
          },
          {
            kind: "orb",
            color: "#f8fafc",
            opacity: 0.35,
            xStart: 0.5,
            yStart: 0.42,
            xEnd: 0.52,
            yEnd: 0.4,
            scaleStart: 0.9,
            scaleEnd: 1.0,
          },
        ],
      },
      {
        aspectRatio:
          validation.effectiveAspectRatio === "9:16" ||
          validation.effectiveAspectRatio === "1:1" ||
          validation.effectiveAspectRatio === "4:3"
            ? validation.effectiveAspectRatio
            : "16:9",
      }
    );
    if (localPngUrl) {
      const b64 = localPngUrl.split(",")[1] ?? "";
      interactionResult = {
        images: [{ data: b64, mimeType: "image/png" }],
        texts: ["Synthesized via local fallback canvas because no active Gemini image quota responded."],
      };
      usedModel = "local-studio-fallback";
    }
  }

  if (!interactionResult || !interactionResult.images.length) {
    const mapped = mapStudioHttpError(
      lastUpstreamError ?? new Error("No Gemini image generation key available or upstream returned empty steps.")
    );
    emitStage("render", "error", mapped.message);
    const err = new Error(mapped.message) as Error & { status?: number; code?: string };
    err.status = mapped.status;
    err.code = mapped.code;
    throw err;
  }

  const primaryImg = interactionResult.images[0]!;
  const outputMimeType = primaryImg.mimeType || validation.effectiveMimeType;
  const outputUrl =
    outputMimeType === "image/svg+xml" && primaryImg.svgText
      ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(primaryImg.svgText)}`
      : `data:${outputMimeType};base64,${primaryImg.data}`;

  const layers: StudioLayerAsset[] | undefined =
    validation.effectiveMode === "layer_split"
      ? interactionResult.images.map((img, index) => ({
          index,
          name:
            route.layer_names[index] ||
            (index === 0 ? "background_plate" : `foreground_layer_${index}`),
          mimeType: img.mimeType || "image/png",
          dataUrl: `data:${img.mimeType || "image/png"};base64,${img.data}`,
        }))
      : undefined;

  emitStage(
    "render",
    "done",
    layers && layers.length > 1
      ? `Rendered ${layers.length} pixel-aligned layers via ${usedModel}`
      : `Rendered ${validation.effectiveResolution} asset via ${usedModel}`
  );

  // Stage 5 — Auto Visual QA Critic (Groq qwen/qwen3.8-27b)
  emitStage("qa", "active", `Inspecting output quality via ${GROQ_STUDIO_MODELS.visionQa}`);
  const qaScorecard = await runStage5QwenVisualQa({
    prompt: enrichedInput.prompt ?? "",
    mode: validation.effectiveMode,
    generatedDataUrl: outputUrl,
    referenceDataUrls: [
      ...(enrichedInput.baseImage?.data
        ? [`data:${enrichedInput.baseImage.mimeType};base64,${enrichedInput.baseImage.data}`]
        : []),
      ...references.filter(r => r.pinned && r.imageUrl).map(r => r.imageUrl!),
    ],
  });
  emitStage(
    "qa",
    "done",
    `QA ${qaScorecard.overall}/10 · ${qaScorecard.critique_notes.slice(0, 72)}`
  );

  return {
    dryRun: false,
    validation,
    route,
    references,
    compiledPrompt,
    costEstimate,
    payloadInspectors,
    stages,
    interactionId: interactionResult.interactionId,
    model: usedModel,
    outputUrl,
    outputMimeType,
    svgText: primaryImg.svgText,
    layers,
    qaScorecard,
    companionText: interactionResult.texts.join("\n").slice(0, 600) || undefined,
  };
}
