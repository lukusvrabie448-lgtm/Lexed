import { LEXED_CREATOR_IDENTITY_PROMPT } from "../shared/creatorIdentity";
import {
  buildInitialMediaPipelineSteps,
  normalizeImageStyle,
  normalizeMediaAspectRatio,
  normalizeVideoFormat,
  type ImageStylePreset,
  type MediaAspectRatio,
  type MediaPipelineStep,
  type VideoFormat,
} from "../shared/mediaStudio";
import { normalizeMotionVideoPlan, type MotionVideoPlan } from "../shared/motionVideo";
import {
  createAiClient,
  createMediaBetaAiClient,
  getOrderedGeminiKeys,
} from "./google-clients";
import { getGeminiKeyPool, getGroqKeyPool, getTavilyKeyPool } from "./runtime-keys";
import { scalableKeyPool, singleFlight, TtlResponseCache } from "./scalableKeyPool";
import {
  renderMotionPlanToMp4DataUrl,
  renderMotionPlanToPngDataUrl,
  renderMp4BufferToGifDataUrl,
  renderStoryboardSlideshowMp4DataUrl,
  type StoryboardShotInput,
} from "./videoRenderer";

export type TriadMediaKind = "image" | "video";

export type TriadMediaRequest = {
  prompt: string;
  kind: TriadMediaKind;
  aspectRatio?: MediaAspectRatio;
  format?: VideoFormat;
  style?: ImageStylePreset;
  referenceImage?: {
    mimeType: string;
    data: string; // raw base64 without data: prefix
  } | null;
  onStep?: (step: MediaPipelineStep) => void;
};

export type TriadMediaResult = {
  url: string;
  mimeType: string;
  provider: string;
  summary: string;
  aspectRatio: MediaAspectRatio;
  format: VideoFormat;
  style: ImageStylePreset;
  steps: MediaPipelineStep[];
  plan?: MotionVideoPlan;
  storyboard?: { title: string; summary: string; shots: Array<{ visualPrompt: string; cameraMove: string }> };
};

export type TavilyVisualGrounding = {
  used: boolean;
  summary: string;
  snippets: string[];
  sources: Array<{ title: string; url: string }>;
};

export type TriadCreativeDirection = {
  title: string;
  summary: string;
  refinedPrompt: string;
  shots: Array<{
    visualPrompt: string;
    cameraMove: "dolly-in" | "dolly-out" | "pan-right" | "pan-left" | "crane-up";
  }>;
  motionPlan: MotionVideoPlan;
  directorProvider: "groq" | "google" | "local";
};

const CAMERA_MOVES: Array<"dolly-in" | "dolly-out" | "pan-right" | "pan-left" | "crane-up"> = [
  "dolly-in",
  "pan-right",
  "crane-up",
  "dolly-out",
  "pan-left",
];

const STYLE_DIRECTIVES: Record<ImageStylePreset, string> = {
  natural: "authentic natural window lighting, honest textures, subtle depth of field, true-to-life color",
  editorial: "high-craft magazine editorial photography, deliberate negative space, clean geometry, refined tone curve",
  cinema: "35mm anamorphic cinema still, golden rim light, organic film grain, rich tonal contrast",
  "3d": "tactile handcrafted miniature sculpture photography, soft studio bounce light, crisp surface micro-texture",
};

export function extractTavilyVisualNotes(raw: unknown): TavilyVisualGrounding {
  const obj = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const answer = typeof obj.answer === "string" ? obj.answer.trim().slice(0, 320) : "";
  const results = Array.isArray(obj.results) ? obj.results : [];
  const snippets: string[] = [];
  const sources: Array<{ title: string; url: string }> = [];

  for (const item of results.slice(0, 4)) {
    const row = item && typeof item === "object" ? (item as Record<string, unknown>) : {};
    const title = typeof row.title === "string" ? row.title.trim().slice(0, 80) : "";
    const url = typeof row.url === "string" ? row.url.trim() : "";
    const content = typeof row.content === "string" ? row.content.replace(/\s+/g, " ").trim().slice(0, 220) : "";
    if (content) snippets.push(content);
    if (title && /^https:\/\//i.test(url)) sources.push({ title, url });
  }

  const summary =
    answer ||
    snippets[0]?.slice(0, 180) ||
    (sources.length ? `Referenced ${sources.length} visual source${sources.length === 1 ? "" : "s"}` : "");

  return {
    used: Boolean(answer || snippets.length || sources.length),
    summary,
    snippets: snippets.slice(0, 3),
    sources: sources.slice(0, 3),
  };
}

export function composeTriadImagePrompt(
  userPrompt: string,
  grounding: TavilyVisualGrounding,
  direction: { refinedPrompt?: string },
  aspectRatio: MediaAspectRatio,
  style: ImageStylePreset
): string {
  const base = direction.refinedPrompt?.trim() || userPrompt.trim();
  const groundingLine = grounding.snippets.length
    ? `Visual grounding details: ${grounding.snippets.join(" ").slice(0, 260)}.`
    : "";
  const framing =
    aspectRatio === "9:16"
      ? "vertical 9:16 framing with clean headroom"
      : aspectRatio === "1:1"
        ? "balanced square 1:1 composition"
        : aspectRatio === "4:3"
          ? "classic 4:3 editorial composition"
          : "widescreen 16:9 cinematic composition";

  return [base, STYLE_DIRECTIVES[style], framing, groundingLine, "no watermarks, no garbled text"]
    .filter(Boolean)
    .join(", ")
    .slice(0, 1200);
}

export function normalizeTriadCreativeDirection(
  raw: unknown,
  prompt: string,
  aspectRatio: MediaAspectRatio,
  style: ImageStylePreset,
  directorProvider: "groq" | "google" | "local"
): TriadCreativeDirection {
  const cleanPrompt = prompt.trim().slice(0, 320) || "cinematic scene";
  const obj = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const title =
    typeof obj.title === "string" && obj.title.trim()
      ? obj.title.trim().slice(0, 90)
      : cleanPrompt.slice(0, 48);
  const summary =
    typeof obj.summary === "string" && obj.summary.trim()
      ? obj.summary.trim().slice(0, 220)
      : `Directed concept for "${cleanPrompt.slice(0, 90)}" (${aspectRatio})`;
  const refinedPrompt =
    typeof obj.refinedPrompt === "string" && obj.refinedPrompt.trim().length > 10
      ? obj.refinedPrompt.trim().slice(0, 900)
      : `${cleanPrompt}, ${STYLE_DIRECTIVES[style]}, crisp natural lens optics, balanced exposure`;

  const rawShots = Array.isArray(obj.shots) ? obj.shots : [];
  const shots: TriadCreativeDirection["shots"] = [];
  for (let i = 0; i < rawShots.length && shots.length < 3; i += 1) {
    const item = rawShots[i] as Record<string, unknown> | undefined;
    const visualPrompt =
      typeof item?.visualPrompt === "string" && item.visualPrompt.trim().length > 8
        ? item.visualPrompt.trim().slice(0, 480)
        : "";
    if (!visualPrompt) continue;
    const rawMove = typeof item?.cameraMove === "string" ? item.cameraMove.trim() : "";
    const cameraMove = CAMERA_MOVES.includes(rawMove as (typeof CAMERA_MOVES)[number])
      ? (rawMove as (typeof CAMERA_MOVES)[number])
      : CAMERA_MOVES[shots.length % CAMERA_MOVES.length];
    shots.push({ visualPrompt, cameraMove });
  }

  const fallbackShots: TriadCreativeDirection["shots"] = [
    {
      visualPrompt: `Wide establishing shot, ${cleanPrompt}, ${STYLE_DIRECTIVES[style]}, ${aspectRatio} frame`,
      cameraMove: "dolly-in",
    },
    {
      visualPrompt: `Dynamic medium focus shot, ${cleanPrompt}, golden rim light, crisp fine textures, 50mm lens`,
      cameraMove: "pan-right",
    },
    {
      visualPrompt: `Intimate close-up finale, ${cleanPrompt}, luminous highlights, deep shadows, 85mm cinema lens`,
      cameraMove: "crane-up",
    },
  ];
  while (shots.length < 3) {
    shots.push(fallbackShots[shots.length]);
  }

  const motionPlan = normalizeMotionVideoPlan(
    obj.motionPlan && typeof obj.motionPlan === "object" ? obj.motionPlan : {},
    cleanPrompt
  );

  return {
    title,
    summary,
    refinedPrompt,
    shots,
    motionPlan,
    directorProvider,
  };
}

export function isGooglePaidOrQuotaError(error: unknown): boolean {
  const msg = error instanceof Error ? error.message : String(error ?? "");
  return /quota|billing|paid|429|RESOURCE_EXHAUSTED|PERMISSION_DENIED|API_KEY_INVALID|NOT_FOUND|404/i.test(
    msg
  );
}

function parseJsonFromModelText(text: string): Record<string, unknown> | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  const unwrapped = trimmed
    .replace(/^```json\s*/i, "")
    .replace(/^```\s*/i, "")
    .replace(/```\s*$/i, "")
    .trim();
  try {
    const parsed = JSON.parse(unwrapped) as unknown;
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;
  } catch {
    const start = unwrapped.indexOf("{");
    const end = unwrapped.lastIndexOf("}");
    if (start >= 0 && end > start) {
      try {
        const parsed = JSON.parse(unwrapped.slice(start, end + 1)) as unknown;
        return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;
      } catch {
        return null;
      }
    }
    return null;
  }
}

const groundingCache = new TtlResponseCache<TavilyVisualGrounding>(600);
const directionCache = new TtlResponseCache<TriadCreativeDirection>(600);

async function runTavilyVisualGrounding(
  prompt: string,
  kind: TriadMediaKind
): Promise<TavilyVisualGrounding> {
  const keys = scalableKeyPool.orderKeys("tavily", getTavilyKeyPool());
  if (!keys.length) {
    return { used: false, summary: "", snippets: [], sources: [] };
  }

  const normalizedQuery =
    kind === "video"
      ? `${prompt.trim().slice(0, 140)} cinematography lighting visual reference`
      : `${prompt.trim().slice(0, 140)} photography composition visual reference`;
  const cacheKey = `tavily:${kind}:${normalizedQuery.toLowerCase()}`;
  const cached = groundingCache.get(cacheKey);
  if (cached) return cached;

  return singleFlight.run(cacheKey, async () => {
    const again = groundingCache.get(cacheKey);
    if (again) return again;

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
            query: normalizedQuery,
            search_depth: "basic",
            include_answer: true,
            include_images: false,
            max_results: 4,
          }),
          signal: AbortSignal.timeout(7_000),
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
        const json = await response.json().catch(() => ({}));
        const parsed = extractTavilyVisualNotes(json);
        if (parsed.used) {
          groundingCache.set(cacheKey, parsed, 10 * 60_000);
        }
        return parsed;
      } catch {
        // Rotate to next healthy pooled key
      } finally {
        release();
      }
    }
    return { used: false, summary: "", snippets: [], sources: [] };
  });
}

async function runGroqCreativeDirection(
  prompt: string,
  kind: TriadMediaKind,
  aspectRatio: MediaAspectRatio,
  format: VideoFormat,
  style: ImageStylePreset,
  grounding: TavilyVisualGrounding
): Promise<TriadCreativeDirection | null> {
  const keys = scalableKeyPool.orderKeys("groq", getGroqKeyPool());
  if (!keys.length) return null;

  const systemText = [
    LEXED_CREATOR_IDENTITY_PROMPT,
    "You are the creative director for Lexed Studio (Galaxe 1 for video/GIF reels, Create Image for still photography).",
    "Return strictly valid JSON only (no markdown fences) with keys:",
    `- title (short string), summary (1 concise sentence), refinedPrompt (rich art-directed ${kind} prompt tailored to ${aspectRatio} and ${style} aesthetic, no watermarks/garbled text),`,
    "- shots (array of exactly 3 objects with { visualPrompt, cameraMove } where cameraMove is one of dolly-in, dolly-out, pan-right, pan-left, crane-up),",
    "- motionPlan (object with title, summary, durationSec 4-6, skyTop hex, skyBottom hex, accentColor hex, cameraPanX, cameraPanY, cameraZoomStart, cameraZoomEnd, caption, elements array of 6-8 layered visual items using kind horizon/orb/wave/grid/beam/ring/silhouettes/particles/trail).",
    kind === "video" && format === "gif"
      ? "Optimize pacing and motion for a smooth seamless looping animated GIF."
      : "",
  ]
    .filter(Boolean)
    .join("\n");

  const userText = [
    `Request: ${prompt.trim()}`,
    `Mode: ${kind === "video" ? `Galaxe 1 (${format.toUpperCase()})` : `Image (${style})`}`,
    `Aspect ratio: ${aspectRatio}`,
    grounding.snippets.length
      ? `Visual grounding notes: ${grounding.snippets.join(" | ").slice(0, 500)}`
      : "Visual grounding notes: none provided",
  ].join("\n");

  for (const groqKey of keys.slice(0, 4)) {
    const release = scalableKeyPool.beginLease("groq", groqKey);
    try {
      for (const model of ["openai/gpt-oss-120b", "openai/gpt-oss-20b"]) {
        try {
          const response = await fetch("https://api.groq.com/openai/v1/chat/completions", {
            method: "POST",
            headers: {
              authorization: `Bearer ${groqKey}`,
              "content-type": "application/json",
            },
            body: JSON.stringify({
              model,
              temperature: 0.55,
              max_completion_tokens: 1400,
              response_format: { type: "json_object" },
              messages: [
                { role: "system", content: systemText },
                { role: "user", content: userText },
              ],
            }),
            signal: AbortSignal.timeout(10_000),
          });
          if (response.status === 429) {
            scalableKeyPool.markRateLimited("groq", groqKey, 25_000);
            break;
          }
          if (response.status === 401 || response.status === 403) {
            scalableKeyPool.markInvalid("groq", groqKey);
            break;
          }
          if (!response.ok) continue;
          const json = (await response.json().catch(() => null)) as {
            choices?: Array<{ message?: { content?: string } }>;
          } | null;
          const content = json?.choices?.[0]?.message?.content ?? "";
          const parsed = parseJsonFromModelText(content);
          if (parsed) {
            return normalizeTriadCreativeDirection(parsed, prompt, aspectRatio, style, "groq");
          }
        } catch {
          // Try next Groq model bucket
        }
      }
    } finally {
      release();
    }
  }

  return null;
}

async function runGoogleCreativeDirectionFallback(
  prompt: string,
  kind: TriadMediaKind,
  aspectRatio: MediaAspectRatio,
  format: VideoFormat,
  style: ImageStylePreset,
  grounding: TavilyVisualGrounding
): Promise<TriadCreativeDirection> {
  const keys = getOrderedGeminiKeys();
  if (!keys.length) {
    return normalizeTriadCreativeDirection({}, prompt, aspectRatio, style, "local");
  }

  for (const apiKey of keys.slice(0, 3)) {
    const release = scalableKeyPool.beginLease("gemini", apiKey);
    try {
      const client = createAiClient(apiKey);
      const interaction = await client.interactions.create({
        model: "gemini-helium",
        system_instruction: `${LEXED_CREATOR_IDENTITY_PROMPT}\nYou are the creative director for Lexed Studio. Return strictly JSON only with keys: title, summary, refinedPrompt, shots (3 objects: visualPrompt, cameraMove), motionPlan (title, summary, durationSec, skyTop, skyBottom, accentColor, cameraPanX, cameraPanY, cameraZoomStart, cameraZoomEnd, caption, elements).`,
        input: [
          `Request: ${prompt.trim()}`,
          `Mode: ${kind === "video" ? `Galaxe 1 (${format})` : `Image (${style})`}`,
          `Aspect ratio: ${aspectRatio}`,
          grounding.snippets.length ? `Grounding: ${grounding.snippets.join(" | ").slice(0, 400)}` : "",
        ]
          .filter(Boolean)
          .join("\n"),
        store: false,
        response_format: {
          type: "text",
          mime_type: "application/json",
        },
      });
      const parsed = parseJsonFromModelText(interaction.output_text ?? "");
      if (parsed) {
        return normalizeTriadCreativeDirection(parsed, prompt, aspectRatio, style, "google");
      }
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error ?? "");
      if (/429|RESOURCE_EXHAUSTED/i.test(msg)) {
        scalableKeyPool.markRateLimited("gemini", apiKey, 30_000, /per\s*day|daily/i.test(msg));
      } else if (/API_KEY_INVALID|401/i.test(msg)) {
        scalableKeyPool.markInvalid("gemini", apiKey);
      }
    } finally {
      release();
    }
  }

  return normalizeTriadCreativeDirection({}, prompt, aspectRatio, style, "local");
}

async function tryGoogleImageGeneration(
  prompt: string,
  aspectRatio: MediaAspectRatio,
  referenceImage?: TriadMediaRequest["referenceImage"]
): Promise<{ buffer: Buffer; mimeType: string; model: string } | null> {
  const keys = getOrderedGeminiKeys();
  if (!keys.length) return null;

  const inputPayload =
    referenceImage?.data && referenceImage?.mimeType
      ? [
          {
            type: "image" as const,
            data: referenceImage.data,
            mime_type: referenceImage.mimeType,
          },
          { type: "text" as const, text: prompt },
        ]
      : prompt;

  const candidates = ["gemini-3.1-flash-lite-image", "gemini-nano-banana-3"] as const;
  for (const apiKey of keys.slice(0, 4)) {
    const release = scalableKeyPool.beginLease("gemini", apiKey);
    try {
      const client = createAiClient(apiKey);
      for (const model of candidates) {
        try {
          const interaction = await client.interactions.create({
            model,
            input: inputPayload,
            response_format: {
              type: "image",
              aspect_ratio: aspectRatio,
              ...(model === "gemini-nano-banana-3" ? { image_size: "1K" } : {}),
            },
            store: false,
          });
          const img = interaction.output_image;
          if (img?.data) {
            return {
              buffer: Buffer.from(img.data, "base64"),
              mimeType: img.mime_type || "image/png",
              model,
            };
          }
        } catch (error) {
          const msg = error instanceof Error ? error.message : String(error ?? "");
          if (/429|RESOURCE_EXHAUSTED/i.test(msg)) {
            scalableKeyPool.markRateLimited("gemini", apiKey, 35_000, /per\s*day|daily/i.test(msg));
            break;
          }
          if (/API_KEY_INVALID|401/i.test(msg)) {
            scalableKeyPool.markInvalid("gemini", apiKey);
            break;
          }
        }
      }
    } finally {
      release();
    }
  }

  return null;
}

async function tryGoogleOmniVideoGeneration(
  prompt: string,
  aspectRatio: MediaAspectRatio,
  format: VideoFormat,
  referenceImage?: TriadMediaRequest["referenceImage"]
): Promise<{ buffer: Buffer; mimeType: string; model: string } | null> {
  const keys = getOrderedGeminiKeys();
  if (!keys.length) return null;

  const omniAspect: "16:9" | "9:16" = aspectRatio === "9:16" ? "9:16" : "16:9";
  const inputPayload =
    referenceImage?.data && referenceImage?.mimeType
      ? [
          {
            type: "image" as const,
            data: referenceImage.data,
            mime_type: referenceImage.mimeType,
          },
          { type: "text" as const, text: prompt },
        ]
      : prompt;

  for (const apiKey of keys.slice(0, 4)) {
    const release = scalableKeyPool.beginLease("gemini", apiKey);
    try {
      const betaClient = createMediaBetaAiClient(apiKey);
      const interaction = await betaClient.interactions.create(
        {
          model: "gemini-omni-1.2-flash",
          input: inputPayload,
          background: false,
          store: false,
          stream: false,
          response_format: {
            type: "video",
            aspect_ratio: omniAspect,
            duration: format === "gif" ? "4s" : "6s",
            resolution: "720p",
          },
        },
        { timeout: 120_000 }
      );

      const videoPart = interaction.output_video;
      if (videoPart?.data) {
        return {
          buffer: Buffer.from(videoPart.data, "base64"),
          mimeType: videoPart.mime_type || "video/mp4",
          model: "gemini-omni-1.2-flash",
        };
      }

      if (videoPart?.uri) {
        const parsedUri = new URL(videoPart.uri);
        if (
          parsedUri.protocol === "https:" &&
          parsedUri.hostname === "generativelanguage.googleapis.com"
        ) {
          const upstream = await fetch(parsedUri, {
            headers: { "x-goog-api-key": apiKey },
            signal: AbortSignal.timeout(30_000),
          });
          if (upstream.ok) {
            return {
              buffer: Buffer.from(await upstream.arrayBuffer()),
              mimeType: "video/mp4",
              model: "gemini-omni-1.2-flash",
            };
          }
        }
      }
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error ?? "");
      if (/429|RESOURCE_EXHAUSTED/i.test(msg)) {
        scalableKeyPool.markRateLimited("gemini", apiKey, 35_000, /per\s*day|daily/i.test(msg));
        continue;
      }
      if (/API_KEY_INVALID|401/i.test(msg)) {
        scalableKeyPool.markInvalid("gemini", apiKey);
        continue;
      }
      // Paid/model unavailable on this tier — exit quickly to 3-shot / motion engine
      break;
    } finally {
      release();
    }
  }

  return null;
}

export async function runTriadMediaPipeline(
  request: TriadMediaRequest
): Promise<TriadMediaResult> {
  const aspectRatio = normalizeMediaAspectRatio(
    request.aspectRatio,
    request.kind === "video" ? "16:9" : "4:3"
  );
  const format = normalizeVideoFormat(request.format);
  const style = normalizeImageStyle(request.style);

  const shortSubject = request.prompt.trim().slice(0, 52);
  const steps = buildInitialMediaPipelineSteps(request.kind, format, request.prompt);
  const emitStep = (
    id: MediaPipelineStep["id"],
    status: MediaPipelineStep["status"],
    detail?: string,
    provider?: string
  ) => {
    const idx = steps.findIndex(s => s.id === id);
    if (idx < 0) return;
    steps[idx] = {
      ...steps[idx],
      status,
      ...(detail !== undefined ? { detail } : {}),
      ...(provider ? { provider } : {}),
    };
    request.onStep?.(steps[idx]);
  };

  // Stage 1: Reference Grounding
  emitStep(
    "tavily",
    "active",
    `Searching visual references for "${shortSubject}"…`,
    "Tavily Search"
  );
  const grounding = await runTavilyVisualGrounding(request.prompt, request.kind);
  if (grounding.used) {
    emitStep(
      "tavily",
      "done",
      grounding.sources.length
        ? `Grounded "${shortSubject}" with ${grounding.sources.length} visual source${grounding.sources.length === 1 ? "" : "s"}`
        : `Visual cues gathered for "${shortSubject}"`,
      "Tavily Search"
    );
  } else {
    emitStep(
      "tavily",
      "done",
      `Using prompt framing cues for "${shortSubject}"`,
      "Visual Context"
    );
  }

  // Stage 2: Creative Direction & Storyboard (cached + single-flight coalesced)
  emitStep(
    "groq",
    "active",
    request.kind === "video"
      ? `Composing 3-shot ${aspectRatio} storyboard for "${shortSubject}"…`
      : `Planning ${style} ${aspectRatio} lens, lighting & palette brief…`,
    "Prompt Direction"
  );
  const dirCacheKey = `dir:${request.kind}:${aspectRatio}:${format}:${style}:${request.prompt.trim().toLowerCase()}`;
  let direction = directionCache.get(dirCacheKey);
  if (!direction) {
    direction = await singleFlight.run(dirCacheKey, async () => {
      const fromGroq = await runGroqCreativeDirection(
        request.prompt,
        request.kind,
        aspectRatio,
        format,
        style,
        grounding
      );
      if (fromGroq) return fromGroq;
      return runGoogleCreativeDirectionFallback(
        request.prompt,
        request.kind,
        aspectRatio,
        format,
        style,
        grounding
      );
    });
    if (direction.directorProvider !== "local") {
      directionCache.set(dirCacheKey, direction, 5 * 60_000);
    }
  }
  emitStep(
    "groq",
    "done",
    `Brief locked: "${direction.title}" (${aspectRatio})`,
    direction.directorProvider === "groq"
      ? "openai/gpt-oss-120b"
      : direction.directorProvider === "google"
        ? "Gemini Director"
        : "Brief Planner"
  );

  // Stage 3 & 4: Media Synthesis + Mastering
  if (request.kind === "image") {
    const finalImagePrompt = composeTriadImagePrompt(
      request.prompt,
      grounding,
      direction,
      aspectRatio,
      style
    );
    emitStep(
      "google",
      "active",
      `Rendering ${aspectRatio} ${style} image for "${direction.title}"…`,
      "Image Render"
    );
    const googleImg = await tryGoogleImageGeneration(
      finalImagePrompt,
      aspectRatio,
      request.referenceImage
    );

    if (googleImg) {
      emitStep(
        "google",
        "done",
        `Generated ${aspectRatio} ${style} asset via ${googleImg.model}`,
        googleImg.model
      );
      emitStep(
        "master",
        "active",
        `Packaging ${googleImg.mimeType.split("/")[1]?.toUpperCase() || "PNG"} output for "${direction.title}"…`,
        "Asset Delivery"
      );
      const dataUrl = `data:${googleImg.mimeType};base64,${googleImg.buffer.toString("base64")}`;
      emitStep("master", "done", `Delivered (${aspectRatio} · ${style})`, "Ready");
      return {
        url: dataUrl,
        mimeType: googleImg.mimeType,
        provider: googleImg.model,
        summary: direction.summary,
        aspectRatio,
        format: "video",
        style,
        steps,
        plan: direction.motionPlan,
      };
    }

    emitStep(
      "google",
      "fallback",
      `Composing layered vector/raster frame for "${direction.title}" (${aspectRatio})…`,
      "Fallback Renderer"
    );
    emitStep("master", "active", `Encoding ${aspectRatio} PNG frame…`, "Asset Delivery");
    const localPng = await renderMotionPlanToPngDataUrl(direction.motionPlan, { aspectRatio });
    if (!localPng) {
      throw new Error("Could not render the artwork frame. Please retry.");
    }
    emitStep("master", "done", `Delivered (${aspectRatio})`, "Ready");
    return {
      url: localPng,
      mimeType: "image/png",
      provider: "Galaxe Studio",
      summary: direction.summary,
      aspectRatio,
      format: "video",
      style,
      steps,
      plan: direction.motionPlan,
    };
  }

  // Video / GIF (Lexed Reel · Galaxe 1)
  const omniAspect: MediaAspectRatio = aspectRatio === "9:16" ? "9:16" : "16:9";
  emitStep(
    "google",
    "active",
    format === "gif"
      ? `Synthesizing ${omniAspect} motion frames for "${direction.title}"…`
      : `Synthesizing ${omniAspect} 720p reel for "${direction.title}"…`,
    "gemini-omni-1.2-flash"
  );

  // 3A. Direct video synthesis across pooled engine keys
  const omniVideo = await tryGoogleOmniVideoGeneration(
    composeTriadImagePrompt(request.prompt, grounding, direction, omniAspect, "cinema"),
    omniAspect,
    format,
    request.referenceImage
  );

  if (omniVideo) {
    emitStep("google", "done", `Synthesized cinema pass (${omniAspect})`, omniVideo.model);
    if (format === "gif") {
      emitStep("master", "active", "Encoding palette-optimized looping GIF…", "GIF Encoder");
      const gifUrl = await renderMp4BufferToGifDataUrl(omniVideo.buffer, {
        aspectRatio: omniAspect,
        fps: 12,
        maxDurationSec: 4,
      });
      if (gifUrl) {
        emitStep("master", "done", `GIF ready (${omniAspect})`, "Galaxe 1");
        return {
          url: gifUrl,
          mimeType: "image/gif",
          provider: "Galaxe 1",
          summary: `${direction.summary} · Looping GIF`,
          aspectRatio: omniAspect,
          format,
          style,
          steps,
          storyboard: {
            title: direction.title,
            summary: direction.summary,
            shots: direction.shots,
          },
        };
      }
    }

    emitStep("master", "done", `MP4 reel ready (${omniAspect} · 720p)`, "Galaxe 1");
    return {
      url: `data:${omniVideo.mimeType};base64,${omniVideo.buffer.toString("base64")}`,
      mimeType: omniVideo.mimeType,
      provider: "Galaxe 1",
      summary: direction.summary,
      aspectRatio: omniAspect,
      format: "video",
      style,
      steps,
      storyboard: {
        title: direction.title,
        summary: direction.summary,
        shots: direction.shots,
      },
    };
  }

  // 3B. 3-Shot Storyboard Keyframes -> FFmpeg MP4 / GIF
  const shotResults = await Promise.allSettled(
    direction.shots.map(async (shot): Promise<StoryboardShotInput> => {
      const img = await tryGoogleImageGeneration(shot.visualPrompt, omniAspect);
      if (!img) throw new Error("Keyframe unavailable");
      return {
        buffer: img.buffer,
        mimeType: img.mimeType,
        cameraMove: shot.cameraMove,
      };
    })
  );
  const validShots: StoryboardShotInput[] = [];
  for (const r of shotResults) {
    if (r.status === "fulfilled") validShots.push(r.value);
  }

  if (validShots.length > 0) {
    emitStep(
      "google",
      "done",
      `Generated ${validShots.length} storyboard keyframes for "${direction.title}"`,
      "Storyboard Frames"
    );
    emitStep(
      "master",
      "active",
      format === "gif"
        ? `Stitching ${validShots.length} keyframes into looping GIF…`
        : `Cutting ${validShots.length} camera-moved shots into 720p MP4…`,
      "FFmpeg Cut"
    );
    const mp4Url = await renderStoryboardSlideshowMp4DataUrl(validShots, {
      aspectRatio: omniAspect,
    });
    if (mp4Url) {
      if (format === "gif") {
        const b64 = mp4Url.split(",")[1] ?? "";
        const gifUrl = await renderMp4BufferToGifDataUrl(Buffer.from(b64, "base64"), {
          aspectRatio: omniAspect,
          fps: 12,
          maxDurationSec: 5,
        });
        if (gifUrl) {
          emitStep("master", "done", `GIF ready (${omniAspect})`, "Galaxe 1");
          return {
            url: gifUrl,
            mimeType: "image/gif",
            provider: "Galaxe 1",
            summary: `${direction.summary} · ${validShots.length}-shot animated GIF`,
            aspectRatio: omniAspect,
            format,
            style,
            steps,
            storyboard: {
              title: direction.title,
              summary: direction.summary,
              shots: direction.shots,
            },
          };
        }
      }
      emitStep("master", "done", `MP4 ready (${validShots.length} shots · ${omniAspect})`, "Galaxe 1");
      return {
        url: mp4Url,
        mimeType: "video/mp4",
        provider: "Galaxe 1",
        summary: `${direction.summary} · ${validShots.length}-shot cut @ ${omniAspect}`,
        aspectRatio: omniAspect,
        format: "video",
        style,
        steps,
        storyboard: {
          title: direction.title,
          summary: direction.summary,
          shots: direction.shots,
        },
      };
    }
  }

  // 3C. Local Cinema Motion Engine
  emitStep(
    "google",
    "fallback",
    `Rendering layered motion sequence for "${direction.title}"…`,
    "Motion Compositor"
  );
  emitStep(
    "master",
    "active",
    format === "gif" ? "Encoding animated GIF loop…" : "Rendering 720p MP4 reel…",
    "Video Mastering"
  );

  const mp4Url = await renderMotionPlanToMp4DataUrl(direction.motionPlan, {
    aspectRatio: omniAspect,
  });
  if (mp4Url && format === "gif") {
    const b64 = mp4Url.split(",")[1] ?? "";
    const gifUrl = await renderMp4BufferToGifDataUrl(Buffer.from(b64, "base64"), {
      aspectRatio: omniAspect,
      fps: 12,
      maxDurationSec: 5,
    });
    if (gifUrl) {
      emitStep("master", "done", `Motion GIF ready (${omniAspect})`);
      return {
        url: gifUrl,
        mimeType: "image/gif",
        provider: "Galaxe 1",
        summary: `${direction.summary} · Looping GIF`,
        aspectRatio: omniAspect,
        format,
        style,
        steps,
        plan: direction.motionPlan,
        storyboard: {
          title: direction.title,
          summary: direction.summary,
          shots: direction.shots,
        },
      };
    }
  }
  if (mp4Url) {
    emitStep("master", "done", `Motion MP4 ready (${omniAspect})`);
    return {
      url: mp4Url,
      mimeType: "video/mp4",
      provider: "Galaxe 1",
      summary: direction.summary,
      aspectRatio: omniAspect,
      format: "video",
      style,
      steps,
      plan: direction.motionPlan,
      storyboard: {
        title: direction.title,
        summary: direction.summary,
        shots: direction.shots,
      },
    };
  }

  const keyCount =
    getGeminiKeyPool().length + getGroqKeyPool().length + getTavilyKeyPool().length;
  throw new Error(
    keyCount > 0
      ? "Could not render Galaxe 1 output. Please retry with another prompt."
      : "Galaxe 1 engine keys are not configured yet."
  );
}
