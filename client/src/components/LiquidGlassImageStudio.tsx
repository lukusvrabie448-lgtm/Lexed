import {
  ArrowUp,
  Check,
  ChevronDown,
  ChevronUp,
  Code2,
  Download,
  Eraser,
  Eye,
  EyeOff,
  FileCode2,
  FolderArchive,
  Globe2,
  Layers,
  Loader2,
  Paintbrush,
  Pencil,
  Pin,
  PinOff,
  Plus,
  RefreshCw,
  RotateCcw,
  Scissors,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Upload,
  Wand2,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  STUDIO_ASPECT_RATIOS,
  STUDIO_DEFAULT_MODELS,
  STUDIO_MAX_REFERENCE_IMAGES,
  STUDIO_MODE_OPTIONS,
  STUDIO_RESOLUTIONS,
  STUDIO_THINKING_LEVELS,
  buildInitialFiveStagePipeline,
  detectUpscaleSourceTier,
  estimateStudioCostUsd,
  validateStudioRunRequest,
  type StudioAspectRatio,
  type StudioLayerAsset,
  type StudioMode,
  type StudioOutputMime,
  type StudioPipelineStage,
  type StudioQaScorecard,
  type StudioResolution,
  type StudioSearchDepth,
  type StudioThinkingLevel,
  type TavilyReferenceItem,
} from "@shared/aiStudio";
import {
  GALAXE_LOGO_URL,
  IMAGE_CATEGORIES,
  generateStudioSuggestionBatch,
  type StudioTemplate,
} from "@shared/mediaStudio";

type UploadedRefItem = {
  id: string;
  name: string;
  mimeType: string;
  data: string; // raw base64
  previewUrl: string;
  width: number;
  height: number;
  hasAlpha: boolean;
};

type StudioTurnItem = {
  id: string;
  prompt: string;
  mode: StudioMode;
  interactionId?: string;
  model: string;
  outputUrl?: string;
  timestamp: number;
};

type StudioResultState = {
  outputUrl?: string;
  outputMimeType?: string;
  svgText?: string;
  layers?: StudioLayerAsset[];
  compiledPrompt: string;
  interactionId?: string;
  model: string;
  qaScorecard?: StudioQaScorecard;
  payloadInspectors: Array<Record<string, unknown>>;
  companionText?: string;
  dryRun: boolean;
};

export type LiquidGlassImageStudioProps = {
  prompt: string;
  onPromptChange: (value: string) => void;
  getAuthHeaders: () => Promise<Record<string, string>>;
  liveChat?: boolean;
  liveListening?: boolean;
  liveError?: string;
  onToggleLiveChat?: () => void;
  onClose: () => void;
  onResultCommitted?: (payload: {
    prompt: string;
    outputUrl: string;
    summary: string;
    model: string;
  }) => void;
};

const STUDIO_STORAGE_KEY = "lexed-image-studio-session-v1";

function readImageDimensionsAndAlpha(
  dataUrl: string,
  mimeType: string
): Promise<{ width: number; height: number; hasAlpha: boolean }> {
  return new Promise(resolve => {
    const img = new Image();
    img.onload = () => {
      const width = img.naturalWidth || 512;
      const height = img.naturalHeight || 512;
      if (mimeType === "image/jpeg") {
        resolve({ width, height, hasAlpha: false });
        return;
      }
      try {
        const probeW = Math.min(width, 256);
        const probeH = Math.min(height, 256);
        const canvas = document.createElement("canvas");
        canvas.width = probeW;
        canvas.height = probeH;
        const ctx = canvas.getContext("2d");
        if (!ctx) {
          resolve({ width, height, hasAlpha: false });
          return;
        }
        ctx.drawImage(img, 0, 0, probeW, probeH);
        const pixels = ctx.getImageData(0, 0, probeW, probeH).data;
        let hasAlpha = false;
        for (let i = 3; i < pixels.length; i += 4) {
          if ((pixels[i] ?? 255) < 250) {
            hasAlpha = true;
            break;
          }
        }
        resolve({ width, height, hasAlpha });
      } catch {
        resolve({ width, height, hasAlpha: false });
      }
    };
    img.onerror = () => resolve({ width: 0, height: 0, hasAlpha: false });
    img.src = dataUrl;
  });
}

function getModeIcon(mode: StudioMode) {
  switch (mode) {
    case "transparent_cutout":
      return Scissors;
    case "mask_edit":
      return Paintbrush;
    case "markup_edit":
      return Pencil;
    case "layer_split":
      return Layers;
    case "svg_layer":
      return FileCode2;
    case "upscale":
      return ZoomIn;
    case "perceive":
      return Eye;
    case "generate":
    default:
      return Sparkles;
  }
}

export function LiquidGlassImageStudio({
  prompt,
  onPromptChange,
  getAuthHeaders,
  liveChat,
  liveListening,
  liveError,
  onToggleLiveChat,
  onClose,
  onResultCommitted,
}: LiquidGlassImageStudioProps) {
  const [viewTab, setViewTab] = useState<"studio" | "ideas">("studio");
  const [mode, setMode] = useState<StudioMode>("generate");
  const [aspectRatio, setAspectRatio] = useState<StudioAspectRatio>("16:9");
  const [resolution, setResolution] = useState<StudioResolution>("2K");
  const [outputMimeType, setOutputMimeType] = useState<StudioOutputMime>("image/png");
  const [thinkingLevel, setThinkingLevel] = useState<StudioThinkingLevel>("medium");
  const [searchDepth, setSearchDepth] = useState<StudioSearchDepth>("basic");
  const [model, setModel] = useState<string>("gemini-nano-banana-3");
  const [customModel, setCustomModel] = useState<string>("");
  const [dryRun, setDryRun] = useState<boolean>(false);

  const [baseImage, setBaseImage] = useState<UploadedRefItem | null>(null);
  const [uploadedRefs, setUploadedRefs] = useState<UploadedRefItem[]>([]);
  const [webSearchQuery, setWebSearchQuery] = useState<string>("");
  const [searchingWeb, setSearchingWeb] = useState<boolean>(false);
  const [webReferences, setWebReferences] = useState<TavilyReferenceItem[]>([]);

  const [compiledPromptDraft, setCompiledPromptDraft] = useState<string>("");
  const [compiledOpen, setCompiledOpen] = useState<boolean>(false);
  const [refsOpen, setRefsOpen] = useState<boolean>(true);
  const [inspectorOpen, setInspectorOpen] = useState<boolean>(false);

  const [previousInteractionId, setPreviousInteractionId] = useState<string | undefined>(undefined);
  const [previousInteractionModel, setPreviousInteractionModel] = useState<string | undefined>(
    undefined
  );
  const [historyTurns, setHistoryTurns] = useState<StudioTurnItem[]>([]);

  const [running, setRunning] = useState<boolean>(false);
  const [stages, setStages] = useState<StudioPipelineStage[]>([]);
  const [result, setResult] = useState<StudioResultState | null>(null);
  const [errorMessage, setErrorMessage] = useState<string>("");

  // Canvas viewport & interactive tools
  const [zoomPct, setZoomPct] = useState<number>(100);
  const [showCheckerboard, setShowCheckerboard] = useState<boolean>(false);
  const [compareSplit, setCompareSplit] = useState<number>(50);
  const [showCompareSlider, setShowCompareSlider] = useState<boolean>(false);
  const [svgViewMode, setSvgViewMode] = useState<"live" | "code" | "png">("live");
  const [svgPngPreviewUrl, setSvgPngPreviewUrl] = useState<string | null>(null);
  const [hiddenLayers, setHiddenLayers] = useState<Record<number, boolean>>({});
  const [downloadingZip, setDownloadingZip] = useState<boolean>(false);

  // Brush Mask / Doodle Markup canvas state
  const [brushSize, setBrushSize] = useState<number>(38);
  const [brushTool, setBrushTool] = useState<"draw" | "erase">("draw");
  const [markupColor, setMarkupColor] = useState<string>("#ffffff");
  const [maskHasStrokes, setMaskHasStrokes] = useState<boolean>(false);
  const [markupHasStrokes, setMarkupHasStrokes] = useState<boolean>(false);
  const maskCanvasRef = useRef<HTMLCanvasElement>(null);
  const markupCanvasRef = useRef<HTMLCanvasElement>(null);
  const drawingRef = useRef<boolean>(false);
  const lastPtRef = useRef<{ x: number; y: number } | null>(null);

  // Quick ideas state
  const [ideaCategory, setIdeaCategory] = useState<string>("All");
  const [ideas, setIdeas] = useState<StudioTemplate[]>(() =>
    generateStudioSuggestionBatch("image", "All", 0, 8)
  );
  const [ideaPage, setIdeaPage] = useState<number>(0);

  const baseFileInputRef = useRef<HTMLInputElement>(null);
  const refFileInputRef = useRef<HTMLInputElement>(null);

  const effectiveModel = customModel.trim() || model;

  // Restore lightweight session history (last interaction ID + model) cleanly from localStorage
  useEffect(() => {
    try {
      const raw = localStorage.getItem(STUDIO_STORAGE_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw) as {
        previousInteractionId?: string;
        previousInteractionModel?: string;
        historyTurns?: StudioTurnItem[];
      };
      if (parsed.previousInteractionId) setPreviousInteractionId(parsed.previousInteractionId);
      if (parsed.previousInteractionModel) {
        setPreviousInteractionModel(parsed.previousInteractionModel);
      }
      if (Array.isArray(parsed.historyTurns)) {
        setHistoryTurns(parsed.historyTurns.slice(0, 12));
      }
    } catch {
      // ignore corrupted localStorage state
    }
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem(
        STUDIO_STORAGE_KEY,
        JSON.stringify({
          previousInteractionId,
          previousInteractionModel,
          historyTurns: historyTurns.slice(0, 10).map(t => ({
            ...t,
            outputUrl: t.outputUrl && t.outputUrl.length < 180_000 ? t.outputUrl : undefined,
          })),
        })
      );
    } catch {
      // storage quota safe
    }
  }, [previousInteractionId, previousInteractionModel, historyTurns]);

  // Auto-enable checkerboard when transparency applies
  useEffect(() => {
    if (mode === "transparent_cutout" || mode === "layer_split") {
      setShowCheckerboard(true);
    }
  }, [mode]);

  // Enforce mode locks in UI seamlessly
  useEffect(() => {
    if (mode === "transparent_cutout" || mode === "layer_split") {
      setOutputMimeType("image/png");
    }
    if (mode === "layer_split" || mode === "perceive") {
      setThinkingLevel("high");
    }
  }, [mode]);

  // Initialize blank black mask canvas whenever baseImage changes in mask_edit mode
  useEffect(() => {
    if (!baseImage || !maskCanvasRef.current) return;
    const canvas = maskCanvasRef.current;
    canvas.width = Math.max(1, baseImage.width || 1024);
    canvas.height = Math.max(1, baseImage.height || 1024);
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    setMaskHasStrokes(false);
  }, [baseImage?.id]);

  // Initialize markup canvas whenever baseImage changes in markup_edit mode
  useEffect(() => {
    if (!baseImage || !markupCanvasRef.current) return;
    const canvas = markupCanvasRef.current;
    canvas.width = Math.max(1, baseImage.width || 1024);
    canvas.height = Math.max(1, baseImage.height || 1024);
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    setMarkupHasStrokes(false);
  }, [baseImage?.id]);

  // Render PNG preview from SVG XML when svg_layer completes
  useEffect(() => {
    if (!result?.svgText) {
      setSvgPngPreviewUrl(null);
      return;
    }
    let cancelled = false;
    const blob = new Blob([result.svgText], { type: "image/svg+xml;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      if (cancelled) return;
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(512, img.naturalWidth || 1024);
      canvas.height = Math.max(512, img.naturalHeight || 1024);
      const ctx = canvas.getContext("2d");
      if (ctx) {
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        setSvgPngPreviewUrl(canvas.toDataURL("image/png"));
      }
      URL.revokeObjectURL(url);
    };
    img.onerror = () => URL.revokeObjectURL(url);
    img.src = url;
    return () => {
      cancelled = true;
    };
  }, [result?.svgText]);

  const pinnedWebRefs = useMemo(
    () => webReferences.filter(item => item.pinned),
    [webReferences]
  );

  const totalReferenceCount =
    uploadedRefs.length +
    pinnedWebRefs.length +
    (baseImage ? 1 : 0) +
    (mode === "mask_edit" && baseImage ? 1 : 0);

  const costEstimate = useMemo(() => {
    const sourceTier = baseImage
      ? detectUpscaleSourceTier(baseImage.width, baseImage.height)
      : "1K";
    const passes = mode === "upscale" && sourceTier === "1K" && resolution === "8K" ? 2 : 1;
    return estimateStudioCostUsd({
      mode,
      resolution,
      searchDepth,
      upscaleStepsCount: passes,
    });
  }, [mode, resolution, searchDepth, baseImage]);

  const loadBaseImageFile = async (file: File | undefined) => {
    if (!file || !/^image\/(png|jpeg|webp)$/i.test(file.type)) return;
    const reader = new FileReader();
    reader.onload = async () => {
      const dataUrl = typeof reader.result === "string" ? reader.result : "";
      const commaIdx = dataUrl.indexOf(",");
      if (commaIdx < 0) return;
      const dims = await readImageDimensionsAndAlpha(dataUrl, file.type);
      setBaseImage({
        id: `base-${Date.now()}`,
        name: file.name,
        mimeType: file.type,
        data: dataUrl.slice(commaIdx + 1),
        previewUrl: dataUrl,
        width: dims.width,
        height: dims.height,
        hasAlpha: dims.hasAlpha,
      });
      setErrorMessage("");
    };
    reader.readAsDataURL(file);
  };

  const loadBaseFromUrl = async (url: string, label: string) => {
    try {
      const res = await fetch(url);
      const blob = await res.blob();
      const mime = blob.type || "image/jpeg";
      const reader = new FileReader();
      reader.onload = async () => {
        const dataUrl = typeof reader.result === "string" ? reader.result : "";
        const commaIdx = dataUrl.indexOf(",");
        if (commaIdx < 0) return;
        const dims = await readImageDimensionsAndAlpha(dataUrl, mime);
        setBaseImage({
          id: `base-${Date.now()}`,
          name: label,
          mimeType: mime,
          data: dataUrl.slice(commaIdx + 1),
          previewUrl: dataUrl,
          width: dims.width,
          height: dims.height,
          hasAlpha: dims.hasAlpha,
        });
        setErrorMessage("");
      };
      reader.readAsDataURL(blob);
    } catch {
      setErrorMessage("Could not load base image.");
    }
  };

  const addUploadedRefFiles = async (files: FileList | null) => {
    if (!files?.length) return;
    for (const file of Array.from(files)) {
      if (!/^image\/(png|jpeg|webp)$/i.test(file.type)) continue;
      if (totalReferenceCount >= STUDIO_MAX_REFERENCE_IMAGES) {
        setErrorMessage(`Reached Nano Banana 3 limit (${STUDIO_MAX_REFERENCE_IMAGES} images max).`);
        break;
      }
      await new Promise<void>(resolve => {
        const reader = new FileReader();
        reader.onload = async () => {
          const dataUrl = typeof reader.result === "string" ? reader.result : "";
          const commaIdx = dataUrl.indexOf(",");
          if (commaIdx >= 0) {
            const dims = await readImageDimensionsAndAlpha(dataUrl, file.type);
            setUploadedRefs(prev => [
              ...prev.slice(0, STUDIO_MAX_REFERENCE_IMAGES - 1),
              {
                id: `ref-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
                name: file.name,
                mimeType: file.type,
                data: dataUrl.slice(commaIdx + 1),
                previewUrl: dataUrl,
                width: dims.width,
                height: dims.height,
                hasAlpha: dims.hasAlpha,
              },
            ]);
          }
          resolve();
        };
        reader.readAsDataURL(file);
      });
    }
  };

  // Canvas pointer drawing handlers (for Mask Edit & Doodle Markup)
  const getCanvasCoordinates = (
    canvas: HTMLCanvasElement,
    clientX: number,
    clientY: number
  ): { x: number; y: number } => {
    const rect = canvas.getBoundingClientRect();
    const scaleX = canvas.width / Math.max(1, rect.width);
    const scaleY = canvas.height / Math.max(1, rect.height);
    return {
      x: (clientX - rect.left) * scaleX,
      y: (clientY - rect.top) * scaleY,
    };
  };

  const paintStrokeOnCanvas = (
    canvas: HTMLCanvasElement,
    pt: { x: number; y: number },
    kind: "mask" | "markup"
  ) => {
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const scaleFactor = Math.max(1, canvas.width / 720);
    const strokePx = brushSize * scaleFactor;

    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.lineWidth = strokePx;

    if (kind === "mask") {
      if (brushTool === "erase") {
        ctx.globalCompositeOperation = "destination-out";
        ctx.strokeStyle = "rgba(0,0,0,1)";
      } else {
        ctx.globalCompositeOperation = "source-over";
        ctx.strokeStyle = "rgba(255, 255, 255, 0.92)";
      }
      setMaskHasStrokes(true);
    } else {
      ctx.globalCompositeOperation = brushTool === "erase" ? "destination-out" : "source-over";
      ctx.strokeStyle = markupColor;
      setMarkupHasStrokes(true);
    }

    const prev = lastPtRef.current ?? pt;
    ctx.beginPath();
    ctx.moveTo(prev.x, prev.y);
    ctx.lineTo(pt.x, pt.y);
    ctx.stroke();
    lastPtRef.current = pt;
  };

  const exportBinaryMaskPng = (): {
    mimeType: string;
    data: string;
    width: number;
    height: number;
    hasWhitePixels: boolean;
  } | null => {
    const overlay = maskCanvasRef.current;
    if (!overlay || !baseImage) return null;
    const w = baseImage.width || overlay.width;
    const h = baseImage.height || overlay.height;
    const exportCanvas = document.createElement("canvas");
    exportCanvas.width = w;
    exportCanvas.height = h;
    const ctx = exportCanvas.getContext("2d");
    if (!ctx) return null;

    // Fill preserved background strictly pure black #000000, draw painted regions strictly pure white #FFFFFF
    ctx.fillStyle = "#000000";
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(overlay, 0, 0, w, h);

    // Threshold into exact hard binary black/white (> 127 => 255, <= 127 => 0)
    const imgData = ctx.getImageData(0, 0, w, h);
    const data = imgData.data;
    let hasWhite = false;
    for (let i = 0; i < data.length; i += 4) {
      const lum = Math.max(data[i] ?? 0, data[i + 1] ?? 0, data[i + 2] ?? 0);
      const val = lum > 127 ? 255 : 0;
      if (val === 255) hasWhite = true;
      data[i] = val;
      data[i + 1] = val;
      data[i + 2] = val;
      data[i + 3] = 255;
    }
    ctx.putImageData(imgData, 0, 0);

    const dataUrl = exportCanvas.toDataURL("image/png");
    const commaIdx = dataUrl.indexOf(",");
    return {
      mimeType: "image/png",
      data: commaIdx >= 0 ? dataUrl.slice(commaIdx + 1) : "",
      width: w,
      height: h,
      hasWhitePixels: hasWhite,
    };
  };

  const exportMarkupCompositePng = (): Promise<{
    mimeType: string;
    data: string;
    width: number;
    height: number;
  } | null> => {
    return new Promise(resolve => {
      const overlay = markupCanvasRef.current;
      if (!overlay || !baseImage) {
        resolve(null);
        return;
      }
      const w = baseImage.width || overlay.width;
      const h = baseImage.height || overlay.height;
      const composite = document.createElement("canvas");
      composite.width = w;
      composite.height = h;
      const ctx = composite.getContext("2d");
      if (!ctx) {
        resolve(null);
        return;
      }
      const img = new Image();
      img.onload = () => {
        ctx.drawImage(img, 0, 0, w, h);
        ctx.drawImage(overlay, 0, 0, w, h);
        const dataUrl = composite.toDataURL("image/png");
        const commaIdx = dataUrl.indexOf(",");
        resolve({
          mimeType: "image/png",
          data: commaIdx >= 0 ? dataUrl.slice(commaIdx + 1) : "",
          width: w,
          height: h,
        });
      };
      img.onerror = () => resolve(null);
      img.src = baseImage.previewUrl;
    });
  };

  const handleTavilyWebSearch = async () => {
    const q = (webSearchQuery.trim() || prompt.trim()).slice(0, 320);
    if (!q || searchingWeb) return;
    setSearchingWeb(true);
    try {
      const res = await fetch("/api/studio/search", {
        method: "POST",
        credentials: "include",
        headers: { "content-type": "application/json", ...(await getAuthHeaders()) },
        body: JSON.stringify({
          query: q,
          searchDepth: searchDepth === "advanced" ? "advanced" : "basic",
        }),
      });
      const json = (await res.json().catch(() => null)) as {
        references?: TavilyReferenceItem[];
        message?: string;
      } | null;
      if (!res.ok) throw new Error(json?.message || "Visual search failed.");
      if (Array.isArray(json?.references)) {
        setWebReferences(json.references);
        setRefsOpen(true);
      }
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : "Visual search failed.");
    } finally {
      setSearchingWeb(false);
    }
  };

  const toggleWebPin = (id: string) => {
    setWebReferences(prev =>
      prev.map(item => {
        if (item.id !== id) return item;
        if (!item.pinned && totalReferenceCount >= STUDIO_MAX_REFERENCE_IMAGES) {
          setErrorMessage(`Maximum ${STUDIO_MAX_REFERENCE_IMAGES} reference images allowed.`);
          return item;
        }
        return { ...item, pinned: !item.pinned };
      })
    );
  };

  const runStudioPipeline = useCallback(
    async (opts?: { forceDryRun?: boolean; autoFixCritique?: string; promptOverride?: string }) => {
      if (running) return;
      const isDryRun = opts?.forceDryRun ?? dryRun;
      const activePrompt = (opts?.promptOverride ?? prompt).trim();

      let maskPayload = undefined;
      if (mode === "mask_edit") {
        maskPayload = exportBinaryMaskPng() ?? undefined;
      }
      let markupPayload = undefined;
      if (mode === "markup_edit") {
        markupPayload = (await exportMarkupCompositePng()) ?? undefined;
      }

      const requestBody = {
        prompt: activePrompt,
        mode,
        aspectRatio,
        resolution,
        thinkingLevel,
        outputMimeType,
        searchDepth,
        model: effectiveModel,
        compiledPromptOverride:
          compiledOpen && compiledPromptDraft.trim() ? compiledPromptDraft.trim() : undefined,
        previousInteractionId,
        previousInteractionModel,
        dryRun: isDryRun,
        baseImage: baseImage
          ? {
              mimeType: baseImage.mimeType,
              data: baseImage.data,
              width: baseImage.width,
              height: baseImage.height,
              hasAlpha: baseImage.hasAlpha,
            }
          : null,
        maskImage: maskPayload ?? null,
        markupCompositeImage: markupPayload ?? null,
        uploadedReferences: uploadedRefs.map(r => ({
          id: r.id,
          name: r.name,
          mimeType: r.mimeType,
          data: r.data,
        })),
        pinnedWebReferences: pinnedWebRefs.map(r => ({
          id: r.id,
          title: r.title,
          url: r.url,
          summary: r.summary,
          imageUrl: r.imageUrl,
        })),
        autoFixCritique: opts?.autoFixCritique,
        stream: !isDryRun,
      };

      // Instant client pre-flight validation before hitting backend
      const preflight = validateStudioRunRequest(requestBody);
      if (!preflight.ok) {
        setErrorMessage(preflight.errors[0] || "Check studio configuration before running.");
        return;
      }

      setErrorMessage("");
      setRunning(true);
      setStages(
        buildInitialFiveStagePipeline(mode, activePrompt, {
          resolution,
          aspectRatio,
          searchDepth,
          model: effectiveModel,
          dryRun: isDryRun,
        })
      );

      try {
        const res = await fetch(isDryRun ? "/api/studio/run" : "/api/studio/run?stream=1", {
          method: "POST",
          credentials: "include",
          headers: { "content-type": "application/json", ...(await getAuthHeaders()) },
          body: JSON.stringify(requestBody),
        });

        const contentType = res.headers.get("content-type") || "";
        if (!res.ok) {
          const errJson = (await res.json().catch(() => null)) as { message?: string } | null;
          throw new Error(errJson?.message || `Studio run failed (${res.status}).`);
        }

        const handleComplete = (data: {
          dryRun: boolean;
          references?: TavilyReferenceItem[];
          compiledPrompt: string;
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
        }) => {
          setStages(data.stages || []);
          if (Array.isArray(data.references) && data.references.length > 0) {
            setWebReferences(data.references);
          }
          if (data.compiledPrompt) {
            setCompiledPromptDraft(data.compiledPrompt);
          }
          setResult({
            outputUrl: data.outputUrl,
            outputMimeType: data.outputMimeType,
            svgText: data.svgText,
            layers: data.layers,
            compiledPrompt: data.compiledPrompt,
            interactionId: data.interactionId,
            model: data.model,
            qaScorecard: data.qaScorecard,
            payloadInspectors: data.payloadInspectors || [],
            companionText: data.companionText,
            dryRun: data.dryRun,
          });
          setHiddenLayers({});
          if (data.dryRun) {
            setInspectorOpen(true);
          }
          if (!data.dryRun && data.outputUrl) {
            if (data.interactionId) {
              setPreviousInteractionId(data.interactionId);
              setPreviousInteractionModel(data.model);
            }
            setHistoryTurns(prev => [
              {
                id: `turn-${Date.now()}`,
                prompt: activePrompt || `(${mode})`,
                mode,
                interactionId: data.interactionId,
                model: data.model,
                outputUrl: data.outputUrl,
                timestamp: Date.now(),
              },
              ...prev.slice(0, 11),
            ]);
            onResultCommitted?.({
              prompt: activePrompt || `${mode} (${resolution})`,
              outputUrl: data.outputUrl,
              summary: data.qaScorecard?.critique_notes || `${mode} rendered via ${data.model}`,
              model: data.model,
            });
          }
        };

        if (contentType.includes("text/event-stream") && res.body) {
          const reader = res.body.getReader();
          const decoder = new TextDecoder();
          let buffer = "";
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            const frames = buffer.split("\n\n");
            buffer = frames.pop() ?? "";
            for (const frame of frames) {
              const lines = frame
                .split("\n")
                .filter(l => l.startsWith("data:"))
                .map(l => l.slice(5).trim());
              if (!lines.length) continue;
              const event = JSON.parse(lines.join("\n")) as {
                type: string;
                stage?: StudioPipelineStage;
                result?: Parameters<typeof handleComplete>[0];
                message?: string;
              };
              if (event.type === "stage" && event.stage) {
                setStages(prev =>
                  prev.map(s => (s.id === event.stage!.id ? event.stage! : s))
                );
              } else if (event.type === "complete" && event.result) {
                handleComplete(event.result);
              } else if (event.type === "error") {
                throw new Error(event.message || "Studio pipeline failed.");
              }
            }
          }
        } else {
          const json = (await res.json()) as Parameters<typeof handleComplete>[0];
          handleComplete(json);
        }
      } catch (err) {
        setErrorMessage(err instanceof Error ? err.message : "Studio pipeline failed.");
      } finally {
        setRunning(false);
      }
    },
    [
      running,
      dryRun,
      prompt,
      mode,
      aspectRatio,
      resolution,
      thinkingLevel,
      outputMimeType,
      searchDepth,
      effectiveModel,
      compiledOpen,
      compiledPromptDraft,
      previousInteractionId,
      previousInteractionModel,
      baseImage,
      uploadedRefs,
      pinnedWebRefs,
      getAuthHeaders,
      onResultCommitted,
    ]
  );

  const handleDownloadLayersZip = async () => {
    if (!result?.layers?.length || downloadingZip) return;
    setDownloadingZip(true);
    try {
      const res = await fetch("/api/studio/layers-zip", {
        method: "POST",
        credentials: "include",
        headers: { "content-type": "application/json", ...(await getAuthHeaders()) },
        body: JSON.stringify({
          layers: result.layers.map(l => ({ name: l.name, dataUrl: l.dataUrl })),
        }),
      });
      if (!res.ok) throw new Error("Could not build layer ZIP archive.");
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = "galaxe-studio-layers.zip";
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : "ZIP export failed.");
    } finally {
      setDownloadingZip(false);
    }
  };

  const handleDownloadJpg = () => {
    if (!result?.outputUrl) return;
    const img = new Image();
    img.onload = () => {
      const canvas = document.createElement("canvas");
      canvas.width = img.naturalWidth || 1024;
      canvas.height = img.naturalHeight || 1024;
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      ctx.fillStyle = "#08080a";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(img, 0, 0);
      const jpgUrl = canvas.toDataURL("image/jpeg", 0.94);
      const a = document.createElement("a");
      a.href = jpgUrl;
      a.download = "galaxe-studio-render.jpg";
      a.click();
    };
    img.src = result.outputUrl;
  };

  const clearMaskCanvas = () => {
    const c = maskCanvasRef.current;
    if (c) {
      c.getContext("2d")?.clearRect(0, 0, c.width, c.height);
      setMaskHasStrokes(false);
    }
  };

  const clearMarkupCanvas = () => {
    const c = markupCanvasRef.current;
    if (c) {
      c.getContext("2d")?.clearRect(0, 0, c.width, c.height);
      setMarkupHasStrokes(false);
    }
  };

  const handleSelectIdea = (tpl: StudioTemplate) => {
    onPromptChange(tpl.prompt);
    if (tpl.aspectRatio) {
      setAspectRatio(tpl.aspectRatio as StudioAspectRatio);
    }
    setViewTab("studio");
  };

  const needsBaseCanvas =
    mode === "mask_edit" || mode === "markup_edit" || mode === "upscale";
  const ActiveModeIcon = getModeIcon(mode);

  return (
    <section
      className="lg-studio-shell"
      aria-label="Galaxe 1 AI Image Studio"
      data-testid="liquid-glass-studio"
    >
      {/* Top Bar */}
      <header className="lg-studio-topbar">
        <div className="lg-studio-brand">
          <div className="lg-galaxe-badge">
            <img src={GALAXE_LOGO_URL} alt="Galaxe 1" referrerPolicy="no-referrer" />
          </div>
          <div className="lg-brand-titles">
            <strong>Galaxe 1 Image Studio</strong>
            <span>Multi-stage vision, masking, vector &amp; layer studio</span>
          </div>
        </div>

        <div className="lg-studio-view-switch" role="tablist" aria-label="Workspace view">
          <button
            type="button"
            role="tab"
            aria-selected={viewTab === "studio"}
            className={`lg-seg-btn ${viewTab === "studio" ? "active" : ""}`}
            onClick={() => setViewTab("studio")}
          >
            Workspace
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={viewTab === "ideas"}
            className={`lg-seg-btn ${viewTab === "ideas" ? "active" : ""}`}
            onClick={() => setViewTab("ideas")}
          >
            Visual Ideas
          </button>
        </div>

        <div className="lg-studio-top-actions">
          {onToggleLiveChat && (
            <button
              type="button"
              className={`live-chat-button ${liveChat ? "active" : ""}`}
              onClick={onToggleLiveChat}
              aria-pressed={liveChat}
              data-testid="studio-live-chat-btn"
            >
              <span className="live-chat-dot" />
              {liveChat ? "Leave Live chat" : "Live chat"}
            </button>
          )}
          <button
            type="button"
            className={`lg-ghost-btn ${inspectorOpen ? "active" : ""}`}
            onClick={() => setInspectorOpen(v => !v)}
            data-testid="studio-inspector-toggle"
          >
            <Code2 size={14} />
            <span>Payload</span>
          </button>
          <button
            type="button"
            className="lg-icon-btn"
            aria-label="Close Image Studio"
            onClick={onClose}
          >
            <X size={15} />
          </button>
        </div>
      </header>

      {viewTab === "ideas" ? (
        <div className="lg-ideas-pane">
          <div className="studio-filter-strip" role="tablist" aria-label="Image categories">
            {IMAGE_CATEGORIES.map(cat => (
              <button
                key={cat}
                type="button"
                role="tab"
                aria-selected={ideaCategory === cat}
                className={`studio-filter-tab ${ideaCategory === cat ? "active" : ""}`}
                onClick={() => {
                  setIdeaCategory(cat);
                  setIdeaPage(0);
                  setIdeas(generateStudioSuggestionBatch("image", cat, 0, 8));
                }}
              >
                {cat}
              </button>
            ))}
          </div>
          <div className="lg-ideas-grid">
            {ideas.map((tpl, idx) => (
              <button
                key={tpl.id}
                type="button"
                className={`studio-template-card ${idx === 0 ? "is-featured" : ""} has-photo`}
                onClick={() => handleSelectIdea(tpl)}
              >
                <img
                  src={tpl.imageUrl}
                  alt={tpl.title}
                  loading="lazy"
                  referrerPolicy="no-referrer"
                />
                <div className="studio-template-scrim" aria-hidden="true" />
                <div className="studio-template-caption">
                  <span className="studio-template-title">{tpl.title}</span>
                  <span className="studio-template-meta">
                    {tpl.category} · {tpl.lensNote}
                  </span>
                </div>
              </button>
            ))}
          </div>
          <div className="studio-stream-footer">
            <button
              type="button"
              className="studio-load-more-btn"
              onClick={() => {
                const next = ideaPage + 1;
                setIdeaPage(next);
                setIdeas(prev => [
                  ...prev,
                  ...generateStudioSuggestionBatch("image", ideaCategory, next, 6),
                ]);
              }}
            >
              Load more ideas
            </button>
          </div>
        </div>
      ) : (
        <div className="lg-studio-body">
          {/* Left Control Rail */}
          <aside className="lg-left-rail" aria-label="Studio controls">
            <div className="lg-control-block">
              <span className="lg-label">Pipeline Mode</span>
              <div className="lg-mode-grid">
                {STUDIO_MODE_OPTIONS.map(opt => {
                  const Icon = getModeIcon(opt.id);
                  const active = mode === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      data-testid={`studio-mode-${opt.id}`}
                      className={`lg-mode-btn ${active ? "active" : ""}`}
                      title={opt.description}
                      onClick={() => {
                        setMode(opt.id);
                        setErrorMessage("");
                      }}
                    >
                      <Icon size={13} />
                      <span>{opt.shortLabel}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="lg-control-block">
              <div className="lg-label-row">
                <span className="lg-label">Aspect Ratio</span>
                {mode === "upscale" && <span className="lg-hint">Omitted on upscale</span>}
              </div>
              <div className="lg-ratio-grid">
                {STUDIO_ASPECT_RATIOS.map(r => (
                  <button
                    key={r}
                    type="button"
                    disabled={mode === "upscale"}
                    className={`lg-chip-btn ${aspectRatio === r ? "active" : ""}`}
                    onClick={() => setAspectRatio(r)}
                  >
                    {r}
                  </button>
                ))}
              </div>
            </div>

            <div className="lg-control-block">
              <div className="lg-label-row">
                <span className="lg-label">Resolution</span>
                {mode === "upscale" &&
                  baseImage &&
                  detectUpscaleSourceTier(baseImage.width, baseImage.height) === "1K" &&
                  resolution === "8K" && <span className="lg-hint">1K → 2K → 8K</span>}
              </div>
              <div className="lg-seg-row">
                {STUDIO_RESOLUTIONS.map(res => (
                  <button
                    key={res}
                    type="button"
                    className={`lg-chip-btn ${resolution === res ? "active" : ""}`}
                    onClick={() => setResolution(res)}
                  >
                    {res}
                  </button>
                ))}
              </div>
            </div>

            <div className="lg-control-block">
              <span className="lg-label">Thinking &amp; Format</span>
              <div className="lg-split-row">
                <select
                  aria-label="Thinking depth"
                  value={thinkingLevel}
                  disabled={mode === "upscale" || mode === "svg_layer"}
                  onChange={e => setThinkingLevel(e.target.value as StudioThinkingLevel)}
                  className="lg-select"
                >
                  {STUDIO_THINKING_LEVELS.map(lvl => (
                    <option key={lvl} value={lvl}>
                      Think: {lvl}
                    </option>
                  ))}
                </select>
                <select
                  aria-label="Output format"
                  value={outputMimeType}
                  disabled={mode === "transparent_cutout" || mode === "layer_split" || mode === "svg_layer"}
                  onChange={e => setOutputMimeType(e.target.value as StudioOutputMime)}
                  className="lg-select"
                >
                  <option value="image/png">PNG (Alpha)</option>
                  <option value="image/jpeg">JPEG</option>
                </select>
              </div>
            </div>

            <div className="lg-control-block">
              <span className="lg-label">Tavily Grounding</span>
              <div className="lg-seg-row">
                {(["off", "basic", "advanced"] as StudioSearchDepth[]).map(depth => (
                  <button
                    key={depth}
                    type="button"
                    disabled={mode === "upscale" || mode === "svg_layer"}
                    className={`lg-chip-btn ${searchDepth === depth ? "active" : ""}`}
                    onClick={() => setSearchDepth(depth)}
                  >
                    {depth === "off" ? "Off" : depth === "basic" ? "Basic" : "Deep"}
                  </button>
                ))}
              </div>
              {searchDepth !== "off" && mode !== "upscale" && mode !== "svg_layer" && (
                <div className="lg-search-inline">
                  <input
                    type="text"
                    value={webSearchQuery}
                    onChange={e => setWebSearchQuery(e.target.value)}
                    placeholder="Search visual refs…"
                    aria-label="Visual reference search query"
                  />
                  <button
                    type="button"
                    onClick={() => void handleTavilyWebSearch()}
                    disabled={searchingWeb}
                    aria-label="Run Tavily reference search"
                  >
                    {searchingWeb ? <Loader2 size={13} className="spin" /> : <Globe2 size={13} />}
                  </button>
                </div>
              )}
            </div>

            <div className="lg-control-block">
              <span className="lg-label">Render Model</span>
              <select
                aria-label="Render model"
                value={model}
                onChange={e => {
                  setModel(e.target.value);
                  setCustomModel("");
                }}
                className="lg-select full"
              >
                {STUDIO_DEFAULT_MODELS.map(m => (
                  <option key={m.id} value={m.id}>
                    {m.label}
                  </option>
                ))}
              </select>
              <input
                type="text"
                value={customModel}
                onChange={e => setCustomModel(e.target.value)}
                placeholder="Optional custom endpoint…"
                aria-label="Custom model endpoint"
                className="lg-input-sm"
              />
            </div>

            <div className="lg-cost-card">
              <label className="lg-toggle-row">
                <input
                  type="checkbox"
                  checked={dryRun}
                  onChange={e => setDryRun(e.target.checked)}
                />
                <span>Dry-Run Payload Inspector</span>
              </label>
              <div className="lg-cost-line">
                <span>Est. Run Cost</span>
                <strong className="tabular-nums">${costEstimate.totalUsd.toFixed(4)}</strong>
              </div>
            </div>
          </aside>

          {/* Center Interactive Viewport & Composer */}
          <main className="lg-center-stage">
            <div className="lg-canvas-toolbar">
              <div className="lg-toolbar-group">
                <button
                  type="button"
                  className="lg-mini-btn"
                  onClick={() => setZoomPct(z => Math.max(50, z - 25))}
                  aria-label="Zoom out"
                >
                  <ZoomOut size={13} />
                </button>
                <span className="lg-zoom-val tabular-nums">{zoomPct}%</span>
                <button
                  type="button"
                  className="lg-mini-btn"
                  onClick={() => setZoomPct(z => Math.min(225, z + 25))}
                  aria-label="Zoom in"
                >
                  <ZoomIn size={13} />
                </button>
                <button
                  type="button"
                  className="lg-mini-btn"
                  onClick={() => setZoomPct(100)}
                  aria-label="Reset zoom"
                >
                  1:1
                </button>
                <button
                  type="button"
                  className={`lg-mini-btn ${showCheckerboard ? "active" : ""}`}
                  onClick={() => setShowCheckerboard(v => !v)}
                >
                  Alpha Grid
                </button>
                {baseImage && result?.outputUrl && (
                  <button
                    type="button"
                    className={`lg-mini-btn ${showCompareSlider ? "active" : ""}`}
                    onClick={() => setShowCompareSlider(v => !v)}
                  >
                    <SlidersHorizontal size={12} />
                    <span>Before / After</span>
                  </button>
                )}
              </div>

              {/* Contextual Brush/Markup Tools when painting */}
              {(mode === "mask_edit" || mode === "markup_edit") && baseImage && (
                <div className="lg-toolbar-group" data-testid="studio-brush-toolbar">
                  <button
                    type="button"
                    className={`lg-mini-btn ${brushTool === "draw" ? "active" : ""}`}
                    onClick={() => setBrushTool("draw")}
                  >
                    {mode === "mask_edit" ? "Paint White Mask" : "Draw"}
                  </button>
                  <button
                    type="button"
                    className={`lg-mini-btn ${brushTool === "erase" ? "active" : ""}`}
                    onClick={() => setBrushTool("erase")}
                  >
                    <Eraser size={12} />
                    <span>Erase</span>
                  </button>
                  <input
                    type="range"
                    min={8}
                    max={96}
                    value={brushSize}
                    onChange={e => setBrushSize(Number(e.target.value))}
                    aria-label="Brush size"
                    className="lg-brush-range"
                  />
                  {mode === "markup_edit" && (
                    <input
                      type="color"
                      value={markupColor}
                      onChange={e => setMarkupColor(e.target.value)}
                      aria-label="Markup stroke color"
                      className="lg-color-pick"
                    />
                  )}
                  <button
                    type="button"
                    className="lg-mini-btn"
                    onClick={mode === "mask_edit" ? clearMaskCanvas : clearMarkupCanvas}
                  >
                    <Trash2 size={12} />
                    <span>Clear</span>
                  </button>
                </div>
              )}
            </div>

            {/* Primary Canvas Area */}
            <div
              className={`lg-viewport ${showCheckerboard ? "is-checkerboard" : ""}`}
              data-testid="studio-viewport"
            >
              {errorMessage && (
                <div className="lg-error-pill" role="alert">
                  <span>{errorMessage}</span>
                  <button type="button" onClick={() => setErrorMessage("")} aria-label="Dismiss error">
                    <X size={13} />
                  </button>
                </div>
              )}

              {/* Before / After split comparison view */}
              {showCompareSlider && baseImage && result?.outputUrl ? (
                <div
                  className="lg-compare-wrap"
                  style={{ transform: `scale(${zoomPct / 100})` }}
                >
                  <img
                    src={baseImage.previewUrl}
                    alt="Before"
                    className="lg-compare-img"
                  />
                  <div
                    className="lg-compare-after"
                    style={{ clipPath: `inset(0 0 0 ${compareSplit}%)` }}
                  >
                    <img
                      src={result.outputUrl}
                      alt="After"
                      className="lg-compare-img"
                    />
                  </div>
                  <div
                    className="lg-compare-divider"
                    style={{ left: `${compareSplit}%` }}
                    aria-hidden="true"
                  />
                  <input
                    type="range"
                    min={0}
                    max={100}
                    value={compareSplit}
                    onChange={e => setCompareSplit(Number(e.target.value))}
                    aria-label="Before and after split slider"
                    className="lg-compare-range"
                  />
                </div>
              ) : mode === "svg_layer" && result?.svgText ? (
                /* Editable SVG 3-mode splitter */
                <div className="lg-svg-workspace">
                  <div className="lg-svg-tabs">
                    <button
                      type="button"
                      className={svgViewMode === "live" ? "active" : ""}
                      onClick={() => setSvgViewMode("live")}
                    >
                      Live SVG
                    </button>
                    <button
                      type="button"
                      className={svgViewMode === "code" ? "active" : ""}
                      onClick={() => setSvgViewMode("code")}
                    >
                      Vector Code
                    </button>
                    <button
                      type="button"
                      className={svgViewMode === "png" ? "active" : ""}
                      onClick={() => setSvgViewMode("png")}
                    >
                      PNG Preview
                    </button>
                  </div>
                  {svgViewMode === "live" && (
                    <div
                      className="lg-svg-render"
                      style={{ transform: `scale(${zoomPct / 100})` }}
                      dangerouslySetInnerHTML={{ __html: result.svgText }}
                    />
                  )}
                  {svgViewMode === "code" && (
                    <pre className="lg-svg-code">
                      <code>{result.svgText}</code>
                    </pre>
                  )}
                  {svgViewMode === "png" && svgPngPreviewUrl && (
                    <img
                      src={svgPngPreviewUrl}
                      alt="Flattened PNG preview"
                      className="lg-stage-img"
                      style={{ transform: `scale(${zoomPct / 100})` }}
                    />
                  )}
                </div>
              ) : mode === "layer_split" && result?.layers?.length ? (
                /* Interactive Pixel-Aligned Layer Stack */
                <div className="lg-layers-stage">
                  <div
                    className="lg-layers-stack"
                    style={{ transform: `scale(${zoomPct / 100})` }}
                  >
                    {result.layers.map(layer =>
                      hiddenLayers[layer.index] ? null : (
                        <img
                          key={layer.index}
                          src={layer.dataUrl}
                          alt={layer.name}
                          className="lg-layer-plate"
                        />
                      )
                    )}
                  </div>
                  <div className="lg-layers-bar">
                    {result.layers.map(layer => {
                      const hidden = Boolean(hiddenLayers[layer.index]);
                      return (
                        <button
                          key={layer.index}
                          type="button"
                          className={`lg-layer-toggle ${hidden ? "is-hidden" : ""}`}
                          onClick={() =>
                            setHiddenLayers(prev => ({
                              ...prev,
                              [layer.index]: !prev[layer.index],
                            }))
                          }
                        >
                          {hidden ? <EyeOff size={12} /> : <Eye size={12} />}
                          <span>{layer.name}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              ) : (mode === "mask_edit" || mode === "markup_edit") && baseImage ? (
                /* Interactive HTML5 <canvas> Paint / Markup Surface */
                <div
                  className="lg-paint-stage"
                  style={{ transform: `scale(${zoomPct / 100})` }}
                >
                  <img
                    src={baseImage.previewUrl}
                    alt={baseImage.name}
                    className="lg-paint-base"
                  />
                  {mode === "mask_edit" ? (
                    <canvas
                      ref={maskCanvasRef}
                      data-testid="studio-mask-canvas"
                      className="lg-paint-overlay"
                      onPointerDown={e => {
                        const c = maskCanvasRef.current;
                        if (!c) return;
                        c.setPointerCapture(e.pointerId);
                        drawingRef.current = true;
                        const pt = getCanvasCoordinates(c, e.clientX, e.clientY);
                        lastPtRef.current = pt;
                        paintStrokeOnCanvas(c, pt, "mask");
                      }}
                      onPointerMove={e => {
                        if (!drawingRef.current || !maskCanvasRef.current) return;
                        const pt = getCanvasCoordinates(
                          maskCanvasRef.current,
                          e.clientX,
                          e.clientY
                        );
                        paintStrokeOnCanvas(maskCanvasRef.current, pt, "mask");
                      }}
                      onPointerUp={() => {
                        drawingRef.current = false;
                        lastPtRef.current = null;
                      }}
                    />
                  ) : (
                    <canvas
                      ref={markupCanvasRef}
                      data-testid="studio-markup-canvas"
                      className="lg-paint-overlay"
                      onPointerDown={e => {
                        const c = markupCanvasRef.current;
                        if (!c) return;
                        c.setPointerCapture(e.pointerId);
                        drawingRef.current = true;
                        const pt = getCanvasCoordinates(c, e.clientX, e.clientY);
                        lastPtRef.current = pt;
                        paintStrokeOnCanvas(c, pt, "markup");
                      }}
                      onPointerMove={e => {
                        if (!drawingRef.current || !markupCanvasRef.current) return;
                        const pt = getCanvasCoordinates(
                          markupCanvasRef.current,
                          e.clientX,
                          e.clientY
                        );
                        paintStrokeOnCanvas(markupCanvasRef.current, pt, "markup");
                      }}
                      onPointerUp={() => {
                        drawingRef.current = false;
                        lastPtRef.current = null;
                      }}
                    />
                  )}
                  <div className="lg-canvas-meta-note">
                    {baseImage.width}×{baseImage.height}px
                    {baseImage.hasAlpha ? " · Contains Alpha (Mask edit requires opaque)" : " · Opaque"}
                    {mode === "mask_edit" && (maskHasStrokes ? " · Mask painted" : " · Brush white region to edit")}
                    {mode === "markup_edit" && (markupHasStrokes ? " · Markup ready" : " · Draw arrows or highlights")}
                  </div>
                </div>
              ) : result?.outputUrl ? (
                <img
                  src={result.outputUrl}
                  alt="Generated studio output"
                  className="lg-stage-img"
                  style={{ transform: `scale(${zoomPct / 100})` }}
                />
              ) : baseImage ? (
                <div className="lg-base-preview-wrap">
                  <img
                    src={baseImage.previewUrl}
                    alt={baseImage.name}
                    className="lg-stage-img"
                    style={{ transform: `scale(${zoomPct / 100})` }}
                  />
                  <span className="lg-base-caption">
                    Source: {baseImage.name} ({baseImage.width}×{baseImage.height} · Tier{" "}
                    {detectUpscaleSourceTier(baseImage.width, baseImage.height)})
                  </span>
                </div>
              ) : (
                <div className="lg-empty-canvas">
                  <div className="lg-empty-emblem">
                    <img src={GALAXE_LOGO_URL} alt="Galaxe 1" />
                  </div>
                  <h3>
                    {needsBaseCanvas
                      ? `Upload a base image for ${STUDIO_MODE_OPTIONS.find(m => m.id === mode)?.label}`
                      : "Describe what you want to create"}
                  </h3>
                  <p>
                    {needsBaseCanvas
                      ? "Base images must be >= 512px (opaque PNG/JPEG for Mask Inpaint). Or load a sample studio frame below."
                      : "Stage 1–5 runs fast intent parsing, live Tavily visual search, prompt compilation, v1beta rendering, and Qwen Vision QA."}
                  </p>
                  <div className="lg-empty-actions">
                    <button
                      type="button"
                      className="lg-secondary-btn"
                      onClick={() => baseFileInputRef.current?.click()}
                    >
                      <Upload size={14} />
                      <span>Upload Base Image</span>
                    </button>
                    {needsBaseCanvas && (
                      <button
                        type="button"
                        className="lg-secondary-btn"
                        onClick={() =>
                          void loadBaseFromUrl("/assets/studio/arch-editorial.jpg", "pavilion-base.jpg")
                        }
                      >
                        <span>Load Sample Base</span>
                      </button>
                    )}
                  </div>
                </div>
              )}
            </div>

            {/* Output Export Actions Bar */}
            {result?.outputUrl && (
              <div className="lg-export-strip">
                <a
                  href={result.outputUrl}
                  download={
                    mode === "svg_layer"
                      ? "galaxe-studio-vector.svg"
                      : "galaxe-studio-render.png"
                  }
                  className="lg-export-btn"
                >
                  <Download size={13} />
                  <span>{mode === "svg_layer" ? "Download SVG" : "Download PNG"}</span>
                </a>
                {mode !== "transparent_cutout" && mode !== "svg_layer" && (
                  <button
                    type="button"
                    className="lg-export-btn"
                    onClick={handleDownloadJpg}
                  >
                    <Download size={13} />
                    <span>Download JPG</span>
                  </button>
                )}
                {result.layers && result.layers.length > 0 && (
                  <button
                    type="button"
                    className="lg-export-btn"
                    disabled={downloadingZip}
                    onClick={() => void handleDownloadLayersZip()}
                  >
                    <FolderArchive size={13} />
                    <span>
                      {downloadingZip
                        ? "Bundling ZIP…"
                        : `Download ZIP (${result.layers.length} layers)`}
                    </span>
                  </button>
                )}
                <button
                  type="button"
                  className="lg-export-btn"
                  onClick={() => {
                    if (result.outputUrl?.startsWith("data:image/")) {
                      const comma = result.outputUrl.indexOf(",");
                      if (comma >= 0) {
                        void readImageDimensionsAndAlpha(
                          result.outputUrl,
                          result.outputMimeType || "image/png"
                        ).then(dims => {
                          setBaseImage({
                            id: `base-${Date.now()}`,
                            name: "latest-output.png",
                            mimeType: result.outputMimeType || "image/png",
                            data: result.outputUrl!.slice(comma + 1),
                            previewUrl: result.outputUrl!,
                            width: dims.width,
                            height: dims.height,
                            hasAlpha: dims.hasAlpha,
                          });
                        });
                      }
                    }
                  }}
                >
                  <Paintbrush size={13} />
                  <span>Use as Base Image</span>
                </button>
              </div>
            )}

            {/* Studio Prompt Composer Bar */}
            <div className="lg-composer">
              <div className="lg-composer-top-pills">
                <button
                  type="button"
                  className="lg-active-badge"
                  onClick={onClose}
                  title="Exit Image Studio"
                >
                  <img src={GALAXE_LOGO_URL} alt="Galaxe 1" className="mode-galaxe-icon" />
                  <span>{STUDIO_MODE_OPTIONS.find(m => m.id === mode)?.label}</span>
                  <X size={11} />
                </button>
                <span className="lg-ref-meter tabular-nums">
                  Refs {totalReferenceCount}/{STUDIO_MAX_REFERENCE_IMAGES}
                </span>
                {baseImage && (
                  <button
                    type="button"
                    className="lg-mini-tag"
                    onClick={() => setBaseImage(null)}
                  >
                    <span>Base: {baseImage.name}</span>
                    <X size={11} />
                  </button>
                )}
                {uploadedRefs.map(ref => (
                  <button
                    key={ref.id}
                    type="button"
                    className="lg-mini-tag"
                    onClick={() =>
                      setUploadedRefs(prev => prev.filter(item => item.id !== ref.id))
                    }
                  >
                    <span>{ref.name}</span>
                    <X size={11} />
                  </button>
                ))}
              </div>

              <textarea
                rows={2}
                value={mode === "upscale" ? "" : prompt}
                disabled={mode === "upscale"}
                onChange={e => onPromptChange(e.target.value)}
                onKeyDown={e => {
                  if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault();
                    void runStudioPipeline();
                  }
                }}
                placeholder={
                  mode === "upscale"
                    ? "Upscale passes the source image only (no text prompt allowed)."
                    : mode === "mask_edit"
                      ? "Describe what should replace the painted white mask region…"
                      : mode === "layer_split"
                        ? "Describe the scene to decompose into background & foreground RGBA layers…"
                        : "Describe the visual, typography, HEX palette, or follow-up edit…"
                }
                aria-label="Studio image prompt"
                className="lg-textarea"
              />

              <div className="lg-composer-actions">
                <div className="lg-composer-left">
                  <button
                    type="button"
                    className="lg-icon-btn"
                    title="Set Base Image"
                    aria-label="Set base image"
                    onClick={() => baseFileInputRef.current?.click()}
                  >
                    <Upload size={14} />
                  </button>
                  <button
                    type="button"
                    className="lg-icon-btn"
                    title="Add Reference Images (up to 14)"
                    aria-label="Add reference images"
                    onClick={() => refFileInputRef.current?.click()}
                  >
                    <Plus size={15} />
                  </button>
                  {liveListening && <span className="lg-live-pill">Listening</span>}
                  {liveError && <span className="lg-err-inline">{liveError}</span>}
                </div>

                <div className="lg-composer-right">
                  <button
                    type="button"
                    className="lg-secondary-btn"
                    disabled={running}
                    onClick={() => void runStudioPipeline({ forceDryRun: true })}
                    data-testid="studio-dry-run-btn"
                  >
                    <Code2 size={13} />
                    <span>Inspect Payload</span>
                  </button>
                  <button
                    type="button"
                    className="lg-primary-cta"
                    disabled={running || (mode !== "upscale" && !prompt.trim())}
                    onClick={() => void runStudioPipeline()}
                    data-testid="studio-generate-btn"
                  >
                    {running ? (
                      <Loader2 size={14} className="spin" />
                    ) : (
                      <ActiveModeIcon size={14} />
                    )}
                    <span>
                      {running
                        ? "Running…"
                        : dryRun
                          ? "Validate Payload"
                          : previousInteractionId && mode === "generate"
                            ? "Apply Edit"
                            : "Generate"}
                    </span>
                    <ArrowUp size={14} />
                  </button>
                </div>
              </div>
            </div>
          </main>

          {/* Right Context, References & QA Rail */}
          <aside className="lg-right-rail" aria-label="Pipeline status, references, and QA">
            {/* 5-Stage Contextual Progress */}
            <section className="lg-panel-card">
              <div className="lg-panel-head">
                <strong>5-Stage Pipeline</strong>
                <span className="lg-meta-text">
                  {running ? "Executing" : result ? result.model : "Ready"}
                </span>
              </div>
              {stages.length > 0 ? (
                <ol className="lg-stage-list" aria-live="polite">
                  {stages.map(st => (
                    <li key={st.id} className={`lg-stage-row is-${st.status}`}>
                      <span className="lg-stage-dot">
                        {st.status === "active" ? (
                          <Loader2 size={11} className="spin" />
                        ) : st.status === "done" ? (
                          <Check size={11} />
                        ) : (
                          st.stageNumber
                        )}
                      </span>
                      <div>
                        <strong>{st.title}</strong>
                        <p>{st.context}</p>
                      </div>
                    </li>
                  ))}
                </ol>
              ) : (
                <p className="lg-muted-copy">
                  Intent router, Tavily visual grounding, prompt compiler, v1beta renderer, and Qwen 3.8 QA run step by step with live context.
                </p>
              )}
            </section>

            {/* Conversational Multi-Turn Edit Session */}
            <section className="lg-panel-card">
              <div className="lg-panel-head">
                <strong>Edit Thread</strong>
                {previousInteractionId && (
                  <button
                    type="button"
                    className="lg-link-btn"
                    onClick={() => {
                      setPreviousInteractionId(undefined);
                      setPreviousInteractionModel(undefined);
                    }}
                  >
                    <RotateCcw size={11} />
                    <span>New Session</span>
                  </button>
                )}
              </div>
              {previousInteractionId ? (
                <div className="lg-session-active">
                  Chained interaction active ({previousInteractionModel}) — next prompt edits in place.
                </div>
              ) : (
                <p className="lg-muted-copy">
                  Follow-up edits preserve layout &amp; lighting via <code>previous_interaction_id</code>.
                </p>
              )}
              {historyTurns.length > 0 && (
                <div className="lg-history-strip">
                  {historyTurns.slice(0, 5).map(turn => (
                    <button
                      key={turn.id}
                      type="button"
                      className="lg-history-item"
                      onClick={() => {
                        if (turn.outputUrl) {
                          setResult(prev => ({
                            compiledPrompt: prev?.compiledPrompt || turn.prompt,
                            model: turn.model,
                            payloadInspectors: prev?.payloadInspectors || [],
                            dryRun: false,
                            outputUrl: turn.outputUrl,
                            interactionId: turn.interactionId,
                          }));
                        }
                      }}
                    >
                      {turn.outputUrl && <img src={turn.outputUrl} alt={turn.prompt} />}
                      <span>{turn.prompt}</span>
                    </button>
                  ))}
                </div>
              )}
            </section>

            {/* Compiled Prompt Accordion */}
            <section className="lg-panel-card">
              <button
                type="button"
                className="lg-accordion-btn"
                onClick={() => setCompiledOpen(v => !v)}
                aria-expanded={compiledOpen}
              >
                <strong>Compiled Prompt</strong>
                {compiledOpen ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
              </button>
              {compiledOpen && (
                <div className="lg-accordion-body">
                  <textarea
                    rows={4}
                    value={compiledPromptDraft}
                    onChange={e => setCompiledPromptDraft(e.target.value)}
                    placeholder="Run or Inspect Payload to compile the Stage 3 prompt, then edit directly here…"
                    className="lg-compiled-textarea"
                  />
                </div>
              )}
            </section>

            {/* Tavily References Found Drawer */}
            <section className="lg-panel-card">
              <button
                type="button"
                className="lg-accordion-btn"
                onClick={() => setRefsOpen(v => !v)}
                aria-expanded={refsOpen}
              >
                <strong>References Found ({webReferences.length})</strong>
                {refsOpen ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
              </button>
              {refsOpen && (
                <div className="lg-accordion-body">
                  {webReferences.length === 0 ? (
                    <p className="lg-muted-copy">
                      Enable Tavily Basic/Deep search to pin visual references into your prompt.
                    </p>
                  ) : (
                    <div className="lg-ref-list">
                      {webReferences.map(ref => (
                        <div key={ref.id} className="lg-ref-card">
                          {ref.imageUrl && (
                            <img
                              src={ref.imageUrl}
                              alt={ref.title}
                              referrerPolicy="no-referrer"
                            />
                          )}
                          <div className="lg-ref-info">
                            <a href={ref.url} target="_blank" rel="noreferrer">
                              {ref.title}
                            </a>
                            <p>{ref.summary}</p>
                          </div>
                          <button
                            type="button"
                            className={`lg-pin-btn ${ref.pinned ? "pinned" : ""}`}
                            onClick={() => toggleWebPin(ref.id)}
                            aria-label={ref.pinned ? "Unpin reference" : "Pin reference"}
                          >
                            {ref.pinned ? <Pin size={12} /> : <PinOff size={12} />}
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </section>

            {/* Groq Visual QA Scorecard & Auto-Fix */}
            {result?.qaScorecard && (
              <section className="lg-panel-card" data-testid="studio-qa-scorecard">
                <div className="lg-panel-head">
                  <strong>Visual QA Audit</strong>
                  <span className="lg-qa-overall tabular-nums">
                    {result.qaScorecard.overall}/10
                  </span>
                </div>
                <div className="lg-qa-grid">
                  <div>
                    <span>Prompt</span>
                    <strong className="tabular-nums">
                      {result.qaScorecard.prompt_adherence}/10
                    </strong>
                  </div>
                  <div>
                    <span>Typography</span>
                    <strong className="tabular-nums">
                      {result.qaScorecard.typography_legibility}/10
                    </strong>
                  </div>
                  <div>
                    <span>Cleanliness</span>
                    <strong className="tabular-nums">{result.qaScorecard.artifacts}/10</strong>
                  </div>
                  <div>
                    <span>Framing</span>
                    <strong className="tabular-nums">{result.qaScorecard.framing}/10</strong>
                  </div>
                </div>
                <p className="lg-muted-copy">{result.qaScorecard.critique_notes}</p>
                <button
                  type="button"
                  className="lg-autofix-btn"
                  disabled={running}
                  onClick={() =>
                    void runStudioPipeline({
                      forceDryRun: false,
                      autoFixCritique: result.qaScorecard?.critique_notes,
                    })
                  }
                >
                  <Wand2 size={13} />
                  <span>Auto-Fix Pass</span>
                </button>
              </section>
            )}

            {/* Collapsible Payload Inspector */}
            {inspectorOpen && (
              <section className="lg-panel-card" data-testid="studio-payload-inspector">
                <div className="lg-panel-head">
                  <strong>v1beta Payload Inspector</strong>
                  <button
                    type="button"
                    className="lg-link-btn"
                    onClick={() => void runStudioPipeline({ forceDryRun: true })}
                  >
                    <RefreshCw size={11} />
                    <span>Refresh</span>
                  </button>
                </div>
                <pre className="lg-payload-pre">
                  <code>
                    {result?.payloadInspectors?.length
                      ? JSON.stringify(result.payloadInspectors, null, 2)
                      : "Click 'Inspect Payload' to validate and inspect the exact Interactions API v1beta JSON."}
                  </code>
                </pre>
              </section>
            )}
          </aside>
        </div>
      )}

      <input
        ref={baseFileInputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp"
        hidden
        onChange={e => {
          void loadBaseImageFile(e.target.files?.[0]);
          e.target.value = "";
        }}
      />
      <input
        ref={refFileInputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp"
        multiple
        hidden
        onChange={e => {
          void addUploadedRefFiles(e.target.files);
          e.target.value = "";
        }}
      />
    </section>
  );
}
