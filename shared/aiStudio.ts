export type StudioMode =
  | "generate"
  | "transparent_cutout"
  | "mask_edit"
  | "markup_edit"
  | "layer_split"
  | "svg_layer"
  | "upscale"
  | "perceive";

export type StudioAspectRatio =
  | "1:1"
  | "16:9"
  | "9:16"
  | "3:4"
  | "4:3"
  | "3:2"
  | "1:4"
  | "1:8"
  | "4:1"
  | "8:1";

export type StudioResolution = "1K" | "2K" | "4K" | "8K";
export type StudioThinkingLevel = "minimal" | "medium" | "high";
export type StudioSearchDepth = "off" | "basic" | "advanced";
export type StudioOutputMime = "image/png" | "image/jpeg";

export const STUDIO_MAX_REFERENCE_IMAGES = 14;

export const STUDIO_MODE_OPTIONS: Array<{
  id: StudioMode;
  label: string;
  shortLabel: string;
  description: string;
}> = [
  {
    id: "generate",
    label: "Generate",
    shortLabel: "Generate",
    description: "Text-to-image & conversational multi-turn edits",
  },
  {
    id: "transparent_cutout",
    label: "Cutout RGBA",
    shortLabel: "Cutout",
    description: "Native transparent alpha PNG cutout",
  },
  {
    id: "mask_edit",
    label: "Mask Inpaint",
    shortLabel: "Mask Edit",
    description: "Binary mask painting on an opaque base image",
  },
  {
    id: "markup_edit",
    label: "Doodle Markup",
    shortLabel: "Doodle",
    description: "Sketch arrows & callouts directly over image",
  },
  {
    id: "layer_split",
    label: "Layer Split",
    shortLabel: "Layers",
    description: "Decompose scene into 3-6 stacked RGBA PNG layers",
  },
  {
    id: "svg_layer",
    label: "Editable SVG",
    shortLabel: "SVG",
    description: "Layered editable vector graphic + preview",
  },
  {
    id: "upscale",
    label: "Upscale",
    shortLabel: "Upscale",
    description: "Resolution upscale with auto 1K -> 2K -> 8K chain",
  },
  {
    id: "perceive",
    label: "3D & Depth",
    shortLabel: "Perceive",
    description: "Segmentation masks, metric depth & surface normals",
  },
];

export const STUDIO_ASPECT_RATIOS: StudioAspectRatio[] = [
  "1:1",
  "16:9",
  "9:16",
  "4:3",
  "3:4",
  "3:2",
  "1:4",
  "1:8",
  "4:1",
  "8:1",
];

export const STUDIO_RESOLUTIONS: StudioResolution[] = ["1K", "2K", "4K", "8K"];
export const STUDIO_THINKING_LEVELS: StudioThinkingLevel[] = ["minimal", "medium", "high"];

export const STUDIO_DEFAULT_MODELS = [
  { id: "gemini-nano-banana-3", label: "Nano Banana 3 (v1beta)" },
  { id: "gemini-nano-banana-2.1", label: "Nano Banana 2.1" },
] as const;

export type StudioIntentRoute = {
  mode: StudioMode;
  needs_web_research: boolean;
  search_queries: string[];
  aspect_ratio: StudioAspectRatio;
  resolution: StudioResolution;
  thinking_level: StudioThinkingLevel;
  layer_names: string[];
};

export type TavilyReferenceItem = {
  id: string;
  title: string;
  url: string;
  summary: string;
  imageUrl?: string;
  pinned: boolean;
};

export type StudioReferenceAsset = {
  id: string;
  name: string;
  mimeType: string;
  data: string; // raw base64 without data: prefix
  width?: number;
  height?: number;
  hasAlpha?: boolean;
  role?: "reference" | "base_image" | "mask" | "markup";
};

export type StudioLayerAsset = {
  index: number;
  name: string;
  mimeType: string;
  dataUrl: string;
};

export type StudioQaScorecard = {
  overall: number;
  prompt_adherence: number;
  typography_legibility: number;
  artifacts: number;
  transparency_alpha: number;
  framing: number;
  critique_notes: string;
  needs_auto_fix: boolean;
  inspectorModel: string;
};

export type StudioPipelineStageId =
  | "intent"
  | "grounding"
  | "director"
  | "render"
  | "qa";

export type StudioPipelineStage = {
  id: StudioPipelineStageId;
  stageNumber: 1 | 2 | 3 | 4 | 5;
  title: string;
  context: string;
  status: "pending" | "active" | "done" | "skipped" | "error";
};

export type StudioRunRequestInput = {
  prompt?: string;
  mode?: StudioMode;
  aspectRatio?: StudioAspectRatio;
  resolution?: StudioResolution;
  thinkingLevel?: StudioThinkingLevel;
  outputMimeType?: StudioOutputMime;
  searchDepth?: StudioSearchDepth;
  model?: string;
  compiledPromptOverride?: string;
  previousInteractionId?: string;
  previousInteractionModel?: string;
  dryRun?: boolean;
  layerNames?: string[];
  baseImage?: {
    mimeType: string;
    data: string;
    width?: number;
    height?: number;
    hasAlpha?: boolean;
  } | null;
  maskImage?: {
    mimeType: string;
    data: string;
    width?: number;
    height?: number;
    hasWhitePixels?: boolean;
  } | null;
  markupCompositeImage?: {
    mimeType: string;
    data: string;
    width?: number;
    height?: number;
  } | null;
  uploadedReferences?: Array<{
    id?: string;
    name?: string;
    mimeType: string;
    data: string;
  }>;
  pinnedWebReferences?: Array<{
    id?: string;
    title?: string;
    url: string;
    summary?: string;
    imageUrl?: string;
  }>;
  autoFixCritique?: string;
};

export type StudioCostEstimate = {
  totalUsd: number;
  breakdown: {
    intentRouterUsd: number;
    tavilyGroundingUsd: number;
    promptDirectorUsd: number;
    imageRenderUsd: number;
    visionQaUsd: number;
  };
};

export type StudioValidationResult = {
  ok: boolean;
  errors: string[];
  warnings: string[];
  effectiveModel: string;
  effectiveMode: StudioMode;
  effectiveMimeType: StudioOutputMime | "image/svg+xml";
  effectiveAspectRatio?: StudioAspectRatio;
  effectiveResolution: StudioResolution;
  effectiveThinkingLevel?: StudioThinkingLevel;
  effectivePreviousInteractionId?: string;
  sessionResetReason?: string;
  backgroundMode?: "transparent";
  upscaleSteps: StudioResolution[];
  totalReferenceCount: number;
  allowWebTools: boolean;
};

export function normalizeStudioMode(value: unknown): StudioMode {
  switch (value) {
    case "generate":
    case "transparent_cutout":
    case "mask_edit":
    case "markup_edit":
    case "layer_split":
    case "svg_layer":
    case "upscale":
    case "perceive":
      return value;
    default:
      return "generate";
  }
}

export function normalizeStudioAspectRatio(
  value: unknown,
  fallback: StudioAspectRatio = "1:1"
): StudioAspectRatio {
  if (
    typeof value === "string" &&
    (STUDIO_ASPECT_RATIOS as string[]).includes(value)
  ) {
    return value as StudioAspectRatio;
  }
  return fallback;
}

export function normalizeStudioResolution(
  value: unknown,
  fallback: StudioResolution = "2K"
): StudioResolution {
  if (
    typeof value === "string" &&
    (STUDIO_RESOLUTIONS as string[]).includes(value.toUpperCase())
  ) {
    return value.toUpperCase() as StudioResolution;
  }
  return fallback;
}

export function normalizeStudioThinkingLevel(
  value: unknown,
  fallback: StudioThinkingLevel = "medium"
): StudioThinkingLevel {
  if (value === "minimal" || value === "medium" || value === "high") {
    return value;
  }
  // Never pass deprecated or invalid "low" / "xhigh" to gemini-nano-banana-3
  if (value === "low") return "minimal";
  if (value === "xhigh") return "high";
  return fallback;
}

export function enforceMaxReferenceCount<T>(items: T[], max = STUDIO_MAX_REFERENCE_IMAGES): T[] {
  return items.slice(0, Math.max(0, max));
}

export function detectUpscaleSourceTier(width?: number, height?: number): "1K" | "2K+" {
  if (!width || !height) return "1K";
  return Math.max(width, height) <= 1400 ? "1K" : "2K+";
}

export function estimateStudioCostUsd(params: {
  mode: StudioMode;
  resolution: StudioResolution;
  searchDepth: StudioSearchDepth;
  upscaleStepsCount?: number;
}): StudioCostEstimate {
  const resPrice: Record<StudioResolution, number> = {
    "1K": 0.035,
    "2K": 0.065,
    "4K": 0.115,
    "8K": 0.19,
  };
  const passes = Math.max(1, params.upscaleStepsCount ?? 1);
  const intentRouterUsd = 0.001;
  const tavilyGroundingUsd =
    params.mode === "upscale" || params.searchDepth === "off"
      ? 0
      : params.searchDepth === "advanced"
        ? 0.012
        : 0.006;
  const promptDirectorUsd = params.mode === "upscale" ? 0 : 0.004;
  const imageRenderUsd = Number((resPrice[params.resolution] * passes).toFixed(4));
  const visionQaUsd = params.mode === "upscale" ? 0.002 : 0.003;
  const totalUsd = Number(
    (
      intentRouterUsd +
      tavilyGroundingUsd +
      promptDirectorUsd +
      imageRenderUsd +
      visionQaUsd
    ).toFixed(4)
  );
  return {
    totalUsd,
    breakdown: {
      intentRouterUsd,
      tavilyGroundingUsd,
      promptDirectorUsd,
      imageRenderUsd,
      visionQaUsd,
    },
  };
}

export function validateStudioRunRequest(
  input: StudioRunRequestInput
): StudioValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];

  const effectiveMode = normalizeStudioMode(input.mode);
  const effectiveModel = input.model?.trim() || "gemini-nano-banana-3";
  let effectiveResolution = normalizeStudioResolution(
    input.resolution,
    effectiveMode === "svg_layer" ? "2K" : "2K"
  );
  let effectiveThinkingLevel: StudioThinkingLevel | undefined =
    normalizeStudioThinkingLevel(input.thinkingLevel, "medium");

  let effectiveAspectRatio: StudioAspectRatio | undefined =
    normalizeStudioAspectRatio(input.aspectRatio, "1:1");
  let effectiveMimeType: StudioOutputMime | "image/svg+xml" =
    input.outputMimeType === "image/jpeg" ? "image/jpeg" : "image/png";
  let backgroundMode: "transparent" | undefined = undefined;
  let allowWebTools =
    effectiveMode !== "svg_layer" &&
    effectiveMode !== "upscale" &&
    input.searchDepth !== "off";

  const uploadedCount = Array.isArray(input.uploadedReferences)
    ? input.uploadedReferences.length
    : 0;
  const webPinnedCount = Array.isArray(input.pinnedWebReferences)
    ? input.pinnedWebReferences.length
    : 0;
  const extraMaskInputs =
    (input.baseImage ? 1 : 0) +
    (input.maskImage ? 1 : 0) +
    (input.markupCompositeImage ? 1 : 0);
  const totalReferenceCount = uploadedCount + webPinnedCount + extraMaskInputs;

  if (totalReferenceCount > STUDIO_MAX_REFERENCE_IMAGES) {
    errors.push(
      `Too many reference images (${totalReferenceCount}/${STUDIO_MAX_REFERENCE_IMAGES}). Unpin or remove extra images to stay within Nano Banana 3's 14-image limit.`
    );
  }

  // Never mix different model IDs inside the same previous_interaction_id chain
  let effectivePreviousInteractionId = input.previousInteractionId?.trim() || undefined;
  let sessionResetReason: string | undefined;
  if (
    effectivePreviousInteractionId &&
    input.previousInteractionModel &&
    input.previousInteractionModel.trim() !== effectiveModel
  ) {
    sessionResetReason = `Started fresh interaction session because model switched from ${input.previousInteractionModel} to ${effectiveModel}.`;
    warnings.push(sessionResetReason);
    effectivePreviousInteractionId = undefined;
  }

  // Prompt presence check (skipped for upscale, which forbids user text)
  if (effectiveMode !== "upscale" && !input.prompt?.trim()) {
    errors.push("Enter a creative prompt describing the image or edit.");
  }

  // Mode-specific pre-flight guards
  if (effectiveMode === "transparent_cutout") {
    if (input.outputMimeType === "image/jpeg") {
      errors.push(
        "Transparent Cutout cannot output image/jpeg. Switch output format to image/png for alpha transparency."
      );
    }
    effectiveMimeType = "image/png";
    backgroundMode = "transparent";
  }

  if (effectiveMode === "layer_split") {
    effectiveThinkingLevel = "high";
    effectiveMimeType = "image/png";
    // Leave background undefined ("auto") so Layer 0 stays opaque and foreground layers use RGBA alpha
    backgroundMode = undefined;
  }

  if (effectiveMode === "svg_layer") {
    effectiveMimeType = "image/svg+xml";
    allowWebTools = false;
    if (effectivePreviousInteractionId) {
      warnings.push("Editable SVG generation runs single-turn only (previous interaction cleared).");
      effectivePreviousInteractionId = undefined;
    }
  }

  if (effectiveMode === "perceive") {
    effectiveThinkingLevel = "high";
  }

  let upscaleSteps: StudioResolution[] = [];
  if (effectiveMode === "upscale") {
    allowWebTools = false;
    effectiveAspectRatio = undefined;
    effectiveThinkingLevel = undefined;
    effectiveMimeType = "image/png";
    effectivePreviousInteractionId = undefined;
    if (!input.baseImage?.data) {
      errors.push("Upscale mode requires an input image.");
    } else {
      const sourceTier = detectUpscaleSourceTier(
        input.baseImage.width,
        input.baseImage.height
      );
      if (effectiveResolution === "8K" && sourceTier === "1K") {
        upscaleSteps = ["2K", "8K"];
      } else {
        upscaleSteps = [effectiveResolution];
      }
    }
  }

  if (effectiveMode === "mask_edit") {
    if (!input.baseImage?.data) {
      errors.push("Mask Inpaint requires a base image.");
    }
    if (!input.maskImage?.data) {
      errors.push("Paint a mask region on the canvas before running Mask Inpaint.");
    }
    if (input.baseImage) {
      if (
        typeof input.baseImage.width === "number" &&
        typeof input.baseImage.height === "number" &&
        (input.baseImage.width < 512 || input.baseImage.height < 512)
      ) {
        errors.push(
          `Base image is ${input.baseImage.width}x${input.baseImage.height}; Mask Inpaint requires at least 512x512 pixels.`
        );
      }
      if (input.baseImage.hasAlpha === true) {
        errors.push(
          "Base image has transparent pixels (alpha channel). Mask Inpaint requires an opaque base image."
        );
      }
    }
    if (input.maskImage) {
      if (input.maskImage.mimeType !== "image/png") {
        errors.push("Mask must be exported as lossless image/png.");
      }
      if (input.maskImage.hasWhitePixels === false) {
        errors.push(
          "Mask is blank. Paint white brush strokes over the area you want edited."
        );
      }
      if (
        input.baseImage?.width &&
        input.baseImage?.height &&
        input.maskImage.width &&
        input.maskImage.height &&
        (input.baseImage.width !== input.maskImage.width ||
          input.baseImage.height !== input.maskImage.height)
      ) {
        errors.push(
          `Mask dimensions (${input.maskImage.width}x${input.maskImage.height}) must match base image (${input.baseImage.width}x${input.baseImage.height}).`
        );
      }
    }
  }

  if (effectiveMode === "markup_edit" && !input.markupCompositeImage?.data && !input.baseImage?.data) {
    errors.push("Doodle Markup requires a base image to sketch on.");
  }

  return {
    ok: errors.length === 0,
    errors,
    warnings,
    effectiveModel,
    effectiveMode,
    effectiveMimeType,
    effectiveAspectRatio,
    effectiveResolution,
    effectiveThinkingLevel,
    effectivePreviousInteractionId,
    sessionResetReason,
    backgroundMode,
    upscaleSteps,
    totalReferenceCount,
    allowWebTools,
  };
}

export function buildInitialFiveStagePipeline(
  mode: StudioMode,
  prompt: string,
  options?: {
    resolution?: StudioResolution;
    aspectRatio?: StudioAspectRatio;
    searchDepth?: StudioSearchDepth;
    model?: string;
    dryRun?: boolean;
  }
): StudioPipelineStage[] {
  const shortPrompt = prompt.trim().slice(0, 44);
  const subject = shortPrompt ? `"${shortPrompt}"` : "the input image";
  const res = options?.resolution ?? "2K";
  const ratio = options?.aspectRatio ?? "1:1";
  const model = options?.model || "gemini-nano-banana-3";

  return [
    {
      id: "intent",
      stageNumber: 1,
      title: "Intent & Constraints",
      context: `Classifying ${mode} parameters (${res} · ${ratio}) via openai/gpt-oss-20b`,
      status: "pending",
    },
    {
      id: "grounding",
      stageNumber: 2,
      title: "Visual Grounding",
      context:
        mode === "upscale" || options?.searchDepth === "off"
          ? "Skipped (direct image transform mode)"
          : `Searching Tavily (${options?.searchDepth ?? "basic"}) for visual references on ${subject}`,
      status: "pending",
    },
    {
      id: "director",
      stageNumber: 3,
      title: "Prompt Compilation",
      context:
        mode === "upscale"
          ? "Skipped (upscale forbids prompt text)"
          : `Compiling palette, lighting, and framing brief via openai/gpt-oss-120b`,
      status: "pending",
    },
    {
      id: "render",
      stageNumber: 4,
      title: options?.dryRun ? "Payload Validation (Dry Run)" : "Image Rendering",
      context: options?.dryRun
        ? `Validating ${model} v1beta Interactions JSON payload`
        : mode === "upscale"
          ? `Running ${res} upscale pass via ${model}`
          : `Synthesizing ${res} ${ratio} output via ${model} (v1beta)`,
      status: "pending",
    },
    {
      id: "qa",
      stageNumber: 5,
      title: "Visual QA Audit",
      context: options?.dryRun
        ? "Skipped in dry-run preview"
        : "Scoring framing, legibility, and artifacts via qwen/qwen3.8-27b",
      status: "pending",
    },
  ];
}
