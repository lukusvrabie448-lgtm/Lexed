import {
  ArrowUp,
  Check,
  ChevronDown,
  Clapperboard,
  Loader2,
  Plus,
  RectangleHorizontal,
  RectangleVertical,
  RotateCcw,
  SlidersHorizontal,
  Square,
  X,
} from "lucide-react";
import { Download } from "lucide-react";
import { AnimatePresence, motion } from "framer-motion";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  GALAXE_LOGO_URL,
  IMAGE_ASPECT_OPTIONS,
  IMAGE_CATEGORIES,
  IMAGE_STYLE_OPTIONS,
  VIDEO_ASPECT_OPTIONS,
  VIDEO_CATEGORIES,
  VIDEO_FORMAT_OPTIONS,
  generateStudioSuggestionBatch,
  type ImageStylePreset,
  type MediaAspectRatio,
  type MediaPipelineStep,
  type StudioTemplate,
  type VideoFormat,
} from "@shared/mediaStudio";

export type StudioReferenceImage = {
  name: string;
  mimeType: string;
  data: string; // raw base64
  previewUrl: string;
};

export type MediaStudioWorkspaceProps = {
  kind: "image" | "video";
  prompt: string;
  onPromptChange: (value: string) => void;
  aspectRatio: MediaAspectRatio;
  onAspectRatioChange: (value: MediaAspectRatio) => void;
  format: VideoFormat;
  onFormatChange: (value: VideoFormat) => void;
  stylePreset: ImageStylePreset;
  onStylePresetChange: (value: ImageStylePreset) => void;
  referenceImage: StudioReferenceImage | null;
  onReferenceImageChange: (img: StudioReferenceImage | null) => void;
  isGenerating: boolean;
  elapsedSec: number;
  progress: number;
  steps: MediaPipelineStep[];
  resultUrl: string | null;
  resultMimeType?: string;
  resultSummary?: string;
  resultProvider?: string;
  storyboardShots?: Array<{ visualPrompt: string; cameraMove: string }>;
  errorMessage: string;
  onGenerate: (overridePrompt?: string) => void;
  onClose: () => void;
  liveChat?: boolean;
  liveListening?: boolean;
  liveError?: string;
  onToggleLiveChat?: () => void;
};

const SUGGESTION_PAGE_SIZE = 6;

function AspectRatioGlyph({ ratio }: { ratio: MediaAspectRatio }) {
  if (ratio === "9:16") return <RectangleVertical size={15} strokeWidth={1.8} />;
  if (ratio === "1:1") return <Square size={14} strokeWidth={1.8} />;
  return <RectangleHorizontal size={15} strokeWidth={1.8} />;
}

function GifBadgeIcon() {
  return (
    <span className="studio-gif-icon" aria-hidden="true">
      GIF
    </span>
  );
}

export function MediaStudioWorkspace({
  kind,
  prompt,
  onPromptChange,
  aspectRatio,
  onAspectRatioChange,
  format,
  onFormatChange,
  stylePreset,
  onStylePresetChange,
  referenceImage,
  onReferenceImageChange,
  isGenerating,
  elapsedSec,
  progress,
  steps,
  resultUrl,
  resultMimeType,
  resultSummary,
  resultProvider,
  storyboardShots,
  errorMessage,
  onGenerate,
  onClose,
  liveChat,
  liveListening,
  liveError,
  onToggleLiveChat,
}: MediaStudioWorkspaceProps) {
  const isVideo = kind === "video";
  const categories = isVideo ? VIDEO_CATEGORIES : IMAGE_CATEGORIES;
  const aspectOptions = isVideo ? VIDEO_ASPECT_OPTIONS : IMAGE_ASPECT_OPTIONS;

  const [selectedCategory, setSelectedCategory] = useState<string>("All");
  const [openSheet, setOpenSheet] = useState<"aspect" | "secondary" | null>(null);
  const [selectedTemplateId, setSelectedTemplateId] = useState<string | null>(null);
  const [failedImages, setFailedImages] = useState<Record<string, boolean>>({});
  const [suggestions, setSuggestions] = useState<StudioTemplate[]>(() =>
    generateStudioSuggestionBatch(kind, "All", 0, SUGGESTION_PAGE_SIZE)
  );
  const [suggestionPage, setSuggestionPage] = useState<number>(0);

  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const refInputRef = useRef<HTMLInputElement>(null);
  const stageScrollRef = useRef<HTMLDivElement>(null);
  const loadMoreSentinelRef = useRef<HTMLDivElement>(null);
  const composerWrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setSelectedCategory("All");
    setOpenSheet(null);
    setSelectedTemplateId(null);
  }, [kind]);

  useEffect(() => {
    setSuggestionPage(0);
    setSuggestions(generateStudioSuggestionBatch(kind, selectedCategory, 0, SUGGESTION_PAGE_SIZE));
    if (stageScrollRef.current) {
      stageScrollRef.current.scrollTop = 0;
    }
  }, [kind, selectedCategory]);

  const loadMoreSuggestions = useCallback(() => {
    setSuggestionPage(prevPage => {
      const nextPage = prevPage + 1;
      const nextBatch = generateStudioSuggestionBatch(
        kind,
        selectedCategory,
        nextPage,
        SUGGESTION_PAGE_SIZE
      );
      setSuggestions(prevItems => [...prevItems, ...nextBatch]);
      return nextPage;
    });
  }, [kind, selectedCategory]);

  const showResultOrProgress = isGenerating || Boolean(resultUrl) || Boolean(errorMessage);

  useEffect(() => {
    if (showResultOrProgress) return;
    const sentinel = loadMoreSentinelRef.current;
    const root = stageScrollRef.current;
    if (!sentinel || !root || typeof IntersectionObserver === "undefined") return;

    const observer = new IntersectionObserver(
      entries => {
        if (entries.some(entry => entry.isIntersecting)) {
          loadMoreSuggestions();
        }
      },
      { root, rootMargin: "140px 0px" }
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [loadMoreSuggestions, showResultOrProgress, suggestionPage]);

  useEffect(() => {
    if (!openSheet) return;
    const onPointerDown = (event: MouseEvent) => {
      if (
        composerWrapRef.current &&
        !composerWrapRef.current.contains(event.target as Node)
      ) {
        setOpenSheet(null);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpenSheet(null);
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [openSheet]);

  const isGifOutput = Boolean(
    resultMimeType === "image/gif" || resultUrl?.startsWith("data:image/gif")
  );
  const downloadName = isVideo
    ? isGifOutput
      ? "galaxe-1-reel.gif"
      : resultUrl?.startsWith("data:video/webm")
        ? "galaxe-1-reel.webm"
        : "galaxe-1-reel.mp4"
    : "lexed-image.png";

  const handleTemplateSelect = (tpl: StudioTemplate) => {
    setSelectedTemplateId(tpl.id);
    onPromptChange(tpl.prompt);
    if (tpl.aspectRatio) onAspectRatioChange(tpl.aspectRatio);
    if (isVideo && tpl.format) onFormatChange(tpl.format);
    if (!isVideo && tpl.style) onStylePresetChange(tpl.style);
    window.requestAnimationFrame(() => textareaRef.current?.focus());
  };

  const handleFilePick = (file: File | undefined) => {
    if (!file || !/^image\/(png|jpeg|webp)$/i.test(file.type)) return;
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = typeof reader.result === "string" ? reader.result : "";
      const commaIdx = dataUrl.indexOf(",");
      if (commaIdx < 0) return;
      onReferenceImageChange({
        name: file.name,
        mimeType: file.type,
        data: dataUrl.slice(commaIdx + 1),
        previewUrl: dataUrl,
      });
    };
    reader.readAsDataURL(file);
  };

  const handleSubmit = () => {
    if (isGenerating || !prompt.trim()) return;
    setOpenSheet(null);
    onGenerate(prompt.trim());
  };

  const currentAspectOption =
    aspectOptions.find(opt => opt.value === aspectRatio) ?? aspectOptions[0];
  const currentStyleOption =
    IMAGE_STYLE_OPTIONS.find(opt => opt.value === stylePreset) ?? IMAGE_STYLE_OPTIONS[0];
  const currentFormatOption =
    VIDEO_FORMAT_OPTIONS.find(opt => opt.value === format) ?? VIDEO_FORMAT_OPTIONS[0];

  const formatTimer = (sec: number) =>
    `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, "0")}`;

  return (
    <motion.section
      initial={{ opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: 8 }}
      transition={{ duration: 0.18 }}
      className="media-studio-shell glass-panel"
      aria-label={isVideo ? "Lexed Reel · Galaxe 1" : "Lexed Photo Studio"}
    >
      {/* Top Studio Header */}
      <div className="studio-topbar">
        <div className="studio-brand-lockup">
          <div className="studio-galaxe-logo-wrap">
            <img
              src={GALAXE_LOGO_URL}
              alt="Galaxe 1"
              className="studio-galaxe-logo"
              referrerPolicy="no-referrer"
            />
          </div>
          <div className="studio-brand-copy">
            <strong>{isVideo ? "Galaxe 1" : "Galaxe 1 Studio"}</strong>
            <span>
              {isVideo ? "Lexed Reel · Video & GIF Studio" : "Create Image · Visual Synthesis"}
            </span>
          </div>
        </div>
        <button
          type="button"
          className="studio-close-btn"
          aria-label={isVideo ? "Close Galaxe 1 studio" : "Close image studio"}
          onClick={onClose}
        >
          <X size={15} />
        </button>
      </div>

      {/* Category Filter Tabs */}
      {!showResultOrProgress && (
        <div className="studio-filter-strip" role="tablist" aria-label="Studio categories">
          {categories.map(cat => {
            const active = selectedCategory === cat;
            return (
              <button
                key={cat}
                type="button"
                role="tab"
                aria-selected={active}
                className={`studio-filter-tab ${active ? "active" : ""}`}
                onClick={() => setSelectedCategory(cat)}
              >
                {cat}
              </button>
            );
          })}
        </div>
      )}

      {/* Scrollable Main Stage: Infinite Suggestion Stream OR Step-by-Step Execution */}
      <div className="studio-stage" ref={stageScrollRef} data-testid="studio-stage">
        {showResultOrProgress ? (
          <div className="studio-execution-view">
            {steps.length > 0 && (
              <div className="studio-pipeline-card" aria-live="polite">
                <div className="studio-pipeline-header">
                  <div className="studio-pipeline-brand">
                    <span className="studio-galaxe-mini-badge">
                      <img src={GALAXE_LOGO_URL} alt="Galaxe 1" />
                    </span>
                    <div>
                      <strong>
                        {isGenerating
                          ? isVideo
                            ? "Creating your Galaxe 1 reel"
                            : "Creating your image"
                          : errorMessage
                            ? "Generation paused"
                            : isVideo
                              ? "Galaxe 1 reel ready"
                              : "Image ready"}
                      </strong>
                      <span>
                        {steps.find(s => s.status === "active")?.detail ||
                          resultProvider ||
                          steps.filter(s => s.status === "done").slice(-1)[0]?.detail ||
                          (prompt.trim()
                            ? `Working on "${prompt.trim().slice(0, 52)}"`
                            : "Preparing generation workflow")}
                      </span>
                    </div>
                  </div>
                  <time className="studio-elapsed">{formatTimer(elapsedSec)}</time>
                </div>

                {isGenerating && (
                  <div className="studio-progress-track">
                    <span style={{ width: `${Math.max(8, progress)}%` }} />
                  </div>
                )}

                <ol className="studio-step-list">
                  {steps.map((step, index) => (
                    <li key={step.id} className={`studio-step-item is-${step.status}`}>
                      <span className="studio-step-marker" aria-hidden="true">
                        {step.status === "active" ? (
                          <Loader2 size={13} className="spin" />
                        ) : step.status === "done" || step.status === "fallback" ? (
                          <Check size={13} />
                        ) : (
                          <span>{index + 1}</span>
                        )}
                      </span>
                      <div className="studio-step-copy">
                        <div className="studio-step-line">
                          <strong>{step.label}</strong>
                          <span className="studio-step-provider">{step.provider}</span>
                        </div>
                        {step.detail && <p>{step.detail}</p>}
                      </div>
                    </li>
                  ))}
                </ol>
              </div>
            )}

            {resultUrl && (
              <div className="studio-output-frame">
                <div className="studio-output-brand">
                  <span className="studio-galaxe-mini-badge">
                    <img src={GALAXE_LOGO_URL} alt="Galaxe 1" />
                  </span>
                  <span>{isVideo ? "Galaxe 1 · Lexed Reel" : "Galaxe 1 · Studio Image"}</span>
                </div>
                {isVideo && !isGifOutput ? (
                  <video
                    src={resultUrl}
                    className={`studio-output-media ${aspectRatio === "9:16" ? "is-portrait" : ""}`}
                    controls
                    playsInline
                    loop
                    autoPlay
                  />
                ) : (
                  <img
                    src={resultUrl}
                    alt={resultSummary || "Generated by Lexed"}
                    className={`studio-output-media ${aspectRatio === "9:16" ? "is-portrait" : ""}`}
                  />
                )}
                {resultSummary && <p className="studio-output-caption">{resultSummary}</p>}
                <div className="studio-output-actions">
                  <a className="studio-action-primary" href={resultUrl} download={downloadName}>
                    <Download size={14} />
                    <span>
                      {isVideo ? (isGifOutput ? "Download GIF" : "Download MP4") : "Download Image"}
                    </span>
                  </a>
                  <button
                    type="button"
                    className="studio-action-secondary"
                    disabled={isGenerating}
                    onClick={() => onGenerate(prompt)}
                  >
                    <RotateCcw size={14} />
                    <span>Regenerate</span>
                  </button>
                </div>
              </div>
            )}

            {errorMessage && !isGenerating && (
              <div className="studio-error-banner" role="alert">
                <p>{errorMessage}</p>
                <button
                  type="button"
                  className="studio-action-secondary"
                  onClick={() => onGenerate(prompt)}
                >
                  <RotateCcw size={14} />
                  <span>Try again</span>
                </button>
              </div>
            )}

            {storyboardShots && storyboardShots.length > 0 && (
              <div className="studio-storyboard-list">
                <h3>Galaxe 1 storyboard</h3>
                <div className="studio-storyboard-grid">
                  {storyboardShots.map((shot, idx) => (
                    <article key={idx} className="studio-storyboard-shot">
                      <span>
                        Shot {idx + 1} · {shot.cameraMove}
                      </span>
                      <p>{shot.visualPrompt}</p>
                    </article>
                  ))}
                </div>
              </div>
            )}
          </div>
        ) : (
          <>
            <div className="studio-bento-grid" data-testid="studio-suggestion-grid">
              {suggestions.map((tpl, idx) => {
                const isHero =
                  selectedCategory === "All" && idx < 4 && (tpl.featured || idx === 0);
                const isSelected = selectedTemplateId === tpl.id;
                const hasRenderableImage = Boolean(tpl.imageUrl) && !failedImages[tpl.id];

                return (
                  <button
                    key={tpl.id}
                    type="button"
                    data-testid="studio-suggestion-card"
                    className={`studio-template-card ${isHero ? "is-featured" : ""} ${
                      hasRenderableImage ? "has-photo" : "is-artboard"
                    } ${isSelected ? "is-selected" : ""}`}
                    onClick={() => handleTemplateSelect(tpl)}
                  >
                    {hasRenderableImage ? (
                      <>
                        <img
                          src={tpl.imageUrl}
                          alt={tpl.title}
                          loading="lazy"
                          referrerPolicy="no-referrer"
                          onError={() =>
                            setFailedImages(prev => ({ ...prev, [tpl.id]: true }))
                          }
                        />
                        <div className="studio-template-scrim" aria-hidden="true" />
                        <div className="studio-template-caption">
                          <span className="studio-template-title">{tpl.title}</span>
                          {tpl.lensNote && (
                            <span className="studio-template-meta">
                              {tpl.category} · {tpl.lensNote}
                            </span>
                          )}
                        </div>
                      </>
                    ) : (
                      <div
                        className="studio-artboard-surface"
                        style={tpl.backdropTone ? { background: tpl.backdropTone } : undefined}
                      >
                        <div className="studio-artboard-meta">
                          {tpl.category}
                          {tpl.lensNote ? ` · ${tpl.lensNote}` : ""}
                        </div>
                        <strong className="studio-artboard-title">{tpl.title}</strong>
                        <p className="studio-artboard-prompt">{tpl.prompt}</p>
                      </div>
                    )}
                  </button>
                );
              })}
            </div>

            <div className="studio-stream-footer" ref={loadMoreSentinelRef}>
              <button
                type="button"
                className="studio-load-more-btn"
                onClick={loadMoreSuggestions}
                data-testid="studio-load-more"
              >
                Load more ideas
              </button>
            </div>
          </>
        )}
      </div>

      {/* Studio Composer & Website-Matched Pickers */}
      <div className="studio-composer-wrap" ref={composerWrapRef}>
        <AnimatePresence>
          {openSheet === "aspect" && (
            <motion.div
              initial={{ opacity: 0, y: 6, scale: 0.98 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 4, scale: 0.98 }}
              transition={{ duration: 0.14 }}
              className="studio-picker-sheet glass-panel"
              role="dialog"
              aria-label="Aspect ratio"
            >
              <div className="dropdown-heading">
                <span>Aspect ratio</span>
                <span className="tiny-label">{isVideo ? "galaxe 1" : "studio"}</span>
              </div>
              <div className="studio-picker-list">
                {aspectOptions.map(opt => {
                  const selected = aspectRatio === opt.value;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      className={`studio-picker-row ${selected ? "selected" : ""}`}
                      onClick={() => {
                        onAspectRatioChange(opt.value);
                        setOpenSheet(null);
                      }}
                    >
                      <span className="studio-picker-left">
                        <AspectRatioGlyph ratio={opt.value} />
                        <span>{opt.label}</span>
                      </span>
                      {selected && <Check size={15} aria-hidden="true" />}
                    </button>
                  );
                })}
              </div>
            </motion.div>
          )}

          {openSheet === "secondary" && (
            <motion.div
              initial={{ opacity: 0, y: 6, scale: 0.98 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 4, scale: 0.98 }}
              transition={{ duration: 0.14 }}
              className="studio-picker-sheet glass-panel"
              role="dialog"
              aria-label={isVideo ? "Format" : "Style"}
            >
              <div className="dropdown-heading">
                <span>{isVideo ? "Format" : "Style"}</span>
                <span className="tiny-label">{isVideo ? "output" : "finish"}</span>
              </div>
              <div className="studio-picker-list">
                {isVideo
                  ? VIDEO_FORMAT_OPTIONS.map(opt => {
                      const selected = format === opt.value;
                      return (
                        <button
                          key={opt.value}
                          type="button"
                          className={`studio-picker-row ${selected ? "selected" : ""}`}
                          onClick={() => {
                            onFormatChange(opt.value);
                            setOpenSheet(null);
                          }}
                        >
                          <span className="studio-picker-left">
                            {opt.value === "video" ? (
                              <Clapperboard size={16} strokeWidth={1.8} />
                            ) : (
                              <GifBadgeIcon />
                            )}
                            <span>{opt.label}</span>
                            <small className="studio-picker-note">{opt.description}</small>
                          </span>
                          {selected && <Check size={15} aria-hidden="true" />}
                        </button>
                      );
                    })
                  : IMAGE_STYLE_OPTIONS.map(opt => {
                      const selected = stylePreset === opt.value;
                      return (
                        <button
                          key={opt.value}
                          type="button"
                          className={`studio-picker-row ${selected ? "selected" : ""}`}
                          onClick={() => {
                            onStylePresetChange(opt.value);
                            setOpenSheet(null);
                          }}
                        >
                          <span className="studio-picker-left">
                            <span>{opt.label}</span>
                            <small className="studio-picker-note">{opt.description}</small>
                          </span>
                          {selected && <Check size={15} aria-hidden="true" />}
                        </button>
                      );
                    })}
              </div>
            </motion.div>
          )}
        </AnimatePresence>

        <div className="studio-composer-card">
          {referenceImage && (
            <div className="studio-ref-preview">
              <img src={referenceImage.previewUrl} alt={referenceImage.name} />
              <span>{referenceImage.name}</span>
              <button
                type="button"
                aria-label="Remove reference image"
                onClick={() => onReferenceImageChange(null)}
              >
                <X size={12} />
              </button>
            </div>
          )}

          <textarea
            ref={textareaRef}
            rows={1}
            value={prompt}
            onChange={e => onPromptChange(e.target.value)}
            onKeyDown={e => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                handleSubmit();
              }
            }}
            placeholder={isVideo ? "Describe your video" : "Describe your image"}
            aria-label={isVideo ? "Describe your video" : "Describe your image"}
            className="studio-composer-input"
          />

          <div className="studio-composer-controls">
            <div className="studio-controls-left">
              <button
                type="button"
                className="studio-plus-btn"
                aria-label="Add reference image"
                onClick={() => refInputRef.current?.click()}
              >
                <Plus size={18} />
              </button>

              <button
                type="button"
                className="studio-mode-chip"
                onClick={onClose}
                aria-label={`Exit ${isVideo ? "Videos" : "Images"} mode`}
              >
                <img
                  src={GALAXE_LOGO_URL}
                  alt="Galaxe 1"
                  className="mode-galaxe-icon"
                  referrerPolicy="no-referrer"
                />
                <span>{isVideo ? "Videos" : "Images"}</span>
                <span className="studio-mode-chip-x" aria-hidden="true">
                  <X size={10} />
                </span>
              </button>

              <div className="studio-composer-options">
                <button
                  type="button"
                  className={`selector-button studio-option-btn ${openSheet === "aspect" ? "open" : ""}`}
                  aria-expanded={openSheet === "aspect"}
                  aria-label={`Aspect ratio: ${currentAspectOption.label}`}
                  onClick={() => setOpenSheet(prev => (prev === "aspect" ? null : "aspect"))}
                >
                  <AspectRatioGlyph ratio={currentAspectOption.value} />
                  <span>{currentAspectOption.shortLabel}</span>
                  <ChevronDown
                    size={13}
                    className={openSheet === "aspect" ? "rotate" : ""}
                  />
                </button>

                <button
                  type="button"
                  className={`selector-button studio-option-btn ${openSheet === "secondary" ? "open" : ""}`}
                  aria-expanded={openSheet === "secondary"}
                  aria-label={
                    isVideo
                      ? `Format: ${currentFormatOption.label}`
                      : `Style: ${currentStyleOption.label}`
                  }
                  onClick={() =>
                    setOpenSheet(prev => (prev === "secondary" ? null : "secondary"))
                  }
                >
                  {isVideo ? (
                    format === "gif" ? (
                      <GifBadgeIcon />
                    ) : (
                      <Clapperboard size={14} strokeWidth={1.8} />
                    )
                  ) : (
                    <SlidersHorizontal size={13} strokeWidth={1.8} />
                  )}
                  <span>
                    {isVideo
                      ? `Format · ${currentFormatOption.label}`
                      : `Style · ${currentStyleOption.label}`}
                  </span>
                  <ChevronDown
                    size={13}
                    className={openSheet === "secondary" ? "rotate" : ""}
                  />
                </button>
              </div>
            </div>

            <div className="studio-controls-right">
              {liveChat && liveListening && (
                <span className="live-listening">Listening</span>
              )}
              {liveError && <span className="live-chat-error">{liveError}</span>}
              <button
                type="button"
                className={`live-chat-button ${liveChat ? "active" : ""}`}
                onClick={() => onToggleLiveChat?.()}
                aria-pressed={liveChat}
                data-testid="studio-live-chat-btn"
              >
                <span className="live-chat-dot" />
                {liveChat ? "Leave Live chat" : "Live chat"}
              </button>
              <button
                type="button"
                className={`studio-send-btn ${prompt.trim() && !isGenerating ? "ready" : ""}`}
                disabled={!prompt.trim() || isGenerating}
                aria-label={isVideo ? "Generate video" : "Generate image"}
                onClick={handleSubmit}
              >
                {isGenerating ? <Loader2 size={15} className="spin" /> : <ArrowUp size={16} />}
              </button>
            </div>
          </div>
        </div>

        <input
          ref={refInputRef}
          type="file"
          accept="image/png,image/jpeg,image/webp"
          hidden
          onChange={e => {
            handleFilePick(e.target.files?.[0]);
            e.target.value = "";
          }}
        />
      </div>
    </motion.section>
  );
}
