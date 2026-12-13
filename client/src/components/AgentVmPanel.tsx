import {
  ChevronDown,
  Eye,
  Gamepad2,
  Globe2,
  LayoutTemplate,
  Monitor,
  RefreshCw,
  Search,
  Terminal,
} from "lucide-react";
import { useEffect, useMemo, useState, type RefObject } from "react";

export type AgentVmObservation = {
  kind: "search" | "page" | "map" | "crawl" | "canvas" | "playtest";
  title: string;
  url?: string;
  query?: string;
  summary?: string;
  content?: string;
  items?: Array<{ title: string; url: string; snippet?: string }>;
  pages?: Array<{ title: string; url: string; content: string }>;
  urls?: string[];
  snapshot?: Record<string, unknown>;
  screenshotDataUrl?: string;
  keys?: string[];
};

export type AgentVmStep = {
  step: number;
  tool: string;
  status: "running" | "complete" | "error";
  text: string;
  observation?: AgentVmObservation;
};

type VmTab = "screen" | "vision";

const CORE_HUD_KEYS = new Set(["w", "a", "s", "d", "space", " "]);

function formatKeycapLabel(raw: string): string {
  const lower = raw.trim().toLowerCase();
  if (lower === "arrowup" || lower === "up") return "↑";
  if (lower === "arrowdown" || lower === "down") return "↓";
  if (lower === "arrowleft" || lower === "left") return "←";
  if (lower === "arrowright" || lower === "right") return "→";
  if (lower === " " || lower === "space" || lower === "spacebar") return "SPACE";
  if (lower === "escape" || lower === "esc") return "ESC";
  if (lower === "control" || lower === "ctrl") return "CTRL";
  if (lower === "enter" || lower === "return") return "ENTER";
  if (lower === "backspace") return "BKSP";
  return raw.toUpperCase().slice(0, 8);
}

function shortDomainLabel(rawUrl?: string, fallback?: string): string {
  if (!rawUrl) return (fallback || "web").slice(0, 22);
  try {
    return new URL(rawUrl).hostname.replace(/^www\./, "");
  } catch {
    return rawUrl.slice(0, 22);
  }
}

function shortPageTabLabel(rawUrl?: string, fallback?: string): string {
  if (!rawUrl) return (fallback || "page").slice(0, 24);
  try {
    const parsed = new URL(rawUrl);
    const host = parsed.hostname.replace(/^www\./, "");
    const parts = parsed.pathname.split("/").filter(Boolean);
    const tail = parts[parts.length - 1];
    if (!tail) return host;
    return `${host}/${tail.length > 14 ? `…${tail.slice(-12)}` : tail}`;
  } catch {
    return rawUrl.slice(0, 24);
  }
}

export function AgentVmPanel({
  steps,
  vmHtml,
  isActiveHost,
  isThinking,
  activeKeys,
  buildSrcDoc,
  frameRef,
  onFrameLoad,
  onOpenInCanvas,
}: {
  steps: AgentVmStep[];
  vmHtml: string | null;
  isActiveHost: boolean;
  isThinking: boolean;
  activeKeys: string[];
  buildSrcDoc: (html: string) => string;
  frameRef?: RefObject<HTMLIFrameElement | null>;
  onFrameLoad?: () => void;
  onOpenInCanvas?: (html: string) => void;
}) {
  const [tab, setTab] = useState<VmTab>(vmHtml ? "screen" : "vision");
  const [reloadNonce, setReloadNonce] = useState(0);
  const [traceOpen, setTraceOpen] = useState(true);
  const [selectedObsIndex, setSelectedObsIndex] = useState<number | null>(null);
  const [selectedPageIdx, setSelectedPageIdx] = useState(0);

  useEffect(() => {
    if (vmHtml) {
      setTab("screen");
    }
  }, [vmHtml]);

  const observationSteps = useMemo(
    () =>
      steps
        .filter((s): s is AgentVmStep & { observation: AgentVmObservation } => Boolean(s.observation)),
    [steps]
  );

  // Auto-follow the latest observation while running or when steps grow
  useEffect(() => {
    setSelectedObsIndex(null);
    setSelectedPageIdx(0);
  }, [observationSteps.length]);

  const activeObservationStep = useMemo(() => {
    if (observationSteps.length === 0) return null;
    if (
      selectedObsIndex !== null &&
      selectedObsIndex >= 0 &&
      selectedObsIndex < observationSteps.length
    ) {
      return observationSteps[selectedObsIndex];
    }
    return observationSteps[observationSteps.length - 1];
  }, [observationSteps, selectedObsIndex]);

  const latestObservation = activeObservationStep?.observation ?? null;

  const webTrailSteps = useMemo(
    () =>
      observationSteps.filter(
        s =>
          s.observation.kind === "search" ||
          s.observation.kind === "page" ||
          s.observation.kind === "crawl" ||
          s.observation.kind === "map"
      ),
    [observationSteps]
  );

  const latestSnapshot = useMemo(() => {
    for (let i = steps.length - 1; i >= 0; i -= 1) {
      const snap = steps[i].observation?.snapshot;
      if (snap && typeof snap === "object") return snap;
    }
    return null;
  }, [steps]);

  const latestScreenshot = useMemo(() => {
    for (let i = steps.length - 1; i >= 0; i -= 1) {
      const shot = steps[i].observation?.screenshotDataUrl;
      if (shot) return shot;
    }
    return null;
  }, [steps]);

  const runningStep = useMemo(
    () => [...steps].reverse().find(step => step.status === "running") ?? null,
    [steps]
  );

  const vmStateLabel = useMemo(() => {
    if (activeKeys.length > 0 || runningStep?.tool === "canvas_playtest") {
      return "Playtesting";
    }
    if (runningStep?.tool === "canvas_update") return "Booting VM";
    if (runningStep?.tool === "tavily_search") return "Searching web";
    if (runningStep?.tool === "tavily_extract" || runningStep?.tool === "tavily_crawl") {
      return "Browsing pages";
    }
    if (runningStep?.tool === "tavily_map") return "Mapping site";
    if (vmHtml) return isActiveHost && isThinking ? "Observing VM" : "VM Ready";
    if (webTrailSteps.length > 0) {
      return isActiveHost && isThinking ? "Researching web" : "Web observed";
    }
    if (latestObservation) return "Observed";
    return isActiveHost && isThinking ? "Connecting web" : "Standby";
  }, [
    activeKeys.length,
    runningStep,
    vmHtml,
    webTrailSteps.length,
    isActiveHost,
    isThinking,
    latestObservation,
  ]);

  const srcDoc = useMemo(
    () =>
      vmHtml
        ? buildSrcDoc(vmHtml)
        : '<!doctype html><html><body style="background:#050505"></body></html>',
    [vmHtml, buildSrcDoc]
  );

  const snapshotView = latestSnapshot as {
    title?: string;
    viewport?: { width?: number; height?: number };
    text?: string;
    controls?: { buttons?: number; inputs?: number };
    canvases?: Array<{ width?: number; height?: number; visible?: boolean }>;
    errors?: string[];
  } | null;

  const normalizedKeys = useMemo(
    () => new Set(activeKeys.map(k => k.trim().toLowerCase())),
    [activeKeys]
  );

  const extraActiveKeys = useMemo(
    () => activeKeys.filter(k => !CORE_HUD_KEYS.has(k.trim().toLowerCase())).slice(0, 6),
    [activeKeys]
  );

  const activePageEntry = useMemo(() => {
    if (!latestObservation) return null;
    if (latestObservation.pages && latestObservation.pages.length > 0) {
      return (
        latestObservation.pages[Math.min(selectedPageIdx, latestObservation.pages.length - 1)] ??
        latestObservation.pages[0]
      );
    }
    return {
      title: latestObservation.title,
      url: latestObservation.url || "",
      content: latestObservation.content || "",
    };
  }, [latestObservation, selectedPageIdx]);

  return (
    <section className="agent-vm-shell" aria-label="Lexed Agent VM">
      <header className="agent-vm-topbar">
        <div className="agent-vm-title">
          <span
            className={`agent-vm-led ${isActiveHost && isThinking ? "live" : ""}`}
            aria-hidden="true"
          />
          <Monitor size={13} />
          <strong>Lexed VM</strong>
          <span className="agent-vm-state">{vmStateLabel}</span>
        </div>

        <div className="agent-vm-controls">
          {vmHtml && (
            <div className="agent-vm-tabs" role="tablist" aria-label="VM Viewport Mode">
              <button
                type="button"
                role="tab"
                aria-selected={tab === "screen"}
                className={tab === "screen" ? "active" : ""}
                onClick={() => setTab("screen")}
              >
                <Gamepad2 size={11} /> Screen
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={tab === "vision"}
                className={tab === "vision" ? "active" : ""}
                onClick={() => setTab("vision")}
              >
                <Eye size={11} /> AI View
              </button>
            </div>
          )}

          {vmHtml && (
            <button
              type="button"
              className="agent-vm-btn"
              onClick={() => setReloadNonce(n => n + 1)}
              aria-label="Reload VM viewport"
              title="Reload VM"
            >
              <RefreshCw size={11} />
            </button>
          )}

          {vmHtml && onOpenInCanvas && (
            <button
              type="button"
              className="agent-vm-btn"
              onClick={() => onOpenInCanvas(vmHtml)}
              title="Open in Canvas editor"
            >
              <LayoutTemplate size={11} />
              <span>Canvas</span>
            </button>
          )}
        </div>
      </header>

      <div className="agent-vm-square">
        {/* Keep live iframe mounted when this message hosts the active VM or has VM HTML */}
        {(vmHtml || isActiveHost) && (
          <iframe
            key={reloadNonce}
            ref={isActiveHost ? frameRef : undefined}
            title="Lexed Agent VM Live Viewport"
            srcDoc={srcDoc}
            sandbox="allow-scripts"
            onLoad={isActiveHost ? onFrameLoad : undefined}
            className={`agent-vm-iframe ${vmHtml && tab === "screen" ? "" : "is-hidden"}`}
          />
        )}

        {vmHtml &&
          tab === "screen" &&
          (activeKeys.length > 0 || runningStep?.tool === "canvas_playtest") && (
            <div className="agent-vm-keys-hud" aria-label="Agent VM Keyboard Input">
              <div className="vm-wasd-grid">
                <span />
                <kbd className={normalizedKeys.has("w") ? "pressed" : ""}>W</kbd>
                <span />
                <kbd className={normalizedKeys.has("a") ? "pressed" : ""}>A</kbd>
                <kbd className={normalizedKeys.has("s") ? "pressed" : ""}>S</kbd>
                <kbd className={normalizedKeys.has("d") ? "pressed" : ""}>D</kbd>
              </div>
              <kbd
                className={`vm-space-key ${
                  normalizedKeys.has("space") || normalizedKeys.has(" ") ? "pressed" : ""
                }`}
              >
                SPACE
              </kbd>
              {extraActiveKeys.length > 0 && (
                <div className="vm-extra-keys">
                  {extraActiveKeys.map((key, idx) => (
                    <kbd key={`${key}-${idx}`} className="pressed">
                      {formatKeycapLabel(key)}
                    </kbd>
                  ))}
                </div>
              )}
            </div>
          )}

        {(!vmHtml || tab === "vision") && (
          <div className={`agent-vm-vision ${runningStep && isActiveHost && isThinking ? "is-traversing" : ""}`}>
            {latestObservation ? (
              <>
                <div className={`agent-vm-address ${runningStep ? "is-browsing" : ""}`}>
                  {latestObservation.kind === "search" ? (
                    <Search size={12} className={runningStep ? "agent-vm-icon-pulse" : ""} />
                  ) : (
                    <Globe2 size={12} className={runningStep ? "agent-vm-icon-spin" : ""} />
                  )}
                  <span>
                    {activePageEntry?.url ||
                      latestObservation.url ||
                      latestObservation.query ||
                      latestObservation.title}
                  </span>
                  {runningStep && <span className="agent-vm-scanning-pill">Live</span>}
                </div>

                {runningStep && isActiveHost && isThinking && (
                  <div className="agent-vm-scanning-bar" aria-hidden="true">
                    <span />
                  </div>
                )}

                {webTrailSteps.length > 0 && (
                  <div className="agent-vm-web-trail" aria-label="Visited web pages and searches">
                    {webTrailSteps.map(step => {
                      const obsIdx = observationSteps.findIndex(
                        s => s.step === step.step && s.tool === step.tool
                      );
                      const isCurrent = activeObservationStep?.step === step.step &&
                        activeObservationStep?.tool === step.tool;
                      const label =
                        step.observation.kind === "search"
                          ? `Search: ${(step.observation.query || step.observation.title).slice(0, 28)}`
                          : shortDomainLabel(
                              step.observation.url || step.observation.urls?.[0],
                              step.observation.title
                            );
                      return (
                        <button
                          key={`${step.step}-${step.tool}`}
                          type="button"
                          className={`agent-vm-trail-pill ${isCurrent ? "active" : ""} ${step.status} ${step.status === "running" ? "is-hopping" : ""}`}
                          onClick={() => {
                            if (obsIdx >= 0) {
                              setSelectedObsIndex(obsIdx);
                              setSelectedPageIdx(0);
                            }
                          }}
                          title={step.text}
                        >
                          {step.observation.kind === "search" ? (
                            <Search size={10} />
                          ) : (
                            <Globe2 size={10} />
                          )}
                          <span>{label}</span>
                        </button>
                      );
                    })}
                  </div>
                )}

                {latestObservation.kind === "search" && (
                  <>
                    {(latestObservation.items?.length ?? 0) > 0 ? (
                      <div className="agent-vm-feed" key={`search-${activeObservationStep?.step ?? 0}`}>
                        {latestObservation.items!.map((item, idx) => (
                          <a
                            key={`${item.url}-${idx}`}
                            href={item.url}
                            target="_blank"
                            rel="noreferrer"
                            className="agent-vm-result agent-vm-result-enter"
                            style={{ animationDelay: `${Math.min(idx, 5) * 45}ms` }}
                          >
                            <strong>{item.title}</strong>
                            <small>{item.url}</small>
                            {item.snippet && <p>{item.snippet}</p>}
                          </a>
                        ))}
                      </div>
                    ) : (
                      <div className="agent-vm-reader is-reading">
                        <div className="agent-vm-scanline" aria-hidden="true" />
                        <strong>{latestObservation.title}</strong>
                        <pre>{latestObservation.summary || "Searching live web…"}</pre>
                      </div>
                    )}
                  </>
                )}

                {(latestObservation.kind === "page" || latestObservation.kind === "crawl") && (
                  <>
                    {(latestObservation.pages?.length ?? 0) > 1 && (
                      <div className="agent-vm-web-trail">
                        {latestObservation.pages!.map((pg, idx) => (
                          <button
                            key={`${pg.url}-${idx}`}
                            type="button"
                            className={`agent-vm-trail-pill ${selectedPageIdx === idx ? "active" : ""}`}
                            onClick={() => setSelectedPageIdx(idx)}
                          >
                            <Globe2 size={10} />
                            <span>{shortPageTabLabel(pg.url, pg.title)}</span>
                          </button>
                        ))}
                      </div>
                    )}
                    <div
                      key={`page-${activeObservationStep?.step ?? 0}-${selectedPageIdx}`}
                      className={`agent-vm-reader agent-vm-reader-enter ${runningStep && (runningStep.tool === "tavily_extract" || runningStep.tool === "tavily_crawl") ? "is-reading" : ""}`}
                    >
                      {runningStep && (runningStep.tool === "tavily_extract" || runningStep.tool === "tavily_crawl") && (
                        <div className="agent-vm-scanline" aria-hidden="true" />
                      )}
                      <strong>{activePageEntry?.title || latestObservation.title}</strong>
                      <pre>
                        {activePageEntry?.content ||
                          latestObservation.summary ||
                          "Reading webpage inside Lexed VM…"}
                      </pre>
                    </div>
                  </>
                )}

                {latestObservation.kind === "map" && (
                  <div className="agent-vm-feed" key={`map-${activeObservationStep?.step ?? 0}`}>
                    {(latestObservation.urls ?? []).map((url, idx) => (
                      <div
                        key={url}
                        className="agent-vm-url-row agent-vm-result-enter"
                        style={{ animationDelay: `${Math.min(idx, 8) * 30}ms` }}
                      >
                        {url}
                      </div>
                    ))}
                  </div>
                )}

                {(latestObservation.kind === "playtest" ||
                  latestObservation.kind === "canvas") && (
                  <div className="agent-vm-dom-view">
                    {latestScreenshot && (
                      <div className="agent-vm-vision-shot">
                        <span>Visual Frame Observed by Lexed</span>
                        <img src={latestScreenshot} alt="Captured Agent VM screen frame" />
                      </div>
                    )}
                    <div className="agent-vm-dom-row">
                      <span>Goal</span>
                      <strong>{latestObservation.title}</strong>
                    </div>
                    {snapshotView?.viewport && (
                      <div className="agent-vm-dom-row">
                        <span>Viewport</span>
                        <strong>
                          {snapshotView.viewport.width}×{snapshotView.viewport.height}
                        </strong>
                      </div>
                    )}
                    {(snapshotView?.canvases?.length ?? 0) > 0 && (
                      <div className="agent-vm-dom-row">
                        <span>Canvas</span>
                        <strong>
                          {snapshotView!.canvases!
                            .map(
                              c =>
                                `${c.width}×${c.height}${c.visible ? " visible" : " hidden"}`
                            )
                            .join(", ")}
                        </strong>
                      </div>
                    )}
                    <div className="agent-vm-dom-row">
                      <span>Errors</span>
                      <strong>{snapshotView?.errors?.length ?? 0}</strong>
                    </div>
                    {snapshotView?.text && (
                      <div className="agent-vm-reader compact">
                        <span>Visible Text Observed</span>
                        <pre>{snapshotView.text}</pre>
                      </div>
                    )}
                    {(snapshotView?.errors?.length ?? 0) > 0 && (
                      <div className="agent-vm-errors">
                        {snapshotView!.errors!.map((err, idx) => (
                          <div key={idx}>{err}</div>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </>
            ) : (
              <div className="agent-vm-standby">
                <Globe2 size={20} />
                <strong>Agent VM ready</strong>
                <p>
                  {isActiveHost && isThinking
                    ? "Searching the live web and capturing observations…"
                    : "Lexed’s live web browser, page reads, and VM observations appear here."}
                </p>
              </div>
            )}
          </div>
        )}
      </div>

      <footer className="agent-vm-footer">
        <button
          type="button"
          className="agent-vm-trace-toggle"
          onClick={() => setTraceOpen(value => !value)}
          aria-expanded={traceOpen}
        >
          <span>
            <Terminal size={12} />
            {runningStep
              ? runningStep.text
              : snapshotView?.errors?.length
                ? `${snapshotView.errors.length} VM error${
                    snapshotView.errors.length === 1 ? "" : "s"
                  } observed`
                : steps.length > 0
                  ? `${steps.length} VM action${steps.length === 1 ? "" : "s"} observed`
                  : "Agent VM trace"}
          </span>
          <ChevronDown size={13} className={traceOpen ? "rotate" : ""} />
        </button>

        {traceOpen && steps.length > 0 && (
          <ol className="agent-vm-trace-list">
            {steps.map(step => (
              <li
                key={`${step.step}-${step.tool}`}
                className={`agent-vm-trace-item ${step.status}`}
              >
                <span className="agent-vm-step-no">
                  {String(step.step).padStart(2, "0")}
                </span>
                <span className="agent-vm-step-copy">
                  <strong>{step.tool.replaceAll("_", " ")}</strong>
                  <small>{step.text}</small>
                </span>
                <span className={`agent-vm-step-tag ${step.status}`}>
                  {step.status === "running"
                    ? "Live"
                    : step.status === "error"
                      ? "Issue"
                      : "Done"}
                </span>
              </li>
            ))}
          </ol>
        )}
      </footer>
    </section>
  );
}
