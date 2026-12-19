import { AnimatePresence, motion } from "framer-motion";
import {
  ArrowUp,
  BarChart3,
  Bot,
  BrainCircuit,
  Camera,
  Captions,
  Check,
  ChevronDown,
  CircleHelp,
  Code2,
  Coins,
  Command,
  Crown,
  Download,
  FileCode2,
  FileText,
  FlaskConical,
  Globe2,
  Image as ImageIcon,
  Infinity as InfinityIcon,
  Info,
  Layers3,
  LayoutTemplate,
  Link2,
  LogOut,
  Trash2,
  LockKeyhole,
  Menu,
  MessageSquare,
  Mic,
  MicOff,
  MonitorUp,
  MoreHorizontal,
  Paperclip,
  PanelLeft,
  Pencil,
  Play,
  Plus,
  Puzzle,
  RefreshCw,
  Search,
  Send,
  Settings2,
  Share2,
  ShieldCheck,
  Sparkles,
  Square,
  UploadCloud,
  Video,
  Volume2,
  WandSparkles,
  X,
  Zap,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Streamdown } from "streamdown";
import { toast } from "sonner";
import type {
  LexedCodeCommandItem,
  LexedCodeFile,
  LexedCodeSwarmEvent,
} from "@shared/lexedCode";
import {
  LEXED_MAX_ATTACHMENTS,
  type LexedAttachment,
} from "@shared/attachments";
import {
  checkFeatureSwitch,
  getFeatureLabel,
  inferConversationFeature,
  resolveOutgoingFeature,
  type ChatFeature,
} from "@shared/chatFeatureLock";
import type { MotionVideoPlan } from "@shared/motionVideo";
import { renderMotionVideoBlob } from "@/lib/motionVideoRenderer";
import type { User as FirebaseUser } from "firebase/auth";
import { OPEN_LOGIN_EVENT, startLogin } from "@/const";
import {
  AUTH_CHANGED_EVENT,
  DEFAULT_FIRESTORE_PREFERENCES,
  deleteFirestoreThread,
  exchangeFirebaseSession,
  type FirestoreInstructionRecord,
  type FirestoreMemoryRecord,
  type FirestoreUserPreferences,
  getAuthHeaders,
  listFirestoreInstructions,
  listFirestoreMemories,
  listFirestorePaymentMethods,
  loadFirestorePreferences,
  loadFirestoreSealedVault,
  loadFirestoreThreads,
  loadFirestoreUserProfile,
  renameFirestoreThread,
  saveFirestoreMemory,
  saveFirestorePaymentMethod,
  saveFirestorePreferences,
  saveFirestoreSealedVault,
  signOutFirebase,
  subscribeToAuth,
  syncFirestoreThreadMessages,
  wasSessionCookieSyncedRecently,
} from "@/lib/firebase";
import type { SavedPaymentMethodSummary } from "@shared/paymentMethods";
import { readSelectedFilesToAttachments } from "@/lib/fileAttachments";
import {
  buildThinkingExplanation,
  deriveThinkingTopic,
  formatTaskDuration,
  formatThinkingPhaseLabel,
  stripMarkdownForSpeech,
} from "@/lib/topicSummary";
import { LexedLoginScreen } from "@/components/LexedLoginScreen";
import { LexedCodeSwarmCard, type LexedCodeSwarmState } from "@/components/LexedCodeSwarmCard";
import { LexedCodeDrawer } from "@/components/LexedCodeDrawer";
import { SettingsDrawer, type SettingsTabId } from "@/components/SettingsDrawer";
import { UpgradeProModal } from "@/components/UpgradeProModal";
import { TokenUsageModal } from "@/components/TokenUsageModal";
import { ActionConfirmCard, type ClientPendingAction } from "@/components/ActionConfirmCard";
import {
  AgentVmPanel,
  type AgentTakeoverPrompt,
  type AgentVmCursorState,
  type AgentVmObservation,
  type AgentVmStep,
} from "@/components/AgentVmPanel";
import { ChatArtifactCard } from "@/components/ChatArtifactCard";
import { extractChatArtifact } from "@/lib/artifacts";
import {
  LexedLiveVisionClient,
  type LiveVisionSourceKind,
} from "@/lib/liveVisionClient";
import {
  IntegrationIcon,
  SUGGESTED_CONNECTIONS,
  formatToolkitLabel,
} from "@/components/IntegrationIcons";
import {
  PluginConnectModal,
  type PluginConnectTarget,
} from "@/components/PluginConnectModal";
import { trpc } from "@/lib/trpc";
import {
  isProFeature,
  isProModel,
  isUltraFeature,
  isUltraModel,
} from "@shared/accessTier";
import {
  BUILTIN_SKILLS,
  filterSkillSuggestions,
  matchLeadingSkillTrigger,
  type LexedSkill,
} from "@shared/skills";
import {
  MediaStudioWorkspace,
  type StudioReferenceImage,
} from "@/components/MediaStudioWorkspace";
import { LiquidGlassImageStudio } from "@/components/LiquidGlassImageStudio";
import {
  GALAXE_LOGO_URL,
  buildInitialMediaPipelineSteps,
  type ImageStylePreset,
  type MediaAspectRatio,
  type MediaPipelineStep,
  type VideoFormat,
} from "@shared/mediaStudio";
import { getNextRotatedVoice, resolveVoiceProfile } from "@shared/voices";
import type { UsageSnapshotMetrics } from "@shared/tokenEconomy";

const MODELS = [
  { name: "Jaer 4.5", note: "Fast everyday work", tone: "cyan", pro: true, ultra: false },
  { name: "Jaer 4.8", note: "Precision coding", tone: "cyan", pro: true, ultra: false },
  { name: "Maer 3.6", note: "Creative + multimodal", tone: "coral", pro: false, ultra: false },
  { name: "Maer 4.3", note: "Visual long-context", tone: "coral", pro: true, ultra: false },
  { name: "Nore 5.1", note: "Deep analysis", tone: "violet", pro: true, ultra: true },
  { name: "Nore 5.2", note: "Multi-step reasoning", tone: "violet", pro: true, ultra: true },
  { name: "Soka 5.5", note: "Flagship omni-model", tone: "gold", pro: false, ultra: false },
] as const;

const THINKING = [
  { id: "Low", cost: "1x", detail: "Fast single-pass response" },
  { id: "Medium", cost: "2x", detail: "Balanced reasoning + verification" },
  { id: "High", cost: "3x", detail: "Deep structure + self-correction" },
  { id: "Max", cost: "5x", detail: "Uses 5x tokens" },
  { id: "Extreme", cost: "10x", detail: "Uses 10x tokens" },
] as const;

const TOOLS = [
  {
    id: "image",
    label: "Create Image",
    description: "Generate visuals inline",
    icon: ImageIcon,
    accent: "cyan",
  },
  {
    id: "video",
    label: "Lexed Reel",
    description: "Galaxe 1 storyboard, video & GIF studio",
    icon: Video,
    accent: "coral",
  },
  {
    id: "canvas",
    label: "Create Canvas",
    description: "Build a deck, app, or live artifact",
    icon: LayoutTemplate,
    accent: "violet",
  },
  {
    id: "research",
    label: "Deep Research",
    description: "Search, compare, cite",
    icon: Globe2,
    accent: "gold",
  },
  {
    id: "agent",
    label: "Agent Mode",
    description: "VM mouse, keyboard, web search, docs & social takeover",
    icon: BrainCircuit,
    accent: "gold",
  },
  {
    id: "code",
    label: "Lexed Code",
    description: "Multi-agent project & 3D code swarm",
    icon: Code2,
    accent: "slate",
  },
  {
    id: "upload",
    label: "Upload Files",
    description: "PDF, docs, images, code, .glb",
    icon: UploadCloud,
    accent: "slate",
  },
] as const;

type ModelName = (typeof MODELS)[number]["name"];
type ThinkingName = (typeof THINKING)[number]["id"];
type ToolId = (typeof TOOLS)[number]["id"];
type UtilityPanel = "settings" | "plugins" | "connections";
type MessageAttachmentPreview = Pick<
  LexedAttachment,
  "id" | "name" | "mimeType" | "size" | "kind" | "previewUrl"
>;
type Message = {
  id: string;
  role: "user" | "assistant";
  content: string;
  attachments?: MessageAttachmentPreview[];
  meta?: string;
  continuable?: boolean;
  finishReason?: string;
  context?: "canvas";
  agentMode?: boolean;
  agentSteps?: AgentStepUpdate[];
  vmHtml?: string | null;
  swarm?: LexedCodeSwarmState;
  durationMs?: number;
  thinkingTopic?: string;
  thinkingTrace?: string[];
  pluginToolkit?: string;
  pendingActions?: ClientPendingAction[];
  mediaUrl?: string;
  mediaKind?: "image" | "video";
  mediaSummary?: string;
};

type Conversation = {
  id: string;
  title: string;
  time: string;
  updatedAtMs?: number;
  active?: boolean;
  lockedFeature?: ChatFeature | null;
  messages: Message[];
};

type GoogleVoiceOption = {
  id: string;
  name: string;
  group: "Female" | "Male" | "Neutral";
  tone: string;
  description: string;
  languageCode: string;
  provider?: "groq" | "tavus" | "google";
};

type PendingFeatureSwitch = {
  currentFeature: ChatFeature;
  targetFeature: ChatFeature;
  reason: string;
  pendingPrompt?: string;
  autoSend?: boolean;
  initialCanvasHtml?: string;
};

type ResearchSource = {
  citation: number;
  url: string;
  domain: string;
  title: string;
  snippet: string;
  favicon: string;
  status?: "found" | "scraping" | "complete";
};

type ResearchStage = {
  stage: number;
  label: string;
  status: "active" | "complete";
};

type AgentStepUpdate = AgentVmStep;
type CanvasActionEvent = { type: "canvas_action"; sessionId: string; callId: string; action: "playtest" | "update"; payload: unknown };
type CanvasBridgeMessage = { channel: string; type: string; requestId?: string; result?: unknown; keys?: string[]; pointer?: AgentVmCursorState | null };
type CanvasReadyWaiter = { resolve: () => void; reject: (error: Error) => void };

const initialConversations: Conversation[] = [
  {
    id: "launch",
    title: "Launch positioning",
    time: "Just now",
    active: true,
    messages: [],
  },
  {
    id: "systems",
    title: "Systems architecture notes",
    time: "Yesterday",
    messages: [],
  },
  {
    id: "story",
    title: "A sharper story for the deck",
    time: "Nov 24",
    messages: [],
  },
];

type ChatStreamEvent =
  | { type: "status"; text: string }
  | { type: "thinking_plugin"; toolkit: string; label: string }
  | { type: "text"; text: string }
  | { type: "confirm_action"; action: ClientPendingAction }
  | { type: "memory_saved"; content: string }
  | { type: "complete"; finishReason: string; continuable: boolean; usage?: UsageSnapshotMetrics }
  | ({ type: "agent_step" } & AgentStepUpdate & { observation?: AgentVmObservation })
  | { type: "agent_takeover"; takeover: AgentTakeoverPrompt }
  | CanvasActionEvent
  | { type: "error"; message: string };

async function readSseEvents(response: Response, onEvent: (event: ChatStreamEvent) => void | Promise<void>) {
  if (!response.body) throw new Error("Lexed returned no event stream.");
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  const parseFrame = async (frame: string) => {
    const data = frame.split(/\r?\n/).filter(line => line.startsWith("data:")).map(line => line.slice(5).trimStart()).join("\n");
    if (!data) return;
    let event: ChatStreamEvent;
    try { event = JSON.parse(data) as ChatStreamEvent; }
    catch { throw new Error("Lexed returned a malformed stream event."); }
    if (event && typeof event.type === "string") await onEvent(event);
  };
  try {
    while (true) {
      const { value, done } = await reader.read();
      buffer += decoder.decode(value ?? new Uint8Array(), { stream: !done });
      const frames = buffer.split(/\r?\n\r?\n/);
      buffer = frames.pop() ?? "";
      for (const frame of frames) await parseFrame(frame);
      if (done) break;
    }
    if (buffer.trim()) await parseFrame(buffer);
  } finally {
    reader.releaseLock();
  }
}

const stripCanvasFences = (text: string) => text.replace(/^\s*```[a-zA-Z0-9_-]*\s*\n?/, "").replace(/\n?```\s*$/, "");
const CANVAS_BRIDGE_CHANNEL = "lexed-canvas-agent-v1";
const CANVAS_BRIDGE_SCRIPT = `<script>
(() => {
  const channel = "${CANVAS_BRIDGE_CHANNEL}";
  const makeMemStorage = () => {
    const store = Object.create(null);
    return {
      getItem: k => (Object.prototype.hasOwnProperty.call(store, String(k)) ? store[String(k)] : null),
      setItem: (k, v) => { store[String(k)] = String(v); },
      removeItem: k => { delete store[String(k)]; },
      clear: () => { for (const k of Object.keys(store)) delete store[k]; },
      key: i => Object.keys(store)[i] ?? null,
      get length() { return Object.keys(store).length; },
    };
  };
  for (const name of ["localStorage", "sessionStorage"]) {
    try {
      void window[name];
    } catch (_) {
      try {
        Object.defineProperty(window, name, { configurable: true, value: makeMemStorage() });
      } catch (_) {}
    }
  }
  const errors = [];
  let activeTest = null;
  const emit = value => window.parent.postMessage({ channel, ...value }, "*");

  // Ensure WebGL canvases keep their backbuffer readable for VM visual inspection
  try {
    const origGetContext = HTMLCanvasElement.prototype.getContext;
    if (origGetContext) {
      HTMLCanvasElement.prototype.getContext = function(type, attrs) {
        if (type === "webgl" || type === "webgl2" || type === "experimental-webgl") {
          const nextAttrs = Object.assign({ preserveDrawingBuffer: true }, attrs || {});
          return origGetContext.call(this, type, nextAttrs);
        }
        return origGetContext.call(this, type, attrs);
      };
    }
  } catch (_) {}

  const recordError = message => { errors.push(String(message).slice(0, 300)); if (errors.length > 20) errors.shift(); };
  window.addEventListener("error", event => recordError(event.message || "Canvas script error"));
  window.addEventListener("unhandledrejection", event => recordError(event.reason && event.reason.message || event.reason || "Unhandled Canvas promise rejection"));
  const origConsoleError = console.error;
  console.error = function() {
    try { recordError(Array.from(arguments).map(a => typeof a === "string" ? a : JSON.stringify(a)).join(" ")); } catch (_) {}
    return origConsoleError.apply(console, arguments);
  };

  const resolveKeyDescriptor = raw => {
    const str = String(raw || "").trim();
    const lower = str.toLowerCase();
    const special = {
      " ": { key: " ", code: "Space", keyCode: 32, normalized: "space" },
      space: { key: " ", code: "Space", keyCode: 32, normalized: "space" },
      spacebar: { key: " ", code: "Space", keyCode: 32, normalized: "space" },
      enter: { key: "Enter", code: "Enter", keyCode: 13, normalized: "enter" },
      return: { key: "Enter", code: "Enter", keyCode: 13, normalized: "enter" },
      arrowup: { key: "ArrowUp", code: "ArrowUp", keyCode: 38, normalized: "arrowup" },
      up: { key: "ArrowUp", code: "ArrowUp", keyCode: 38, normalized: "arrowup" },
      arrowdown: { key: "ArrowDown", code: "ArrowDown", keyCode: 40, normalized: "arrowdown" },
      down: { key: "ArrowDown", code: "ArrowDown", keyCode: 40, normalized: "arrowdown" },
      arrowleft: { key: "ArrowLeft", code: "ArrowLeft", keyCode: 37, normalized: "arrowleft" },
      left: { key: "ArrowLeft", code: "ArrowLeft", keyCode: 37, normalized: "arrowleft" },
      arrowright: { key: "ArrowRight", code: "ArrowRight", keyCode: 39, normalized: "arrowright" },
      right: { key: "ArrowRight", code: "ArrowRight", keyCode: 39, normalized: "arrowright" },
      shift: { key: "Shift", code: "ShiftLeft", keyCode: 16, normalized: "shift" },
      control: { key: "Control", code: "ControlLeft", keyCode: 17, normalized: "control" },
      ctrl: { key: "Control", code: "ControlLeft", keyCode: 17, normalized: "control" },
      alt: { key: "Alt", code: "AltLeft", keyCode: 18, normalized: "alt" },
      meta: { key: "Meta", code: "MetaLeft", keyCode: 91, normalized: "meta" },
      cmd: { key: "Meta", code: "MetaLeft", keyCode: 91, normalized: "meta" },
      escape: { key: "Escape", code: "Escape", keyCode: 27, normalized: "escape" },
      esc: { key: "Escape", code: "Escape", keyCode: 27, normalized: "escape" },
      tab: { key: "Tab", code: "Tab", keyCode: 9, normalized: "tab" },
      backspace: { key: "Backspace", code: "Backspace", keyCode: 8, normalized: "backspace" },
      delete: { key: "Delete", code: "Delete", keyCode: 46, normalized: "delete" },
      del: { key: "Delete", code: "Delete", keyCode: 46, normalized: "delete" },
      home: { key: "Home", code: "Home", keyCode: 36, normalized: "home" },
      end: { key: "End", code: "End", keyCode: 35, normalized: "end" },
      pageup: { key: "PageUp", code: "PageUp", keyCode: 33, normalized: "pageup" },
      pagedown: { key: "PageDown", code: "PageDown", keyCode: 34, normalized: "pagedown" },
      insert: { key: "Insert", code: "Insert", keyCode: 45, normalized: "insert" },
      capslock: { key: "CapsLock", code: "CapsLock", keyCode: 20, normalized: "capslock" },
      "-": { key: "-", code: "Minus", keyCode: 189, normalized: "-" },
      "=": { key: "=", code: "Equal", keyCode: 187, normalized: "=" },
      "[": { key: "[", code: "BracketLeft", keyCode: 219, normalized: "[" },
      "]": { key: "]", code: "BracketRight", keyCode: 221, normalized: "]" },
      "\\\\": { key: "\\\\", code: "Backslash", keyCode: 220, normalized: "\\\\" },
      ";": { key: ";", code: "Semicolon", keyCode: 186, normalized: ";" },
      "'": { key: "'", code: "Quote", keyCode: 222, normalized: "'" },
      ",": { key: ",", code: "Comma", keyCode: 188, normalized: "," },
      ".": { key: ".", code: "Period", keyCode: 190, normalized: "." },
      "/": { key: "/", code: "Slash", keyCode: 191, normalized: "/" },
      "\`": { key: "\`", code: "Backquote", keyCode: 192, normalized: "\`" }
    };
    if (str === " ") return special[" "];
    if (Object.prototype.hasOwnProperty.call(special, lower)) return special[lower];
    const fnMatch = /^f([1-9]|1[0-2])$/i.exec(lower);
    if (fnMatch) {
      const n = Number(fnMatch[1]);
      return { key: "F" + n, code: "F" + n, keyCode: 111 + n, normalized: "f" + n };
    }
    if (/^[a-z]$/i.test(str)) {
      const ch = str.toLowerCase();
      return { key: str.length === 1 ? str : ch, code: "Key" + ch.toUpperCase(), keyCode: ch.toUpperCase().charCodeAt(0), normalized: ch };
    }
    if (/^[0-9]$/.test(str)) {
      return { key: str, code: "Digit" + str, keyCode: str.charCodeAt(0), normalized: str };
    }
    if (!str) return null;
    return { key: str, code: str, keyCode: str.charCodeAt(0) || 0, normalized: lower };
  };

  const captureViewportImage = () => {
    try {
      const vw = Math.max(1, window.innerWidth || 480);
      const vh = Math.max(1, window.innerHeight || 480);
      const maxDim = 480;
      const scale = Math.min(1, maxDim / Math.max(vw, vh));
      const outW = Math.max(200, Math.round(vw * scale));
      const outH = Math.max(200, Math.round(vh * scale));
      const offscreen = document.createElement("canvas");
      offscreen.width = outW;
      offscreen.height = outH;
      const ctx = offscreen.getContext("2d");
      if (!ctx) return null;

      const bodyBg = document.body ? window.getComputedStyle(document.body).backgroundColor : "";
      const docBg = window.getComputedStyle(document.documentElement).backgroundColor;
      const bg = bodyBg && bodyBg !== "rgba(0, 0, 0, 0)" && bodyBg !== "transparent"
        ? bodyBg
        : docBg && docBg !== "rgba(0, 0, 0, 0)" && docBg !== "transparent"
          ? docBg
          : "#050505";
      ctx.fillStyle = bg;
      ctx.fillRect(0, 0, outW, outH);

      const canvases = Array.from(document.querySelectorAll("canvas")).slice(0, 8);
      for (const c of canvases) {
        const rect = c.getBoundingClientRect();
        if (rect.width < 2 || rect.height < 2) continue;
        try {
          ctx.drawImage(c, rect.left * scale, rect.top * scale, rect.width * scale, rect.height * scale);
        } catch (_) {}
      }

      const uiNodes = Array.from(document.querySelectorAll("button, h1, h2, h3, h4, p, span, div, a, label, [role='button']")).slice(0, 120);
      for (const el of uiNodes) {
        const style = window.getComputedStyle(el);
        if (style.display === "none" || style.visibility === "hidden" || parseFloat(style.opacity || "1") <= 0.05) continue;
        const rect = el.getBoundingClientRect();
        if (rect.width < 4 || rect.height < 4 || rect.bottom < 0 || rect.top > vh || rect.right < 0 || rect.left > vw) continue;
        const x = rect.left * scale;
        const y = rect.top * scale;
        const w = rect.width * scale;
        const h = rect.height * scale;

        const elBg = style.backgroundColor;
        const hasBg = elBg && elBg !== "rgba(0, 0, 0, 0)" && elBg !== "transparent" && el.tagName !== "BODY";
        if (hasBg && el !== document.body && rect.width < vw * 0.98) {
          ctx.fillStyle = elBg;
          ctx.fillRect(x, y, w, h);
        }
        const borderW = parseFloat(style.borderTopWidth || "0");
        if (borderW > 0 && style.borderTopColor && style.borderTopColor !== "transparent" && rect.width < vw * 0.98) {
          ctx.strokeStyle = style.borderTopColor;
          ctx.lineWidth = Math.max(1, borderW * scale);
          ctx.strokeRect(x, y, w, h);
        }

        let directText = "";
        for (const child of el.childNodes) {
          if (child.nodeType === 3 && child.textContent) directText += child.textContent;
        }
        const txt = directText.replace(/\\s+/g, " ").trim();
        if (txt) {
          const pxSize = Math.max(9, Math.min(28, (parseFloat(style.fontSize) || 14) * scale));
          ctx.fillStyle = style.color || "#ffffff";
          ctx.font = (style.fontWeight || "600") + " " + pxSize + "px system-ui, sans-serif";
          ctx.textBaseline = "middle";
          ctx.fillText(txt.slice(0, 64), x + Math.min(8, w * 0.08), y + h / 2, Math.max(20, w - 8));
        }
      }

      return offscreen.toDataURL("image/jpeg", 0.78);
    } catch (_) {
      return null;
    }
  };

  const snapshot = () => ({
    title: document.title,
    viewport: { width: window.innerWidth, height: window.innerHeight },
    text: (document.body && document.body.innerText || "").slice(0, 4000),
    controls: { buttons: document.querySelectorAll("button").length, inputs: document.querySelectorAll("input,textarea,select").length },
    canvases: Array.from(document.querySelectorAll("canvas")).slice(0, 6).map(canvas => ({ width: canvas.width, height: canvas.height, visible: Boolean(canvas.getBoundingClientRect().width && canvas.getBoundingClientRect().height) })),
    errors: errors.slice(),
    screenshotDataUrl: captureViewportImage()
  });

  const focusGameSurface = () => {
    const active = document.activeElement;
    if (active && active !== document.body && active !== document.documentElement) return active;
    const canvas = document.querySelector("canvas");
    if (canvas) {
      if (!canvas.hasAttribute("tabindex")) canvas.setAttribute("tabindex", "0");
      try { canvas.focus({ preventScroll: true }); } catch (_) {}
      return canvas;
    }
    return document.body || document.documentElement;
  };

  const dispatchKey = (type, descriptor) => {
    if (!descriptor) return;
    const target = focusGameSurface();
    const event = new KeyboardEvent(type, {
      key: descriptor.key,
      code: descriptor.code,
      bubbles: true,
      cancelable: true,
      composed: true
    });
    try {
      Object.defineProperty(event, "keyCode", { get: () => descriptor.keyCode });
      Object.defineProperty(event, "which", { get: () => descriptor.keyCode });
    } catch (_) {}
    target.dispatchEvent(event);
  };

  const dispatchMove = pos => {
    if (!pos || typeof pos.x !== "number" || typeof pos.y !== "number") return;
    const vw = Math.max(1, window.innerWidth || 480);
    const vh = Math.max(1, window.innerHeight || 480);
    const cx = Math.max(1, Math.min(vw - 1, pos.x * vw));
    const cy = Math.max(1, Math.min(vh - 1, pos.y * vh));
    const el = document.elementFromPoint(cx, cy) || document.querySelector("canvas") || document.body;
    const opts = { clientX: cx, clientY: cy, bubbles: true, cancelable: true, composed: true, button: 0, buttons: 0 };
    if (el) {
      if (typeof PointerEvent === "function") el.dispatchEvent(new PointerEvent("pointermove", opts));
      el.dispatchEvent(new MouseEvent("mousemove", opts));
    }
    emit({ type: "pointer_state", pointer: { x: pos.x, y: pos.y, action: "move" } });
  };

  const dispatchClick = (click, isDouble) => {
    if (!click || typeof click.x !== "number" || typeof click.y !== "number") return;
    const vw = Math.max(1, window.innerWidth || 480);
    const vh = Math.max(1, window.innerHeight || 480);
    const cx = Math.max(1, Math.min(vw - 1, click.x * vw));
    const cy = Math.max(1, Math.min(vh - 1, click.y * vh));
    const el = document.elementFromPoint(cx, cy) || document.querySelector("canvas") || document.body;
    if (!el) return;
    emit({ type: "pointer_state", pointer: { x: click.x, y: click.y, action: isDouble ? "dblclick" : "click" } });
    try { if (typeof el.focus === "function") el.focus({ preventScroll: true }); } catch (_) {}
    const opts = { clientX: cx, clientY: cy, bubbles: true, cancelable: true, composed: true, button: 0, buttons: 1 };
    if (typeof PointerEvent === "function") el.dispatchEvent(new PointerEvent("pointerdown", opts));
    el.dispatchEvent(new MouseEvent("mousedown", opts));
    const upOpts = { clientX: cx, clientY: cy, bubbles: true, cancelable: true, composed: true, button: 0, buttons: 0 };
    if (typeof PointerEvent === "function") el.dispatchEvent(new PointerEvent("pointerup", upOpts));
    el.dispatchEvent(new MouseEvent("mouseup", upOpts));
    el.dispatchEvent(new MouseEvent("click", upOpts));
    if (isDouble) {
      el.dispatchEvent(new MouseEvent("dblclick", upOpts));
    }
  };

  const dispatchType = text => {
    if (typeof text !== "string" || !text.length) return;
    let target = document.activeElement;
    const isEditable = el => el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.isContentEditable);
    if (!isEditable(target)) {
      target = document.querySelector("input, textarea, [contenteditable='true']") || focusGameSurface();
      try { if (target && typeof target.focus === "function") target.focus({ preventScroll: true }); } catch (_) {}
    }
    if (!target) return;
    if (target.tagName === "INPUT" || target.tagName === "TEXTAREA") {
      target.value = String(target.value || "") + text;
      target.dispatchEvent(new Event("input", { bubbles: true }));
      target.dispatchEvent(new Event("change", { bubbles: true }));
    } else if (target.isContentEditable) {
      target.textContent = String(target.textContent || "") + text;
      target.dispatchEvent(new Event("input", { bubbles: true }));
    } else {
      for (const ch of text.slice(0, 64)) {
        const desc = resolveKeyDescriptor(ch) || { key: ch, code: "Key" + ch.toUpperCase(), keyCode: ch.toUpperCase().charCodeAt(0), normalized: ch };
        dispatchKey("keydown", desc);
        dispatchKey("keyup", desc);
      }
    }
  };

  const dispatchScroll = scroll => {
    if (!scroll) return;
    const dx = Number(scroll.deltaX) || 0;
    const dy = Number(scroll.deltaY) || 0;
    try { window.scrollBy(dx, dy); } catch (_) {}
    const target = document.elementFromPoint((window.innerWidth || 400) / 2, (window.innerHeight || 400) / 2) || document.body;
    try { target?.dispatchEvent(new WheelEvent("wheel", { deltaX: dx, deltaY: dy, bubbles: true })); } catch (_) {}
  };

  const pause = async (duration, test) => {
    const end = Date.now() + duration;
    while (!test.cancelled && Date.now() < end) await new Promise(resolve => window.setTimeout(resolve, Math.min(40, end - Date.now())));
  };

  const release = test => {
    for (const descriptor of test.held.values()) dispatchKey("keyup", descriptor);
    test.held.clear();
    emit({ type: "key_state", keys: [] });
  };

  window.addEventListener("message", async event => {
    if (event.source !== window.parent || !event.data || event.data.channel !== channel) return;
    const message = event.data;
    if (message.type === "ping") { emit({ type: "ready", requestId: message.requestId }); return; }
    if (message.type === "snapshot" && typeof message.requestId === "string") {
      emit({ type: "result", requestId: message.requestId, result: { snapshot: snapshot() } });
      return;
    }
    if (message.type === "cancel") { if (activeTest && activeTest.id === message.requestId) activeTest.cancelled = true; return; }
    if (message.type !== "playtest" || typeof message.requestId !== "string" || !Array.isArray(message.steps)) return;
    const test = { id: message.requestId, cancelled: false, held: new Map() };
    activeTest = test;
    for (const step of message.steps.slice(0, 20)) {
      if (test.cancelled) break;
      if (step && step.move) dispatchMove(step.move);
      if (step && step.click) dispatchClick(step.click, step.action === "dblclick");
      if (step && step.scroll) dispatchScroll(step.scroll);
      if (step && step.text) dispatchType(step.text);
      const descriptors = Array.isArray(step && step.keys) ? step.keys.map(resolveKeyDescriptor).filter(Boolean).slice(0, 6) : [];
      const activeLabels = descriptors.map(d => d.normalized);
      if (step && step.click) activeLabels.push(step.action === "dblclick" ? "dblclick" : "click");
      if (step && step.scroll) activeLabels.push("scroll");
      if (step && step.text) activeLabels.push("type");
      emit({ type: "key_state", keys: activeLabels });
      for (const desc of descriptors) {
        if (!test.held.has(desc.normalized)) {
          test.held.set(desc.normalized, desc);
          dispatchKey("keydown", desc);
        }
      }
      await pause(Math.max(50, Math.min(4000, Number(step && step.duration_ms) || 200)), test);
      release(test);
    }
    release(test);
    emit({ type: "pointer_state", pointer: null });
    emit({ type: "result", requestId: test.id, result: { cancelled: test.cancelled, snapshot: snapshot() } });
    if (activeTest === test) activeTest = null;
  });
})();
</script>`;
const canvasPreviewSrcDoc = (html: string) => {
  let source = stripCanvasFences(html);
  if (typeof window !== "undefined" && window.location?.origin) {
    const origin = window.location.origin;
    source = source.replace(
      /(["'(`])\/api\/media\/asset\/([a-zA-Z0-9._-]+)/g,
      `$1${origin}/api/media/asset/$2`
    );
  }
  return /<head\b[^>]*>/i.test(source)
    ? source.replace(/<head\b[^>]*>/i, opening => `${opening}${CANVAS_BRIDGE_SCRIPT}`)
    : `${CANVAS_BRIDGE_SCRIPT}\n${source}`;
};

const firstName = (name?: string | null) =>
  name?.trim().split(/\s+/)[0] || "there";
const EMPTY_CANVAS_HTML = `<!doctype html>
<html><body style="font-family: system-ui; padding: 32px; background: #111; color: white">
  <h1>Your Canvas starts here</h1><p>Ask Lexed to build something.</p>
</body></html>`;
const isPlayableCanvasGame = (html: string) => {
  const hasKeyboardHandler = /addEventListener\s*\(\s*["'`]key(?:down|up)["'`]|(?:window|document)\.onkey(?:down|up)\s*=|(?:event|e|ev)\s*\.\s*(?:key|keyCode|which)\b/i.test(html);
  const hasWASDMapping = /\bKey[WASD]\b|\b(?:keyCode|which)\s*={1,3}\s*(?:87|65|83|68|37|38|39|40|32|13)\b|\b(?:key|code)\s*={1,3}\s*["'`](?:w|a|s|d|ArrowUp|ArrowDown|ArrowLeft|ArrowRight|Enter| )["'`]|["'`](?:w|a|s|d|ArrowUp|Space)["'`]/i.test(html);
  const hasGameMarker = /\b(?:game|player|enemy|score|collision|level|maze|snake|paddle|platformer|spaceship|shooter|character|sprite|movement|movePlayer|jump|spike|obstacle)\b/i.test(html);
  return hasKeyboardHandler && (hasWASDMapping || hasGameMarker);
};

const CONVERSATIONS_STORAGE_KEY = "lexed_conversations_v1";

function createFreshNewChat(): Conversation {
  return {
    id: crypto.randomUUID(),
    title: "New chat",
    time: "Just now",
    updatedAtMs: Date.now(),
    active: true,
    lockedFeature: null,
    messages: [],
  };
}

function getActorStorageKey(actorKey: string): string {
  return `${CONVERSATIONS_STORAGE_KEY}_${actorKey}`;
}

function loadStoredConversations(actorKey = "guest_default"): Conversation[] {
  const starter = [createFreshNewChat()];
  if (typeof window === "undefined") return starter;
  try {
    const actorRaw = window.localStorage.getItem(getActorStorageKey(actorKey));
    const legacyRaw =
      actorRaw ?? window.localStorage.getItem(CONVERSATIONS_STORAGE_KEY);
    if (!legacyRaw) return starter;
    const parsed = JSON.parse(legacyRaw) as unknown;
    if (!Array.isArray(parsed) || parsed.length === 0) return starter;
    const starterIds = new Set(["launch", "systems", "story"]);
    const valid = parsed.filter(
      (item): item is Conversation =>
        Boolean(item) &&
        typeof item === "object" &&
        typeof (item as Conversation).id === "string" &&
        typeof (item as Conversation).title === "string" &&
        Array.isArray((item as Conversation).messages) &&
        !(starterIds.has((item as Conversation).id) && (item as Conversation).messages.length === 0)
    );
    const nonEmpty = valid.filter(c => c.messages.length > 0);
    // Always land returning guests and signed-in users on a fresh "New chat" while keeping saved threads in sidebar.
    return [createFreshNewChat(), ...nonEmpty];
  } catch {
    return starter;
  }
}
const LEXED_EMBLEM_URL = "/assets/aistudio/1797194268391_a7ff20da.jpg";
const serializeAttachmentsForApi = (items?: LexedAttachment[]) =>
  (items ?? []).map(({ previewUrl: _previewUrl, ...rest }) => rest);

export default function Home() {
  const { data: user, isLoading: authLoading } = trpc.auth.me.useQuery();
  const [localSignedIn, setLocalSignedIn] = useState(false);
  const signedIn = Boolean(user || localSignedIn);

  useEffect(() => {
    if (user) {
      setLocalSignedIn(true);
    } else if (!authLoading) {
      setLocalSignedIn(false);
    }
  }, [user, authLoading]);
  const [firebaseUser, setFirebaseUser] = useState<FirebaseUser | null>(null);
  const [firestorePhotoUrl, setFirestorePhotoUrl] = useState<string | null>(null);
  const [avatarErrorUrl, setAvatarErrorUrl] = useState<string | null>(null);
  const [cloudBundle, setCloudBundle] = useState<{
    uid: string;
    prefs: FirestoreUserPreferences | null;
    instructions: FirestoreInstructionRecord[];
    memories: FirestoreMemoryRecord[];
    paymentMethods: SavedPaymentMethodSummary[];
  } | null>(null);
  const cloudThreadsLoadedUidRef = useRef<string | null>(null);
  const cloudModelAppliedUidRef = useRef<string | null>(null);
  const serverHydratedKeyRef = useRef<string | null>(null);
  const syncedThreadSignaturesRef = useRef<Map<string, string>>(new Map());
  const [utilityPanel, setUtilityPanel] = useState<UtilityPanel | null>(null);
  const [settingsInitialTab, setSettingsInitialTab] = useState<SettingsTabId>("personalization");
  const trpcUtils = trpc.useUtils();
  const [showAdmin, setShowAdmin] = useState(false);
  const [showMcpAdd, setShowMcpAdd] = useState(false);
  const [mcpTools, setMcpTools] = useState<Record<number, Array<{ name: string; description: string }>>>({});
  const [mcpDraft, setMcpDraft] = useState({ name: "", endpoint: "", transport: "http" as "http" | "sse", authHeaders: "", enabled: true });
  const [mcpError, setMcpError] = useState("");
  const [providerAdminMessage, setProviderAdminMessage] = useState("");
  const [groqModelNames, setGroqModelNames] = useState<string[]>([]);
  const [pluginSearch, setPluginSearch] = useState("");
  const snapshotQuery = trpc.lexed.snapshot.useQuery();
  const memoriesQuery = trpc.lexed.memory.list.useQuery(undefined, {
    enabled: Boolean(user),
  });
  const userSettingsQuery = trpc.lexed.settings.get.useQuery(undefined, {
    enabled: Boolean(user),
  });
  const syncFromCloudMutation = trpc.lexed.syncFromCloud.useMutation();
  const restoreVaultMutation = trpc.lexed.vault.restore.useMutation();
  const createSkillMutation = trpc.lexed.skills.create.useMutation({
    onSuccess: skill => {
      void snapshotQuery.refetch();
      setActiveSkill(skill);
      setSkillModalOpen(false);
      setSkillDraft({ name: "", slug: "", description: "", instruction: "" });
      toast.success(`Skill /${skill.slug} created.`);
    },
    onError: error => toast.error(error.message),
  });
  const deleteSkillMutation = trpc.lexed.skills.delete.useMutation({
    onSuccess: (_res, vars) => {
      void snapshotQuery.refetch();
      setActiveSkill(curr => (curr?.id === vars.id ? null : curr));
      toast.success("Custom skill removed.");
    },
    onError: error => toast.error(error.message),
  });
  const updateUserSettingsMutation = trpc.lexed.settings.update.useMutation({
    onSuccess: (_data, variables) => {
      void saveFirestorePreferences(variables);
      void userSettingsQuery.refetch();
    },
  });
  const createPublicLinkMutation = trpc.lexed.activity.createPublicLink.useMutation();
  const adminQuery = trpc.lexed.adminOverview.useQuery(undefined, {
    enabled: Boolean(snapshotQuery.data?.isOwner),
  });
  const adminKeysQuery = trpc.lexed.adminKeys.status.useQuery(undefined, {
    enabled: Boolean(snapshotQuery.data?.isOwner && showAdmin),
  });
  const adminSaveKeyMutation = trpc.lexed.adminKeys.save.useMutation({
    onSuccess: () => {
      void adminKeysQuery.refetch();
      void providerStatusQuery.refetch();
      toast.success("Credential encrypted and stored in Owner Vault.");
    },
    onError: error => toast.error(error.message),
  });
  const [adminKeyDrafts, setAdminKeyDrafts] = useState<Record<string, string>>({});
  const providerStatusQuery = trpc.lexed.providerStatus.useQuery();
  const [connectModalTarget, setConnectModalTarget] = useState<PluginConnectTarget | null>(null);
  const [connectLoading, setConnectLoading] = useState(false);
  const [connectError, setConnectError] = useState("");
  const connectorsSummaryQuery = trpc.lexed.connectors.summary.useQuery(undefined, {
    enabled: Boolean(user),
  });
  const mcpListQuery = trpc.lexed.mcp.list.useQuery(undefined, {
    enabled: Boolean(
      user && (utilityPanel === "connections" || (snapshotQuery.data?.isOwner && showAdmin))
    ),
  });
  const connectorsConnectMutation = trpc.lexed.connectors.connect.useMutation({
    onSuccess: () => {
      void connectorsSummaryQuery.refetch();
    },
  });
  const connectorsDisconnectMutation = trpc.lexed.connectors.disconnect.useMutation({
    onSuccess: () => {
      void connectorsSummaryQuery.refetch();
      toast.success("Service disconnected.");
    },
    onError: error => {
      toast.error(error.message || "Could not disconnect service.");
    },
  });

  const closePluginConnectModal = () => {
    setConnectModalTarget(null);
    setConnectError("");
    setConnectLoading(false);
  };

  const startPluginConnect = (target: PluginConnectTarget) => {
    setConnectError("");
    setConnectLoading(false);
    setConnectModalTarget(target);
  };

  const confirmTosConnect = async (params: {
    slug: string;
    acceptTerms: boolean;
    accountHandle?: string;
  }) => {
    setConnectLoading(true);
    setConnectError("");
    try {
      await connectorsConnectMutation.mutateAsync({
        toolkitSlugs: [params.slug],
        acceptTerms: params.acceptTerms,
        accountHandle: params.accountHandle,
      });
      toast.success(`Connected ${formatToolkitLabel(params.slug)} using your Lexed data.`);
    } catch (error) {
      setConnectError(
        error instanceof Error
          ? error.message
          : "Could not link service using your account data."
      );
    } finally {
      setConnectLoading(false);
    }
  };
  const mcpAddMutation = trpc.lexed.mcp.add.useMutation({ onSuccess: () => { void mcpListQuery.refetch(); void adminQuery.refetch(); setShowMcpAdd(false); setMcpDraft({ name: "", endpoint: "", transport: "http", authHeaders: "", enabled: true }); } });
  const mcpToggleMutation = trpc.lexed.mcp.toggle.useMutation({ onSuccess: () => { void mcpListQuery.refetch(); void adminQuery.refetch(); } });
  const mcpRemoveMutation = trpc.lexed.mcp.remove.useMutation({ onSuccess: () => { void mcpListQuery.refetch(); void adminQuery.refetch(); } });
  const mcpRefreshMutation = trpc.lexed.mcp.refresh.useMutation({ onSuccess: (result, variables) => { setMcpTools(current => ({ ...current, [variables.id]: result.tools })); void mcpListQuery.refetch(); void adminQuery.refetch(); }, onError: error => setMcpError(error.message) });
  const googleProviderTestMutation = trpc.lexed.providers.testGoogle.useMutation({ onSuccess: result => setProviderAdminMessage(`${result.provider} live call passed · ${result.model}`), onError: error => setProviderAdminMessage(`Lexed Core live call failed: ${error.message}`) });
  const groqProviderTestMutation = trpc.lexed.providers.testGroq.useMutation({ onSuccess: result => setProviderAdminMessage(`${result.provider} live call passed · ${result.model}`), onError: error => setProviderAdminMessage(`Lexed Fast live call failed: ${error.message}`) });
  const groqModelSyncMutation = trpc.lexed.providers.syncGroqModels.useMutation({ onSuccess: result => { setGroqModelNames(result.models.map(modelInfo => modelInfo.id)); setProviderAdminMessage(`Lexed model sync complete · ${result.count} models`); }, onError: error => setProviderAdminMessage(`Lexed model sync failed: ${error.message}`) });
  const [modelOpen, setModelOpen] = useState(false);
  const [modelMenuOpenDown, setModelMenuOpenDown] = useState(false);
  const modelSelectorRef = useRef<HTMLDivElement>(null);
  const [thinkingOpen, setThinkingOpen] = useState(false);
  const [plusOpen, setPlusOpen] = useState(false);
  const [model, setModel] = useState<ModelName>("Soka 5.5");
  const [thinking, setThinking] = useState<ThinkingName>("High");
  const [activeTool, setActiveTool] = useState<ToolId | null>(null);
  const [agentMode, setAgentMode] = useState(false);
  const [activeVmMessageId, setActiveVmMessageId] = useState<string | null>(null);
  const [vmActiveKeys, setVmActiveKeys] = useState<string[]>([]);
  const [vmCursor, setVmCursor] = useState<AgentVmCursorState | null>(null);
  const [pendingTakeover, setPendingTakeover] = useState<AgentTakeoverPrompt | null>(null);
  const [takeoverSubmitting, setTakeoverSubmitting] = useState(false);
  const [composer, setComposer] = useState("");
  const [isThinking, setIsThinking] = useState(false);
  const [streamStatus, setStreamStatus] = useState("");
  const [activeTaskTopic, setActiveTaskTopic] = useState("your request");
  const [thinkingPhrase, setThinkingPhrase] = useState("Thinking about your request…");
  const [taskStartedAt, setTaskStartedAt] = useState<number | null>(null);
  const [taskElapsedMs, setTaskElapsedMs] = useState(0);
  const taskStartedAtRef = useRef<number | null>(null);
  const activeTaskTopicRef = useRef("your request");
  const thinkingTraceRef = useRef<string[]>([]);
  const [thinkingTrace, setThinkingTrace] = useState<string[]>([]);
  const [activeThinkingExpanded, setActiveThinkingExpanded] = useState(false);
  const [expandedThinkingIds, setExpandedThinkingIds] = useState<Record<string, boolean>>({});
  const [speakingMessageId, setSpeakingMessageId] = useState<string | null>(null);
  const [voiceoverLoadingId, setVoiceoverLoadingId] = useState<string | null>(null);
  const [showSidebar, setShowSidebar] = useState(() =>
    typeof window !== "undefined" ? window.innerWidth > 760 : true
  );
  useEffect(() => {
    let wasMobile = window.innerWidth <= 760;
    const onResize = () => {
      const isMobile = window.innerWidth <= 760;
      if (isMobile !== wasMobile) {
        wasMobile = isMobile;
        setShowSidebar(!isMobile);
      }
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  const [profileOpen, setProfileOpen] = useState(false);
  const [attachments, setAttachments] = useState<LexedAttachment[]>([]);
  const [conversations, setConversations] = useState<Conversation[]>(() => loadStoredConversations("guest_default"));
  const [activeConversationId, setActiveConversationId] = useState<string>(() => conversations[0]?.id ?? "");
  const activeConversationIdRef = useRef(activeConversationId);
  const [usageOpen, setUsageOpen] = useState(false);
  const [thinkingPlugin, setThinkingPlugin] = useState<{ toolkit: string; label: string } | null>(null);
  const [activeSkill, setActiveSkill] = useState<LexedSkill | null>(null);
  const [skillModalOpen, setSkillModalOpen] = useState(false);
  const [skillDraft, setSkillDraft] = useState({ name: "", slug: "", description: "", instruction: "" });
  const [liveVideoSource, setLiveVideoSource] = useState<LiveVisionSourceKind>("none");
  const [liveVideoStream, setLiveVideoStream] = useState<MediaStream | null>(null);
  const liveVisionClientRef = useRef<LexedLiveVisionClient | null>(null);
  const liveVideoPreviewRef = useRef<HTMLVideoElement | null>(null);
  const vaultRestoredUidRef = useRef<string | null>(null);
  const actorStorageLoadedKeyRef = useRef<string>("guest_default");
  const [openThreadMenuId, setOpenThreadMenuId] = useState<string | null>(null);
  const [renamingThreadId, setRenamingThreadId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const threadMenuContainerRef = useRef<HTMLDivElement | null>(null);
  const [justSpokeId, setJustSpokeId] = useState<string | null>(null);
  const [researchStages, setResearchStages] = useState<ResearchStage[]>([]);
  const [researchQueries, setResearchQueries] = useState<string[]>([]);
  const [researchSources, setResearchSources] = useState<ResearchSource[]>([]);
  const [showResearchSources, setShowResearchSources] = useState(false);
  const [researchVerification, setResearchVerification] = useState("");
  const [researchError, setResearchError] = useState("");
  const [mediaUrl, setMediaUrl] = useState<string | null>(null);
  const [mediaError, setMediaError] = useState("");
  const [mediaStartedAt, setMediaStartedAt] = useState<number | null>(null);
  const [mediaElapsed, setMediaElapsed] = useState(0);
  const [mediaProgress, setMediaProgress] = useState(0);
  const [mediaRunning, setMediaRunning] = useState(false);
  const [mediaStudioPrompt, setMediaStudioPrompt] = useState("");
  const [mediaAspectRatio, setMediaAspectRatio] = useState<MediaAspectRatio>("16:9");
  const [mediaFormat, setMediaFormat] = useState<VideoFormat>("video");
  const [mediaStyle, setMediaStyle] = useState<ImageStylePreset>("natural");
  const [mediaRefImage, setMediaRefImage] = useState<StudioReferenceImage | null>(null);
  const [mediaPipelineSteps, setMediaPipelineSteps] = useState<MediaPipelineStep[]>([]);
  const [mediaResultKind, setMediaResultKind] = useState<"image" | "video" | null>(null);
  const [mediaResultMime, setMediaResultMime] = useState<string | undefined>(undefined);
  const [mediaResultSummary, setMediaResultSummary] = useState<string | undefined>(undefined);
  const [mediaResultProvider, setMediaResultProvider] = useState<string | undefined>(undefined);
  const [mediaStoryboardShots, setMediaStoryboardShots] = useState<
    Array<{ visualPrompt: string; cameraMove: string }> | undefined
  >(undefined);
  const [canvasPrompt, setCanvasPrompt] = useState("");
  const [canvasCode, setCanvasCode] = useState(EMPTY_CANVAS_HTML);
  const canvasCodeRef = useRef(canvasCode);
  const [canvasGenerating, setCanvasGenerating] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const activeAbortControllerRef = useRef<AbortController | null>(null);
  const canvasFrameRef = useRef<HTMLIFrameElement>(null);
  const vmFrameRef = useRef<HTMLIFrameElement>(null);
  const canvasFrameLoadedRef = useRef(false);
  const canvasFrameReadyRef = useRef(false);
  const canvasActionWaitersRef = useRef(new Map<string, { resolve: (value: unknown) => void; reject: (error: Error) => void }>());
  const canvasLoadWaitersRef = useRef(new Set<CanvasReadyWaiter>());
  const canvasPingWaitersRef = useRef(new Map<string, CanvasReadyWaiter>());
  const logoutMutation = trpc.auth.logout.useMutation();
  const saveMemoryMutation = trpc.lexed.memory.save.useMutation({
    onSuccess: (_res, variables) => {
      void saveFirestoreMemory(variables.content);
      void memoriesQuery.refetch();
    },
  });
  const [liveChat, setLiveChat] = useState(false);
  const [liveListening, setLiveListening] = useState(false);
  const [liveVoices, setLiveVoices] = useState<GoogleVoiceOption[]>([]);
  const [liveVoicesLoading, setLiveVoicesLoading] = useState(false);
  const [liveVoice, setLiveVoice] = useState("troy");
  const [liveTone, setLiveTone] = useState("Warm");
  const [liveTones, setLiveTones] = useState<Array<{ id: string; label: string; hint: string }>>([
    { id: "Warm", label: "Warm", hint: "Expressive, empathetic, natural" },
    { id: "Conversational", label: "Conversational", hint: "Relaxed dialogue" },
    { id: "Studio", label: "Studio", hint: "Crisp broadcast voice" },
    { id: "Calm", label: "Calm", hint: "Measured soothing tone" },
    { id: "Energetic", label: "Energetic", hint: "Upbeat lively delivery" },
    { id: "Executive", label: "Executive", hint: "Concise confident briefing" },
  ]);
  const [voiceProviders, setVoiceProviders] = useState<{ groq?: boolean; tavus?: boolean; google?: boolean }>({});
  const [liveDraft, setLiveDraft] = useState("");
  const [liveError, setLiveError] = useState("");
  const [liveInfoOpen, setLiveInfoOpen] = useState(false);
  const [liveCaptionsOpen, setLiveCaptionsOpen] = useState(false);
  const [liveInputOpen, setLiveInputOpen] = useState(false);
  const [tavusSession, setTavusSession] = useState<{ conversationId: string; conversationUrl: string; replicaName: string } | null>(null);
  const [tavusLoading, setTavusLoading] = useState(false);
  const [micRecording, setMicRecording] = useState(false);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const recordedChunksRef = useRef<Blob[]>([]);
  const recognitionRef = useRef<any>(null);
  const liveChatRef = useRef(false);
  const speechAudioRef = useRef<HTMLAudioElement | null>(null);
  const speechUrlRef = useRef<string | null>(null);
  const composerRef = useRef<HTMLTextAreaElement | null>(null);
  const composerDockRef = useRef<HTMLDivElement | null>(null);
  const [ideDrawerOpen, setIdeDrawerOpen] = useState(false);
  const [ideTitle, setIdeTitle] = useState("Lexed Code IDE");
  const [ideFiles, setIdeFiles] = useState<LexedCodeFile[]>([]);
  const [ideMessageId, setIdeMessageId] = useState<string | null>(null);
  const [ideAutoFixing, setIdeAutoFixing] = useState(false);
  const [loginOpen, setLoginOpen] = useState(false);
  const [upgradeOpen, setUpgradeOpen] = useState(false);
  const [upgradeReason, setUpgradeReason] = useState<string | null>(null);
  const [pendingFeatureSwitch, setPendingFeatureSwitch] =
    useState<PendingFeatureSwitch | null>(null);

  const actorStorageKey = user
    ? `user_${user.id}`
    : snapshotQuery.data?.guestKey
      ? `guest_${snapshotQuery.data.guestKey}`
      : "guest_default";
  const skillsList = snapshotQuery.data?.skills ?? BUILTIN_SKILLS;

  const activeConversation =
    conversations.find(item => item.id === activeConversationId) ??
    conversations[0];
  const activeConversationFeature = inferConversationFeature(activeConversation);
  const activeCanvasMessage = [...activeConversation.messages].reverse().find(message => message.context === "canvas");
  const ideCommands: LexedCodeCommandItem[] =
    (ideMessageId
      ? activeConversation.messages.find(m => m.id === ideMessageId)?.swarm?.commands
      : [...activeConversation.messages].reverse().find(m => Boolean(m.swarm?.commands?.length))?.swarm?.commands) ?? [];

  const replaceCanvasCode = (html: string) => {
    canvasFrameLoadedRef.current = false;
    canvasFrameReadyRef.current = false;
    canvasCodeRef.current = html;
    setCanvasCode(html);
  };

  useEffect(() => {
    if (activeConversationIdRef.current !== activeConversationId) {
      activeAbortControllerRef.current?.abort(new DOMException("Conversation changed.", "AbortError"));
    }
    activeConversationIdRef.current = activeConversationId;
    setStreamStatus("");
    setMediaUrl(null);
    setMediaError("");
    setResearchStages([]);
    setResearchQueries([]);
    setResearchSources([]);
    setResearchVerification("");
    setResearchError("");
    const conversation = conversations.find(item => item.id === activeConversationId);
    const canvasMessage = [...(conversation?.messages ?? [])].reverse().find(message => message.context === "canvas");
    const html = canvasMessage ? stripCanvasFences(canvasMessage.content) : EMPTY_CANVAS_HTML;
    if (canvasCodeRef.current !== html) replaceCanvasCode(html);
    if (!canvasMessage) setActiveTool(current => current === "canvas" ? null : current);
    const latestSwarmMsg = [...(conversation?.messages ?? [])]
      .reverse()
      .find(message => Boolean(message.swarm?.files?.length));
    if (latestSwarmMsg?.swarm?.files?.length) {
      setIdeTitle(latestSwarmMsg.swarm.projectTitle || "Lexed Code IDE");
      setIdeFiles(latestSwarmMsg.swarm.files);
      setIdeMessageId(latestSwarmMsg.id);
    } else {
      setIdeTitle("Lexed Code IDE");
      setIdeFiles([]);
      setIdeMessageId(null);
      setIdeDrawerOpen(false);
    }
  }, [activeConversationId]);

  useEffect(() => {
    if (!isThinking) {
      setThinkingPhrase(`Thinking about ${activeTaskTopic}…`);
      return;
    }
    let index = 0;
    setThinkingPhrase(formatThinkingPhaseLabel(undefined, activeTaskTopic, 0));
    const timer = window.setInterval(() => {
      index += 1;
      setThinkingPhrase(formatThinkingPhaseLabel(undefined, activeTaskTopic, index));
    }, 2200);
    return () => window.clearInterval(timer);
  }, [isThinking, activeTaskTopic]);

  useEffect(() => {
    if (!isThinking || !taskStartedAt) return;
    setTaskElapsedMs(Math.max(0, Date.now() - taskStartedAt));
    const timer = window.setInterval(() => {
      const next = Math.max(0, Date.now() - taskStartedAt);
      setTaskElapsedMs(prev =>
        Math.floor(prev / 1000) === Math.floor(next / 1000) ? prev : next
      );
    }, 500);
    return () => window.clearInterval(timer);
  }, [isThinking, taskStartedAt]);

  useEffect(() => {
    if (!isThinking) return;
    const label = formatThinkingPhaseLabel(streamStatus || thinkingPhrase, activeTaskTopicRef.current);
    if (!label) return;
    const prev = thinkingTraceRef.current;
    if (prev[prev.length - 1] !== label) {
      const next = [...prev, label].slice(-12);
      thinkingTraceRef.current = next;
      setThinkingTrace(next);
    }
  }, [isThinking, streamStatus, thinkingPhrase]);

  const beginTaskClock = (promptText: string, overrides?: { tool?: string | null; agentMode?: boolean; liveChat?: boolean }) => {
    const topic = deriveThinkingTopic(promptText, {
      tool: overrides?.tool ?? activeTool,
      agentMode: overrides?.agentMode ?? agentMode,
      liveChat: overrides?.liveChat ?? liveChatRef.current,
    });
    const now = Date.now();
    const initialStep = formatThinkingPhaseLabel(undefined, topic, 0);
    taskStartedAtRef.current = now;
    activeTaskTopicRef.current = topic;
    thinkingTraceRef.current = [initialStep];
    setTaskStartedAt(now);
    setTaskElapsedMs(0);
    setActiveTaskTopic(topic);
    setThinkingTrace([initialStep]);
    setActiveThinkingExpanded(false);
    setIsThinking(true);
    return topic;
  };

  const finishTaskClock = (): number => {
    const started = taskStartedAtRef.current;
    taskStartedAtRef.current = null;
    setTaskStartedAt(null);
    const elapsed = started ? Math.max(0, Date.now() - started) : 0;
    setTaskElapsedMs(elapsed);
    setIsThinking(false);
    setStreamStatus("");
    return elapsed;
  };

  const getActiveTargetFrame = () => vmFrameRef.current ?? canvasFrameRef.current;

  useEffect(() => {
    const onCanvasMessage = (event: MessageEvent) => {
      const targetWindow = vmFrameRef.current?.contentWindow ?? canvasFrameRef.current?.contentWindow;
      if (!targetWindow || event.source !== targetWindow) return;
      const data = event.data as CanvasBridgeMessage | null;
      if (!data || data.channel !== CANVAS_BRIDGE_CHANNEL) return;
      if (data.type === "key_state") {
        setVmActiveKeys(Array.isArray(data.keys) ? data.keys : []);
        return;
      }
      if (data.type === "pointer_state") {
        setVmCursor(data.pointer ?? null);
        return;
      }
      if (data.type === "ready" && data.requestId) {
        const waiter = canvasPingWaitersRef.current.get(data.requestId);
        if (waiter) {
          canvasPingWaitersRef.current.delete(data.requestId);
          canvasFrameReadyRef.current = true;
          waiter.resolve();
        }
      }
      if (data.type === "result" && data.requestId) {
        const waiter = canvasActionWaitersRef.current.get(data.requestId);
        if (waiter) {
          canvasActionWaitersRef.current.delete(data.requestId);
          waiter.resolve(data.result ?? {});
        }
      }
    };
    window.addEventListener("message", onCanvasMessage);
    return () => {
      window.removeEventListener("message", onCanvasMessage);
      for (const waiter of canvasActionWaitersRef.current.values()) waiter.reject(new DOMException("Canvas preview closed.", "AbortError"));
      canvasActionWaitersRef.current.clear();
      for (const waiter of [...canvasLoadWaitersRef.current]) waiter.reject(new DOMException("Canvas preview closed.", "AbortError"));
      for (const waiter of canvasPingWaitersRef.current.values()) waiter.reject(new DOMException("Canvas preview closed.", "AbortError"));
      canvasPingWaitersRef.current.clear();
      activeAbortControllerRef.current?.abort(new DOMException("The chat view closed.", "AbortError"));
    };
  }, []);

  useEffect(() => {
    const onOpenLogin = () => setLoginOpen(true);
    window.addEventListener(OPEN_LOGIN_EVENT, onOpenLogin);
    return () => window.removeEventListener(OPEN_LOGIN_EVENT, onOpenLogin);
  }, []);

  useEffect(() => {
    if (user) setLoginOpen(false);
  }, [user]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    const billing = params.get("billing");
    const sessionId = params.get("session_id");
    if (!billing) return;

    const stripBillingParams = () => {
      const next = new URLSearchParams(window.location.search);
      next.delete("billing");
      next.delete("session_id");
      const qs = next.toString();
      window.history.replaceState(
        {},
        "",
        `${window.location.pathname}${qs ? `?${qs}` : ""}${window.location.hash}`
      );
    };

    if (billing === "canceled") {
      toast.info("Checkout was canceled.");
      stripBillingParams();
      return;
    }

    if (billing === "setup_canceled") {
      toast.info("Card setup was canceled.");
      stripBillingParams();
      return;
    }

    if (billing === "setup_success" && sessionId) {
      if (authLoading) return;
      let cancelled = false;
      void (async () => {
        try {
          const res = await fetch("/api/stripe/verify-setup", {
            method: "POST",
            credentials: "include",
            headers: {
              "content-type": "application/json",
              ...(await getAuthHeaders()),
            },
            body: JSON.stringify({ sessionId }),
          });
          const data = (await res.json().catch(() => null)) as {
            saved?: boolean;
            paymentMethod?: SavedPaymentMethodSummary;
            message?: string;
          } | null;
          if (cancelled) return;
          if (res.ok && data?.saved && data.paymentMethod) {
            await saveFirestorePaymentMethod({
              id: data.paymentMethod.id,
              brand: data.paymentMethod.brand,
              last4: data.paymentMethod.last4,
              expMonth: data.paymentMethod.expMonth,
              expYear: data.paymentMethod.expYear,
              holderName: data.paymentMethod.holderName,
              source: data.paymentMethod.source,
              stripePaymentMethodId: data.paymentMethod.stripePaymentMethodId,
              status: data.paymentMethod.status,
              setAsMain: true,
            });
            await trpcUtils.lexed.paymentMethods.list.invalidate();
            setSettingsInitialTab("account");
            setUtilityPanel("settings");
            toast.success(
              `Card ending in ${data.paymentMethod.last4} saved as your main payment method.`
            );
            stripBillingParams();
          } else if (res.status !== 401) {
            toast.error(data?.message || "Could not verify your saved payment method yet.");
            stripBillingParams();
          }
        } catch {
          if (!cancelled) {
            toast.error("Could not verify card setup session.");
          }
        }
      })();
      return () => {
        cancelled = true;
      };
    }

    if (billing === "tokens_success" && sessionId) {
      if (authLoading) return;
      let cancelled = false;
      void (async () => {
        try {
          const res = await fetch("/api/stripe/verify-token-pack", {
            method: "POST",
            credentials: "include",
            headers: {
              "content-type": "application/json",
              ...(await getAuthHeaders()),
            },
            body: JSON.stringify({ sessionId }),
          });
          const data = (await res.json().catch(() => null)) as {
            credited?: boolean;
            tokensAdded?: number;
            purchasedTokens?: number;
            message?: string;
          } | null;
          if (cancelled) return;
          if (res.ok && data?.credited) {
            toast.success(
              `Added ${(data.tokensAdded ?? 0).toLocaleString()} instant tokens to your reserve.`
            );
            void snapshotQuery.refetch();
            stripBillingParams();
          } else if (res.status !== 401) {
            toast.error(data?.message || "Could not verify token pack purchase.");
            stripBillingParams();
          }
        } catch {
          if (!cancelled) {
            toast.error("Could not verify token pack checkout.");
          }
        }
      })();
      return () => {
        cancelled = true;
      };
    }

    if (billing === "success" && sessionId) {
      if (authLoading) return;
      let cancelled = false;
      void (async () => {
        try {
          const res = await fetch("/api/stripe/verify-session", {
            method: "POST",
            credentials: "include",
            headers: {
              "content-type": "application/json",
              ...(await getAuthHeaders()),
            },
            body: JSON.stringify({ sessionId }),
          });
          const data = (await res.json().catch(() => null)) as {
            activated?: boolean;
            planTier?: "pro" | "ultra" | "free" | "owner";
            savedPaymentMethod?: SavedPaymentMethodSummary;
            message?: string;
          } | null;
          if (cancelled) return;
          if (res.ok && data?.activated) {
            if (data.savedPaymentMethod) {
              await saveFirestorePaymentMethod({
                id: data.savedPaymentMethod.id,
                brand: data.savedPaymentMethod.brand,
                last4: data.savedPaymentMethod.last4,
                expMonth: data.savedPaymentMethod.expMonth,
                expYear: data.savedPaymentMethod.expYear,
                holderName: data.savedPaymentMethod.holderName,
                source: data.savedPaymentMethod.source,
                stripePaymentMethodId: data.savedPaymentMethod.stripePaymentMethodId,
                status: data.savedPaymentMethod.status,
                setAsMain: true,
              });
              await trpcUtils.lexed.paymentMethods.list.invalidate();
            }
            toast.success(
              data.planTier === "ultra"
                ? "Lexed Ultra is now active (18,000 daily token refresh)."
                : "Lexed Pro is now active (6,000 daily tokens)."
            );
            void snapshotQuery.refetch();
            stripBillingParams();
          } else if (res.status !== 401) {
            toast.error(data?.message || "Could not verify your checkout session yet.");
            stripBillingParams();
          }
        } catch {
          if (!cancelled) {
            toast.error("Could not verify checkout session.");
          }
        }
      })();
      return () => {
        cancelled = true;
      };
    }
  }, [authLoading, user]);

  useEffect(() => {
    document.title = activeTool === "code" ? "Lexed Code" : "Lexed";
  }, [activeTool]);

  useEffect(() => {
    if (actorStorageLoadedKeyRef.current === actorStorageKey) return;
    actorStorageLoadedKeyRef.current = actorStorageKey;
    const loaded = loadStoredConversations(actorStorageKey);
    setConversations(loaded);
    setActiveConversationId(loaded[0]?.id ?? "");
  }, [actorStorageKey]);

  useEffect(() => {
    try {
      const compactConversations = conversations
        .filter(conv => conv.messages.length > 0)
        .map(conv => ({
          ...conv,
          messages: conv.messages.map(msg => ({
            ...msg,
            attachments: msg.attachments?.map(({ id, name, mimeType, size, kind }) => ({
              id,
              name,
              mimeType,
              size,
              kind,
            })),
            mediaUrl:
              msg.mediaUrl && (msg.mediaUrl.startsWith("blob:") || msg.mediaUrl.length > 4096)
                ? undefined
                : msg.mediaUrl,
            agentSteps: msg.agentSteps?.map(step =>
              step.observation?.screenshotDataUrl
                ? {
                    ...step,
                    observation: {
                      ...step.observation,
                      screenshotDataUrl: undefined,
                    },
                  }
                : step
            ),
          })),
        }));
      window.localStorage.setItem(
        getActorStorageKey(actorStorageKey),
        JSON.stringify(compactConversations)
      );
    } catch {
      // Ignore storage quota issues
    }
  }, [conversations, actorStorageKey]);

  useEffect(() => {
    if (liveVideoPreviewRef.current) {
      liveVideoPreviewRef.current.srcObject = liveVideoStream;
    }
  }, [liveVideoStream]);

  useEffect(() => {
    const onAuthChanged = () => {
      void trpcUtils.auth.me.invalidate();
      void snapshotQuery.refetch();
    };
    window.addEventListener(AUTH_CHANGED_EVENT, onAuthChanged);
    const unsubscribe = subscribeToAuth(nextUser => {
      setFirebaseUser(nextUser);
    });
    return () => {
      window.removeEventListener(AUTH_CHANGED_EVENT, onAuthChanged);
      unsubscribe();
    };
  }, []);

  useEffect(() => {
    if (!firebaseUser || authLoading || user) return;
    if (wasSessionCookieSyncedRecently(firebaseUser.uid)) return;
    let cancelled = false;
    void exchangeFirebaseSession(firebaseUser)
      .then(() => {
        if (cancelled) return;
        void trpcUtils.auth.me.invalidate();
        void snapshotQuery.refetch();
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [firebaseUser, authLoading, user]);

  useEffect(() => {
    const sealed = snapshotQuery.data?.sealedVault;
    if (user && sealed) {
      void saveFirestoreSealedVault(sealed);
    }
  }, [user, snapshotQuery.data?.sealedVault]);

  useEffect(() => {
    const uid = firebaseUser?.uid;
    if (!uid || !firebaseUser?.emailVerified) {
      setFirestorePhotoUrl(null);
      setCloudBundle(null);
      cloudThreadsLoadedUidRef.current = null;
      cloudModelAppliedUidRef.current = null;
      serverHydratedKeyRef.current = null;
      syncedThreadSignaturesRef.current.clear();
      return;
    }

    let cancelled = false;
    if (firebaseUser.photoURL) {
      setFirestorePhotoUrl(firebaseUser.photoURL);
    }

    void (async () => {
      const [profile, prefs, instructions, cloudMemories, cloudThreads, cloudPaymentMethods] =
        await Promise.all([
          loadFirestoreUserProfile(uid),
          loadFirestorePreferences(uid),
          listFirestoreInstructions(uid),
          listFirestoreMemories(uid),
          loadFirestoreThreads(uid),
          listFirestorePaymentMethods(uid),
        ]);
      if (cancelled) return;

      if (profile?.photoUrl) {
        setFirestorePhotoUrl(profile.photoUrl);
      }

      if (prefs) {
        if (THINKING.some(t => t.id === prefs.defaultThinkingTier)) {
          setThinking(prefs.defaultThinkingTier as ThinkingName);
        }
        if (prefs.voiceId) setLiveVoice(prefs.voiceId);
        if (prefs.voiceTone) setLiveTone(prefs.voiceTone);
      }

      if (cloudThreadsLoadedUidRef.current !== uid) {
        cloudThreadsLoadedUidRef.current = uid;
        if (cloudThreads.length > 0) {
          const starterIds = new Set(["launch", "systems", "story"]);
          const mappedCloud: Conversation[] = cloudThreads.map(thread => {
            const lockedFeature: ChatFeature | null =
              thread.mode === "agent" ||
              thread.mode === "code" ||
              thread.mode === "research" ||
              thread.mode === "image" ||
              thread.mode === "video"
                ? thread.mode
                : null;
            const conv: Conversation = {
              id: thread.id,
              title: thread.title,
              time: thread.updatedAtMs
                ? new Date(thread.updatedAtMs).toLocaleDateString(undefined, { month: "short", day: "numeric" })
                : "Cloud",
              updatedAtMs: thread.updatedAtMs || Date.now(),
              lockedFeature,
              messages: thread.messages.map(msg => ({
                id: msg.id,
                role: msg.role,
                content: msg.content,
                meta: `${msg.model} · ${msg.thinkingTier}`,
              })),
            };
            const last = conv.messages[conv.messages.length - 1];
            syncedThreadSignaturesRef.current.set(
              conv.id,
              `${conv.id}:${conv.title}:${conv.messages.length}:${last?.id ?? ""}:${last?.content.length ?? 0}`
            );
            return conv;
          });

          setConversations(prev => {
            const cloudIds = new Set(mappedCloud.map(c => c.id));
            const activeEmptyNew =
              prev.find(c => c.id === activeConversationIdRef.current && c.messages.length === 0) ??
              createFreshNewChat();
            const localExtras = prev.filter(
              c =>
                c.id !== activeEmptyNew.id &&
                !cloudIds.has(c.id) &&
                c.messages.length > 0 &&
                !starterIds.has(c.id)
            );
            const merged = [...mappedCloud, ...localExtras].sort(
              (a, b) => (b.updatedAtMs ?? 0) - (a.updatedAtMs ?? 0)
            );
            // Always land returning/signed-in users on a fresh "New chat" while keeping saved threads in sidebar.
            return [activeEmptyNew, ...merged];
          });
        }
      }

      if (vaultRestoredUidRef.current !== uid) {
        vaultRestoredUidRef.current = uid;
        const vaultCiphertext = await loadFirestoreSealedVault(uid);
        if (!cancelled && vaultCiphertext) {
          void restoreVaultMutation
            .mutateAsync({ ciphertext: vaultCiphertext })
            .then(() => {
              void snapshotQuery.refetch();
              void userSettingsQuery.refetch();
              void memoriesQuery.refetch();
              void trpcUtils.lexed.paymentMethods.list.invalidate();
            })
            .catch(() => undefined);
        }
      }

      setCloudBundle({
        uid,
        prefs,
        instructions,
        memories: cloudMemories,
        paymentMethods: cloudPaymentMethods,
      });
    })();

    return () => {
      cancelled = true;
    };
  }, [firebaseUser?.uid, firebaseUser?.emailVerified, firebaseUser?.photoURL]);

  useEffect(() => {
    if (!cloudBundle?.prefs || snapshotQuery.isLoading) return;
    if (cloudModelAppliedUidRef.current === cloudBundle.uid) return;
    cloudModelAppliedUidRef.current = cloudBundle.uid;
    const targetModel = cloudBundle.prefs.defaultModel;
    const isAllowed = MODELS.some(m => m.name === targetModel);
    const hasUltraAccess = Boolean(snapshotQuery.data?.hasUltra || snapshotQuery.data?.isOwner);
    const hasProAccess = Boolean(snapshotQuery.data?.hasPro || hasUltraAccess);
    const canUseModel = isUltraModel(targetModel)
      ? hasUltraAccess
      : isProModel(targetModel)
        ? hasProAccess
        : true;
    if (isAllowed && canUseModel) {
      setModel(targetModel as ModelName);
    }
  }, [cloudBundle, snapshotQuery.isLoading, snapshotQuery.data?.hasPro, snapshotQuery.data?.hasUltra, snapshotQuery.data?.isOwner]);

  useEffect(() => {
    if (authLoading || !user || !cloudBundle) return;
    const hydrationKey = `${user.id}:${cloudBundle.uid}`;
    if (serverHydratedKeyRef.current === hydrationKey) return;
    serverHydratedKeyRef.current = hydrationKey;

    void (async () => {
      try {
        await syncFromCloudMutation.mutateAsync({
          preferences: cloudBundle.prefs
            ? {
                enableCustomization: cloudBundle.prefs.enableCustomization,
                baseStyle: cloudBundle.prefs.baseStyle,
                customInstructionsText: cloudBundle.prefs.customInstructionsText,
                nickname: cloudBundle.prefs.nickname,
                aboutYou: cloudBundle.prefs.aboutYou,
                instructionsEnabled: cloudBundle.prefs.instructionsEnabled,
                memoryEnabled: cloudBundle.prefs.memoryEnabled,
                voiceProvider: cloudBundle.prefs.voiceProvider,
                voiceId: cloudBundle.prefs.voiceId,
                voiceTone: cloudBundle.prefs.voiceTone,
                voiceStyle: cloudBundle.prefs.voiceStyle,
                activityEnabled: cloudBundle.prefs.activityEnabled,
                autoDeleteMonths: cloudBundle.prefs.autoDeleteMonths,
              }
            : undefined,
          instructions: cloudBundle.instructions.map(rule => ({
            id: rule.id,
            title: rule.title,
            rule: rule.rule,
            enabled: rule.enabled,
          })),
          memories: cloudBundle.memories.map(m => m.content),
          paymentMethods: cloudBundle.paymentMethods.map(card => ({
            id: card.id,
            brand: card.brand,
            last4: card.last4,
            expMonth: card.expMonth,
            expYear: card.expYear,
            holderName: card.holderName,
            isDefault: card.isDefault,
            status: card.status,
            source: card.source,
            stripePaymentMethodId: card.stripePaymentMethodId,
            createdAtMs: card.createdAtMs,
            updatedAtMs: card.updatedAtMs,
          })),
        });
        const [refreshedSettings, refreshedMemories, refreshedMethods] = await Promise.all([
          userSettingsQuery.refetch(),
          memoriesQuery.refetch(),
          trpcUtils.lexed.paymentMethods.list.fetch().catch(() => [] as SavedPaymentMethodSummary[]),
        ]);

        if (!cloudBundle.prefs) {
          const serverSettings = refreshedSettings.data;
          await saveFirestorePreferences({
            ...DEFAULT_FIRESTORE_PREFERENCES,
            ...(serverSettings
              ? {
                  enableCustomization: serverSettings.enableCustomization,
                  baseStyle: serverSettings.baseStyle,
                  customInstructionsText: serverSettings.customInstructionsText,
                  nickname: serverSettings.nickname,
                  aboutYou: serverSettings.aboutYou,
                  instructionsEnabled: serverSettings.instructionsEnabled,
                  memoryEnabled: serverSettings.memoryEnabled,
                  voiceProvider: serverSettings.voiceProvider,
                  voiceId: serverSettings.voiceId,
                  voiceTone: serverSettings.voiceTone,
                  voiceStyle: serverSettings.voiceStyle,
                  activityEnabled: serverSettings.activityEnabled,
                  autoDeleteMonths: serverSettings.autoDeleteMonths,
                }
              : {}),
            defaultModel: model,
            defaultThinkingTier: thinking,
          });
        }

        const existingCloudSet = new Set(
          cloudBundle.memories.map(m => m.content.trim().toLowerCase())
        );
        const serverMemoriesToSeed = (refreshedMemories.data ?? []).filter(
          m => !existingCloudSet.has(m.content.trim().toLowerCase())
        );
        if (serverMemoriesToSeed.length > 0) {
          await Promise.all(
            serverMemoriesToSeed.slice(0, 25).map(m => saveFirestoreMemory(m.content))
          );
        }

        const existingCloudCardIds = new Set(cloudBundle.paymentMethods.map(c => c.id));
        const serverCardsToSeed = refreshedMethods.filter(
          c => !existingCloudCardIds.has(c.id)
        );
        for (const card of serverCardsToSeed.slice(0, 10)) {
          await saveFirestorePaymentMethod({
            id: card.id,
            brand: card.brand,
            last4: card.last4,
            expMonth: card.expMonth,
            expYear: card.expYear,
            holderName: card.holderName,
            source: card.source,
            stripePaymentMethodId: card.stripePaymentMethodId,
            status: card.status,
            setAsMain: card.isDefault,
          });
        }
      } catch (err) {
        console.warn("[CloudSync] Hydration failed:", err);
      }
    })();
  }, [authLoading, user, cloudBundle]);

  useEffect(() => {
    if (!firebaseUser?.uid || !firebaseUser.emailVerified || isThinking) return;
    if (cloudThreadsLoadedUidRef.current !== firebaseUser.uid) return;

    const toSync = conversations.filter(conv => {
      const nonEmptyCount = conv.messages.filter(m => m.content.trim().length > 0).length;
      if (nonEmptyCount === 0) return false;
      const last = conv.messages[conv.messages.length - 1];
      const sig = `${conv.id}:${conv.title}:${conv.messages.length}:${last?.id ?? ""}:${last?.content.length ?? 0}`;
      if (syncedThreadSignaturesRef.current.get(conv.id) === sig) return false;
      syncedThreadSignaturesRef.current.set(conv.id, sig);
      return true;
    });

    if (toSync.length === 0) return;

    void Promise.all(
      toSync.slice(0, 5).map(conv =>
        syncFirestoreThreadMessages({
          threadId: conv.id,
          title: conv.title,
          model,
          thinkingTier: thinking,
          mode: conv.lockedFeature || "chat",
          messages: conv.messages
            .filter(m => m.content.trim().length > 0)
            .map(m => ({
              id: m.id,
              role: m.role,
              content: m.content,
              model,
              thinkingTier: thinking,
            })),
        })
      )
    );
  }, [conversations, isThinking, firebaseUser?.uid, firebaseUser?.emailVerified, model, thinking]);

  useEffect(() => {
    const s = userSettingsQuery.data;
    if (!s) return;
    if (s.voiceId) setLiveVoice(s.voiceId);
    if (s.voiceTone) setLiveTone(s.voiceTone);
    if (s.autoDeleteMonths) {
      const cutoff = Date.now() - s.autoDeleteMonths * 30 * 24 * 60 * 60 * 1000;
      setConversations(items => {
        const filtered = items.filter(c => !c.updatedAtMs || c.updatedAtMs >= cutoff);
        return filtered.length > 0 ? filtered : items.slice(0, 1);
      });
    }
  }, [userSettingsQuery.data]);

  useEffect(() => {
    if (!openThreadMenuId) return;
    const onPointerDown = (event: MouseEvent) => {
      if (
        threadMenuContainerRef.current &&
        !threadMenuContainerRef.current.contains(event.target as Node)
      ) {
        setOpenThreadMenuId(null);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setOpenThreadMenuId(null);
      }
    };
    window.addEventListener("mousedown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("mousedown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [openThreadMenuId]);

  useEffect(() => {
    if (!plusOpen && !modelOpen) return;
    const onPointerDown = (event: MouseEvent) => {
      if (
        composerDockRef.current &&
        !composerDockRef.current.contains(event.target as Node)
      ) {
        setPlusOpen(false);
        setModelOpen(false);
        setThinkingOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setPlusOpen(false);
        setModelOpen(false);
        setThinkingOpen(false);
      }
    };
    window.addEventListener("mousedown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("mousedown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [plusOpen, modelOpen]);

  useEffect(() => {
    if (!utilityPanel && !skillModalOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setUtilityPanel(null);
        setSkillModalOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [utilityPanel, skillModalOpen]);

  const selectedThinking = THINKING.find(item => item.id === thinking)!;
  const owner = Boolean(snapshotQuery.data?.isOwner);
  const hasPro = Boolean(snapshotQuery.data?.hasPro || owner);
  const hasUltra = Boolean(snapshotQuery.data?.hasUltra || owner);
  const planTier = snapshotQuery.data?.planTier ?? (user ? "free" : "guest");
  const guestUsesRemaining = snapshotQuery.data?.guestUsesRemaining ?? 5;
  const displayName = firstName(user?.name);
  const rawPhotoUrl = firebaseUser?.photoURL || firestorePhotoUrl || null;
  const userPhotoUrl = rawPhotoUrl && avatarErrorUrl !== rawPhotoUrl ? rawPhotoUrl : null;
  const balanceLabel = owner
    ? "∞ Tokens"
    : !user
      ? `${guestUsesRemaining} free ${guestUsesRemaining === 1 ? "use" : "uses"}`
      : hasUltra
        ? `Ultra · ${(snapshotQuery.data?.balance ?? 18000).toLocaleString()} tokens`
        : hasPro
          ? `Pro · ${(snapshotQuery.data?.balance ?? 6000).toLocaleString()} tokens`
          : `${snapshotQuery.data?.balance ?? 500} tokens`;

  const openUpgradeModal = (reason?: string) => {
    setUpgradeReason(reason ?? null);
    setUpgradeOpen(true);
  };

  const guardProAccess = (opts: { modelName?: string; feature?: string }): boolean => {
    if (opts.modelName && isUltraModel(opts.modelName)) {
      if (!hasUltra) {
        openUpgradeModal(`${opts.modelName} is an Ultra model`);
        return false;
      }
    } else if (opts.modelName && isProModel(opts.modelName)) {
      if (!hasPro) {
        openUpgradeModal(`${opts.modelName} is a Pro model`);
        return false;
      }
    }

    if (opts.feature && isUltraFeature(opts.feature)) {
      if (!hasUltra) {
        openUpgradeModal("Agent Mode is an Ultra feature");
        return false;
      }
    } else if (opts.feature && isProFeature(opts.feature)) {
      if (!hasPro) {
        openUpgradeModal("Lexed Code is a Pro feature");
        return false;
      }
    }

    return true;
  };

  const selectModel = (nextModel: ModelName) => {
    if (!guardProAccess({ modelName: nextModel })) {
      setModelOpen(false);
      return;
    }
    setModel(nextModel);
    void saveFirestorePreferences({ defaultModel: nextModel });
  };

  const handleServerAccessRejection = (
    status: number,
    body: { code?: string; message?: string } | null
  ) => {
    if (status === 403 && body?.code === "GUEST_LIMIT_REACHED") {
      setLoginOpen(true);
      toast.info(body.message || "You've used all 5 free uses. Sign in to keep going.");
      void snapshotQuery.refetch();
    } else if (status === 403 && body?.code === "PRO_REQUIRED") {
      openUpgradeModal(body.message || "Upgrade to Lexed Pro to unlock this feature");
      void snapshotQuery.refetch();
    }
  };

  useEffect(() => {
    if (!mediaStartedAt) return;
    const update = () => {
      const elapsed = Math.floor((Date.now() - mediaStartedAt) / 1000);
      setMediaElapsed(elapsed);
      setMediaProgress(Math.min(92, 12 + elapsed * 4));
    };
    update();
    const timer = window.setInterval(update, 250);
    return () => window.clearInterval(timer);
  }, [mediaStartedAt]);

  const lockConversationFeature = (conversationId: string, feature: ChatFeature) => {
    setConversations(items =>
      items.map(item =>
        item.id === conversationId && !item.lockedFeature
          ? { ...item, lockedFeature: feature }
          : item
      )
    );
  };

  const guardFeatureSwitch = (
    targetFeature: ChatFeature,
    options?: {
      pendingPrompt?: string;
      autoSend?: boolean;
      initialCanvasHtml?: string;
    }
  ): boolean => {
    const decision = checkFeatureSwitch(activeConversationFeature, targetFeature);
    if (decision.allowed) return true;
    setPlusOpen(false);
    setModelOpen(false);
    setThinkingOpen(false);
    setPendingFeatureSwitch({
      currentFeature: decision.currentFeature,
      targetFeature,
      reason: decision.reason,
      ...options,
    });
    return false;
  };

  const createNewChatWithFeature = (
    feature: ChatFeature,
    options?: { pendingPrompt?: string; initialCanvasHtml?: string }
  ) => {
    if (liveChatRef.current) {
      stopLiveChat();
    }
    const newId = crypto.randomUUID();
    const initialTitle = options?.pendingPrompt?.trim()
      ? options.pendingPrompt.trim().slice(0, 42)
      : "New chat";
    const fresh: Conversation = {
      id: newId,
      title: initialTitle,
      time: "Just now",
      updatedAtMs: Date.now(),
      active: true,
      lockedFeature: null,
      messages: [],
    };
    setConversations(items => [fresh, ...items.map(item => ({ ...item, active: false }))]);
    switchConversation(newId);
    setUtilityPanel(null);
    setShowAdmin(false);
    setPlusOpen(false);
    setAttachments([]);
    setPendingFeatureSwitch(null);
    setComposer(options?.pendingPrompt ?? "");

    if (options?.initialCanvasHtml) {
      replaceCanvasCode(options.initialCanvasHtml);
    }

    if (feature === "agent") {
      setAgentMode(true);
      setActiveTool(null);
    } else if (
      feature === "image" ||
      feature === "video" ||
      feature === "canvas" ||
      feature === "research" ||
      feature === "code"
    ) {
      setAgentMode(false);
      setActiveTool(feature);
      if (feature === "code") {
        window.requestAnimationFrame(() => composerRef.current?.focus());
      }
    } else if (feature === "live") {
      setAgentMode(false);
      setActiveTool(null);
      void activateLiveChatSession();
    } else {
      setAgentMode(false);
      setActiveTool(null);
    }

    toast.info(`Created a new chat for ${getFeatureLabel(feature)}.`);
  };

  const openConnectorsPanel = () => {
    if (!user) {
      toast.info("Sign in to access Connectors.");
      startLogin();
      return;
    }
    setUtilityPanel("connections");
  };

  const openPluginsPanel = () => {
    if (!user) {
      toast.info("Sign in to access Plugins.");
      startLogin();
      return;
    }
    setUtilityPanel("plugins");
  };

  const setTool = (tool: ToolId) => {
    if (tool === "code" && !guardProAccess({ feature: "code" })) {
      return;
    }
    if (tool === "agent") {
      const turningOn = !agentMode;
      if (turningOn && !guardProAccess({ feature: "agent" })) return;
      if (turningOn && !guardFeatureSwitch("agent")) return;
      setAgentMode(turningOn);
      setActiveTool(current => current === "canvas" ? current : null);
      setPlusOpen(false);
      return;
    }
    const nextTool = activeTool === tool ? null : tool;
    if (
      nextTool &&
      (nextTool === "image" ||
        nextTool === "video" ||
        nextTool === "canvas" ||
        nextTool === "research" ||
        nextTool === "code") &&
      !guardFeatureSwitch(nextTool)
    ) {
      return;
    }
    setActiveTool(nextTool);
    if (tool !== "canvas") setAgentMode(false);
    setPlusOpen(false);
    if (nextTool === "code") {
      window.requestAnimationFrame(() => composerRef.current?.focus());
    }
  };

  const switchConversation = (conversationId: string) => {
    if (conversationId !== activeConversationIdRef.current) {
      activeAbortControllerRef.current?.abort(new DOMException("Conversation changed.", "AbortError"));
      activeConversationIdRef.current = conversationId;
    }
    setOpenThreadMenuId(null);
    setActiveConversationId(conversationId);
  };

  const renameConversation = (conversationId: string, nextTitle: string) => {
    const trimmed = nextTitle.trim().slice(0, 80);
    if (trimmed) {
      setConversations(items =>
        items.map(item =>
          item.id === conversationId ? { ...item, title: trimmed } : item
        )
      );
      void renameFirestoreThread(conversationId, trimmed);
    }
    setRenamingThreadId(null);
    setRenameDraft("");
    setOpenThreadMenuId(null);
  };

  const deleteConversation = (conversationId: string) => {
    setOpenThreadMenuId(null);
    syncedThreadSignaturesRef.current.delete(conversationId);
    void deleteFirestoreThread(conversationId);
    if (renamingThreadId === conversationId) {
      setRenamingThreadId(null);
      setRenameDraft("");
    }
    const remaining = conversations.filter(item => item.id !== conversationId);
    if (remaining.length === 0) {
      const fresh: Conversation = {
        id: crypto.randomUUID(),
        title: "New chat",
        time: "Just now",
        updatedAtMs: Date.now(),
        active: true,
        lockedFeature: null,
        messages: [],
      };
      setConversations([fresh]);
      switchConversation(fresh.id);
      return;
    }
    setConversations(remaining);
    if (activeConversationId === conversationId) {
      switchConversation(remaining[0].id);
    }
  };

  const pruneConversationsByMonths = (months: 3 | 18 | 36 | null) => {
    if (!months) return;
    const cutoff = Date.now() - months * 30 * 24 * 60 * 60 * 1000;
    setConversations(items => {
      const filtered = items.filter(c => !c.updatedAtMs || c.updatedAtMs >= cutoff);
      return filtered.length > 0 ? filtered : items.slice(0, 1);
    });
  };

  const shareThread = async (kind: "chat" | "response", targetMessage?: Message) => {
    const messagesToShare =
      kind === "response" && targetMessage
        ? [{ role: targetMessage.role, content: targetMessage.content || "(empty response)", meta: targetMessage.meta }]
        : activeConversation.messages
            .filter(m => m.content.trim())
            .map(m => ({ role: m.role, content: m.content, meta: m.meta }));
    if (messagesToShare.length === 0) {
      toast.info("Nothing to share in this chat yet.");
      return;
    }
    try {
      const created = await createPublicLinkMutation.mutateAsync({
        threadId: activeConversation.id,
        kind,
        title: activeConversation.title,
        featureLabel: activeConversationFeature ? getFeatureLabel(activeConversationFeature) : null,
        messages: messagesToShare.slice(0, 60),
      });
      const url = `${window.location.origin}/share/${created.id}`;
      await navigator.clipboard?.writeText(url).catch(() => undefined);
      toast.success("Public link created & copied to clipboard.");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not create public link.");
    }
  };

  const startNewChat = () => {
    if (liveChatRef.current) {
      stopLiveChat();
    }
    const conversation: Conversation = {
      id: crypto.randomUUID(),
      title: "New chat",
      time: "Just now",
      updatedAtMs: Date.now(),
      active: true,
      lockedFeature: null,
      messages: [],
    };
    setConversations(items => [conversation, ...items.map(item => ({ ...item, active: false }))]);
    switchConversation(conversation.id);
    setUtilityPanel(null);
    setShowAdmin(false);
    setComposer("");
    setActiveTool(null);
    setAgentMode(false);
    setAttachments([]);
    setPendingFeatureSwitch(null);
    setShowSidebar(true);
  };

  const appendMessageToConversation = (conversationId: string, message: Message) => {
    if (message.role === "assistant") {
      setJustSpokeId(message.id);
      window.setTimeout(() => setJustSpokeId(current => current === message.id ? null : current), 1800);
    }
    setConversations(items => items.map(conversation => conversation.id === conversationId ? {
      ...conversation,
      title: message.role === "user" && conversation.title === "New chat"
        ? (message.content || message.attachments?.[0]?.name || "New chat").slice(0, 42)
        : conversation.title,
      messages: [...conversation.messages, message],
      time: "Just now",
      updatedAtMs: Date.now(),
    } : conversation));
  };

  const appendMessage = (message: Message) => appendMessageToConversation(activeConversationId, message);

  const updateConversationMessage = (conversationId: string, messageId: string, update: (message: Message) => Message) => {
    setConversations(items => items.map(conversation => conversation.id === conversationId ? {
      ...conversation,
      messages: conversation.messages.map(message => message.id === messageId ? update(message) : message),
    } : conversation));
  };

  const waitForCanvasLoad = (signal: AbortSignal) => {
    if (signal.aborted) return Promise.reject(new DOMException("Canvas browser action stopped.", "AbortError"));
    if (canvasFrameLoadedRef.current) return Promise.resolve();
    return new Promise<void>((resolve, reject) => {
      let timer: number | undefined;
      const cleanup = () => {
        if (timer !== undefined) window.clearTimeout(timer);
        signal.removeEventListener("abort", onAbort);
        canvasLoadWaitersRef.current.delete(waiter);
      };
      const waiter: CanvasReadyWaiter = {
        resolve: () => { cleanup(); resolve(); },
        reject: error => { cleanup(); reject(error); },
      };
      const onAbort = () => waiter.reject(new DOMException("Canvas browser action stopped.", "AbortError"));
      canvasLoadWaitersRef.current.add(waiter);
      timer = window.setTimeout(() => waiter.reject(new Error("The active Lexed Canvas preview did not reload.")), 15_000);
      signal.addEventListener("abort", onAbort, { once: true });
      if (signal.aborted) onAbort();
    });
  };

  const pingCanvasReady = (signal: AbortSignal) => {
    if (signal.aborted) return Promise.reject(new DOMException("Canvas browser action stopped.", "AbortError"));
    const requestId = crypto.randomUUID();
    return new Promise<void>((resolve, reject) => {
      let timer: number | undefined;
      let retryTimer: number | undefined;
      const cleanup = () => {
        if (timer !== undefined) window.clearTimeout(timer);
        if (retryTimer !== undefined) window.clearInterval(retryTimer);
        signal.removeEventListener("abort", onAbort);
        canvasPingWaitersRef.current.delete(requestId);
      };
      const waiter: CanvasReadyWaiter = {
        resolve: () => { cleanup(); resolve(); },
        reject: error => { cleanup(); reject(error); },
      };
      const sendPing = () => {
        const frame = getActiveTargetFrame();
        frame?.contentWindow?.postMessage({ channel: CANVAS_BRIDGE_CHANNEL, type: "ping", requestId }, "*");
      };
      const onAbort = () => waiter.reject(new DOMException("Canvas browser action stopped.", "AbortError"));
      canvasPingWaitersRef.current.set(requestId, waiter);
      timer = window.setTimeout(() => waiter.reject(new Error("The active Lexed VM viewport did not answer its readiness ping.")), 12_000);
      signal.addEventListener("abort", onAbort, { once: true });
      if (signal.aborted) {
        onAbort();
        return;
      }
      sendPing();
      retryTimer = window.setInterval(sendPing, 350);
    });
  };

  const waitForCanvasReady = async (signal: AbortSignal) => {
    if (signal.aborted) throw new DOMException("Canvas browser action stopped.", "AbortError");
    if (!canvasFrameLoadedRef.current) {
      await Promise.race([waitForCanvasLoad(signal), pingCanvasReady(signal)]);
      canvasFrameLoadedRef.current = true;
    }
    if (signal.aborted) throw new DOMException("Canvas browser action stopped.", "AbortError");
    if (!canvasFrameReadyRef.current) await pingCanvasReady(signal);
  };

  const executeCanvasAction = async (event: CanvasActionEvent, signal: AbortSignal, conversationId: string, messageId: string) => {
    const ensureConversationOwnsFrame = () => {
      if (signal.aborted || activeConversationIdRef.current !== conversationId) throw new DOMException("Canvas action no longer belongs to the active conversation.", "AbortError");
    };
    ensureConversationOwnsFrame();
    const frame = getActiveTargetFrame();
    if (!frame?.contentWindow) throw new Error("Lexed VM viewport is not ready yet.");
    const requestVmSnapshot = async () => {
      const activeFrame = getActiveTargetFrame();
      if (!activeFrame?.contentWindow) return null;
      await new Promise(resolve => window.setTimeout(resolve, 140));
      if (signal.aborted) return null;
      return new Promise<Record<string, unknown> | null>(resolve => {
        const requestId = `snap_${crypto.randomUUID()}`;
        const timer = window.setTimeout(() => {
          canvasActionWaitersRef.current.delete(requestId);
          resolve(null);
        }, 4000);
        canvasActionWaitersRef.current.set(requestId, {
          resolve: value => {
            window.clearTimeout(timer);
            const snap = (value as { snapshot?: Record<string, unknown> } | null)?.snapshot;
            resolve(snap && typeof snap === "object" ? snap : null);
          },
          reject: () => {
            window.clearTimeout(timer);
            resolve(null);
          },
        });
        activeFrame.contentWindow?.postMessage({ channel: CANVAS_BRIDGE_CHANNEL, type: "snapshot", requestId }, "*");
      }).catch(() => null);
    };

    let observation: unknown;
    if (event.action === "update") {
      const html = (event.payload as { html?: unknown } | null)?.html;
      if (typeof html !== "string" || html.length < 50 || html.length > 180_000) throw new Error("Agent Mode returned invalid VM HTML.");
      if (html === canvasCodeRef.current) {
        updateConversationMessage(conversationId, messageId, message => ({ ...message, vmHtml: html }));
        await waitForCanvasReady(signal);
        const snap = await requestVmSnapshot();
        observation = { updated: false, reloaded: false, message: "No source changes were needed; the existing VM runtime remains loaded.", ...(snap ? { snapshot: snap } : {}) };
      } else {
        ensureConversationOwnsFrame();
        canvasFrameLoadedRef.current = false;
        canvasFrameReadyRef.current = false;
        const ready = waitForCanvasReady(signal);
        replaceCanvasCode(html);
        updateConversationMessage(conversationId, messageId, message => ({ ...message, vmHtml: html }));
        await ready;
        const snap = await requestVmSnapshot();
        observation = { updated: true, reloaded: true, message: "The updated HTML is now live inside the Lexed Agent VM.", ...(snap ? { snapshot: snap } : {}) };
      }
      ensureConversationOwnsFrame();
      const conversation = conversations.find(item => item.id === conversationId);
      const canvasMessage = [...(conversation?.messages ?? [])].reverse().find(message => message.context === "canvas");
      if (canvasMessage) updateConversationMessage(conversationId, canvasMessage.id, message => ({ ...message, content: html, continuable: false }));
    } else {
      await waitForCanvasReady(signal);
      ensureConversationOwnsFrame();
      const steps = (event.payload as { steps?: unknown } | null)?.steps;
      frame.focus();
      frame.contentWindow.focus();
      try {
        observation = await new Promise<unknown>((resolve, reject) => {
          let timer: number | undefined;
          const cleanup = () => {
            if (timer !== undefined) window.clearTimeout(timer);
            signal.removeEventListener("abort", onAbort);
            canvasActionWaitersRef.current.delete(event.callId);
          };
          const waiter = {
            resolve: (value: unknown) => { cleanup(); resolve(value); },
            reject: (error: Error) => { cleanup(); reject(error); },
          };
          const onAbort = () => {
            frame.contentWindow?.postMessage({ channel: CANVAS_BRIDGE_CHANNEL, type: "cancel", requestId: event.callId }, "*");
            waiter.reject(new DOMException("Canvas playtest stopped.", "AbortError"));
          };
          canvasActionWaitersRef.current.set(event.callId, waiter);
          timer = window.setTimeout(() => waiter.reject(new Error("The Lexed Agent VM playtest did not return a result.")), 45_000);
          signal.addEventListener("abort", onAbort, { once: true });
          if (signal.aborted) onAbort();
          else frame.contentWindow?.postMessage({ channel: CANVAS_BRIDGE_CHANNEL, type: "playtest", requestId: event.callId, steps }, "*");
        });
      } finally {
        setVmActiveKeys([]);
        setVmCursor(null);
      }
    }
    ensureConversationOwnsFrame();
    const response = await fetch("/api/chat/agent-result", {
      method: "POST",
      credentials: "include",
      headers: { "content-type": "application/json", ...(await getAuthHeaders()) },
      body: JSON.stringify({ sessionId: event.sessionId, callId: event.callId, result: JSON.stringify(observation) }),
      signal,
    });
    if (!response.ok) {
      const body = await response.json().catch(() => null) as { message?: string } | null;
      throw new Error(body?.message || "Lexed could not return the Agent VM observation.");
    }
    return observation;
  };

  const handleCompleteTakeover = async (payload: {
    requestId: string;
    completed: boolean;
    note: string;
  }) => {
    setTakeoverSubmitting(true);
    try {
      const response = await fetch("/api/chat/agent-takeover", {
        method: "POST",
        credentials: "include",
        headers: { "content-type": "application/json", ...(await getAuthHeaders()) },
        body: JSON.stringify(payload),
      });
      if (!response.ok) {
        const body = (await response.json().catch(() => null)) as { message?: string } | null;
        throw new Error(body?.message || "Could not hand control back to Lexed.");
      }
      setPendingTakeover(null);
      setStreamStatus("Resuming Agent Mode with your note…");
      toast.success(payload.completed ? "Control handed back to Lexed." : "Takeover cancelled.");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not complete takeover.");
    } finally {
      setTakeoverSubmitting(false);
    }
  };

  const streamChatTurn = async (
    conversationId: string,
    messageId: string,
    request: {
      prompt: string;
      history: Array<{ role: "user" | "assistant"; content: string }>;
      attachments?: LexedAttachment[];
      canvas?: boolean;
      canvasAgent?: boolean;
      agentMode?: boolean;
      initialContent?: string;
      liveMode?: boolean;
    }
  ) => {
    const controller = new AbortController();
    activeAbortControllerRef.current = controller;
    setThinkingPlugin(null);
    const isLive = Boolean(request.liveMode ?? liveChatRef.current);
    const crossChatMemoryList = isLive
      ? conversations
          .filter(c => c.id !== conversationId && c.messages.length > 0)
          .slice(0, 6)
          .map(c => {
            const lastMsg = [...c.messages].reverse().find(m => m.content.trim());
            const snippet = lastMsg ? lastMsg.content.replace(/\s+/g, " ").trim().slice(0, 140) : "";
            return snippet ? `${c.title}: ${snippet}` : c.title;
          })
      : [];
    const crossChatMemory = crossChatMemoryList.join("\n").slice(0, 4000);
    try {
      const response = await fetch("/api/chat", {
        method: "POST",
        credentials: "include",
        headers: { "content-type": "application/json", accept: "text/event-stream", ...(await getAuthHeaders()) },
        body: JSON.stringify({
          prompt: request.prompt,
          history: request.history,
          model,
          thinking,
          tools: request.canvas || request.canvasAgent ? ["canvas"] : [],
          agentMode: Boolean(request.agentMode),
          liveMode: isLive,
          voiceTone: liveTone,
          ...(activeSkill ? { skillId: activeSkill.id, skillSlug: activeSkill.slug } : {}),
          ...(request.attachments?.length
            ? { attachments: serializeAttachmentsForApi(request.attachments) }
            : {}),
          ...(crossChatMemory ? { crossChatMemory } : {}),
          ...(request.canvasAgent ? { canvasHtml: canvasCodeRef.current } : {}),
        }),
        signal: controller.signal,
      });
      if (!response.ok) {
        const body = await response.json().catch(() => null) as { code?: string; message?: string } | null;
        handleServerAccessRejection(response.status, body);
        throw new Error(body?.message || "Lexed could not start this turn.");
      }
      let assembled = "";
      let fullContent = request.initialContent ?? "";
      let completed = false;
      let finishReason = "STOP";
      let continuable = false;
      await readSseEvents(response, async event => {
        if (event.type === "status") {
          if (activeConversationIdRef.current === conversationId) setStreamStatus(event.text);
        } else if (event.type === "thinking_plugin") {
          setThinkingPlugin({ toolkit: event.toolkit, label: event.label });
          if (activeConversationIdRef.current === conversationId) {
            setStreamStatus(event.label);
          }
          updateConversationMessage(conversationId, messageId, message => ({
            ...message,
            pluginToolkit: event.toolkit,
          }));
        } else if (event.type === "confirm_action") {
          updateConversationMessage(conversationId, messageId, message => ({
            ...message,
            pendingActions: [...(message.pendingActions ?? []), event.action],
          }));
        } else if (event.type === "text") {
          assembled += event.text;
          fullContent += event.text;
          updateConversationMessage(conversationId, messageId, message => ({ ...message, content: message.content + event.text }));
          if (request.canvas && activeConversationIdRef.current === conversationId) replaceCanvasCode(stripCanvasFences(fullContent));
        } else if (event.type === "agent_step") {
          const step: AgentStepUpdate = { step: event.step, tool: event.tool, status: event.status, text: event.text, observation: event.observation };
          if (event.observation?.cursor) {
            setVmCursor(event.observation.cursor);
          }
          if (event.observation?.kind === "takeover" && event.observation.takeover?.status !== "waiting") {
            setPendingTakeover(null);
          }
          updateConversationMessage(conversationId, messageId, message => ({
            ...message,
            agentMode: true,
            agentSteps: [...(message.agentSteps ?? []).filter(item => !(item.step === step.step && item.tool === step.tool)), step],
          }));
        } else if (event.type === "agent_takeover") {
          setPendingTakeover(event.takeover);
          if (activeConversationIdRef.current === conversationId) {
            setStreamStatus(`Waiting for your takeover in ${event.takeover.service}…`);
          }
        } else if (event.type === "canvas_action") {
          if (activeConversationIdRef.current === conversationId) setStreamStatus(event.action === "playtest" ? "Observing VM…" : "Updating VM…");
          await executeCanvasAction(event, controller.signal, conversationId, messageId);
        } else if (event.type === "memory_saved") {
          void saveFirestoreMemory(event.content);
          void memoriesQuery.refetch();
        } else if (event.type === "complete") {
          completed = true;
          finishReason = event.finishReason;
          continuable = event.continuable;
          updateConversationMessage(conversationId, messageId, message => ({ ...message, continuable, finishReason }));
          if (event.usage) {
            void snapshotQuery.refetch();
          }
        } else if (event.type === "error") {
          throw new Error(event.message || "Lexed could not complete that turn.");
        }
      });
      if (!completed) throw new Error("Lexed's stream ended before completion.");
      return { text: assembled, finishReason, continuable };
    } finally {
      setThinkingPlugin(null);
      if (activeAbortControllerRef.current === controller) activeAbortControllerRef.current = null;
    }
  };

  const handleContinue = async (conversationId: string, message: Message) => {
    if (isThinking || !message.continuable) return;
    const conversation = conversations.find(item => item.id === conversationId);
    if (!conversation || !conversation.messages.some(item => item.id === message.id)) return;
    beginTaskClock(message.content || "continuing response");
    setStreamStatus("");
    try {
      const history = conversation.messages.slice(-12).map(item => ({ role: item.role, content: item.content }));
      const result = await streamChatTurn(conversationId, message.id, {
        prompt: "Continue generating the exact remaining output starting immediately from the last character without repeating anything",
        history,
        canvas: message.context === "canvas",
        initialContent: message.content,
      });
      const elapsed = finishTaskClock();
      updateConversationMessage(conversationId, message.id, current => ({
        ...current,
        durationMs: (current.durationMs ?? 0) + elapsed,
        thinkingTopic: current.thinkingTopic || activeTaskTopicRef.current,
        thinkingTrace: thinkingTraceRef.current.length ? [...thinkingTraceRef.current] : current.thinkingTrace,
      }));
      if (message.context === "canvas" && activeConversationIdRef.current === conversationId) replaceCanvasCode(stripCanvasFences(message.content + result.text));
      if (activeConversationIdRef.current === conversationId) {
        if (message.context !== "canvas") speakLive(message.content + result.text);
        void snapshotQuery.refetch();
      }
    } catch (error) {
      finishTaskClock();
      updateConversationMessage(conversationId, message.id, current => ({ ...current, continuable: false, meta: "Turn paused" }));
      appendMessageToConversation(conversationId, { id: crypto.randomUUID(), role: "assistant", content: error instanceof Error ? error.message : "Lexed could not continue that turn.", meta: "Turn paused" });
    }
  };

  const loadGoogleLiveVoices = async () => {
    setLiveVoicesLoading(true);
    try {
      const response = await fetch("/api/speech/voices", {
        credentials: "include",
        headers: { ...(await getAuthHeaders()) },
      });
      const payload = (await response.json().catch(() => null)) as {
        voices?: GoogleVoiceOption[];
        tones?: Array<{ id: string; label: string; hint: string }>;
        providers?: { groq?: boolean; tavus?: boolean; google?: boolean };
        message?: string;
      } | null;
      if (!response.ok) {
        throw new Error(payload?.message || "Could not load voice catalog.");
      }
      if (Array.isArray(payload?.tones) && payload.tones.length > 0) {
        setLiveTones(payload.tones);
      }
      if (payload?.providers) {
        setVoiceProviders(payload.providers);
      }
      const fetched = Array.isArray(payload?.voices) ? payload.voices : [];
      if (fetched.length === 0) {
        throw new Error("Voice service returned no voices.");
      }
      setLiveVoices(fetched);
      setLiveVoice(current => {
        const match = fetched.find(
          v =>
            v.id.toLowerCase() === current.toLowerCase() ||
            v.name.toLowerCase() === current.toLowerCase()
        );
        if (match) return match.id;
        return fetched[0].id;
      });
      return fetched;
    } catch (error) {
      setLiveError(
        error instanceof Error
          ? error.message
          : "Could not load Lexed Live chat voices."
      );
      return [] as GoogleVoiceOption[];
    } finally {
      setLiveVoicesLoading(false);
    }
  };

  const stopVoiceover = () => {
    window.speechSynthesis?.cancel();
    speechAudioRef.current?.pause();
    speechAudioRef.current = null;
    if (speechUrlRef.current) {
      URL.revokeObjectURL(speechUrlRef.current);
      speechUrlRef.current = null;
    }
    setSpeakingMessageId(null);
    setVoiceoverLoadingId(null);
  };

  const playSpokenText = async (
    rawText: string,
    options?: { messageId?: string; requireLive?: boolean }
  ) => {
    if (options?.requireLive && !liveChatRef.current) return;
    const speakable = stripMarkdownForSpeech(rawText);
    if (!speakable) return;

    const selected = liveVoices.find(
      voice =>
        voice.id.toLowerCase() === liveVoice.toLowerCase() ||
        voice.name.toLowerCase() === liveVoice.toLowerCase()
    );

    if (options?.messageId) {
      stopVoiceover();
      setVoiceoverLoadingId(options.messageId);
    }

    const speakInBrowser = async () => {
      if (!("speechSynthesis" in window)) {
        if (options?.messageId) {
          setSpeakingMessageId(null);
          setVoiceoverLoadingId(null);
        }
        return false;
      }
      window.speechSynthesis.cancel();
      let voices = window.speechSynthesis.getVoices();
      if (voices.length === 0) {
        await new Promise<void>(resolve => {
          let settled = false;
          const finish = () => {
            if (settled) return;
            settled = true;
            window.speechSynthesis.removeEventListener?.("voiceschanged", finish);
            resolve();
          };
          window.speechSynthesis.addEventListener?.("voiceschanged", finish);
          window.setTimeout(finish, 250);
        });
        voices = window.speechSynthesis.getVoices();
      }
      const utterance = new SpeechSynthesisUtterance(speakable.slice(0, 3800));
      const preferred = voices.find(voice => voice.name.toLowerCase().includes(selected?.name.toLowerCase() ?? ""))
        ?? voices.find(voice => selected?.group === "Female" ? /female|samantha|victoria|zira|karen|aria/i.test(voice.name) : /male|daniel|david|alex|george/i.test(voice.name))
        ?? voices.find(voice => voice.lang.startsWith("en"));
      if (preferred) utterance.voice = preferred;
      utterance.rate = liveTone === "Energetic" ? 1.1 : liveTone === "Calm" ? 0.94 : 1.02;
      utterance.pitch = selected?.group === "Female" ? 1.05 : 0.95;
      utterance.onend = () => {
        if (options?.messageId) setSpeakingMessageId(null);
      };
      utterance.onerror = () => {
        if (options?.messageId) setSpeakingMessageId(null);
      };
      if (options?.messageId) {
        setVoiceoverLoadingId(null);
        setSpeakingMessageId(options.messageId);
      }
      window.speechSynthesis.speak(utterance);
      return true;
    };

    try {
      const response = await fetch("/api/speech/synthesize", {
        method: "POST",
        credentials: "include",
        headers: { "content-type": "application/json", ...(await getAuthHeaders()) },
        body: JSON.stringify({
          text: speakable.slice(0, 3500),
          voice: liveVoice,
          tone: liveTone,
          provider: selected?.provider ?? "auto",
          title: options?.messageId ? `Chat Voiceover (${liveTone})` : `Live Chat (${liveTone})`,
        }),
      });
      if (!response.ok) {
        const err = (await response.json().catch(() => null)) as { message?: string } | null;
        throw new Error(err?.message || "Server voice playback is unavailable.");
      }
      const blob = await response.blob();
      if (blob.size < 64) {
        throw new Error("Empty voice audio returned.");
      }
      const url = URL.createObjectURL(blob);
      if (speechUrlRef.current) URL.revokeObjectURL(speechUrlRef.current);
      speechUrlRef.current = url;
      speechAudioRef.current?.pause();
      const audio = new Audio(url);
      speechAudioRef.current = audio;
      audio.onended = () => {
        URL.revokeObjectURL(url);
        if (speechUrlRef.current === url) speechUrlRef.current = null;
        if (options?.messageId) setSpeakingMessageId(null);
      };
      audio.onerror = () => {
        void speakInBrowser().then(ok => {
          if (!ok && options?.messageId) setSpeakingMessageId(null);
        });
      };
      if (options?.messageId) {
        setVoiceoverLoadingId(null);
        setSpeakingMessageId(options.messageId);
      }
      await audio.play();
    } catch {
      const started = !options?.requireLive || liveChatRef.current
        ? await speakInBrowser().catch(() => false)
        : false;
      if (!started && options?.messageId) {
        setVoiceoverLoadingId(null);
        setSpeakingMessageId(null);
        toast.error("Voice playback is unavailable right now.");
      }
    }
  };

  const speakLive = async (text: string) => {
    await playSpokenText(text, { requireLive: true });
  };

  const toggleMessageVoiceover = async (message: Message) => {
    if (!user) {
      toast.info("Sign in to use Voiceover.");
      startLogin();
      return;
    }
    if (speakingMessageId === message.id || voiceoverLoadingId === message.id) {
      stopVoiceover();
      return;
    }
    await playSpokenText(message.content, { messageId: message.id });
  };

  const stopTavusAvatar = async (sessionId?: string) => {
    const id = sessionId ?? tavusSession?.conversationId;
    setTavusSession(null);
    if (!id) return;
    await fetch("/api/live/tavus/end", {
      method: "POST",
      credentials: "include",
      headers: { "content-type": "application/json", ...(await getAuthHeaders()) },
      body: JSON.stringify({ conversationId: id }),
    }).catch(() => undefined);
  };

  const startTavusAvatar = async () => {
    if (tavusLoading) return;
    if (tavusSession) {
      await stopTavusAvatar(tavusSession.conversationId);
      return;
    }
    setTavusLoading(true);
    setLiveError("");
    try {
      const recentSummary = activeConversation.messages
        .slice(-6)
        .map(m => `${m.role === "user" ? "User" : "Lexed"}: ${m.content.slice(0, 180)}`)
        .join("\n");
      const selected = liveVoices.find(v => v.id === liveVoice && v.id.startsWith("tavus-replica-"));
      const res = await fetch("/api/live/tavus/session", {
        method: "POST",
        credentials: "include",
        headers: { "content-type": "application/json", ...(await getAuthHeaders()) },
        body: JSON.stringify({
          replicaId: selected?.id,
          tone: liveTone,
          chatTopic: activeConversation.title,
          recentSummary,
        }),
      });
      const payload = (await res.json().catch(() => null)) as {
        conversationId?: string;
        conversationUrl?: string;
        replicaName?: string;
        message?: string;
      } | null;
      if (!res.ok || !payload?.conversationUrl) {
        throw new Error(payload?.message || "Could not start live video avatar.");
      }
      setTavusSession({
        conversationId: payload.conversationId ?? "",
        conversationUrl: payload.conversationUrl,
        replicaName: payload.replicaName ?? "Lexed Live Avatar",
      });
    } catch (error) {
      setLiveError(error instanceof Error ? error.message : "Could not start live video avatar.");
    } finally {
      setTavusLoading(false);
    }
  };

  const toggleWhisperMic = async () => {
    if (micRecording && mediaRecorderRef.current) {
      mediaRecorderRef.current.stop();
      setMicRecording(false);
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      recordedChunksRef.current = [];
      const recorder = new MediaRecorder(stream);
      recorder.ondataavailable = e => {
        if (e.data.size > 0) recordedChunksRef.current.push(e.data);
      };
      recorder.onstop = async () => {
        stream.getTracks().forEach(t => t.stop());
        const blob = new Blob(recordedChunksRef.current, { type: recorder.mimeType || "audio/webm" });
        if (blob.size < 250) return;
        const reader = new FileReader();
        reader.onloadend = async () => {
          const dataUrl = typeof reader.result === "string" ? reader.result : "";
          if (!dataUrl) return;
          try {
            const res = await fetch("/api/speech/transcribe", {
              method: "POST",
              credentials: "include",
              headers: { "content-type": "application/json", ...(await getAuthHeaders()) },
              body: JSON.stringify({ audioBase64: dataUrl, mimeType: blob.type || "audio/webm" }),
            });
            const data = (await res.json().catch(() => null)) as { text?: string; message?: string } | null;
            if (!res.ok) throw new Error(data?.message || "Transcription failed.");
            if (data?.text?.trim()) {
              const spoken = data.text.trim();
              if (activeTool === "image" || activeTool === "video") {
                setMediaStudioPrompt(spoken);
              }
              void handleSend(spoken);
            }
          } catch (err) {
            setLiveError(err instanceof Error ? err.message : "Voice transcription failed.");
          }
        };
        reader.readAsDataURL(blob);
      };
      mediaRecorderRef.current = recorder;
      recorder.start();
      setMicRecording(true);
    } catch (error) {
      setLiveError(error instanceof Error ? error.message : "Could not access microphone for voice transcription.");
    }
  };

  const stopLiveChat = () => {
    liveChatRef.current = false;
    liveVisionClientRef.current?.disconnect();
    liveVisionClientRef.current = null;
    setLiveVideoSource("none");
    setLiveVideoStream(null);
    recognitionRef.current?.abort?.();
    recognitionRef.current = null;
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== "inactive") {
      mediaRecorderRef.current.stop();
    }
    mediaRecorderRef.current = null;
    setMicRecording(false);
    void stopTavusAvatar();
    window.speechSynthesis?.cancel();
    speechAudioRef.current?.pause();
    speechAudioRef.current = null;
    if (speechUrlRef.current) URL.revokeObjectURL(speechUrlRef.current);
    speechUrlRef.current = null;
    setLiveListening(false);
    setLiveInfoOpen(false);
    setLiveCaptionsOpen(false);
    setLiveInputOpen(false);
    setLiveChat(false);
  };

  const connectLiveVisionSocket = (overrideVoice?: { voiceId: string; voiceTone: string }) => {
    const convId = activeConversationIdRef.current;
    const crossMem = conversations
      .filter(c => c.id !== convId && c.messages.length > 0)
      .slice(0, 5)
      .map(c => {
        const last = [...c.messages].reverse().find(m => m.content.trim());
        return last ? `${c.title}: ${last.content.slice(0, 120)}` : c.title;
      })
      .join("\n");

    liveVisionClientRef.current?.disconnect();
    const client = new LexedLiveVisionClient({
      onStatus: text => setStreamStatus(text),
      onInputTranscript: (text, finished) => {
        if (!finished || !text.trim()) return;
        appendMessageToConversation(activeConversationIdRef.current, {
          id: crypto.randomUUID(),
          role: "user",
          content: text.trim(),
        });
      },
      onOutputTranscript: (text, finished) => {
        if (!finished || !text.trim()) return;
        appendMessageToConversation(activeConversationIdRef.current, {
          id: crypto.randomUUID(),
          role: "assistant",
          content: text.trim(),
          meta: `Live Voice · ${overrideVoice?.voiceTone ?? liveTone}`,
        });
      },
      onUsage: () => {
        void snapshotQuery.refetch();
      },
      onVideoStreamChange: (source, stream) => {
        setLiveVideoSource(source);
        setLiveVideoStream(stream);
      },
      onError: (_code, message) => {
        if (message) setLiveError(message);
      },
    });
    liveVisionClientRef.current = client;
    client.connect({
      voiceId: overrideVoice?.voiceId ?? liveVoice,
      voiceTone: overrideVoice?.voiceTone ?? liveTone,
      skillId: activeSkill?.id,
      skillSlug: activeSkill?.slug,
      crossChatMemory: crossMem,
    });
    return client;
  };

  const toggleLiveVideoFeed = async (kind: "camera" | "screen") => {
    if (!user) {
      toast.info("Sign in to share camera or screen with Lexed Live.");
      startLogin();
      return;
    }
    const client = liveVisionClientRef.current ?? connectLiveVisionSocket();
    if (liveVideoSource === kind) {
      client.stopVideoFeed();
      setLiveVideoSource("none");
      setLiveVideoStream(null);
      return;
    }
    try {
      setLiveError("");
      await client.startVideoFeed(kind);
    } catch (err) {
      setLiveError(err instanceof Error ? err.message : `Could not start ${kind} sharing.`);
    }
  };

  const rotateLiveVoice = () => {
    const next = getNextRotatedVoice(liveVoice);
    setLiveVoice(next.id);
    setLiveTone(next.toneStyle);
    if (user) {
      updateUserSettingsMutation.mutate({ voiceId: next.id, voiceTone: next.toneStyle });
    }
    if (liveChatRef.current) {
      connectLiveVisionSocket({ voiceId: next.id, voiceTone: next.toneStyle });
    }
    toast.info(`Voice switched to ${next.name} (${next.tone})`);
  };

  const activateLiveChatSession = async () => {
    liveChatRef.current = true;
    setLiveError("");
    setLiveInfoOpen(false);
    setLiveCaptionsOpen(false);
    setLiveInputOpen(false);
    setLiveChat(true);
    setLiveListening(false);

    void loadGoogleLiveVoices();
    const client = connectLiveVisionSocket();

    try {
      await client.startMicrophone();
      setLiveListening(true);
    } catch {
      const SpeechRecognition = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
      if (!SpeechRecognition) return;
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        stream.getTracks().forEach(track => track.stop());
        if (!liveChatRef.current) return;
        const recognition = new SpeechRecognition();
        recognition.continuous = true;
        recognition.interimResults = false;
        recognition.lang = "en-US";
        recognition.onresult = (event: any) => {
          for (let index = event.resultIndex; index < event.results.length; index += 1) {
            if (event.results[index].isFinal) void handleSend(event.results[index][0].transcript);
          }
        };
        recognition.onerror = (event: any) => {
          if (event.error !== "aborted" && event.error !== "no-speech") setLiveError(`Microphone notice: ${event.error}`);
        };
        recognition.onend = () => {
          if (liveChatRef.current) {
            try { recognition.start(); } catch { /* browser may still be stopping */ }
          }
        };
        recognitionRef.current = recognition;
        setLiveListening(true);
        recognition.start();
      } catch {
        setLiveListening(false);
      }
    }
  };

  const startLiveChat = async () => {
    if (!user) {
      toast.info("Sign in to use Live Voice & Camera.");
      startLogin();
      return;
    }
    if (liveChat) {
      stopLiveChat();
      return;
    }
    if (!guardFeatureSwitch("live")) return;
    await activateLiveChatSession();
  };

  const stopActiveRequest = () => {
    if (activeAbortControllerRef.current) activeAbortControllerRef.current.abort(new DOMException("Stopped by the user.", "AbortError"));
    else finishTaskClock();
  };

  const handleSend = async (spokenPrompt?: string) => {
    const rawPrompt = spokenPrompt ?? composer;
    const outgoing = resolveOutgoingFeature({
      rawPrompt,
      activeTool,
      agentMode,
      liveChat,
      lockedFeature: activeConversationFeature,
    });
    const prompt = outgoing.prompt;

    const switchCheck = checkFeatureSwitch(activeConversationFeature, outgoing.targetFeature);
    if (!switchCheck.allowed) {
      setPendingFeatureSwitch({
        currentFeature: switchCheck.currentFeature,
        targetFeature: outgoing.targetFeature,
        reason: switchCheck.reason,
        pendingPrompt: prompt,
      });
      return;
    }

    if (
      !guardProAccess({
        modelName: model,
        feature: outgoing.targetFeature,
      })
    ) {
      return;
    }

    if (outgoing.viaCommand === "agent") {
      setAgentMode(true);
      setActiveTool(current => current === "canvas" ? current : null);
      if (!prompt) setComposer("");
    } else if (outgoing.viaCommand === "code") {
      setAgentMode(false);
      setActiveTool("code");
      if (!prompt) setComposer("");
    }
    const currentAttachments = spokenPrompt ? [] : attachments;
    if ((!prompt && currentAttachments.length === 0) || isThinking) return;
    const conversationId = activeConversationId;
    if (outgoing.targetFeature !== "chat" && outgoing.targetFeature !== "live") {
      lockConversationFeature(conversationId, outgoing.targetFeature);
    }
    setComposer("");
    if (!spokenPrompt && currentAttachments.length > 0) {
      setAttachments([]);
    }
    const topicLabel =
      prompt ||
      currentAttachments.map(att => att.name).join(", ") ||
      "attached files";
    beginTaskClock(topicLabel, {
      tool: outgoing.targetFeature === "code" ? "code" : activeTool,
      agentMode: outgoing.targetFeature === "agent",
      liveChat: liveChatRef.current,
    });
    appendMessageToConversation(conversationId, {
      id: crypto.randomUUID(),
      role: "user",
      content: prompt,
      ...(currentAttachments.length
        ? {
            attachments: currentAttachments.map(({ id, name, mimeType, size, kind, previewUrl }) => ({
              id,
              name,
              mimeType,
              size,
              kind,
              previewUrl,
            })),
          }
        : {}),
    });

    const rememberMatch = prompt.match(/^(?:remember|save to memory)\s+(?:that\s+)?(.+)$/i);
    if (rememberMatch) {
      try {
        await saveMemoryMutation.mutateAsync({ content: rememberMatch[1].trim() });
        const elapsed = finishTaskClock();
        appendMessage({ id: crypto.randomUUID(), role: "assistant", content: "I’ll remember that for future chats.", meta: "Persistent memory", durationMs: elapsed });
      } catch (error) {
        const elapsed = finishTaskClock();
        appendMessage({ id: crypto.randomUUID(), role: "assistant", content: error instanceof Error ? error.message : "I could not save that memory.", meta: "Memory unavailable", durationMs: elapsed });
      }
      return;
    }

    if (outgoing.targetFeature === "agent") {
      setActiveTool(current => current === "canvas" ? current : null);
      const assistantId = crypto.randomUUID();
      const canvasAgent = activeTool === "canvas" && Boolean(activeCanvasMessage) && canvasCodeRef.current.trim().length > 40;
      const initialVmHtml = canvasAgent ? canvasCodeRef.current : null;
      canvasFrameLoadedRef.current = false;
      canvasFrameReadyRef.current = false;
      setActiveVmMessageId(assistantId);
      setVmActiveKeys([]);
      setVmCursor(null);
      setPendingTakeover(null);
      appendMessageToConversation(conversationId, {
        id: assistantId,
        role: "assistant",
        content: "",
        meta: `Agent Mode · ${model}`,
        agentMode: true,
        agentSteps: [],
        vmHtml: initialVmHtml,
      });
      try {
        const result = await streamChatTurn(conversationId, assistantId, {
          prompt: prompt || "Analyze the attached files and respond.",
          history: activeConversation.messages.slice(-12).map(message => ({ role: message.role, content: message.content })),
          attachments: currentAttachments,
          agentMode: true,
          canvasAgent,
        });
        const elapsed = finishTaskClock();
        updateConversationMessage(conversationId, assistantId, message => ({
          ...message,
          durationMs: elapsed,
          thinkingTopic: activeTaskTopicRef.current,
          thinkingTrace: thinkingTraceRef.current.length ? [...thinkingTraceRef.current] : undefined,
        }));
        if (activeConversationIdRef.current === conversationId) {
          speakLive(result.text);
          void snapshotQuery.refetch();
        }
      } catch (error) {
        const stopped = error instanceof Error && error.name === "AbortError";
        const elapsed = finishTaskClock();
        updateConversationMessage(conversationId, assistantId, message => ({
          ...message,
          meta: stopped ? "Stopped" : "Agent Mode paused",
          continuable: false,
          durationMs: elapsed,
          thinkingTopic: activeTaskTopicRef.current,
          thinkingTrace: thinkingTraceRef.current.length ? [...thinkingTraceRef.current] : undefined,
          agentSteps: stopped ? (message.agentSteps ?? []).map(step => step.status === "running" ? { ...step, status: "error", text: "Stopped by user" } : step) : message.agentSteps,
        }));
        if (!stopped) appendMessageToConversation(conversationId, { id: crypto.randomUUID(), role: "assistant", content: error instanceof Error ? error.message : "Agent Mode could not complete that turn. Try again.", meta: "Turn paused", durationMs: elapsed, thinkingTopic: activeTaskTopicRef.current });
      } finally {
        setVmActiveKeys([]);
        setVmCursor(null);
        setPendingTakeover(null);
      }
      return;
    }

    if (outgoing.targetFeature === "code") {
      await runLexedCode(conversationId, prompt, { attachments: currentAttachments });
      return;
    }

    if (outgoing.targetFeature === "research") {
      await runResearch(prompt, currentAttachments);
      return;
    }

    if (outgoing.targetFeature === "canvas") {
      await generateCanvas(prompt, currentAttachments);
      return;
    }

    if (outgoing.targetFeature === "image" || outgoing.targetFeature === "video") {
      setActiveTool(outgoing.targetFeature);
      await runMedia(prompt || topicLabel, outgoing.targetFeature, conversationId);
      return;
    }

    const assistantId = crypto.randomUUID();
    appendMessageToConversation(conversationId, { id: assistantId, role: "assistant", content: "", meta: `${model} · ${thinking}`, continuable: false });
    try {
      const result = await streamChatTurn(conversationId, assistantId, {
        prompt: prompt || "Review and explain the attached files.",
        history: activeConversation.messages.slice(-12).map(message => ({ role: message.role, content: message.content })),
        attachments: currentAttachments,
      });
      const elapsed = finishTaskClock();
      updateConversationMessage(conversationId, assistantId, message => ({
        ...message,
        durationMs: elapsed,
        thinkingTopic: activeTaskTopicRef.current,
        thinkingTrace: thinkingTraceRef.current.length ? [...thinkingTraceRef.current] : undefined,
      }));
      if (activeConversationIdRef.current === conversationId) {
        speakLive(result.text);
        void snapshotQuery.refetch();
      }
    } catch (error) {
      const elapsed = finishTaskClock();
      updateConversationMessage(conversationId, assistantId, message => ({
        ...message,
        meta: "Turn paused",
        durationMs: elapsed,
        thinkingTopic: activeTaskTopicRef.current,
        thinkingTrace: thinkingTraceRef.current.length ? [...thinkingTraceRef.current] : undefined,
      }));
      appendMessageToConversation(conversationId, { id: crypto.randomUUID(), role: "assistant", content: error instanceof Error ? error.message : "Lexed could not complete that turn. Try again.", meta: "Turn paused", durationMs: elapsed, thinkingTopic: activeTaskTopicRef.current });
    }
  };

  const runMedia = async (
    prompt: string,
    kind: "image" | "video",
    conversationId = activeConversationId,
    options?: {
      aspectRatio?: MediaAspectRatio;
      format?: VideoFormat;
      style?: ImageStylePreset;
      referenceImage?: StudioReferenceImage | null;
    }
  ) => {
    const cleanPrompt = prompt.trim();
    if (!cleanPrompt) return;
    const aspectRatio = options?.aspectRatio ?? mediaAspectRatio;
    const format = options?.format ?? mediaFormat;
    const style = options?.style ?? mediaStyle;
    const referenceImage = options?.referenceImage !== undefined ? options.referenceImage : mediaRefImage;

    setMediaStudioPrompt(cleanPrompt);
    setMediaUrl(prev => {
      if (prev && prev.startsWith("blob:")) URL.revokeObjectURL(prev);
      return null;
    });
    setMediaError("");
    setMediaResultKind(kind);
    setMediaResultMime(undefined);
    setMediaResultSummary(undefined);
    setMediaResultProvider(undefined);
    setMediaStoryboardShots(undefined);
    setMediaPipelineSteps(buildInitialMediaPipelineSteps(kind, format));
    setMediaStartedAt(Date.now());
    setMediaElapsed(0);
    setMediaProgress(10);
    setMediaRunning(true);
    setStreamStatus(
      kind === "video" ? "Starting Galaxe 1 pipeline…" : "Starting Lexed Studio pipeline…"
    );

    const requestPayload = {
      prompt: cleanPrompt,
      kind,
      aspectRatio,
      format,
      style,
      referenceImage: referenceImage
        ? { mimeType: referenceImage.mimeType, data: referenceImage.data }
        : null,
    };

    const upsertPipelineStep = (nextStep: MediaPipelineStep) => {
      setMediaPipelineSteps(prev => {
        const list = prev.length ? [...prev] : buildInitialMediaPipelineSteps(kind, format);
        const idx = list.findIndex(item => item.id === nextStep.id);
        if (idx >= 0) {
          list[idx] = nextStep;
        } else {
          list.push(nextStep);
        }
        const total = Math.max(1, list.length);
        const doneCount = list.filter(
          item =>
            item.status === "done" || item.status === "fallback" || item.status === "skipped"
        ).length;
        const activeBonus = list.some(item => item.status === "active") ? 0.45 : 0;
        setMediaProgress(Math.min(96, Math.max(10, Math.round(((doneCount + activeBonus) / total) * 100))));
        return list;
      });
      if (nextStep.status === "active" || nextStep.status === "fallback") {
        setStreamStatus(`${nextStep.provider}: ${nextStep.label}`);
      }
    };

    const finalizeMediaSuccess = async (payload: {
      url?: string;
      mimeType?: string;
      provider?: string;
      kind?: string;
      plan?: MotionVideoPlan;
      summary?: string;
      steps?: MediaPipelineStep[];
      storyboard?: { shots?: Array<{ visualPrompt: string; cameraMove: string }> };
    }) => {
      let finalUrl = payload.url ?? "";
      let mediaSummary = payload.summary;
      if (kind === "video" && payload.kind === "motion-plan" && payload.plan) {
        setStreamStatus("Rendering Lexed Reel frames…");
        finalUrl = await renderMotionVideoBlob(payload.plan, pct => {
          setMediaProgress(Math.max(20, pct));
        });
        mediaSummary = payload.plan.summary || payload.plan.title;
      }
      if (!finalUrl) throw new Error("The media pipeline returned no playable asset.");
      if (Array.isArray(payload.steps) && payload.steps.length > 0) {
        setMediaPipelineSteps(payload.steps);
      }
      setMediaUrl(finalUrl);
      setMediaResultKind(kind);
      setMediaResultMime(payload.mimeType);
      setMediaResultSummary(mediaSummary);
      setMediaResultProvider(payload.provider);
      setMediaStoryboardShots(
        Array.isArray(payload.storyboard?.shots) ? payload.storyboard?.shots : undefined
      );
      setMediaProgress(100);
      const elapsed = finishTaskClock();
      appendMessageToConversation(conversationId, {
        id: crypto.randomUUID(),
        role: "assistant",
        content:
          mediaSummary ||
          (kind === "image" ? "Image generation completed." : "Galaxe 1 reel generated."),
        meta: payload.provider || (kind === "video" ? "Galaxe 1 · Lexed Reel" : "Lexed Studio"),
        durationMs: elapsed,
        thinkingTopic: activeTaskTopicRef.current,
        thinkingTrace: thinkingTraceRef.current.length ? [...thinkingTraceRef.current] : undefined,
        mediaUrl: finalUrl,
        mediaKind: kind,
        mediaSummary,
      });
      void snapshotQuery.refetch();
    };

    try {
      const response = await fetch("/api/media/stream", {
        method: "POST",
        credentials: "include",
        headers: { "content-type": "application/json", ...(await getAuthHeaders()) },
        body: JSON.stringify(requestPayload),
      });

      const contentType = response.headers.get("content-type") || "";
      if (!response.ok) {
        const errPayload = (await response.json().catch(() => null)) as {
          code?: string;
          message?: string;
        } | null;
        handleServerAccessRejection(response.status, errPayload);
        throw new Error(
          errPayload?.message ||
            `${kind === "image" ? "Image" : "Galaxe 1 reel"} generation failed.`
        );
      }

      if (contentType.includes("text/event-stream") && response.body) {
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        let completed = false;

        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const frames = buffer.split("\n\n");
          buffer = frames.pop() ?? "";
          for (const frame of frames) {
            const dataLines = frame
              .split("\n")
              .filter(line => line.startsWith("data:"))
              .map(line => line.slice(5).trim());
            if (!dataLines.length) continue;
            const jsonText = dataLines.join("\n");
            if (!jsonText) continue;
            let event: Record<string, unknown>;
            try {
              event = JSON.parse(jsonText) as Record<string, unknown>;
            } catch {
              continue;
            }
            if (event.type === "step" && event.step && typeof event.step === "object") {
              upsertPipelineStep(event.step as MediaPipelineStep);
            } else if (event.type === "complete") {
              completed = true;
              await finalizeMediaSuccess(
                event as Parameters<typeof finalizeMediaSuccess>[0]
              );
            } else if (event.type === "error") {
              throw new Error(
                typeof event.message === "string"
                  ? event.message
                  : `${kind === "image" ? "Image" : "Galaxe 1 reel"} generation failed.`
              );
            }
          }
        }
        if (!completed) {
          throw new Error("The media stream ended before returning an asset.");
        }
      } else {
        const fallbackJson = (await response.json().catch(() => null)) as Parameters<
          typeof finalizeMediaSuccess
        >[0] | null;
        if (!fallbackJson) {
          throw new Error(`${kind === "image" ? "Image" : "Galaxe 1 reel"} generation failed.`);
        }
        await finalizeMediaSuccess(fallbackJson);
      }
    } catch (error) {
      finishTaskClock();
      setMediaError(
        error instanceof Error ? error.message : "Media generation failed. Try again."
      );
      void snapshotQuery.refetch();
    } finally {
      setMediaRunning(false);
      setMediaStartedAt(null);
    }
  };

  const generateCanvas = async (instruction = canvasPrompt, attachedFiles?: LexedAttachment[]) => {
    const request = instruction.trim();
    if ((!request && !attachedFiles?.length) || canvasGenerating) return;
    if (!guardFeatureSwitch("canvas", { pendingPrompt: request })) return;
    const conversationId = activeConversationId;
    lockConversationFeature(conversationId, "canvas");
    const messageId = crypto.randomUUID();
    setCanvasGenerating(true);
    if (!taskStartedAtRef.current) beginTaskClock(request || "Canvas build", { tool: "canvas" });
    appendMessageToConversation(conversationId, { id: messageId, role: "assistant", content: "", meta: "Canvas artifact", context: "canvas", continuable: false });
    try {
      await streamChatTurn(conversationId, messageId, {
        prompt: `Build or update a self-contained interactive HTML5 web deliverable (such as a widescreen slideshow presentation, executive deck, website, report, dashboard, or interactive experience — matching the user's request and context verbatim): ${request || "Implement the attached file/mockup."} Return ONLY complete, directly runnable HTML5 with inline CSS and JavaScript, no Markdown fences or explanation.`,
        history: activeConversation.messages.slice(-12).map(message => ({ role: message.role, content: message.content })),
        attachments: attachedFiles,
        canvas: true,
      });
      const elapsed = finishTaskClock();
      updateConversationMessage(conversationId, messageId, message => ({
        ...message,
        durationMs: elapsed,
        thinkingTopic: activeTaskTopicRef.current,
        thinkingTrace: thinkingTraceRef.current.length ? [...thinkingTraceRef.current] : undefined,
      }));
      setCanvasPrompt("");
      if (activeConversationIdRef.current === conversationId) {
        setActiveTool("canvas");
        void snapshotQuery.refetch();
      }
    } catch (error) {
      const elapsed = finishTaskClock();
      setCanvasPrompt(request);
      updateConversationMessage(conversationId, messageId, message => ({
        ...message,
        meta: "Canvas generation paused",
        durationMs: elapsed,
        thinkingTopic: activeTaskTopicRef.current,
        thinkingTrace: thinkingTraceRef.current.length ? [...thinkingTraceRef.current] : undefined,
      }));
      appendMessageToConversation(conversationId, { id: crypto.randomUUID(), role: "assistant", content: error instanceof Error ? error.message : "Canvas generation failed. Try again.", meta: "Turn paused", durationMs: elapsed, thinkingTopic: activeTaskTopicRef.current });
    } finally {
      setCanvasGenerating(false);
    }
  };

  const runResearch = async (prompt: string, attachedFiles?: LexedAttachment[]) => {
    setResearchStages([]);
    setResearchQueries([]);
    setResearchSources([]);
    setShowResearchSources(false);
    setResearchVerification("");
    setResearchError("");
    setStreamStatus("");
    try {
      const response = await fetch("/api/research/stream", {
        method: "POST",
        credentials: "include",
        headers: { "content-type": "application/json", accept: "text/event-stream", ...(await getAuthHeaders()) },
        body: JSON.stringify({
          prompt: prompt || "Analyze and verify the claims in the attached files.",
          model,
          thinking,
          ...(attachedFiles?.length
            ? { attachments: serializeAttachmentsForApi(attachedFiles) }
            : {}),
        }),
      });
      if (!response.ok) {
        const body = await response.json().catch(() => null) as { code?: string; message?: string } | null;
        handleServerAccessRejection(response.status, body);
        throw new Error(body?.message || "Deep Research could not start.");
      }
      if (!response.body) throw new Error("Deep Research returned no event stream.");
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      while (true) {
        const { value, done } = await reader.read();
        buffer += decoder.decode(value || new Uint8Array(), { stream: !done });
        const frames = buffer.split("\n\n");
        buffer = frames.pop() || "";
        for (const frame of frames) {
          const line = frame.split("\n").find(item => item.startsWith("data: "));
          if (!line) continue;
          const event = JSON.parse(line.slice(6)) as { type: string; [key: string]: unknown };
          if (event.type === "status") {
            setStreamStatus(String(event.text || ""));
          } else if (event.type === "stage") {
            setResearchStages(items => [...items.filter(item => item.stage !== event.stage), { stage: Number(event.stage), label: String(event.label), status: event.status as ResearchStage["status"] }].sort((a, b) => a.stage - b.stage));
          } else if (event.type === "query") {
            setResearchQueries(items => items.includes(String(event.query)) ? items : [...items, String(event.query)]);
          } else if (event.type === "source") {
            const incoming = event.source as ResearchSource;
            const status = (event.status as ResearchSource["status"]) || "complete";
            setShowResearchSources(true);
            setResearchSources(items => {
              const existing = items.find(item => item.url === incoming.url);
              const next: ResearchSource = {
                ...existing,
                ...incoming,
                citation: incoming.citation || existing?.citation || 0,
                status,
              };
              return [...items.filter(item => item.url !== incoming.url), next].sort((a, b) => {
                if (a.citation && b.citation) return a.citation - b.citation;
                if (a.citation) return -1;
                if (b.citation) return 1;
                return 0;
              });
            });
          } else if (event.type === "verification") {
            setResearchVerification(String(event.detail));
          } else if (event.type === "error") {
            throw new Error(String(event.message));
          } else if (event.type === "result") {
            const sources = ((event.sources as ResearchSource[]) || []).map(s => ({
              ...s,
              status: "complete" as const,
            }));
            setResearchSources(sources);
            const elapsed = finishTaskClock();
            appendMessage({
              id: crypto.randomUUID(),
              role: "assistant",
              content: String(event.report),
              meta: `Deep Research · ${thinking} · ${sources.length} verified source${sources.length === 1 ? "" : "s"}`,
              durationMs: elapsed,
              thinkingTopic: activeTaskTopicRef.current,
              thinkingTrace: thinkingTraceRef.current.length ? [...thinkingTraceRef.current] : undefined,
            });
            snapshotQuery.refetch();
          }
        }
        if (done) break;
      }
    } catch (error) {
      finishTaskClock();
      setResearchError(error instanceof Error ? error.message : "Deep Research could not complete.");
    }
  };

  const runLexedCode = async (
    conversationId: string,
    prompt: string,
    options?: {
      existingFiles?: LexedCodeFile[];
      projectTitle?: string;
      mcpOnly?: boolean;
      attachments?: LexedAttachment[];
    }
  ) => {
    const existingProjectFiles =
      options?.existingFiles ??
      (ideMessageId && activeConversation.messages.some(m => m.id === ideMessageId) && ideFiles.length > 0
        ? ideFiles
        : undefined);
    const existingProjectTitle = options?.projectTitle ?? (existingProjectFiles ? ideTitle : undefined);
    const glbContext = (options?.attachments ?? [])
      .filter(att => att.kind === "glb" && att.textContent)
      .map(att => att.textContent)
      .join("\n\n");
    const assistantId = crypto.randomUUID();
    const initialSwarm: LexedCodeSwarmState = {
      projectTitle: existingProjectTitle || (options?.mcpOnly ? "Lexed Code · MCP Connectivity" : "Lexed Code Swarm"),
      phase: 0,
      phaseLabel: "Phase 0 · MCP Validation & Architect",
      phaseDetail: existingProjectFiles
        ? "Indexing current project files and planning surgical updates…"
        : "Validating MCP connectors and indexing project grounding…",
      groundings: [],
      taskBoard: [],
      files: existingProjectFiles ?? [],
      complete: false,
    };

    appendMessageToConversation(conversationId, {
      id: assistantId,
      role: "assistant",
      content: "",
      meta: `Lexed Code · ${thinking}`,
      swarm: initialSwarm,
    });

    const controller = new AbortController();
    activeAbortControllerRef.current = controller;
    setStreamStatus("");

    const updateSwarm = (updater: (current: LexedCodeSwarmState) => LexedCodeSwarmState) => {
      updateConversationMessage(conversationId, assistantId, message => ({
        ...message,
        swarm: updater(message.swarm ?? initialSwarm),
      }));
    };

    try {
      const response = await fetch("/api/code/stream", {
        method: "POST",
        credentials: "include",
        headers: {
          "content-type": "application/json",
          accept: "text/event-stream",
          ...(await getAuthHeaders()),
        },
        body: JSON.stringify({
          prompt,
          thinking,
          ...(options?.mcpOnly ? { mcpOnly: true } : {}),
          ...(existingProjectTitle ? { projectTitle: existingProjectTitle } : {}),
          ...(existingProjectFiles?.length
            ? {
                existingFiles: existingProjectFiles.map(file => ({
                  path: file.path,
                  content: file.content,
                  language: file.language,
                })),
              }
            : {}),
          ...(glbContext ? { glbManifest: glbContext } : {}),
          ...(options?.attachments?.length
            ? { attachments: serializeAttachmentsForApi(options.attachments) }
            : {}),
          history: activeConversation.messages.slice(-10).map(item => ({
            role: item.role,
            content: item.content,
          })),
        }),
        signal: controller.signal,
      });

      if (!response.ok) {
        const body = (await response.json().catch(() => null)) as {
          code?: string;
          message?: string;
          refunded?: boolean;
        } | null;
        handleServerAccessRejection(response.status, body);
        updateSwarm(current => ({
          ...current,
          error: body?.message || "Lexed Code could not start this build.",
          refunded: Boolean(body?.refunded),
        }));
        void snapshotQuery.refetch();
        return;
      }

      if (!response.body) {
        throw new Error("Lexed Code returned no event stream.");
      }

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";

      const handleEvent = (event: LexedCodeSwarmEvent) => {
        if (event.type === "phase") {
          setStreamStatus(event.label);
          updateSwarm(current => ({
            ...current,
            phase: event.phase,
            phaseLabel: event.label,
            phaseDetail: event.detail,
          }));
        } else if (event.type === "grounding") {
          updateSwarm(current => ({
            ...current,
            groundings: [
              ...current.groundings,
              { source: event.source, summary: event.summary },
            ],
          }));
        } else if (event.type === "mcp_status") {
          setStreamStatus(event.summary);
          updateSwarm(current => ({
            ...current,
            mcpServers: event.servers,
          }));
        } else if (event.type === "mcp_result") {
          setStreamStatus(event.summary);
          updateSwarm(current => ({
            ...current,
            mcpRuns: event.runs,
          }));
        } else if (event.type === "command_update") {
          setStreamStatus(
            `${event.command.command} (${event.command.status === "error" ? "error" : event.command.status === "success" ? "passed" : "running"})`
          );
          updateSwarm(current => {
            const existing = current.commands ?? [];
            const idx = existing.findIndex(item => item.id === event.command.id);
            const nextCommands =
              idx >= 0
                ? existing.map(item => (item.id === event.command.id ? event.command : item))
                : [...existing, event.command];
            return {
              ...current,
              commands: nextCommands,
            };
          });
        } else if (event.type === "contract") {
          updateSwarm(current => ({
            ...current,
            projectTitle: event.projectTitle,
            developmentPlan: event.developmentPlan,
            subagentCount: event.subagentCount,
            taskBoard: event.taskBoard,
            interfaceContract: event.interfaceContract,
          }));
        } else if (event.type === "task_update") {
          updateSwarm(current => ({
            ...current,
            taskBoard: current.taskBoard.map(task =>
              task.id === event.task.id ? event.task : task
            ),
          }));
        } else if (event.type === "file_ready") {
          updateSwarm(current => ({
            ...current,
            files: [
              ...current.files.filter(f => f.path !== event.file.path),
              event.file,
            ],
          }));
        } else if (event.type === "tests") {
          updateSwarm(current => ({
            ...current,
            tests: {
              status: event.status,
              passed: event.passed,
              failed: event.failed,
              total: event.total,
              message: event.message,
              cases: event.cases,
              patchedFiles: event.patchedFiles,
            },
          }));
        } else if (event.type === "complete") {
          const clientElapsed = taskStartedAtRef.current ? Date.now() - taskStartedAtRef.current : 0;
          const totalDurationMs = event.durationMs ?? clientElapsed;
          updateSwarm(current => ({
            ...current,
            projectTitle: event.projectTitle,
            files: event.files,
            taskBoard: event.taskBoard,
            complete: true,
            durationMs: totalDurationMs,
          }));
          updateConversationMessage(conversationId, assistantId, message => ({
            ...message,
            content: event.summary,
            meta: `Lexed Code · ${event.files.length} files`,
            durationMs: totalDurationMs,
            thinkingTopic: activeTaskTopicRef.current,
            thinkingTrace: thinkingTraceRef.current.length ? [...thinkingTraceRef.current] : undefined,
          }));
          if (activeConversationIdRef.current === conversationId) {
            setIdeTitle(event.projectTitle);
            setIdeFiles(event.files);
            setIdeMessageId(assistantId);
            if (!event.mcpOnly) {
              setIdeDrawerOpen(true);
            }
            void snapshotQuery.refetch();
          }
        } else if (event.type === "error") {
          updateSwarm(current => ({
            ...current,
            error: event.message,
            refunded: event.refunded,
          }));
          void snapshotQuery.refetch();
        }
      };

      while (true) {
        const { value, done } = await reader.read();
        buffer += decoder.decode(value ?? new Uint8Array(), { stream: !done });
        const frames = buffer.split(/\r?\n\r?\n/);
        buffer = frames.pop() ?? "";
        for (const frame of frames) {
          const data = frame
            .split(/\r?\n/)
            .filter(line => line.startsWith("data:"))
            .map(line => line.slice(5).trimStart())
            .join("\n");
          if (!data) continue;
          const parsedEvent = JSON.parse(data) as LexedCodeSwarmEvent;
          handleEvent(parsedEvent);
        }
        if (done) break;
      }
    } catch (error) {
      const stopped = error instanceof Error && error.name === "AbortError";
      updateSwarm(current => ({
        ...current,
        error: stopped
          ? "Lexed Code build stopped by user."
          : error instanceof Error
            ? error.message
            : "Lexed Code build failed.",
        refunded: !stopped,
      }));
      void snapshotQuery.refetch();
    } finally {
      if (activeAbortControllerRef.current === controller) {
        activeAbortControllerRef.current = null;
      }
      finishTaskClock();
    }
  };

  const handleAutoFixIde = async (runtimeError: {
    message: string;
    stack: string;
    consoleLogs?: string[];
  }) => {
    if (!ideFiles.length || ideAutoFixing) return;
    setIdeAutoFixing(true);
    try {
      const response = await fetch("/api/code/autofix", {
        method: "POST",
        credentials: "include",
        headers: { "content-type": "application/json", ...(await getAuthHeaders()) },
        body: JSON.stringify({
          errorMessage: runtimeError.message,
          stack: runtimeError.stack,
          ...(runtimeError.consoleLogs?.length
            ? { consoleLogs: runtimeError.consoleLogs }
            : {}),
          files: ideFiles.map(file => ({
            path: file.path,
            content: file.content,
            language: file.language,
          })),
        }),
      });
      const body = (await response.json().catch(() => null)) as {
        explanation?: string;
        patches?: Array<{ path: string; content: string }>;
        message?: string;
      } | null;
      if (!response.ok) {
        throw new Error(body?.message || "Auto-Fix failed.");
      }
      const patches = body?.patches ?? [];
      if (patches.length > 0) {
        const patchMap = new Map(patches.map(p => [p.path, p.content]));
        const nextFiles = ideFiles.map(file =>
          patchMap.has(file.path)
            ? { ...file, content: patchMap.get(file.path)! }
            : file
        );
        setIdeFiles(nextFiles);
        if (ideMessageId) {
          updateConversationMessage(activeConversationId, ideMessageId, msg =>
            msg.swarm
              ? { ...msg, swarm: { ...msg.swarm, files: nextFiles } }
              : msg
          );
        }
        toast.success(body?.explanation || `Patched ${patches.length} file(s).`);
      } else {
        toast.info(body?.explanation || "No patches required.");
      }
    } catch (error) {
      toast.error(
        error instanceof Error
          ? error.message
          : "Auto-Fix worker could not repair the error."
      );
    } finally {
      setIdeAutoFixing(false);
    }
  };

  const syncIdeFilesToConversation = (nextFiles: LexedCodeFile[]) => {
    setIdeFiles(nextFiles);
    if (ideMessageId) {
      updateConversationMessage(activeConversationId, ideMessageId, msg =>
        msg.swarm ? { ...msg, swarm: { ...msg.swarm, files: nextFiles } } : msg
      );
    }
  };

  const handleUpdateIdeFile = (filePath: string, content: string) => {
    syncIdeFilesToConversation(
      ideFiles.map(file => (file.path === filePath ? { ...file, content } : file))
    );
  };

  const handleCreateIdeFile = (rawPath: string) => {
    const cleanPath = rawPath.trim().replace(/^\/+/, "");
    if (!cleanPath || ideFiles.some(file => file.path === cleanPath)) return;
    const lower = cleanPath.toLowerCase();
    const language = lower.endsWith(".html")
      ? "html"
      : lower.endsWith(".css")
        ? "css"
        : lower.endsWith(".json")
          ? "json"
          : lower.endsWith(".ts") || lower.endsWith(".tsx")
            ? "typescript"
            : /\.(js|mjs|jsx)$/.test(lower)
              ? "javascript"
              : "text";
    syncIdeFilesToConversation([
      ...ideFiles,
      { path: cleanPath, content: "", language },
    ]);
  };

  const handleDeleteIdeFile = (filePath: string) => {
    if (ideFiles.length <= 1) return;
    syncIdeFilesToConversation(ideFiles.filter(file => file.path !== filePath));
  };

  const handleIterateIdePrompt = async (instruction: string) => {
    const clean = instruction.trim();
    if (!clean || isThinking) return;
    setIdeDrawerOpen(false);
    setActiveTool("code");
    beginTaskClock(clean, { tool: "code" });
    appendMessageToConversation(activeConversationId, {
      id: crypto.randomUUID(),
      role: "user",
      content: clean,
    });
    await runLexedCode(activeConversationId, clean, {
      existingFiles: ideFiles,
      projectTitle: ideTitle,
    });
  };

  const onFile = async (input?: FileList | File[] | File | null) => {
    if (!input) return;
    const files =
      input instanceof File ? [input] : Array.from(input);
    if (files.length === 0) return;
    setPlusOpen(false);
    if (attachments.length >= LEXED_MAX_ATTACHMENTS) {
      toast.info(`Maximum of ${LEXED_MAX_ATTACHMENTS} attachments per message reached.`);
      return;
    }
    try {
      const result = await readSelectedFilesToAttachments(files, attachments.length);
      for (const warning of result.warnings) {
        toast.error(warning);
      }
      if (result.attachments.length > 0) {
        setAttachments(prev => [...prev, ...result.attachments].slice(0, LEXED_MAX_ATTACHMENTS));
        const glbCount = result.attachments.filter(a => a.kind === "glb").length;
        if (glbCount > 0) {
          toast.success(`3D model manifest extracted (${result.attachments.find(a => a.kind === "glb")?.name}).`);
        }
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not read selected file.");
    }
  };

  return (
    <div className="lexed-app">
      <div className="mesh mesh-one" />
      <div className="mesh mesh-two" />
      <div className="grain" />
      <header className="topbar">
        <div className="brand-lockup">
          <button
            className="mobile-menu glass-icon"
            onClick={() => setShowSidebar(value => !value)}
            aria-label="Toggle sidebar"
          >
            <Menu size={17} />
          </button>
          <div className="wordmark">
            <img
              src={LEXED_EMBLEM_URL}
              alt={activeTool === "code" ? "Lexed Code" : "Lexed"}
            />
            <span>{activeTool === "code" ? "Lexed Code" : "Lexed"}</span>
          </div>
        </div>

        <div className="header-actions">
          <button
            className={`token-pill ${owner ? "owner-token" : hasUltra ? "ultra-token" : hasPro ? "pro-token" : ""}`}
            title={
              owner
                ? "Unlimited owner tokens · Click for Usage & Packs"
                : !user
                  ? "5 free uses before signing in"
                  : snapshotQuery.data?.usage
                    ? `Daily ${snapshotQuery.data.usage.dailyPercentUsed}% used · Weekly ${snapshotQuery.data.usage.weeklyPercentUsed}% used · Click to buy 10K–1M tokens`
                    : "Usage & Token Store"
            }
            onClick={() => {
              if (!user && guestUsesRemaining <= 0) {
                setLoginOpen(true);
                return;
              }
              setUsageOpen(true);
            }}
          >
            {owner ? <InfinityIcon size={16} /> : hasPro ? <Crown size={14} /> : <Zap size={14} />}
            <span>{authLoading ? "Loading…" : balanceLabel}</span>
          </button>
          {!hasUltra && (
            <button
              type="button"
              className="upgrade-header-btn lexed-reflective-chip"
              onClick={() => openUpgradeModal()}
            >
              <Crown size={13} />
              <span>{hasPro ? "Ultra" : "Pro"}</span>
            </button>
          )}
          {owner && (
            <button
              className={`glass-icon admin-trigger ${showAdmin ? "active" : ""}`}
              onClick={() => setShowAdmin(true)}
              aria-label="Open admin vault"
            >
              <Settings2 size={17} />
            </button>
          )}
          {user ? (
            <div className="profile-wrap">
              <button className="avatar" title={user.email ?? undefined} onClick={() => setProfileOpen(value => !value)} aria-expanded={profileOpen}>
                {userPhotoUrl ? (
                  <img
                    src={userPhotoUrl}
                    alt={user.name || "User profile"}
                    referrerPolicy="no-referrer"
                    onError={() => setAvatarErrorUrl(userPhotoUrl)}
                  />
                ) : (
                  <span className="avatar-initial">{displayName.slice(0, 1).toUpperCase()}</span>
                )}
              </button>
              <AnimatePresence>
                {profileOpen && <motion.div className="profile-menu glass-panel" initial={{ opacity: 0, y: -5 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -5 }}>
                  <div className="profile-identity">
                    {userPhotoUrl ? (
                      <img
                        src={userPhotoUrl}
                        alt={user.name || "User profile"}
                        referrerPolicy="no-referrer"
                        onError={() => setAvatarErrorUrl(userPhotoUrl)}
                      />
                    ) : (
                      <span className="profile-user-mark">{displayName.slice(0, 1).toUpperCase()}</span>
                    )}
                    <span><strong>{user.name || "Lexed user"}</strong><small>{user.email}</small></span>
                  </div>
                  <button className="profile-logout" onClick={() => logoutMutation.mutateAsync().catch(() => undefined).then(async () => { await signOutFirebase(); setLocalSignedIn(false); setUtilityPanel(null); trpcUtils.auth.me.setData(undefined, null); void trpcUtils.auth.me.invalidate(); setProfileOpen(false); })} disabled={logoutMutation.isPending}><LogOut size={14} /> {logoutMutation.isPending ? "Logging out…" : "Log out"}</button>
                </motion.div>}
              </AnimatePresence>
            </div>
          ) : (
            <button className="sign-in" onClick={() => startLogin()}>
              Sign in <ArrowUp size={14} className="arrow-up" />
            </button>
          )}
        </div>
      </header>

      <div className="app-body">
        <AnimatePresence initial={false}>
          {showSidebar && (
            <motion.aside
              initial={{ x: -18, opacity: 0 }}
              animate={{ x: 0, opacity: 1 }}
              exit={{ x: -18, opacity: 0 }}
              className="sidebar"
            >
              <button
                className="new-chat"
                onClick={startNewChat}
              >
                <Plus size={16} />
                <span>New chat</span>
                <kbd>⌘ K</kbd>
              </button>
              <nav className="sidebar-nav" aria-label="Workspace navigation">
                <button
                  className={`sidebar-link ${utilityPanel === "connections" ? "active" : ""}`}
                  onClick={openConnectorsPanel}
                >
                  <Link2 size={15} />
                  <span>Connectors</span>
                </button>
                <button
                  className={`sidebar-link ${utilityPanel === "plugins" ? "active" : ""}`}
                  onClick={openPluginsPanel}
                >
                  <Puzzle size={15} />
                  <span>Plugins</span>
                </button>
                <button
                  className={`sidebar-link ${utilityPanel === "settings" ? "active" : ""}`}
                  onClick={() => {
                    if (!user) {
                      toast.info("Sign in to access Settings.");
                      startLogin();
                      return;
                    }
                    setUtilityPanel("settings");
                  }}
                >
                  <Settings2 size={15} />
                  <span>Settings</span>
                </button>
                <button
                  className={`sidebar-link ${activeTool === "code" ? "active" : ""}`}
                  onClick={() => {
                    if (!guardProAccess({ feature: "code" })) return;
                    if (!guardFeatureSwitch("code")) return;
                    setUtilityPanel(null);
                    setPlusOpen(false);
                    setAgentMode(false);
                    setActiveTool("code");
                    if (typeof window !== "undefined" && window.innerWidth <= 760) {
                      setShowSidebar(false);
                    }
                    window.requestAnimationFrame(() => composerRef.current?.focus());
                  }}
                >
                  <Code2 size={15} />
                  <span>Lexed Code</span>
                  <span className="pro-inline-tag">Pro</span>
                  {ideFiles.length > 0 && (
                    <span
                      className="sidebar-ide-tag"
                      onClick={event => {
                        event.stopPropagation();
                        setIdeDrawerOpen(true);
                      }}
                    >
                      IDE
                    </span>
                  )}
                </button>
              </nav>
              <div className="sidebar-section sidebar-skills-section">
                <div className="section-label">
                  <span>Skills</span>
                  <button
                    type="button"
                    className="tiny-action"
                    onClick={() => {
                      if (!user) {
                        toast.info("Sign in to create custom skills.");
                        startLogin();
                        return;
                      }
                      setSkillModalOpen(true);
                    }}
                    aria-label="Create custom skill"
                  >
                    <Plus size={12} /> New skill
                  </button>
                </div>
                <div className="sidebar-skills-list">
                  {skillsList.map(skill => {
                    const selected = activeSkill?.id === skill.id;
                    return (
                      <div key={skill.id} className={`sidebar-skill-row ${selected ? "active" : ""}`}>
                        <button
                          type="button"
                          className="sidebar-skill-btn"
                          title={skill.description}
                          onClick={() => {
                            setActiveSkill(prev => (prev?.id === skill.id ? null : skill));
                            window.requestAnimationFrame(() => composerRef.current?.focus());
                          }}
                        >
                          <WandSparkles size={13} />
                          <span className="sidebar-skill-copy">
                            <strong>/{skill.slug} · {skill.name}</strong>
                            <small>{skill.description}</small>
                          </span>
                        </button>
                        {!skill.isBuiltIn && (
                          <button
                            type="button"
                            className="sidebar-skill-del"
                            aria-label={`Delete ${skill.name} skill`}
                            onClick={() => deleteSkillMutation.mutate({ id: skill.id })}
                          >
                            <Trash2 size={12} />
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
              <div className="sidebar-section">
                <div className="section-label">
                  <span>Chats</span>
                  <MoreHorizontal size={14} />
                </div>
                <div className="sidebar-threads" ref={threadMenuContainerRef}>
                  {conversations.map(conversation => {
                    const isActive = conversation.id === activeConversationId;
                    const isMenuOpen = openThreadMenuId === conversation.id;
                    const isRenaming = renamingThreadId === conversation.id;
                    return (
                      <div
                        key={conversation.id}
                        className={`thread-row ${isActive ? "active" : ""} ${isMenuOpen ? "menu-open" : ""}`}
                      >
                        {isRenaming ? (
                          <form
                            className="thread-rename-form"
                            onSubmit={event => {
                              event.preventDefault();
                              renameConversation(conversation.id, renameDraft);
                            }}
                          >
                            <MessageSquare size={15} />
                            <input
                              className="thread-rename-input"
                              value={renameDraft}
                              autoFocus
                              maxLength={80}
                              aria-label="Rename chat"
                              onChange={event => setRenameDraft(event.target.value)}
                              onKeyDown={event => {
                                if (event.key === "Escape") {
                                  event.preventDefault();
                                  setRenamingThreadId(null);
                                  setRenameDraft("");
                                }
                              }}
                              onBlur={() => renameConversation(conversation.id, renameDraft)}
                            />
                          </form>
                        ) : (
                          <>
                            <button
                              type="button"
                              className="thread-item"
                              onClick={() => switchConversation(conversation.id)}
                            >
                              <MessageSquare size={15} />
                              <span>{conversation.title}</span>
                              <small>{conversation.time}</small>
                            </button>
                            <button
                              type="button"
                              className="thread-menu-trigger"
                              aria-label={`Chat options for ${conversation.title}`}
                              aria-expanded={isMenuOpen}
                              onClick={event => {
                                event.stopPropagation();
                                setOpenThreadMenuId(current =>
                                  current === conversation.id ? null : conversation.id
                                );
                              }}
                            >
                              <MoreHorizontal size={14} />
                            </button>
                          </>
                        )}

                        {isMenuOpen && !isRenaming && (
                          <div
                            className="thread-actions-menu glass-panel"
                            role="menu"
                            aria-label={`Actions for ${conversation.title}`}
                          >
                            <button
                              type="button"
                              role="menuitem"
                              className="thread-action-item"
                              onClick={event => {
                                event.stopPropagation();
                                setOpenThreadMenuId(null);
                                setRenamingThreadId(conversation.id);
                                setRenameDraft(conversation.title);
                              }}
                            >
                              <Pencil size={13} />
                              <span>Rename</span>
                            </button>
                            <button
                              type="button"
                              role="menuitem"
                              className="thread-action-item danger"
                              onClick={event => {
                                event.stopPropagation();
                                deleteConversation(conversation.id);
                              }}
                            >
                              <Trash2 size={13} />
                              <span>Delete</span>
                            </button>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            </motion.aside>
          )}
        </AnimatePresence>

        <main className="main-stage">
          <div className="stage-toolbar">
            <div className="crumb">
              <span>Workspace</span>
              <span className="slash">/</span>
              <strong>{activeConversation.title}</strong>
              {activeConversationFeature && (
                <span
                  className="feature-lock-pill"
                  title="This chat is locked to one feature. Choosing another feature will open a new chat."
                >
                  <LockKeyhole size={11} />
                  {getFeatureLabel(activeConversationFeature)}
                </span>
              )}
            </div>
            <div className="stage-tools">
              {(() => {
                const latestSpoken = [...activeConversation.messages]
                  .reverse()
                  .find(m => m.role === "assistant" && m.content.trim().length > 0 && m.context !== "canvas");
                if (!latestSpoken) return null;
                const isThisSpeaking = speakingMessageId === latestSpoken.id;
                const isThisLoading = voiceoverLoadingId === latestSpoken.id;
                return (
                  <button
                    type="button"
                    className={`toolbar-button ${isThisSpeaking ? "voiceover-active" : ""}`}
                    onClick={() => void toggleMessageVoiceover(latestSpoken)}
                    aria-label={isThisSpeaking ? "Stop chat voiceover" : "Read latest chat response aloud"}
                    disabled={isThisLoading}
                  >
                    {isThisSpeaking ? <Square size={12} fill="currentColor" /> : <Volume2 size={14} />}
                    {isThisLoading ? "Loading…" : isThisSpeaking ? "Stop Voiceover" : "Voiceover"}
                  </button>
                );
              })()}
              {activeConversation.messages.some(m => m.content.trim()) && (
                <button
                  type="button"
                  className="toolbar-button"
                  onClick={() => void shareThread("chat")}
                  aria-label="Share this chat via public link"
                >
                  <Share2 size={14} /> Share
                </button>
              )}
              <button className="toolbar-button" onClick={() => setShowSidebar(v => !v)}>
                <PanelLeft size={14} /> Focus
              </button>
              <button className="toolbar-button" onClick={() => composerRef.current?.focus()}>
                <Command size={14} />{" "}
                <span className="hide-mobile">Command</span>
                <kbd>⌘ /</kbd>
              </button>
            </div>
          </div>

          <div className="conversation-canvas">
            {activeTool !== "image" && activeTool !== "video" && (
              <div className="welcome-block">
                <div className="eyebrow">
                  <span className="eyebrow-line" />{" "}
                  {user
                    ? `Good to see you, ${displayName}`
                    : "A clearer way to think"}{" "}
                  <span className="eyebrow-line" />
                </div>
                <h1>
                  Hello, <em>{user ? displayName : "there"}</em>
                  <span className="headline-dot">.</span>
                </h1>
                <p>Make the hard part legible.</p>
                {!user && (
                  <button className="connect-note" onClick={() => startLogin()}>
                    <LockKeyhole size={13} /> Sign in to sync your account{" "}
                    <ArrowUp size={13} className="arrow-up" />
                  </button>
                )}
              </div>
            )}

            <section className="message-stack">
              {activeConversation.messages.map(message => (
                <motion.article
                  key={message.id}
                  initial={{ opacity: 0, y: 8 }}
                  animate={{ opacity: 1, y: 0 }}
                  className={`message-row ${message.role}`}
                >
                  <div className="message-content">
                    {message.role === "assistant" && typeof message.durationMs === "number" && message.durationMs > 0 && (
                      <div className="gemini-thinking-block">
                        <button
                          type="button"
                          className="gemini-thinking-toggle"
                          onClick={() =>
                            setExpandedThinkingIds(prev => ({
                              ...prev,
                              [message.id]: !prev[message.id],
                            }))
                          }
                          aria-expanded={Boolean(expandedThinkingIds[message.id])}
                        >
                          {message.pluginToolkit && (
                            <span className="thinking-plugin-icon" title={formatToolkitLabel(message.pluginToolkit)}>
                              <IntegrationIcon slug={message.pluginToolkit} size={14} />
                            </span>
                          )}
                          <span className="gemini-thinking-label">
                            Thought for <time className="tabular-nums">{formatTaskDuration(message.durationMs)}</time>
                          </span>
                          <ChevronDown
                            size={14}
                            className={expandedThinkingIds[message.id] ? "rotate" : ""}
                          />
                        </button>
                        {expandedThinkingIds[message.id] && (
                          <div className="gemini-thinking-panel">
                            <div className="gemini-thinking-meta">
                              {message.thinkingTopic || "Completed response"}
                              {message.meta ? ` · ${message.meta}` : ""}
                            </div>
                            <p className="gemini-thinking-explanation">
                              {buildThinkingExplanation({
                                topic: message.thinkingTopic,
                                meta: message.meta,
                                agentMode: message.agentMode,
                                steps: message.thinkingTrace,
                                active: false,
                              })}
                            </p>
                            {message.thinkingTrace && message.thinkingTrace.length > 0 && (
                              <ul className="gemini-thinking-steps">
                                {message.thinkingTrace.map((step, idx) => (
                                  <li key={`${message.id}-step-${idx}`}>{step}</li>
                                ))}
                              </ul>
                            )}
                          </div>
                        )}
                      </div>
                    )}
                    {message.role === "assistant" && message.agentMode && (
                      <AgentVmPanel
                        steps={message.agentSteps ?? []}
                        vmHtml={message.vmHtml ?? null}
                        isActiveHost={activeVmMessageId === message.id}
                        isThinking={isThinking && activeVmMessageId === message.id}
                        activeKeys={activeVmMessageId === message.id ? vmActiveKeys : []}
                        vmCursor={activeVmMessageId === message.id ? vmCursor : null}
                        pendingTakeover={activeVmMessageId === message.id ? pendingTakeover : null}
                        takeoverSubmitting={takeoverSubmitting}
                        onSubmitTakeover={handleCompleteTakeover}
                        buildSrcDoc={canvasPreviewSrcDoc}
                        frameRef={vmFrameRef}
                        onFrameLoad={() => {
                          if (activeVmMessageId === message.id) {
                            canvasFrameLoadedRef.current = true;
                            canvasFrameReadyRef.current = false;
                            for (const waiter of [...canvasLoadWaitersRef.current]) waiter.resolve();
                          }
                        }}
                        onOpenInCanvas={html => {
                          if (!guardFeatureSwitch("canvas", { initialCanvasHtml: html })) return;
                          replaceCanvasCode(html);
                          setActiveTool("canvas");
                        }}
                      />
                    )}
                    {message.role === "assistant" && message.swarm && (
                      <LexedCodeSwarmCard
                        swarm={message.swarm}
                        onOpenIde={() => {
                          if (message.swarm?.files.length) {
                            setIdeTitle(message.swarm.projectTitle);
                            setIdeFiles(message.swarm.files);
                            setIdeMessageId(message.id);
                            setIdeDrawerOpen(true);
                          }
                        }}
                      />
                    )}
                    {(message.content ||
                      Boolean(message.attachments?.length) ||
                      (!message.swarm && !message.agentMode)) && (
                      <div
                        className={`message-body ${message.id === justSpokeId ? "just-spoke" : ""}`}
                      >
                        {message.attachments && message.attachments.length > 0 && (
                          <div className="message-attachments">
                            {message.attachments.map(att =>
                              att.kind === "image" && att.previewUrl ? (
                                <div key={att.id} className="message-attachment-card">
                                  <img src={att.previewUrl} alt={att.name} />
                                  <small>{att.name}</small>
                                </div>
                              ) : (
                                <div key={att.id} className="message-attachment-file">
                                  {att.kind === "image" ? <ImageIcon size={14} /> : <FileText size={14} />}
                                  <span>{att.name}</span>
                                </div>
                              )
                            )}
                          </div>
                        )}
                        {message.role === "assistant" ? (
                          message.context === "canvas" ? (
                            <span>Canvas artifact generated or updated in the editor.</span>
                          ) : (
                            <Streamdown>{message.content}</Streamdown>
                          )
                        ) : (
                          message.content ? <div>{message.content}</div> : null
                        )}
                        {message.role === "assistant" && (() => {
                          const artifact = extractChatArtifact(message);
                          if (!artifact) return null;
                          return (
                            <ChatArtifactCard
                              artifact={artifact}
                              buildSrcDoc={canvasPreviewSrcDoc}
                              onOpenInCanvas={html => {
                                if (!guardFeatureSwitch("canvas", { initialCanvasHtml: html })) return;
                                replaceCanvasCode(html);
                                setActiveTool("canvas");
                              }}
                            />
                          );
                        })()}
                        {message.mediaUrl && message.mediaKind === "video" && (
                          <div className="message-media-card">
                            <div className="studio-output-brand">
                              <span className="studio-galaxe-mini-badge">
                                <img src={GALAXE_LOGO_URL} alt="Galaxe 1" />
                              </span>
                              <span>Galaxe 1 · Lexed Reel</span>
                            </div>
                            {message.mediaUrl.startsWith("data:image/gif") ? (
                              <img
                                className="generated-media"
                                src={message.mediaUrl}
                                alt={message.mediaSummary || "Generated GIF by Galaxe 1"}
                              />
                            ) : (
                              <video
                                className="generated-media"
                                src={message.mediaUrl}
                                controls
                                playsInline
                                loop
                              />
                            )}
                            <a
                              className="media-download-link"
                              href={message.mediaUrl}
                              download={
                                message.mediaUrl.startsWith("data:image/gif")
                                  ? "galaxe-1-reel.gif"
                                  : message.mediaUrl.startsWith("data:video/mp4")
                                    ? "galaxe-1-reel.mp4"
                                    : "galaxe-1-reel.webm"
                              }
                            >
                              <Download size={13} />{" "}
                              {message.mediaUrl.startsWith("data:image/gif")
                                ? "Download GIF"
                                : message.mediaUrl.startsWith("data:video/mp4")
                                  ? "Download MP4"
                                  : "Download WebM"}
                            </a>
                          </div>
                        )}
                        {message.mediaUrl && message.mediaKind === "image" && (
                          <div className="message-media-card">
                            <div className="studio-output-brand">
                              <span className="studio-galaxe-mini-badge">
                                <img src={GALAXE_LOGO_URL} alt="Galaxe 1" />
                              </span>
                              <span>Galaxe 1 · Studio Image</span>
                            </div>
                            <img
                              className="generated-media"
                              src={message.mediaUrl}
                              alt="Generated by Galaxe 1"
                            />
                          </div>
                        )}
                      </div>
                    )}
                    {message.role === "assistant" &&
                      message.pendingActions &&
                      message.pendingActions.length > 0 && (
                        <div className="message-pending-actions">
                          {message.pendingActions.map(action => (
                            <ActionConfirmCard
                              key={action.id}
                              action={action}
                              onUpdated={updated =>
                                updateConversationMessage(activeConversation.id, message.id, msg => ({
                                  ...msg,
                                  pendingActions: (msg.pendingActions ?? []).map(a =>
                                    a.id === updated.id ? updated : a
                                  ),
                                }))
                              }
                              onEditInChat={seedPrompt => {
                                setComposer(seedPrompt);
                                window.requestAnimationFrame(() => composerRef.current?.focus());
                              }}
                            />
                          ))}
                        </div>
                      )}
                    {message.role === "assistant" && (message.continuable || message.content.trim()) && (
                      <div className="message-footer-actions">
                        {message.continuable && (
                          <button
                            className="continue-generation"
                            onClick={() => void handleContinue(activeConversation.id, message)}
                            disabled={isThinking}
                          >
                            <Sparkles size={14} /> Continue Generating
                          </button>
                        )}
                        {message.content.trim() && message.context !== "canvas" && (
                          <button
                            type="button"
                            className={`message-share-btn message-voiceover-btn ${speakingMessageId === message.id ? "active" : ""}`}
                            onClick={() => void toggleMessageVoiceover(message)}
                            disabled={voiceoverLoadingId === message.id}
                            aria-label={speakingMessageId === message.id ? "Stop voiceover" : "Play voiceover for this response"}
                          >
                            {speakingMessageId === message.id ? (
                              <Square size={11} fill="currentColor" />
                            ) : (
                              <Volume2 size={12} />
                            )}
                            {voiceoverLoadingId === message.id
                              ? "Synthesizing…"
                              : speakingMessageId === message.id
                                ? "Stop Voiceover"
                                : "Voiceover"}
                          </button>
                        )}
                        {message.content.trim() && (
                          <button
                            type="button"
                            className="message-share-btn"
                            onClick={() => void shareThread("response", message)}
                            aria-label="Share this response via public URL"
                          >
                            <Share2 size={12} /> Share response
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                </motion.article>
              ))}
              <AnimatePresence>
                {isThinking && (
                  <motion.article
                    initial={{ opacity: 0, y: 8 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, y: 8 }}
                    className="message-row assistant thinking-row"
                  >
                    <div className="message-content">
                      <div
                        className="gemini-thinking-block active"
                        aria-label={formatThinkingPhaseLabel(streamStatus || thinkingPhrase, activeTaskTopic)}
                      >
                        <button
                          type="button"
                          className="gemini-thinking-toggle active"
                          onClick={() => setActiveThinkingExpanded(prev => !prev)}
                          aria-expanded={activeThinkingExpanded}
                        >
                          {thinkingPlugin?.toolkit && (
                            <span className="thinking-plugin-icon" title={thinkingPlugin.label}>
                              <IntegrationIcon slug={thinkingPlugin.toolkit} size={15} />
                            </span>
                          )}
                          <span className="chatgpt-thinking-text">
                            {formatThinkingPhaseLabel(streamStatus || thinkingPhrase, activeTaskTopic)}
                          </span>
                          <span className="gemini-thinking-timer-inline tabular-nums" aria-label="Lexed thinking elapsed time">
                            Thinking · <time>{formatTaskDuration(taskElapsedMs)}</time>
                          </span>
                          <ChevronDown
                            size={14}
                            className={activeThinkingExpanded ? "rotate" : ""}
                          />
                        </button>
                        {activeThinkingExpanded && (
                          <div className="gemini-thinking-panel">
                            <div className="gemini-thinking-meta">
                              {activeTaskTopic} · {thinking} thinking
                            </div>
                            <p className="gemini-thinking-explanation">
                              {buildThinkingExplanation({
                                topic: activeTaskTopic,
                                thinking,
                                agentMode,
                                steps: thinkingTrace,
                                active: true,
                              })}
                            </p>
                            {thinkingTrace.length > 0 && (
                              <ul className="gemini-thinking-steps">
                                {thinkingTrace.map((step, idx) => (
                                  <li key={`active-step-${idx}`}>{step}</li>
                                ))}
                              </ul>
                            )}
                          </div>
                        )}
                      </div>
                    </div>
                  </motion.article>
                )}
              </AnimatePresence>
            </section>

            <AnimatePresence>
              {(activeTool === "canvas" || canvasGenerating) && (
                <motion.section initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} className="inline-workspace canvas-inline glass-panel">
                  <div className="workspace-heading">
                    <div><span className="workspace-kicker"><Code2 size={13} /> Canvas in chat</span><h3>{canvasGenerating ? "Lexed is building your artifact" : "Live editable artifact"}</h3></div>
                    <span className="canvas-live-status"><i /> {canvasGenerating ? "Generating" : "Live"}</span>
                  </div>
                  <div className="canvas-inline-grid">
                    <div className="canvas-editor-pane">
                      <div className="canvas-instruction">Describe a change, then send it from here or use the main composer.</div>
                      <div className="canvas-inline-controls"><textarea className="canvas-prompt" value={canvasPrompt} onChange={event => setCanvasPrompt(event.target.value)} placeholder="Change the artifact…" rows={2} /><button className="canvas-generate" onClick={() => void generateCanvas()} disabled={canvasGenerating || !canvasPrompt.trim()}>{canvasGenerating ? "Working…" : "Apply"}<ArrowUp size={13} /></button></div>
                      <div className="canvas-code-label"><span>Editable HTML</span><span>{canvasCode.split("\n").length} lines</span></div>
                      {activeCanvasMessage?.continuable && <button className="continue-generation canvas-continue" onClick={() => void handleContinue(activeConversation.id, activeCanvasMessage)} disabled={isThinking}><Sparkles size={14} /> Continue Generating</button>}
                      <textarea className="canvas-code-input" value={canvasCode} onChange={event => {
                        const html = event.target.value;
                        replaceCanvasCode(html);
                        if (activeCanvasMessage) updateConversationMessage(activeConversation.id, activeCanvasMessage.id, message => ({ ...message, content: html, continuable: false }));
                      }} spellCheck={false} aria-label="Editable Canvas HTML" />
                    </div>
                    <div className="canvas-preview-pane"><div className="canvas-code-label"><span>Preview</span><span>updates as you edit</span></div><iframe ref={canvasFrameRef} title="Lexed Canvas live preview" srcDoc={canvasPreviewSrcDoc(canvasCode)} sandbox="allow-scripts" onLoad={() => {
                      if (!vmFrameRef.current) {
                        canvasFrameLoadedRef.current = true;
                        canvasFrameReadyRef.current = false;
                        for (const waiter of [...canvasLoadWaitersRef.current]) waiter.resolve();
                      }
                    }} /></div>
                  </div>
                </motion.section>
              )}
              {activeTool === "research" && (
                <motion.section
                  initial={{ opacity: 0, y: 10 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: 10 }}
                  className="inline-workspace glass-panel research-workspace"
                >
                  <div className="workspace-heading">
                    <div>
                      <span className="workspace-kicker">
                        <Globe2 size={13} /> Deep Research
                      </span>
                      <h3>Source-grounded synthesis</h3>
                    </div>
                    <button
                      className="glass-icon small"
                      onClick={() => setActiveTool(null)}
                    >
                      <X size={15} />
                    </button>
                  </div>
                  <div className="research-grid">
                    {["Decompose the objective", "Search and extract evidence", "Cross-verify and close gaps", "Write the cited report"].map((label, index) => {
                      const stage = researchStages.find(item => item.stage === index + 1);
                      return <div className={`research-step ${stage?.status === "complete" ? "complete" : stage?.status === "active" ? "active" : ""}`} key={label}>
                        <span>{String(index + 1).padStart(2, "0")}</span><div><strong>{label}</strong><small>{stage?.status === "complete" ? "Complete" : stage?.status === "active" ? "In progress" : "Queued"}</small></div>{stage?.status === "complete" ? <Check size={14} /> : stage?.status === "active" ? <div className="step-loader" /> : <span className="pending-label">Queued</span>}
                      </div>;
                    })}
                  </div>
                  {researchQueries.length > 0 && <div className="research-query-chips">{researchQueries.map(query => <span key={query}>{query}</span>)}</div>}
                  {researchVerification && <div className="research-verification"><Check size={13} /> {researchVerification}</div>}
                  {researchError && <div className="research-error">{researchError}</div>}
                  {researchSources.length > 0 && (
                    <div className="research-sources">
                      <button
                        className="research-sources-toggle"
                        onClick={() => setShowResearchSources(value => !value)}
                        aria-expanded={showResearchSources}
                      >
                        <span>
                          <Globe2 size={13} />{" "}
                          {isThinking
                            ? `Going through ${researchSources.length} website${researchSources.length === 1 ? "" : "s"}…`
                            : `${researchSources.length} website${researchSources.length === 1 ? "" : "s"} searched`}
                        </span>
                        <ChevronDown size={14} className={showResearchSources ? "rotate" : ""} />
                      </button>
                      {showResearchSources && (
                        <motion.div
                          initial={{ opacity: 0, height: 0 }}
                          animate={{ opacity: 1, height: "auto" }}
                          className="source-card-row"
                        >
                          {researchSources.map(source => (
                            <a
                              className={`source-card ${source.status === "scraping" ? "scanning" : ""}`}
                              href={source.url}
                              target="_blank"
                              rel="noreferrer"
                              key={source.url}
                            >
                              <img
                                src={source.favicon}
                                alt=""
                                onError={e => {
                                  e.currentTarget.style.display = "none";
                                }}
                              />
                              <span className="source-citation">
                                {source.citation
                                  ? `[${source.citation}]`
                                  : source.status === "scraping"
                                    ? "Reading…"
                                    : "Queued"}
                              </span>
                              <span className="source-card-copy">
                                <strong>{source.title}</strong>
                                <small>{source.domain}</small>
                              </span>
                            </a>
                          ))}
                        </motion.div>
                      )}
                    </div>
                  )}
                </motion.section>
              )}
              {activeTool === "image" && (
                <LiquidGlassImageStudio
                  prompt={mediaStudioPrompt}
                  onPromptChange={setMediaStudioPrompt}
                  getAuthHeaders={getAuthHeaders}
                  liveChat={liveChat}
                  liveListening={liveListening}
                  liveError={liveError}
                  onToggleLiveChat={() => void startLiveChat()}
                  onClose={() => setActiveTool(null)}
                  onResultCommitted={({ prompt: studioPrompt, outputUrl, summary, model: studioModel }) => {
                    appendMessageToConversation(activeConversationId, {
                      id: crypto.randomUUID(),
                      role: "assistant",
                      content: summary || studioPrompt,
                      meta: studioModel,
                      mediaUrl: outputUrl,
                      mediaKind: "image",
                      mediaSummary: summary,
                    });
                    void snapshotQuery.refetch();
                  }}
                />
              )}
              {activeTool === "video" && (
                <MediaStudioWorkspace
                  kind="video"
                  prompt={mediaStudioPrompt}
                  onPromptChange={setMediaStudioPrompt}
                  aspectRatio={mediaAspectRatio}
                  onAspectRatioChange={setMediaAspectRatio}
                  format={mediaFormat}
                  onFormatChange={setMediaFormat}
                  stylePreset={mediaStyle}
                  onStylePresetChange={setMediaStyle}
                  referenceImage={mediaRefImage}
                  onReferenceImageChange={setMediaRefImage}
                  isGenerating={mediaRunning}
                  elapsedSec={mediaElapsed}
                  progress={mediaProgress}
                  steps={
                    mediaResultKind === "video" || mediaRunning ? mediaPipelineSteps : []
                  }
                  resultUrl={mediaResultKind === "video" ? mediaUrl : null}
                  resultMimeType={mediaResultKind === "video" ? mediaResultMime : undefined}
                  resultSummary={mediaResultKind === "video" ? mediaResultSummary : undefined}
                  resultProvider={mediaResultKind === "video" ? mediaResultProvider : undefined}
                  storyboardShots={
                    mediaResultKind === "video" ? mediaStoryboardShots : undefined
                  }
                  errorMessage={mediaResultKind === "video" ? mediaError : ""}
                  onGenerate={overridePrompt => {
                    const promptToRun = (overridePrompt ?? mediaStudioPrompt).trim();
                    if (!promptToRun || mediaRunning) return;
                    void runMedia(promptToRun, "video", activeConversationId, {
                      aspectRatio: mediaAspectRatio,
                      format: mediaFormat,
                      style: mediaStyle,
                      referenceImage: mediaRefImage,
                    });
                  }}
                  onClose={() => setActiveTool(null)}
                  liveChat={liveChat}
                  liveListening={liveListening}
                  liveError={liveError}
                  onToggleLiveChat={() => void startLiveChat()}
                />
              )}
            </AnimatePresence>

            {activeTool !== "image" && activeTool !== "video" && (
            <div
              ref={composerDockRef}
              className="composer-dock"
              onDragOver={event => event.preventDefault()}
              onDrop={event => {
                event.preventDefault();
                if (event.dataTransfer.files?.length) {
                  void onFile(event.dataTransfer.files);
                }
              }}
            >
              {(attachments.length > 0 ||
                (activeTool && activeTool !== "upload" && activeTool !== "agent" && !agentMode) ||
                agentMode) && (
                <div className="composer-pills-row">
                  {activeTool && activeTool !== "upload" && activeTool !== "agent" && !agentMode && (
                    <div className="active-mode-pill">
                      {(activeTool as ToolId) === "image" || (activeTool as ToolId) === "video" ? (
                        <img
                          src={GALAXE_LOGO_URL}
                          alt="Galaxe 1"
                          className="mode-galaxe-icon"
                          referrerPolicy="no-referrer"
                        />
                      ) : (
                        <span className={`mode-dot ${activeTool}`} />
                      )}
                      <span>{TOOLS.find(tool => tool.id === activeTool)?.label}</span>
                      {activeTool === "code" && <span className="pro-inline-tag">Pro</span>}
                      <button
                        type="button"
                        aria-label={`Remove ${TOOLS.find(tool => tool.id === activeTool)?.label ?? "tool"}`}
                        onClick={() => {
                          setActiveTool(null);
                        }}
                      >
                        <X size={12} />
                      </button>
                    </div>
                  )}
                  {agentMode && (
                    <div className="agent-mode-pill glass-panel">
                      <BrainCircuit size={12} />
                      <span>Agent Mode</span>
                      <span className="pro-inline-tag ultra-inline-tag">Ultra</span>
                      <button
                        type="button"
                        onClick={() => setAgentMode(false)}
                        aria-label="Disable Agent Mode"
                      >
                        <X size={12} />
                      </button>
                    </div>
                  )}
                  <AnimatePresence>
                    {attachments.map(att => (
                      <motion.div
                        key={att.id}
                        initial={{ opacity: 0, y: 6 }}
                        animate={{ opacity: 1, y: 0 }}
                        exit={{ opacity: 0, y: 6 }}
                        className="attachment-chip"
                      >
                        {att.kind === "image" && att.previewUrl ? (
                          <img className="attachment-thumb" src={att.previewUrl} alt={att.name} />
                        ) : (
                          <FileText size={14} />
                        )}
                        <span>{att.name}</span>
                        <button
                          type="button"
                          aria-label={`Remove ${att.name}`}
                          onClick={() => {
                            setAttachments(prev => prev.filter(item => item.id !== att.id));
                          }}
                        >
                          <X size={13} />
                        </button>
                      </motion.div>
                    ))}
                  </AnimatePresence>
                </div>
              )}
              {activeSkill && (
                <div className="skill-active-bar" data-testid="active-skill-bar">
                  <WandSparkles size={13} />
                  <strong>/{activeSkill.slug} · {activeSkill.name}</strong>
                  <span className="skill-active-desc">{activeSkill.description}</span>
                  <button
                    type="button"
                    className="skill-active-clear"
                    onClick={() => setActiveSkill(null)}
                    aria-label={`Remove ${activeSkill.name} skill`}
                  >
                    <X size={12} />
                  </button>
                </div>
              )}
              {composer.startsWith("/") &&
                filterSkillSuggestions(composer, skillsList).length > 0 && (
                  <div className="skill-slash-popover glass-panel" role="listbox" aria-label="Slash skills">
                    {filterSkillSuggestions(composer, skillsList).map(skill => (
                      <button
                        key={skill.id}
                        type="button"
                        role="option"
                        className="skill-slash-option"
                        onClick={() => {
                          setActiveSkill(skill);
                          setComposer("");
                          window.requestAnimationFrame(() => composerRef.current?.focus());
                        }}
                      >
                        <strong>/{skill.slug}</strong>
                        <span>{skill.name} — {skill.description}</span>
                      </button>
                    ))}
                  </div>
                )}
              <div className="composer glass-panel">
                <div className="composer-selectors">
                  <div className="composer-selector" ref={modelSelectorRef}>
                    <button
                      className="selector-button"
                      onClick={() => {
                        setModelOpen(value => {
                          const next = !value;
                          if (next && typeof window !== "undefined") {
                            const rect = modelSelectorRef.current?.getBoundingClientRect();
                            if (rect) {
                              const spaceAbove = rect.top - 86;
                              const spaceBelow = window.innerHeight - rect.bottom - 18;
                              setModelMenuOpenDown(spaceAbove < 260 && spaceBelow > spaceAbove);
                            } else {
                              setModelMenuOpenDown(false);
                            }
                          }
                          return next;
                        });
                        setThinkingOpen(false);
                        setPlusOpen(false);
                      }}
                      aria-expanded={modelOpen}
                    >
                      <span>Lexed</span><strong>{model}</strong><ChevronDown size={13} className={modelOpen ? "rotate" : ""} />
                    </button>
                    <AnimatePresence>
                      {modelOpen && <motion.div initial={{ opacity: 0, y: modelMenuOpenDown ? -5 : 5 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: modelMenuOpenDown ? -5 : 5 }} className={`dropdown glass-panel model-menu ${modelMenuOpenDown ? "open-down" : ""}`}>
                        <div className="dropdown-heading"><span>Model</span><span className="tiny-label">select route</span></div>
                        {MODELS.map(item => (
                          <button
                            key={item.name}
                            className={`model-option ${item.name === model ? "selected" : ""}`}
                            onClick={() => selectModel(item.name)}
                          >
                            <span className="option-copy">
                              <span className="option-title-row">
                                <strong>{item.name}</strong>
                                {item.ultra ? (
                                  <span className="pro-inline-tag ultra-inline-tag">Ultra</span>
                                ) : item.pro ? (
                                  <span className="pro-inline-tag">Pro</span>
                                ) : null}
                              </span>
                              <small>{item.note}</small>
                            </span>
                            {item.name === model && <Check size={14} aria-label="Active model" />}
                          </button>
                        ))}
                        <div className="selector-glass-divider" />
                        <button className="thinking-menu-trigger" onClick={() => setThinkingOpen(value => !value)} aria-expanded={thinkingOpen}>
                          <span><strong>Thinking</strong><small>{thinking} · {selectedThinking.cost}</small></span><ChevronDown size={13} className={thinkingOpen ? "rotate" : ""} />
                        </button>
                        <AnimatePresence>
                          {thinkingOpen && <motion.div initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: "auto" }} exit={{ opacity: 0, height: 0 }} className="thinking-options">
                            {THINKING.map(item => <button key={item.id} className={`thinking-option ${item.id === thinking ? "selected" : ""}`} onClick={() => { setThinking(item.id); void saveFirestorePreferences({ defaultThinkingTier: item.id }); setThinkingOpen(false); }}><span><strong>{item.id} {item.cost}</strong><small>{item.detail}</small></span>{item.id === thinking && <Check size={14} aria-label="Active thinking level" />}</button>)}
                          </motion.div>}
                        </AnimatePresence>
                      </motion.div>}
                    </AnimatePresence>
                  </div>
                </div>
                <button
                  className={`plus-button ${plusOpen ? "active" : ""}`}
                  onClick={() => { setPlusOpen(value => !value); setModelOpen(false); setThinkingOpen(false); }}
                  aria-label="Open tools"
                >
                  <Plus size={19} />
                </button>
                <textarea
                  ref={composerRef}
                  value={composer}
                  onChange={event => {
                    const value = event.target.value;
                    if (/^\/agent\s+/i.test(value)) {
                      const cleanPrompt = value.replace(/^\/agent\s+/i, "");
                      if (!guardProAccess({ feature: "agent" })) {
                        setComposer(cleanPrompt);
                        return;
                      }
                      if (!guardFeatureSwitch("agent", { pendingPrompt: cleanPrompt })) {
                        setComposer(cleanPrompt);
                        return;
                      }
                      setAgentMode(true);
                      setActiveTool(current => current === "canvas" ? current : null);
                      setComposer(cleanPrompt);
                      return;
                    }
                    if (/^\/code\s+/i.test(value)) {
                      const cleanPrompt = value.replace(/^\/code\s+/i, "");
                      if (!guardProAccess({ feature: "code" })) {
                        setComposer(cleanPrompt);
                        return;
                      }
                      if (!guardFeatureSwitch("code", { pendingPrompt: cleanPrompt })) {
                        setComposer(cleanPrompt);
                        return;
                      }
                      setAgentMode(false);
                      setActiveTool("code");
                      setComposer(cleanPrompt);
                      return;
                    }
                    const skillMatch = matchLeadingSkillTrigger(value, skillsList);
                    if (skillMatch) {
                      setActiveSkill(skillMatch.skill);
                      setComposer(skillMatch.remainder);
                      return;
                    }
                    setComposer(value);
                  }}
                  onKeyDown={event => {
                    if (event.key === "Enter" && !event.shiftKey) {
                      event.preventDefault();
                      void handleSend();
                    }
                  }}
                  onPaste={event => {
                    const pastedFiles: File[] = [];
                    for (const item of Array.from(event.clipboardData?.items ?? [])) {
                      if (item.kind === "file") {
                        const f = item.getAsFile();
                        if (f) pastedFiles.push(f);
                      }
                    }
                    if (pastedFiles.length > 0) {
                      event.preventDefault();
                      void onFile(pastedFiles);
                    }
                  }}
                  placeholder={activeTool === "code" ? "Describe the app, 3D scene, or repository to build…" : activeSkill ? `Write your prompt for ${activeSkill.name}…` : "Ask Lexed anything…"}
                  rows={1}
                />
                <div className="composer-actions">
                  <span className="composer-hint">
                    {selectedThinking.cost}{" "}
                    <span className="hide-mobile">tokens per turn</span>
                  </span>
                  <div className="send-stack">
                    <div className="live-chat-row">
                      <button className={`live-chat-button ${liveChat ? "active" : ""}`} onClick={() => void startLiveChat()} aria-pressed={liveChat}><span className="live-chat-dot" /> {liveChat ? "Leave Live chat" : "Live chat"}</button>
                      {liveChat && liveListening && (
                        <span className="live-listening">Listening</span>
                      )}
                    </div>
                    {liveError && <div className="live-chat-error">{liveError}</div>}
                    <button
                      className={`send-button ${isThinking ? "stop" : ""}`}
                      onClick={() => isThinking ? stopActiveRequest() : void handleSend()}
                      aria-label={isThinking ? "Stop generating" : "Send message"}
                    >
                      {isThinking ? <Square size={15} fill="currentColor" /> : <Send size={16} />}
                    </button>
                  </div>
                </div>
              </div>
              <AnimatePresence>
                {plusOpen && (
                  <motion.div
                    initial={{ opacity: 0, y: 12, scale: 0.97 }}
                    animate={{ opacity: 1, y: 0, scale: 1 }}
                    exit={{ opacity: 0, y: 12, scale: 0.97 }}
                    className="plus-menu glass-panel"
                  >
                    {TOOLS.filter(tool => tool.id !== "code").map(tool => {
                      const Icon = tool.icon;
                      const selected = tool.id === "agent" ? agentMode : activeTool === tool.id;
                      return (
                        <button
                          key={tool.id}
                          className={`tool-option ${selected ? "selected" : ""}`}
                          onClick={() =>
                            tool.id === "upload"
                              ? fileInput.current?.click()
                              : setTool(tool.id)
                          }
                        >
                          <span className={`tool-icon ${tool.accent}`}>
                            <Icon size={16} />
                          </span>
                          <span>
                            <strong>
                              {tool.label}{" "}
                              {tool.id === "agent" && <span className="pro-inline-tag ultra-inline-tag">Ultra</span>}
                            </strong>
                            <small>{tool.description}</small>
                          </span>
                          {selected ? (
                            <Check size={15} />
                          ) : (
                            <ChevronDown size={14} className="tool-arrow" />
                          )}
                        </button>
                      );
                    })}
                  </motion.div>
                )}
              </AnimatePresence>
              <input
                ref={fileInput}
                type="file"
                hidden
                multiple
                accept=".pdf,.doc,.docx,.txt,.csv,.md,.json,.js,.jsx,.ts,.tsx,.html,.css,.py,.lua,.luau,.png,.jpg,.jpeg,.webp,.gif,.glb,.gltf"
                onChange={event => {
                  if (event.target.files?.length) {
                    void onFile(event.target.files);
                  }
                  event.target.value = "";
                }}
              />
              <div className="composer-footer">
                <span>
                  <Paperclip size={12} /> Files stay private to this thread
                </span>
                <span>
                  <Command size={12} /> Enter to send · Shift + Enter for a new
                  line
                </span>
              </div>
            </div>
            )}
          </div>
        </main>
      </div>

      <AnimatePresence>
        {liveChat && (
          <motion.div
            className="live-mode-overlay"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            role="dialog"
            aria-modal="true"
            aria-label="Lexed Live Voice"
          >
            <div className="live-mode-topbar">
              <div className="live-topbar-status">
                {(micRecording || liveListening || isThinking) && (
                  <span className="live-status-caption">
                    {micRecording
                      ? "Listening…"
                      : isThinking
                        ? "Speaking…"
                        : "Listening"}
                  </span>
                )}
              </div>
              <div className="live-topbar-icons">
                <button
                  type="button"
                  className={`live-top-icon-btn ${liveInfoOpen ? "active" : ""}`}
                  aria-label="Live memory and session info"
                  aria-expanded={liveInfoOpen}
                  onClick={() => {
                    setLiveInfoOpen(v => !v);
                    setLiveCaptionsOpen(false);
                  }}
                >
                  <Info size={18} />
                </button>
                <button
                  type="button"
                  className={`live-top-icon-btn ${liveCaptionsOpen ? "active" : ""}`}
                  aria-label="Toggle live captions and transcript"
                  aria-expanded={liveCaptionsOpen}
                  onClick={() => {
                    setLiveCaptionsOpen(v => !v);
                    setLiveInfoOpen(false);
                  }}
                >
                  <Captions size={18} />
                </button>
                <button
                  type="button"
                  className="live-top-icon-btn"
                  aria-label="Share live conversation"
                  onClick={() => void shareThread("chat")}
                >
                  <Share2 size={18} />
                </button>
              </div>
            </div>

            {liveInfoOpen && (
              <div className="live-popover" role="region" aria-label="Live session details">
                <div className="live-popover-head">
                  <strong>Live Session Context</strong>
                  <button type="button" onClick={() => setLiveInfoOpen(false)} aria-label="Close session info">
                    <X size={14} />
                  </button>
                </div>
                <div className="live-popover-list">
                  <div>
                    <span>Memory</span>
                    <strong>{(userSettingsQuery.data?.memoryEnabled ?? true) ? "Connected" : "Paused"}</strong>
                  </div>
                  <div>
                    <span>Topic Mode</span>
                    <strong>Open off-topic exploration</strong>
                  </div>
                  <div>
                    <span>Voice Input</span>
                    <strong>{liveListening ? "Continuous + Pulse Mic" : "Pulse Mic & Live Text"}</strong>
                  </div>
                </div>
              </div>
            )}

            <div className="live-mode-stage">
              {liveVideoSource !== "none" && liveVideoStream && (
                <div className="live-vision-preview">
                  <video ref={liveVideoPreviewRef} autoPlay muted playsInline />
                  <span>
                    {liveVideoSource === "screen"
                      ? "Screen share · 1 FPS delta-filtered"
                      : "Camera vision · 1 FPS delta-filtered"}
                  </span>
                </div>
              )}
              {tavusSession?.conversationUrl ? (
                <div className="live-tavus-frame-wrap">
                  <iframe
                    src={tavusSession.conversationUrl}
                    title={tavusSession.replicaName}
                    className="live-tavus-frame"
                    allow="camera; microphone; autoplay; display-capture"
                  />
                </div>
              ) : (
                <div
                  className="live-orb-wrap"
                  aria-label={liveListening || micRecording ? "Listening for your voice" : "Live voice ready"}
                >
                  <div className={`live-orb live-sky-orb ${micRecording || liveListening ? "speaking" : ""}`} />
                </div>
              )}

              {liveError && <div className="live-mode-error">{liveError}</div>}

              {liveCaptionsOpen && (
                <div className="live-mode-transcript" role="region" aria-label="Live captions">
                  {activeConversation.messages.length === 0 ? (
                    <div className="live-transcript-empty">
                      Live captions will appear here as you speak or send a message.
                    </div>
                  ) : (
                    activeConversation.messages.slice(-4).map(message => (
                      <div className={`live-transcript-line ${message.role}`} key={message.id}>
                        <span>{message.role === "user" ? "You" : "Lexed"}</span>
                        <p>{message.content}</p>
                      </div>
                    ))
                  )}
                </div>
              )}
            </div>

            {liveInputOpen && (
              <form
                className="live-mode-input-bar"
                onSubmit={event => {
                  event.preventDefault();
                  const txt = liveDraft.trim();
                  if (!txt || isThinking) return;
                  setLiveDraft("");
                  if (liveVisionClientRef.current) {
                    appendMessageToConversation(activeConversation.id, {
                      id: crypto.randomUUID(),
                      role: "user",
                      content: txt,
                    });
                    liveVisionClientRef.current.sendTextTurn(txt);
                  } else {
                    void handleSend(txt);
                  }
                }}
              >
                <input
                  value={liveDraft}
                  onChange={e => setLiveDraft(e.target.value)}
                  placeholder="Speak, go off-topic, or send a live message…"
                  aria-label="Live chat message"
                  autoFocus
                />
                <button type="submit" disabled={isThinking || !liveDraft.trim()}>
                  {isThinking ? "Replying…" : "Send"}
                </button>
              </form>
            )}

            <div className="live-dock" role="toolbar" aria-label="Live chat controls">
              <button
                type="button"
                className={`live-dock-btn ${liveVideoSource === "camera" ? "active" : ""}`}
                onClick={() => void toggleLiveVideoFeed("camera")}
                aria-label={liveVideoSource === "camera" ? "Stop camera feed" : "Share camera with Lexed Live"}
                aria-pressed={liveVideoSource === "camera"}
              >
                <Camera size={22} />
              </button>
              <button
                type="button"
                className={`live-dock-btn ${liveVideoSource === "screen" ? "active" : ""}`}
                onClick={() => void toggleLiveVideoFeed("screen")}
                aria-label={liveVideoSource === "screen" ? "Stop screen share" : "Share screen with Lexed Live"}
                aria-pressed={liveVideoSource === "screen"}
              >
                <MonitorUp size={22} />
              </button>
              <button
                type="button"
                className={`live-dock-btn ${tavusSession ? "active" : ""}`}
                onClick={() => void startTavusAvatar()}
                disabled={tavusLoading}
                aria-label={tavusSession ? "End CineLive video avatar" : "Start CineLive video avatar"}
                title={voiceProviders.tavus ? "Toggle CineLive video avatar" : "Video avatar"}
              >
                <Video size={22} />
              </button>
              <button
                type="button"
                className={`live-dock-btn ${micRecording ? "recording" : ""}`}
                onClick={() => void toggleWhisperMic()}
                aria-label={micRecording ? "Stop and transcribe microphone" : "Record voice message"}
                aria-pressed={micRecording}
              >
                {micRecording ? <MicOff size={22} /> : <Mic size={22} />}
              </button>
              <button
                type="button"
                className="live-dock-btn live-voice-rotate-btn"
                onClick={rotateLiveVoice}
                aria-label={`Rotate voice (${resolveVoiceProfile(liveVoice).name} · ${resolveVoiceProfile(liveVoice).tone})`}
                title={`Voice: ${resolveVoiceProfile(liveVoice).name} (${resolveVoiceProfile(liveVoice).tone}) — click to rotate`}
              >
                <RefreshCw size={18} />
                <span className="lexed-voice-bar-pill">
                  {resolveVoiceProfile(liveVoice).name}
                </span>
              </button>
              <button
                type="button"
                className={`live-dock-btn ${liveInputOpen ? "active" : ""}`}
                onClick={() => setLiveInputOpen(v => !v)}
                aria-label="Toggle live message input"
                aria-expanded={liveInputOpen}
              >
                <MoreHorizontal size={22} />
              </button>
              <button
                type="button"
                className="live-dock-btn"
                onClick={stopLiveChat}
                aria-label="Close live voice"
              >
                <X size={22} />
              </button>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {utilityPanel === "settings" && (
          <motion.div
            className="settings-modal-backdrop"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={() => setUtilityPanel(null)}
          >
            <motion.div
              className="settings-modal"
              role="dialog"
              aria-modal="true"
              aria-label="Lexed Settings"
              initial={{ opacity: 0, scale: 0.97, y: 8 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.97, y: 8 }}
              onClick={event => event.stopPropagation()}
            >
              <SettingsDrawer
                onClose={() => {
                  setUtilityPanel(null);
                  setSettingsInitialTab("personalization");
                }}
                initialTab={settingsInitialTab}
                model={model}
                onChangeModel={value => {
                  setModel(value as ModelName);
                  void saveFirestorePreferences({ defaultModel: value });
                }}
                thinking={thinking}
                onChangeThinking={value => {
                  setThinking(value as ThinkingName);
                  void saveFirestorePreferences({ defaultThinkingTier: value });
                }}
                models={MODELS}
                thinkingModes={THINKING}
                conversations={conversations.map(c => ({
                  id: c.id,
                  title: c.title,
                  time: c.time,
                  messageCount: c.messages.length,
                }))}
                onDeleteConversation={deleteConversation}
                onPruneConversationsByMonths={pruneConversationsByMonths}
                selectedVoice={liveVoice}
                onSelectVoice={voiceId => setLiveVoice(voiceId)}
                selectedTone={liveTone}
                onSelectTone={toneId => setLiveTone(toneId)}
                planTier={planTier}
                hasPro={hasPro}
                hasUltra={hasUltra}
                stripeConfigured={Boolean(snapshotQuery.data?.stripeConfigured)}
                isGuest={!user}
                onOpenUpgrade={openUpgradeModal}
                onOpenLogin={() => startLogin()}
              />
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {Boolean(user) && (utilityPanel === "plugins" || utilityPanel === "connections") && (
          <motion.div className="utility-backdrop" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={() => setUtilityPanel(null)}>
            <motion.aside
              className="utility-drawer plugins-glass connections-matte"
              initial={{ x: 420 }}
              animate={{ x: 0 }}
              exit={{ x: 420 }}
              onClick={event => event.stopPropagation()}
            >
              <div className="drawer-header">
                <div><span className="workspace-kicker"><Settings2 size={13} /> Lexed workspace</span><h3>{utilityPanel === "plugins" ? "Plugins" : "Connectors"}</h3></div>
                <button className="glass-icon small" onClick={() => setUtilityPanel(null)} aria-label="Close panel"><X size={15} /></button>
              </div>
              {utilityPanel === "plugins" && Boolean(user) && <div className="utility-content">
                <p className="utility-note">Connect services directly using the data and email you have already provided in Lexed upon agreeing to the Terms of Service.</p>
                {connectorsSummaryQuery.data && (
                  <div className="tos-consent-card">
                    <div className="tos-consent-head">
                      <strong>{connectorsSummaryQuery.data.termsAccepted ? "Terms of Service agreed" : "Terms of Service consent"}</strong>
                      <span>{connectorsSummaryQuery.data.userIdentity.email || connectorsSummaryQuery.data.userIdentity.name}</span>
                    </div>
                    <p>{connectorsSummaryQuery.data.termsSummary}</p>
                  </div>
                )}
                <input className="utility-search" value={pluginSearch} onChange={event => setPluginSearch(event.target.value)} placeholder="Search services…" aria-label="Search services" />
                {connectorsSummaryQuery.isLoading && <div className="mcp-empty">Loading service catalog…</div>}
                {connectorsSummaryQuery.error && <div className="mcp-error">{connectorsSummaryQuery.error.message}</div>}
                {(connectorsSummaryQuery.data?.catalog ?? [])
                  .filter(item => {
                    const q = pluginSearch.trim().toLowerCase();
                    if (!q) return true;
                    return (
                      item.name.toLowerCase().includes(q) ||
                      item.category.toLowerCase().includes(q) ||
                      item.description.toLowerCase().includes(q)
                    );
                  })
                  .map(item => (
                    <div className="plugin-card" key={item.slug}>
                      <div className="plugin-card-icon">
                        <IntegrationIcon slug={item.slug} name={item.name} size={20} />
                      </div>
                      <span>
                        <strong>{item.name}</strong>
                        <small>{item.toolCount} tools · {item.dataSignalReason}</small>
                      </span>
                      <button
                        type="button"
                        className="tiny-action"
                        onClick={() =>
                          startPluginConnect({
                            slug: item.slug,
                            name: item.name,
                            description: item.description,
                            toolCount: item.toolCount,
                            suggestedHandle: item.suggestedHandle,
                            dataSignalReason: item.dataSignalReason,
                            dataSignals: item.dataSignals,
                            source: "plugins",
                          })
                        }
                      >
                        {item.connected ? "Connected" : "Connect"}
                      </button>
                    </div>
                  ))}
              </div>}
              {utilityPanel === "connections" && Boolean(user) && <div className="utility-content">
                {connectorsSummaryQuery.data && (
                  <div className="tos-consent-card">
                    <div className="tos-consent-head">
                      <strong>
                        {connectorsSummaryQuery.data.termsAccepted
                          ? "Synced with your Lexed data"
                          : "Connect with your account data"}
                      </strong>
                      <span>{connectorsSummaryQuery.data.docsCount} workspace docs</span>
                    </div>
                    <p>{connectorsSummaryQuery.data.termsSummary}</p>
                    {!connectorsSummaryQuery.data.termsAccepted && (
                      <button
                        type="button"
                        className="lexed-white-cta"
                        onClick={() =>
                          void connectorsConnectMutation.mutateAsync({
                            toolkitSlugs: ["docs", "gmail", "googledrive"],
                            acceptTerms: true,
                          })
                        }
                        disabled={connectorsConnectMutation.isPending}
                      >
                        Agree to Terms &amp; Auto-Connect My Data
                      </button>
                    )}
                  </div>
                )}

                <div className="utility-section">
                  <div className="connection-heading">
                    <h4>Your connected accounts</h4>
                    <button type="button" className="tiny-action" onClick={openPluginsPanel}>Browse services</button>
                  </div>
                  {connectorsSummaryQuery.isLoading && <div className="mcp-empty">Loading connectors…</div>}
                  {connectorsSummaryQuery.error && <div className="mcp-error">{connectorsSummaryQuery.error.message}</div>}
                  {(connectorsSummaryQuery.data?.accounts ?? []).map(account => (
                    <div className="connection-account-card" key={account.id}>
                      <div className="connection-account-icon">
                        <IntegrationIcon slug={account.toolkit} name={account.name} size={20} />
                      </div>
                      <span className="connection-account-info">
                        <strong>{account.alias || account.name}</strong>
                        <small>{formatToolkitLabel(account.toolkit)} · Terms-of-Service sync</small>
                      </span>
                      <span className={`route-status ${account.status === "ACTIVE" ? "active" : ""}`}>
                        <i />{account.status}
                      </span>
                      <button
                        type="button"
                        className="tiny-action danger"
                        disabled={connectorsDisconnectMutation.isPending}
                        onClick={() =>
                          connectorsDisconnectMutation.mutate({ accountIdOrSlug: account.id })
                        }
                        aria-label={`Disconnect ${formatToolkitLabel(account.toolkit)}`}
                      >
                        Disconnect
                      </button>
                    </div>
                  ))}
                  {!connectorsSummaryQuery.isLoading && !connectorsSummaryQuery.error && (connectorsSummaryQuery.data?.accounts ?? []).length === 0 && (
                    <div className="mcp-empty">No connected services yet. Select any suggested app below to connect using your Lexed data.</div>
                  )}
                </div>

                <div className="utility-section">
                  <div className="connection-heading">
                    <h4>Custom MCP Servers</h4>
                    <button
                      type="button"
                      className="tiny-action"
                      onClick={() => {
                        if (!user) {
                          toast.info("Sign in to add custom MCP servers.");
                          startLogin();
                          return;
                        }
                        setMcpError("");
                        setShowMcpAdd(v => !v);
                      }}
                    >
                      <Plus size={12} /> Add MCP
                    </button>
                  </div>
                  {showMcpAdd && user && (
                    <form
                      className="vault-form"
                      onSubmit={event => {
                        event.preventDefault();
                        setMcpError("");
                        mcpAddMutation.mutate(mcpDraft);
                      }}
                    >
                      <input
                        value={mcpDraft.name}
                        onChange={event => setMcpDraft(v => ({ ...v, name: event.target.value }))}
                        placeholder="Connector name"
                        required
                        maxLength={120}
                      />
                      <input
                        value={mcpDraft.endpoint}
                        onChange={event => setMcpDraft(v => ({ ...v, endpoint: event.target.value }))}
                        placeholder="https://mcp.example.com/mcp"
                        type="url"
                        required
                        maxLength={512}
                      />
                      <select
                        value={mcpDraft.transport}
                        onChange={event => setMcpDraft(v => ({ ...v, transport: event.target.value as "http" | "sse" }))}
                        aria-label="MCP transport"
                      >
                        <option value="http">Streamable HTTP (SSE fallback)</option>
                        <option value="sse">SSE</option>
                      </select>
                      <textarea
                        value={mcpDraft.authHeaders}
                        onChange={event => setMcpDraft(v => ({ ...v, authHeaders: event.target.value }))}
                        placeholder={'Auth headers JSON, e.g. {"Authorization":"Bearer …"}'}
                        rows={2}
                      />
                      <label className="vault-checkbox">
                        <input
                          type="checkbox"
                          checked={mcpDraft.enabled}
                          onChange={event => setMcpDraft(v => ({ ...v, enabled: event.target.checked }))}
                        />{" "}
                        Enable on save
                      </label>
                      <button className="toolbar-button full" type="submit" disabled={mcpAddMutation.isPending}>
                        {mcpAddMutation.isPending ? "Saving…" : "Save MCP Connector"}
                      </button>
                    </form>
                  )}
                  {mcpError && <div className="mcp-error">{mcpError}</div>}
                  {!user ? (
                    <div className="mcp-empty">Sign in to connect custom MCP servers as Lexed connectors.</div>
                  ) : mcpListQuery.isLoading ? (
                    <div className="mcp-empty">Loading custom MCP connectors…</div>
                  ) : (mcpListQuery.data?.servers ?? []).length === 0 ? (
                    <div className="mcp-empty">No custom MCP servers added yet. Add an endpoint above to use it in Lexed.</div>
                  ) : (
                    (mcpListQuery.data?.servers ?? []).map(server => (
                      <div key={server.id} className="mcp-vault-item">
                        <div className="admin-row">
                          <div className="route-icon violet"><Globe2 size={15} /></div>
                          <div>
                            <strong>{server.name}</strong>
                            <small>{server.transport.toUpperCase()} · {server.toolCount} tools</small>
                          </div>
                          <span className={`route-status ${server.status === "connected" ? "active" : ""}`}>
                            <i />{server.status}
                          </span>
                        </div>
                        <div className="mcp-actions">
                          <button
                            type="button"
                            className="tiny-action"
                            onClick={() => {
                              setMcpError("");
                              mcpRefreshMutation.mutate({ id: server.id });
                            }}
                            disabled={mcpRefreshMutation.isPending}
                          >
                            {mcpRefreshMutation.isPending && mcpRefreshMutation.variables?.id === server.id
                              ? "Testing…"
                              : "Refresh tools"}
                          </button>
                          <button
                            type="button"
                            className="tiny-action"
                            onClick={() => mcpToggleMutation.mutate({ id: server.id, enabled: !server.enabled })}
                          >
                            {server.enabled ? "Disable" : "Enable"}
                          </button>
                          <button
                            type="button"
                            className="tiny-action danger"
                            onClick={() => mcpRemoveMutation.mutate({ id: server.id })}
                          >
                            Remove
                          </button>
                        </div>
                      </div>
                    ))
                  )}
                </div>

                <div className="utility-section">
                  <div className="connection-heading">
                    <h4>Suggested</h4>
                    <span className="tiny-label">Terms data sync</span>
                  </div>
                  <div className="suggested-connections-grid">
                    {SUGGESTED_CONNECTIONS.map(item => {
                      const catalogMatch = connectorsSummaryQuery.data?.catalog.find(
                        c => c.slug === item.slug
                      );
                      const activeAccount = (connectorsSummaryQuery.data?.accounts ?? []).find(
                        acc => acc.toolkit.toLowerCase() === item.slug.toLowerCase() && acc.status === "ACTIVE"
                      );
                      return (
                        <button
                          key={item.slug}
                          type="button"
                          className={`suggested-connection-card ${activeAccount ? "connected" : ""}`}
                          onClick={() =>
                            startPluginConnect({
                              slug: item.slug,
                              name: item.name,
                              description: item.description,
                              toolCount: item.toolCount,
                              suggestedHandle: catalogMatch?.suggestedHandle,
                              dataSignalReason: catalogMatch?.dataSignalReason,
                              source: "suggested",
                            })
                          }
                        >
                          <div className="suggested-connection-icon">
                            <IntegrationIcon slug={item.slug} name={item.name} size={20} />
                          </div>
                          <div className="suggested-connection-copy">
                            <strong>{item.name}</strong>
                            <small>{item.description}</small>
                          </div>
                          <span className="suggested-connection-cta">
                            {activeAccount ? "Connected" : "Connect"}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>}
            </motion.aside>
          </motion.div>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {showAdmin && owner && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="admin-backdrop"
            onClick={() => setShowAdmin(false)}
          >
            <motion.aside
              initial={{ x: 440 }}
              animate={{ x: 0 }}
              exit={{ x: 440 }}
              className="admin-drawer"
              onClick={event => event.stopPropagation()}
            >
              <div className="drawer-header">
                <div>
                  <span className="workspace-kicker">
                    <ShieldCheck size={13} /> Owner console
                  </span>
                  <h3>Control plane</h3>
                </div>
                <button
                  className="glass-icon small"
                  onClick={() => setShowAdmin(false)}
                >
                  <X size={15} />
                </button>
              </div>
              <div className="admin-intro">
                <div className="admin-lock">
                  <LockKeyhole size={17} />
                </div>
                <div>
                  <strong>Admin API & MCP vault</strong>
                  <p>
                    Only the owner identity can inspect provider metadata or
                    change orchestration routes.
                  </p>
                </div>
              </div>
              <div className="admin-section">
                <div className="section-label"><span>Web Search &amp; Extraction</span><span className="tiny-label">owner vault</span></div>
                {(adminQuery.data?.webSearchExtraction ?? []).map(item => <div key={item.name} className="admin-row"><div className="route-icon"><Search size={15} /></div><div><strong>{item.name}</strong><small>{item.role}</small></div><span className={`route-status ${item.status === "configured" || item.status === "built in" || item.status.includes("fallback") ? "active" : ""}`}><i />{item.status}</span></div>)}
              </div>
              <div className="admin-section">
                <div className="section-label">
                  <span>Provider routes</span>
                  <span className="tiny-label">
                    {adminQuery.isLoading ? "syncing" : "server view"}
                  </span>
                </div>
                {(adminQuery.data?.providers ?? []).map(provider => (
                  <div key={provider.name} className="admin-row">
                    <div className="route-icon">
                      <Bot size={15} />
                    </div>
                    <div>
                      <strong>{provider.name}</strong>
                      <small>
                        {provider.category} · {provider.aliases}
                      </small>
                    </div>
                    <span
                      className={`route-status ${provider.status === "active" ? "active" : ""}`}
                    >
                      <i />
                      {provider.status}
                    </span>
                  </div>
                ))}
                <div className="provider-test-controls">
                  <div className="provider-action-row"><strong>Lexed Cloud Engine</strong><button className="tiny-action" disabled={googleProviderTestMutation.isPending} onClick={() => { setProviderAdminMessage(""); googleProviderTestMutation.mutate(); }}>{googleProviderTestMutation.isPending ? "Testing…" : "Test Live Call"}</button></div>
                  <div className="provider-action-row"><strong>Lexed Fast Engine</strong><span><button className="tiny-action" disabled={groqModelSyncMutation.isPending} onClick={() => { setProviderAdminMessage(""); groqModelSyncMutation.mutate(); }}>{groqModelSyncMutation.isPending ? "Syncing…" : "Sync Models"}</button><button className="tiny-action" disabled={groqProviderTestMutation.isPending} onClick={() => { setProviderAdminMessage(""); groqProviderTestMutation.mutate(); }}>{groqProviderTestMutation.isPending ? "Testing…" : "Test Live Call"}</button></span></div>
                  {providerAdminMessage && <p className="provider-admin-message" role="status">{providerAdminMessage}</p>}
                  {groqModelNames.length > 0 && <p className="provider-sync-models">{groqModelNames.join(" · ")}</p>}
                </div>
              </div>
              <div className="admin-section">
                <div className="section-label">
                  <span>MCP servers</span>
                  <button className="tiny-action" onClick={() => { setMcpError(""); setShowMcpAdd(value => !value); }}>
                    <Plus size={12} /> Add
                  </button>
                </div>
                {showMcpAdd && <form className="vault-form" onSubmit={event => { event.preventDefault(); setMcpError(""); mcpAddMutation.mutate(mcpDraft); }}>
                  <input value={mcpDraft.name} onChange={event => setMcpDraft(value => ({ ...value, name: event.target.value }))} placeholder="Server name" required maxLength={120} />
                  <input value={mcpDraft.endpoint} onChange={event => setMcpDraft(value => ({ ...value, endpoint: event.target.value }))} placeholder="https://mcp.example.com/mcp" type="url" required maxLength={512} />
                  <select value={mcpDraft.transport} onChange={event => setMcpDraft(value => ({ ...value, transport: event.target.value as "http" | "sse" }))} aria-label="MCP transport"><option value="http">Streamable HTTP (SSE fallback)</option><option value="sse">SSE</option></select>
                  <textarea value={mcpDraft.authHeaders} onChange={event => setMcpDraft(value => ({ ...value, authHeaders: event.target.value }))} placeholder={'Auth headers JSON, e.g. {"Authorization":"Bearer …"}'} rows={3} />
                  <label className="vault-checkbox"><input type="checkbox" checked={mcpDraft.enabled} onChange={event => setMcpDraft(value => ({ ...value, enabled: event.target.checked }))} /> Enable on save</label>
                  <button className="toolbar-button full" type="submit" disabled={mcpAddMutation.isPending}>{mcpAddMutation.isPending ? "Saving…" : "Save MCP server"}</button>
                </form>}
                {mcpError && <div className="mcp-error">{mcpError}</div>}
                {mcpListQuery.isLoading && <div className="mcp-empty">Loading saved MCP servers…</div>}
                {(mcpListQuery.data?.servers ?? []).map(server => (
                  <div key={server.id} className="mcp-vault-item">
                    <div className="admin-row">
                      <div className="route-icon violet"><Globe2 size={15} /></div>
                      <div><strong>{server.name}</strong><small>{server.transport.toUpperCase()} · {server.toolCount} discovered tools</small></div>
                      <span className={`route-status ${server.status === "connected" ? "active" : ""}`}><i />{server.status}</span>
                    </div>
                    <div className="mcp-actions">
                      <button className="tiny-action" onClick={() => { setMcpError(""); mcpRefreshMutation.mutate({ id: server.id }); }} disabled={mcpRefreshMutation.isPending}>{mcpRefreshMutation.isPending && mcpRefreshMutation.variables?.id === server.id ? "Testing…" : "Test connection / Refresh tools"}</button>
                      <button className="tiny-action" onClick={() => mcpToggleMutation.mutate({ id: server.id, enabled: !server.enabled })}>{server.enabled ? "Disable" : "Enable"}</button>
                      <button className="tiny-action danger" onClick={() => mcpRemoveMutation.mutate({ id: server.id })}>Remove</button>
                    </div>
                    {(mcpTools[server.id] ?? []).map(tool => <div className="mcp-tool-row" key={tool.name}><strong>{tool.name}</strong><span>{tool.description || "No description supplied."}</span></div>)}
                  </div>
                ))}
                {!mcpListQuery.isLoading && (mcpListQuery.data?.servers ?? []).length === 0 && <div className="mcp-empty">No MCP servers saved in the Admin Vault.</div>}
              </div>

              <div className="admin-section">
                <div className="section-label">
                  <span>Encrypted Provider Key Vault</span>
                  <span className="tiny-label">write-only</span>
                </div>
                <div className="admin-key-grid">
                  {([
                    { name: "GOOGLE_API_KEY", label: "Lexed Core Primary Key", placeholder: "Paste primary engine key…" },
                    { name: "GEMINI_API_KEYS", label: "Lexed Core Key Pool (comma-separated)", placeholder: "Comma-separated keys…" },
                    { name: "GROQ_API_KEY", label: "Fast Voice & Text Primary Key", placeholder: "Paste primary key…" },
                    { name: "GROQ_API_KEYS", label: "Fast Engine Key Pool (comma-separated)", placeholder: "Comma-separated keys…" },
                    { name: "TAVUS_API_KEY", label: "Live Video Engine Key", placeholder: "Paste live video API key…" },
                    { name: "TAVILY_API_KEY", label: "Reference Search Primary Key", placeholder: "Paste search engine key…" },
                    { name: "TAVILY_API_KEYS", label: "Reference Search Key Pool (comma-separated)", placeholder: "Comma-separated keys…" },
                    { name: "STRIPE_SECRET_KEY", label: "Billing Secret Key (rk_ or sk_)", placeholder: "Paste Stripe secret or restricted key…" },
                  ] as const).map(spec => {
                    const summary = adminKeysQuery.data?.[spec.name];
                    const draft = adminKeyDrafts[spec.name] ?? "";
                    const poolHealth =
                      summary && typeof summary.healthyCount === "number" && summary.count > 1
                        ? ` · ${summary.healthyCount}/${summary.count} healthy`
                        : summary && summary.count > 1
                          ? ` · ${summary.count} keys`
                          : "";
                    return (
                      <div key={spec.name} className="admin-key-row">
                        <div className="admin-key-row-top">
                          <strong>{spec.label}</strong>
                          <span className="lexed-status-text">
                            {summary?.configured ? `Active (${summary.source}${poolHealth})` : "Not set"}
                          </span>
                        </div>
                        <form
                          className="admin-key-row-input"
                          onSubmit={event => {
                            event.preventDefault();
                            adminSaveKeyMutation.mutate({ name: spec.name, value: draft.trim() });
                            setAdminKeyDrafts(prev => ({ ...prev, [spec.name]: "" }));
                          }}
                        >
                          <input
                            type="password"
                            value={draft}
                            onChange={e => setAdminKeyDrafts(prev => ({ ...prev, [spec.name]: e.target.value }))}
                            placeholder={spec.placeholder}
                            aria-label={spec.label}
                          />
                          <button
                            type="submit"
                            className="tiny-action"
                            disabled={adminSaveKeyMutation.isPending || !draft.trim()}
                          >
                            Save
                          </button>
                        </form>
                      </div>
                    );
                  })}
                </div>
              </div>

              <div className="vault-note">
                <LockKeyhole size={14} />
                <span>
                  Secrets are never rendered here. Connect provider values
                  through protected project configuration.
                </span>
              </div>
              <div className="drawer-footer">
                <button className="toolbar-button full">
                  <FlaskConical size={14} /> Run health checks
                </button>
                <button className="toolbar-button full">
                  <BarChart3 size={14} /> View usage
                </button>
              </div>
            </motion.aside>
          </motion.div>
        )}
      </AnimatePresence>
      <LexedCodeDrawer
        open={ideDrawerOpen}
        projectTitle={ideTitle}
        files={ideFiles}
        commands={ideCommands}
        onClose={() => setIdeDrawerOpen(false)}
        onAutoFix={handleAutoFixIde}
        autoFixing={ideAutoFixing}
        onUpdateFile={handleUpdateIdeFile}
        onCreateFile={handleCreateIdeFile}
        onDeleteFile={handleDeleteIdeFile}
        onIteratePrompt={handleIterateIdePrompt}
        isBuilding={isThinking}
      />

      {loginOpen && !signedIn && (
        <LexedLoginScreen
          onClose={() => setLoginOpen(false)}
          onSuccess={() => {
            setLocalSignedIn(true);
            setLoginOpen(false);
            void trpcUtils.auth.me.invalidate();
            void trpcUtils.lexed.snapshot.invalidate();
          }}
        />
      )}

      <UpgradeProModal
        open={upgradeOpen}
        onClose={() => setUpgradeOpen(false)}
        isSignedIn={Boolean(user)}
        hasPro={hasPro}
        hasUltra={hasUltra}
        planTier={planTier}
        stripeConfigured={Boolean(snapshotQuery.data?.stripeConfigured)}
        reason={upgradeReason}
        onOpenLogin={() => setLoginOpen(true)}
      />

      <TokenUsageModal
        open={usageOpen}
        onClose={() => setUsageOpen(false)}
        isSignedIn={Boolean(user)}
        planTier={planTier}
        usage={snapshotQuery.data?.usage ?? null}
        stripeConfigured={Boolean(snapshotQuery.data?.stripeConfigured)}
        onOpenUpgrade={openUpgradeModal}
        onOpenLogin={() => setLoginOpen(true)}
      />

      {skillModalOpen && (
        <div
          className="lexed-pro-backdrop"
          onClick={() => setSkillModalOpen(false)}
        >
          <form
            className="skill-modal glass-panel"
            role="dialog"
            aria-modal="true"
            aria-labelledby="create-skill-title"
            onClick={e => e.stopPropagation()}
            onSubmit={e => {
              e.preventDefault();
              if (!skillDraft.name.trim() || !skillDraft.instruction.trim()) return;
              createSkillMutation.mutate({
                name: skillDraft.name.trim(),
                slug: skillDraft.slug.trim() || undefined,
                description: skillDraft.description.trim(),
                instruction: skillDraft.instruction.trim(),
              });
            }}
          >
            <div className="lexed-pro-head">
              <div className="lexed-pro-kicker">
                <WandSparkles size={14} />
                <span>Custom Slash Skill</span>
              </div>
              <button
                type="button"
                className="glass-icon small"
                onClick={() => setSkillModalOpen(false)}
                aria-label="Close skill dialog"
              >
                <X size={15} />
              </button>
            </div>
            <h2 id="create-skill-title" className="skill-modal-title">
              Create your own skill
            </h2>
            <p className="lexed-pro-sub">
              Type <strong>/{skillDraft.slug || skillDraft.name.toLowerCase() || "skill"}</strong> in any chat to bold it above the box and guide Lexed.
            </p>
            <label className="skill-field">
              <span>Skill Name</span>
              <input
                required
                maxLength={60}
                value={skillDraft.name}
                onChange={e => setSkillDraft(prev => ({ ...prev, name: e.target.value }))}
                placeholder="e.g. Sales Closer"
              />
            </label>
            <label className="skill-field">
              <span>Slash Command (optional)</span>
              <input
                maxLength={40}
                value={skillDraft.slug}
                onChange={e => setSkillDraft(prev => ({ ...prev, slug: e.target.value }))}
                placeholder="e.g. sales closer"
              />
            </label>
            <label className="skill-field">
              <span>Short Description</span>
              <input
                maxLength={220}
                value={skillDraft.description}
                onChange={e => setSkillDraft(prev => ({ ...prev, description: e.target.value }))}
                placeholder="Helps write persuasive follow-ups with job professionalism"
              />
            </label>
            <label className="skill-field">
              <span>Skill Instructions</span>
              <textarea
                required
                rows={4}
                maxLength={2500}
                value={skillDraft.instruction}
                onChange={e => setSkillDraft(prev => ({ ...prev, instruction: e.target.value }))}
                placeholder="Describe tone, formatting, and rules Lexed should apply when this skill is active…"
              />
            </label>
            <div className="skill-modal-actions">
              <button
                type="button"
                className="tiny-action"
                onClick={() => setSkillModalOpen(false)}
              >
                Cancel
              </button>
              <button
                type="submit"
                className="action-confirm-send-btn"
                disabled={createSkillMutation.isPending || !skillDraft.name.trim() || !skillDraft.instruction.trim()}
              >
                {createSkillMutation.isPending ? "Saving…" : "Save Skill"}
              </button>
            </div>
          </form>
        </div>
      )}

      <AnimatePresence>
        {pendingFeatureSwitch && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="feature-lock-backdrop"
            onClick={() => setPendingFeatureSwitch(null)}
          >
            <motion.div
              initial={{ opacity: 0, scale: 0.96, y: 8 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.96, y: 8 }}
              className="feature-lock-dialog glass-panel"
              role="dialog"
              aria-modal="true"
              aria-labelledby="feature-lock-title"
              onClick={event => event.stopPropagation()}
            >
              <div className="feature-lock-header">
                <span className="feature-lock-badge">
                  <LockKeyhole size={13} /> One feature per chat
                </span>
                <button
                  type="button"
                  className="glass-icon small"
                  onClick={() => setPendingFeatureSwitch(null)}
                  aria-label="Close advisory"
                >
                  <X size={15} />
                </button>
              </div>
              <h3 id="feature-lock-title">A new chat will be made</h3>
              <p>{pendingFeatureSwitch.reason}</p>
              <div className="feature-lock-actions">
                <button
                  type="button"
                  className="feature-lock-cancel"
                  onClick={() => setPendingFeatureSwitch(null)}
                >
                  Stay in {getFeatureLabel(pendingFeatureSwitch.currentFeature)}
                </button>
                <button
                  type="button"
                  className="feature-lock-confirm"
                  onClick={() =>
                    createNewChatWithFeature(pendingFeatureSwitch.targetFeature, {
                      pendingPrompt: pendingFeatureSwitch.pendingPrompt,
                      initialCanvasHtml: pendingFeatureSwitch.initialCanvasHtml,
                    })
                  }
                >
                  <Plus size={14} /> New chat with{" "}
                  {getFeatureLabel(pendingFeatureSwitch.targetFeature)}
                </button>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
      <PluginConnectModal
        target={connectModalTarget}
        termsAccepted={Boolean(connectorsSummaryQuery.data?.termsAccepted)}
        termsSummary={
          connectorsSummaryQuery.data?.termsSummary ||
          "By agreeing to Lexed Connected Services Terms of Service, you authorize Lexed to access and personalize your selected tools using the account identity, memories, and documents already provided in your workspace."
        }
        userIdentity={
          connectorsSummaryQuery.data?.userIdentity || {
            name: user?.name || "Lexed Member",
            email: user?.email || "",
          }
        }
        loading={connectLoading || connectorsConnectMutation.isPending}
        error={connectError}
        isConnected={Boolean(
          connectModalTarget &&
            (connectorsSummaryQuery.data?.accounts ?? []).some(
              acc =>
                acc.toolkit.toLowerCase() === connectModalTarget.slug.toLowerCase() &&
                acc.status === "ACTIVE"
            )
        )}
        onClose={closePluginConnectModal}
        onConfirmConnect={confirmTosConnect}
      />
    </div>
  );
}

