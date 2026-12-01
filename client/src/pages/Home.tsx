import { AnimatePresence, motion } from "framer-motion";
import {
  ArrowUp,
  BarChart3,
  Bot,
  BrainCircuit,
  Check,
  ChevronDown,
  CircleHelp,
  Code2,
  Command,
  FileCode2,
  FileText,
  FlaskConical,
  Globe2,
  Image as ImageIcon,
  Infinity as InfinityIcon,
  Layers3,
  LayoutTemplate,
  LifeBuoy,
  Link2,
  LogOut,
  Trash2,
  LockKeyhole,
  Menu,
  MessageSquare,
  MoreHorizontal,
  Paperclip,
  PanelLeft,
  Play,
  Plus,
  Puzzle,
  Search,
  Send,
  Settings2,
  ShieldCheck,
  Sparkles,
  Square,
  UploadCloud,
  Video,
  WandSparkles,
  X,
  Zap,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Streamdown } from "streamdown";
import { startLogin } from "@/const";
import { trpc } from "@/lib/trpc";
import LexedCodeWorkspace from "@/components/LexedCodeWorkspace";

const MODELS = [
  { name: "Jaer 4.5", note: "Fast everyday work", tone: "cyan" },
  { name: "Jaer 4.8", note: "Precision coding", tone: "cyan" },
  { name: "Maer 3.6", note: "Creative + multimodal", tone: "coral" },
  { name: "Maer 4.3", note: "Visual long-context", tone: "coral" },
  { name: "Nore 5.1", note: "Deep analysis", tone: "violet" },
  { name: "Nore 5.2", note: "Multi-step reasoning", tone: "violet" },
  { name: "Soka 5.5", note: "Flagship omni-model", tone: "gold" },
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
    label: "Create Video",
    description: "Render a motion concept",
    icon: Video,
    accent: "coral",
  },
  {
    id: "canvas",
    label: "Create Canvas",
    description: "Build a live artifact",
    icon: LayoutTemplate,
    accent: "violet",
  },
  {
    id: "agent",
    label: "Agent Mode",
    description: "Research, inspect sources, and work across steps",
    icon: BrainCircuit,
    accent: "gold",
  },
  {
    id: "research",
    label: "Deep Research",
    description: "Search, compare, cite",
    icon: Globe2,
    accent: "gold",
  },
  {
    id: "upload",
    label: "Upload Files",
    description: "PDF, docs, images, code",
    icon: UploadCloud,
    accent: "slate",
  },
] as const;

type ModelName = (typeof MODELS)[number]["name"];
type ThinkingName = (typeof THINKING)[number]["id"];
type ToolId = (typeof TOOLS)[number]["id"] | "code";
type UtilityPanel = "settings" | "plugins" | "connections";
type Message = {
  id: string;
  role: "user" | "assistant";
  content: string;
  meta?: string;
  continuable?: boolean;
  finishReason?: string;
  context?: "canvas";
  agentMode?: boolean;
  agentSteps?: AgentStep[];
  agentEvidence?: AgentEvidence[];
};

type AgentStep = { step: number; tool: string; status: "running" | "complete" | "error"; text: string };
type AgentEvidence = { step: number; title: string; url: string; domain: string; summary: string };

type Conversation = {
  id: string;
  title: string;
  time: string;
  active?: boolean;
  messages: Message[];
};

type ResearchSource = {
  citation: number;
  url: string;
  domain: string;
  title: string;
  snippet: string;
  favicon: string;
};

type ResearchStage = {
  stage: number;
  label: string;
  status: "active" | "complete";
};

async function inspectGlbMetadata(file: File) {
  if (file.size < 20 || file.size > 150 * 1024 * 1024) throw new Error("GLB file must be between 20 bytes and 150 MB.");
  const header = await file.slice(0, 20).arrayBuffer();
  const view = new DataView(header);
  if (view.getUint32(0, true) !== 0x46546c67 || view.getUint32(4, true) !== 2) throw new Error("Only binary glTF 2.0 (.glb) files are supported.");
  const jsonLength = view.getUint32(12, true);
  const chunkType = view.getUint32(16, true);
  if (chunkType !== 0x4e4f534a || jsonLength > 12 * 1024 * 1024 || 20 + jsonLength > file.size) throw new Error("The GLB JSON metadata chunk is invalid or too large.");
  const metadata = JSON.parse(new TextDecoder().decode(await file.slice(20, 20 + jsonLength).arrayBuffer()).replace(/\0+\s*$/, ""));
  const nodes = Array.isArray(metadata.nodes) ? metadata.nodes : [];
  const nodeNames = nodes.map((node: any, index: number) => typeof node?.name === "string" ? node.name : `node_${index}`).slice(0, 100);
  const jointIndices = new Set<number>((Array.isArray(metadata.skins) ? metadata.skins : []).flatMap((skin: any) => Array.isArray(skin?.joints) ? skin.joints : []));
  const jointNames = [...jointIndices].map(index => nodes[index]?.name || `node_${index}`).slice(0, 80);
  const animationNames = (Array.isArray(metadata.animations) ? metadata.animations : []).map((animation: any, index: number) => animation?.name || `animation_${index}`).slice(0, 80);
  const meshNames = (Array.isArray(metadata.meshes) ? metadata.meshes : []).map((mesh: any, index: number) => mesh?.name || `mesh_${index}`).slice(0, 80);
  const positions = (Array.isArray(metadata.meshes) ? metadata.meshes : []).flatMap((mesh: any) => (mesh?.primitives ?? []).map((primitive: any) => primitive?.attributes?.POSITION)).filter((index: unknown) => Number.isInteger(index));
  const accessors = positions.map((index: number) => metadata.accessors?.[index]).filter((accessor: any) => Array.isArray(accessor?.min) && Array.isArray(accessor?.max));
  const min = [0, 1, 2].map(axis => accessors.length ? Math.min(...accessors.map((accessor: any) => Number(accessor.min[axis] ?? 0))) : null);
  const max = [0, 1, 2].map(axis => accessors.length ? Math.max(...accessors.map((accessor: any) => Number(accessor.max[axis] ?? 0))) : null);
  const dimensions = accessors.length ? max.map((value, axis) => Number(value) - Number(min[axis])) : null;
  return JSON.stringify({ format: "glTF 2.0 binary", fileName: file.name, nodeNames, jointNames, animationClipNames: animationNames, meshNames, bounds: dimensions ? { min, max, dimensions } : "No POSITION accessor bounds found" });
}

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
  | { type: "text"; text: string }
  | { type: "agent_step"; step: AgentStep }
  | { type: "agent_evidence"; items: AgentEvidence[] }
  | { type: "complete"; finishReason: string; continuable?: boolean; toolSteps?: number }
  | { type: "error"; message: string };

async function readSseEvents(response: Response, onEvent: (event: ChatStreamEvent) => void) {
  if (!response.body) throw new Error("Lexed returned no event stream.");
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  const parseFrame = (frame: string) => {
    const data = frame.split(/\r?\n/).filter(line => line.startsWith("data:")).map(line => line.slice(5).trimStart()).join("\n");
    if (!data) return;
    let event: ChatStreamEvent;
    try { event = JSON.parse(data) as ChatStreamEvent; }
    catch { throw new Error("Lexed returned a malformed stream event."); }
    if (event && typeof event.type === "string") onEvent(event);
  };
  try {
    while (true) {
      const { value, done } = await reader.read();
      buffer += decoder.decode(value ?? new Uint8Array(), { stream: !done });
      const frames = buffer.split(/\r?\n\r?\n/);
      buffer = frames.pop() ?? "";
      for (const frame of frames) parseFrame(frame);
      if (done) break;
    }
    if (buffer.trim()) parseFrame(buffer);
  } finally {
    reader.releaseLock();
  }
}

const stripCanvasFences = (text: string) => text.replace(/^\s*```[a-zA-Z0-9_-]*\s*\n?/, "").replace(/\n?```\s*$/, "");

const safeAgentSourceUrl = (value: string) => {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password ? url.href : null;
  } catch {
    return null;
  }
};

const firstName = (name?: string | null) =>
  name?.trim().split(/\s+/)[0] || "there";
const composioErrorMessage = (error?: { message: string } | null) =>
  error?.message.includes("COMPOSIO_API_KEY is not configured")
    ? "Composio is not configured on the server yet. Add its key through protected runtime secrets, then reopen this panel."
    : error?.message;
const LEXED_EMBLEM_URL = "https://files.manuscdn.com/user_upload_by_module/session_file/310519663472573120/tlOYqeSJcLgQWEGa.png";
const LIVE_VOICES = [
  { name: "Kore", id: "Kore", group: "Female", tone: "firm & warm" },
  { name: "Aoede", id: "Aoede", group: "Female", tone: "breezy" },
  { name: "Zephyr", id: "Zephyr", group: "Female", tone: "bright" },
  { name: "Callirrhoe", id: "Callirrhoe", group: "Female", tone: "easy-going" },
  { name: "Leda", id: "Leda", group: "Female", tone: "youthful" },
  { name: "Puck", id: "Puck", group: "Male", tone: "upbeat" },
  { name: "Charon", id: "Charon", group: "Male", tone: "informative" },
  { name: "Fenrir", id: "Fenrir", group: "Male", tone: "excitable" },
  { name: "Orus", id: "Orus", group: "Male", tone: "firm" },
] as const;

export default function Home() {
  const { data: user, isLoading: authLoading } = trpc.auth.me.useQuery();
  const [utilityPanel, setUtilityPanel] = useState<UtilityPanel | null>(null);
  const [showAdmin, setShowAdmin] = useState(false);
  const [showMcpAdd, setShowMcpAdd] = useState(false);
  const [mcpTools, setMcpTools] = useState<Record<number, Array<{ name: string; description: string }>>>({});
  const [mcpDraft, setMcpDraft] = useState({ name: "", endpoint: "", transport: "http" as "http" | "sse", authHeaders: "", enabled: true });
  const [mcpError, setMcpError] = useState("");
  const [providerAdminMessage, setProviderAdminMessage] = useState("");
  const [groqModelNames, setGroqModelNames] = useState<string[]>([]);
  const [githubTokenDraft, setGithubTokenDraft] = useState("");
  const [githubVaultMessage, setGithubVaultMessage] = useState("");
  const [pluginSearch, setPluginSearch] = useState("");
  const snapshotQuery = trpc.lexed.snapshot.useQuery(undefined, {
    enabled: Boolean(user),
  });
  const memoriesQuery = trpc.lexed.memory.list.useQuery(undefined, { enabled: Boolean(user) });
  const adminQuery = trpc.lexed.adminOverview.useQuery(undefined, {
    enabled: Boolean(snapshotQuery.data?.isOwner),
  });
  const providerStatusQuery = trpc.lexed.providerStatus.useQuery(undefined, { enabled: Boolean(user) });
  const toolkitQuery = trpc.lexed.composio.toolkits.useQuery({ search: pluginSearch || undefined }, { enabled: utilityPanel === "plugins" && Boolean(user) });
  const composioAccountsQuery = trpc.lexed.composio.accounts.useQuery(undefined, { enabled: utilityPanel === "connections" && Boolean(user) });
  const mcpListQuery = trpc.lexed.mcp.list.useQuery(undefined, { enabled: Boolean(snapshotQuery.data?.isOwner && showAdmin) });
  const githubVaultQuery = trpc.lexed.githubVault.status.useQuery(undefined, { enabled: Boolean(snapshotQuery.data?.isOwner && showAdmin) });
  const githubTokenSaveMutation = trpc.lexed.githubVault.save.useMutation({ onSuccess: async () => { setGithubTokenDraft(""); setGithubVaultMessage("Read-only GitHub token saved encrypted."); await githubVaultQuery.refetch(); }, onError: error => setGithubVaultMessage(error.message) });
  const githubTokenClearMutation = trpc.lexed.githubVault.clear.useMutation({ onSuccess: async () => { setGithubTokenDraft(""); setGithubVaultMessage("GitHub token removed."); await githubVaultQuery.refetch(); }, onError: error => setGithubVaultMessage(error.message) });
  const composioConnectMutation = trpc.lexed.composio.connect.useMutation();
  const mcpAddMutation = trpc.lexed.mcp.add.useMutation({ onSuccess: () => { void mcpListQuery.refetch(); void adminQuery.refetch(); setShowMcpAdd(false); setMcpDraft({ name: "", endpoint: "", transport: "http", authHeaders: "", enabled: true }); } });
  const mcpToggleMutation = trpc.lexed.mcp.toggle.useMutation({ onSuccess: () => { void mcpListQuery.refetch(); void adminQuery.refetch(); } });
  const mcpRemoveMutation = trpc.lexed.mcp.remove.useMutation({ onSuccess: () => { void mcpListQuery.refetch(); void adminQuery.refetch(); } });
  const mcpRefreshMutation = trpc.lexed.mcp.refresh.useMutation({ onSuccess: (result, variables) => { setMcpTools(current => ({ ...current, [variables.id]: result.tools })); void mcpListQuery.refetch(); void adminQuery.refetch(); }, onError: error => setMcpError(error.message) });
  const googleProviderTestMutation = trpc.lexed.providers.testGoogle.useMutation({ onSuccess: result => setProviderAdminMessage(`${result.provider} live call passed · ${result.model}`), onError: error => setProviderAdminMessage(`Google live call failed: ${error.message}`) });
  const groqProviderTestMutation = trpc.lexed.providers.testGroq.useMutation({ onSuccess: result => setProviderAdminMessage(`${result.provider} live call passed · ${result.model}`), onError: error => setProviderAdminMessage(`Groq live call failed: ${error.message}`) });
  const groqModelSyncMutation = trpc.lexed.providers.syncGroqModels.useMutation({ onSuccess: result => { setGroqModelNames(result.models.map(modelInfo => modelInfo.id)); setProviderAdminMessage(`Groq model sync complete · ${result.count} models`); }, onError: error => setProviderAdminMessage(`Groq model sync failed: ${error.message}`) });
  const [modelOpen, setModelOpen] = useState(false);
  const [thinkingOpen, setThinkingOpen] = useState(false);
  const [plusOpen, setPlusOpen] = useState(false);
  const [model, setModel] = useState<ModelName>("Soka 5.5");
  const [thinking, setThinking] = useState<ThinkingName>("High");
  const [activeTool, setActiveTool] = useState<ToolId | null>(null);
  const [lexedCodeActive, setLexedCodeActive] = useState(false);
  const [showCodeDrawer, setShowCodeDrawer] = useState(false);
  const [codeRequest, setCodeRequest] = useState<{ id: string; prompt: string; model: string; glbMetadata?: string } | null>(null);
  const [composer, setComposer] = useState("");
  const [isThinking, setIsThinking] = useState(false);
  const [streamStatus, setStreamStatus] = useState("");
  const [showSidebar, setShowSidebar] = useState(true);
  const [profileOpen, setProfileOpen] = useState(false);
  const [attachment, setAttachment] = useState<string | null>(null);
  const [glbMetadata, setGlbMetadata] = useState<string | undefined>(undefined);
  const [glbMetadataError, setGlbMetadataError] = useState("");
  const [conversations, setConversations] = useState(initialConversations);
  const [activeConversationId, setActiveConversationId] = useState("launch");
  const [chatMenuId, setChatMenuId] = useState<string | null>(null);
  const [renamingConversationId, setRenamingConversationId] = useState<string | null>(null);
  const [conversationTitleDraft, setConversationTitleDraft] = useState("");
  const activeConversationIdRef = useRef(activeConversationId);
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
  const [canvasPrompt, setCanvasPrompt] = useState("");
  const [canvasCode, setCanvasCode] = useState(`<!doctype html>
<html><body style="font-family: system-ui; padding: 32px; background: #111; color: white">
  <h1>Your Canvas starts here</h1><p>Ask Lexed to build something.</p>
</body></html>`);
  const [canvasGenerating, setCanvasGenerating] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const agentAbortRef = useRef<AbortController | null>(null);
  const logoutMutation = trpc.auth.logout.useMutation();
  const saveMemoryMutation = trpc.lexed.memory.save.useMutation({ onSuccess: () => memoriesQuery.refetch() });
  const deleteMemoryMutation = trpc.lexed.memory.delete.useMutation({ onSuccess: () => memoriesQuery.refetch() });
  const [memoryDraft, setMemoryDraft] = useState("");
  const [liveChat, setLiveChat] = useState(false);
  const [liveListening, setLiveListening] = useState(false);
  const [liveVoice, setLiveVoice] = useState("Heart");
  const [liveError, setLiveError] = useState("");
  const recognitionRef = useRef<any>(null);
  const liveChatRef = useRef(false);
  const speechAudioRef = useRef<HTMLAudioElement | null>(null);
  const speechUrlRef = useRef<string | null>(null);

  const activeConversation =
    conversations.find(item => item.id === activeConversationId) ??
    conversations[0];
  const activeCanvasMessage = [...activeConversation.messages].reverse().find(message => message.context === "canvas");

  useEffect(() => {
    activeConversationIdRef.current = activeConversationId;
    setStreamStatus("");
  }, [activeConversationId]);
  const selectedThinking = THINKING.find(item => item.id === thinking)!;
  const owner = Boolean(snapshotQuery.data?.isOwner);
  const displayName = firstName(user?.name);
  const balanceLabel = owner
    ? "∞ Tokens"
    : `${snapshotQuery.data?.balance ?? 500} tokens`;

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

  const setTool = (tool: ToolId) => {
    setActiveTool(current => (current === tool ? null : tool));
    setLexedCodeActive(tool === "code" ? current => !current : false);
    setPlusOpen(false);
  };

  const startNewChat = () => {
    agentAbortRef.current?.abort();
    const conversation: Conversation = { id: crypto.randomUUID(), title: "New chat", time: "Just now", active: true, messages: [] };
    setConversations(items => [conversation, ...items.map(item => ({ ...item, active: false }))]);
    setActiveConversationId(conversation.id);
    setUtilityPanel(null);
    setShowAdmin(false);
    setComposer("");
    setActiveTool(null);
    setLexedCodeActive(false);
    setShowCodeDrawer(false);
    setGlbMetadata(undefined);
    setGlbMetadataError("");
    setAttachment(null);
    setShowSidebar(true);
    setChatMenuId(null);
    setRenamingConversationId(null);
  };

  const saveConversationRename = (conversationId: string) => {
    const title = conversationTitleDraft.trim().slice(0, 80);
    if (!title) return;
    setConversations(items => items.map(item => item.id === conversationId ? { ...item, title } : item));
    setRenamingConversationId(null);
    setChatMenuId(null);
  };

  const deleteConversation = (conversation: Conversation) => {
    if (!window.confirm(`Delete “${conversation.title}”? This can’t be undone.`)) return;
    const replacement = conversations.find(item => item.id !== conversation.id) ?? {
      id: crypto.randomUUID(), title: "New chat", time: "Just now", active: true, messages: [],
    };
    if (conversation.id === activeConversationId) {
      agentAbortRef.current?.abort();
      setActiveConversationId(replacement.id);
    }
    setConversations(items => {
      const remaining = items.filter(item => item.id !== conversation.id);
      return remaining.length ? remaining : [replacement];
    });
    setChatMenuId(null);
    if (renamingConversationId === conversation.id) setRenamingConversationId(null);
  };

  const appendMessageToConversation = (conversationId: string, message: Message) => {
    if (message.role === "assistant") {
      setJustSpokeId(message.id);
      window.setTimeout(() => setJustSpokeId(current => current === message.id ? null : current), 1800);
    }
    setConversations(items => items.map(conversation => conversation.id === conversationId ? {
      ...conversation,
      title: message.role === "user" && conversation.title === "New chat" ? message.content.slice(0, 42) : conversation.title,
      messages: [...conversation.messages, message],
      time: "Just now",
    } : conversation));
  };

  const appendMessage = (message: Message) => appendMessageToConversation(activeConversationId, message);

  const updateConversationMessage = (conversationId: string, messageId: string, update: (message: Message) => Message) => {
    setConversations(items => items.map(conversation => conversation.id === conversationId ? {
      ...conversation,
      messages: conversation.messages.map(message => message.id === messageId ? update(message) : message),
    } : conversation));
  };

  const streamChatTurn = async (conversationId: string, messageId: string, request: { prompt: string; history: Array<{ role: "user" | "assistant"; content: string }>; canvas?: boolean; initialContent?: string }) => {
    const response = await fetch("/api/chat/stream", {
      method: "POST",
      credentials: "include",
      headers: { "content-type": "application/json", accept: "text/event-stream" },
      body: JSON.stringify({ prompt: request.prompt, history: request.history, model, thinking, tools: request.canvas ? ["canvas"] : [] }),
    });
    if (!response.ok) {
      const body = await response.json().catch(() => null) as { message?: string } | null;
      throw new Error(body?.message || "Lexed could not start this turn.");
    }
    let assembled = "";
    let fullContent = request.initialContent ?? "";
    let completed = false;
    let finishReason = "STOP";
    let continuable = false;
    await readSseEvents(response, event => {
      if (event.type === "status") {
        if (activeConversationIdRef.current === conversationId) setStreamStatus(event.text);
      } else if (event.type === "text") {
        assembled += event.text;
        fullContent += event.text;
        updateConversationMessage(conversationId, messageId, message => ({ ...message, content: message.content + event.text }));
        if (request.canvas && activeConversationIdRef.current === conversationId) setCanvasCode(stripCanvasFences(fullContent));
      } else if (event.type === "complete") {
        completed = true;
        finishReason = event.finishReason;
        continuable = Boolean(event.continuable);
        updateConversationMessage(conversationId, messageId, message => ({ ...message, continuable, finishReason }));
      } else if (event.type === "error") {
        throw new Error(event.message || "Lexed could not complete that turn.");
      }
    });
    if (!completed) throw new Error("Lexed's stream ended before completion.");
    return { text: assembled, finishReason, continuable };
  };

  const runAgentTurn = async (prompt: string, conversationId: string) => {
    const assistantId = crypto.randomUUID();
    const controller = new AbortController();
    agentAbortRef.current = controller;
    appendMessageToConversation(conversationId, { id: assistantId, role: "assistant", content: "", meta: `Agent Mode · ${model} · ${thinking}`, agentMode: true, agentSteps: [] });
    try {
      const response = await fetch("/api/chat/agent", {
        method: "POST",
        credentials: "include",
        headers: { "content-type": "application/json", accept: "text/event-stream" },
        body: JSON.stringify({ prompt, history: activeConversation.messages.slice(-12).map(message => ({ role: message.role, content: message.content })), model, thinking }),
        signal: controller.signal,
      });
      if (!response.ok) {
        const body = await response.json().catch(() => null) as { message?: string } | null;
        throw new Error(body?.message || "Agent Mode could not start this turn.");
      }
      let completed = false;
      let receivedText = false;
      let assembled = "";
      await readSseEvents(response, event => {
        if (event.type === "status") {
          if (activeConversationIdRef.current === conversationId) setStreamStatus(event.text);
        } else if (event.type === "agent_step") {
          updateConversationMessage(conversationId, assistantId, message => ({
            ...message,
            agentSteps: [...(message.agentSteps ?? []).filter(step => step.step !== event.step.step), event.step].sort((a, b) => a.step - b.step),
          }));
        } else if (event.type === "agent_evidence") {
          updateConversationMessage(conversationId, assistantId, message => ({
            ...message,
            agentEvidence: [...(message.agentEvidence ?? []).filter(item => !event.items.some(incoming => incoming.url === item.url)), ...event.items].slice(-12),
          }));
        } else if (event.type === "text") {
          receivedText = true;
          assembled += event.text;
          updateConversationMessage(conversationId, assistantId, message => ({ ...message, content: message.content + event.text }));
        } else if (event.type === "complete") {
          completed = true;
          updateConversationMessage(conversationId, assistantId, message => ({ ...message, finishReason: event.finishReason, meta: `Agent Mode · ${model} · ${event.toolSteps ?? 0} steps` }));
        } else if (event.type === "error") {
          throw new Error(event.message || "Agent Mode could not complete this turn.");
        }
      });
      if (!completed || !receivedText) throw new Error("Agent Mode ended before returning a complete answer.");
      if (activeConversationIdRef.current === conversationId) {
        if (assembled) speakLive(assembled);
        void snapshotQuery.refetch();
      }
    } catch (error) {
      const stopped = controller.signal.aborted || (error instanceof Error && error.name === "AbortError");
      updateConversationMessage(conversationId, assistantId, message => ({
        ...message,
        content: message.content || (stopped ? "Agent Mode stopped." : error instanceof Error ? error.message : "Agent Mode could not complete this turn."),
        meta: stopped ? "Agent Mode · Stopped" : "Agent Mode · Paused",
      }));
    } finally {
      if (agentAbortRef.current === controller) agentAbortRef.current = null;
      setIsThinking(false);
      setStreamStatus("");
    }
  };

  const handleContinue = async (conversationId: string, message: Message) => {
    if (isThinking || !message.continuable) return;
    const conversation = conversations.find(item => item.id === conversationId);
    if (!conversation || !conversation.messages.some(item => item.id === message.id)) return;
    setIsThinking(true);
    setStreamStatus("Continuing from the last character...");
    try {
      const history = conversation.messages.slice(-12).map(item => ({ role: item.role, content: item.content }));
      const result = await streamChatTurn(conversationId, message.id, {
        prompt: "Continue generating the exact remaining output starting immediately from the last character without repeating anything",
        history,
        canvas: message.context === "canvas",
        initialContent: message.content,
      });
      if (message.context === "canvas" && activeConversationIdRef.current === conversationId) setCanvasCode(stripCanvasFences(message.content + result.text));
      if (activeConversationIdRef.current === conversationId) {
        if (message.context !== "canvas") speakLive(message.content + result.text);
        void snapshotQuery.refetch();
      }
    } catch (error) {
      updateConversationMessage(conversationId, message.id, current => ({ ...current, continuable: false, meta: "Turn paused" }));
      appendMessageToConversation(conversationId, { id: crypto.randomUUID(), role: "assistant", content: error instanceof Error ? error.message : "Lexed could not continue that turn.", meta: "Turn paused" });
    } finally {
      setIsThinking(false);
      setStreamStatus("");
    }
  };

  const speakLive = async (text: string) => {
    if (!liveChatRef.current || !("speechSynthesis" in window)) return;
    const speakInBrowser = () => {
      window.speechSynthesis.cancel();
      const utterance = new SpeechSynthesisUtterance(text.replace(/[*_#`\[\]]/g, ""));
      const selected = LIVE_VOICES.find(voice => voice.name === liveVoice);
      const voices = window.speechSynthesis.getVoices();
      const preferred = voices.find(voice => voice.name.toLowerCase().includes(selected?.name.toLowerCase() ?? ""))
        ?? voices.find(voice => selected?.group === "Female" ? /female|samantha|victoria|zira|karen/i.test(voice.name) : /male|daniel|david|alex|george/i.test(voice.name))
        ?? voices.find(voice => voice.lang.startsWith("en"));
      if (preferred) utterance.voice = preferred;
      utterance.rate = 1.02;
      utterance.pitch = selected?.group === "Female" ? 1.05 : 0.92;
      window.speechSynthesis.speak(utterance);
    };
    try {
      const response = await fetch("/api/speech/synthesize", {
        method: "POST",
        credentials: "include",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ text: text.slice(0, 3500), voice: liveVoice }),
      });
      if (!response.ok) throw new Error("Google voice playback is unavailable.");
      const url = URL.createObjectURL(await response.blob());
      if (speechUrlRef.current) URL.revokeObjectURL(speechUrlRef.current);
      speechUrlRef.current = url;
      speechAudioRef.current?.pause();
      const audio = new Audio(url);
      speechAudioRef.current = audio;
      audio.onended = () => {
        URL.revokeObjectURL(url);
        if (speechUrlRef.current === url) speechUrlRef.current = null;
      };
      await audio.play();
    } catch {
      if (liveChatRef.current) speakInBrowser();
    }
  };

  const stopLiveChat = () => {
    liveChatRef.current = false;
    recognitionRef.current?.abort?.();
    recognitionRef.current = null;
    window.speechSynthesis?.cancel();
    speechAudioRef.current?.pause();
    speechAudioRef.current = null;
    if (speechUrlRef.current) URL.revokeObjectURL(speechUrlRef.current);
    speechUrlRef.current = null;
    setLiveListening(false);
    setLiveChat(false);
  };

  const startLiveChat = async () => {
    if (liveChat) {
      stopLiveChat();
      return;
    }
    const SpeechRecognition = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    if (!SpeechRecognition) {
      setLiveError("Live chat voice input is not supported in this browser. Try Chrome or Edge.");
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      stream.getTracks().forEach(track => track.stop());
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
        if (event.error !== "aborted" && event.error !== "no-speech") setLiveError(`Microphone error: ${event.error}`);
      };
      recognition.onend = () => {
        if (liveChatRef.current) {
          try { recognition.start(); } catch { /* browser may still be stopping */ }
        }
      };
      recognitionRef.current = recognition;
      liveChatRef.current = true;
      setLiveError("");
      setLiveChat(true);
      setLiveListening(true);
      recognition.start();
    } catch (error) {
      setLiveError(error instanceof Error && error.name === "NotAllowedError" ? "Microphone access was denied. Allow mic access to start Live chat." : "Live chat could not access your microphone.");
      setLiveChat(false);
    }
  };

  const handleSend = async (spokenPrompt?: string) => {
    const prompt = (spokenPrompt ?? composer).trim();
    if (!prompt || isThinking) return;
    const conversationId = activeConversationId;
    setComposer("");
    setIsThinking(true);
    appendMessageToConversation(conversationId, { id: crypto.randomUUID(), role: "user", content: prompt });

    if (!user) {
      window.setTimeout(() => {
        appendMessage({
          id: crypto.randomUUID(),
          role: "assistant",
          content:
            "Sign in to connect this workspace to Lexed’s managed intelligence route. Your selected model, depth, and tool mode are ready to carry into the first authenticated turn.",
          meta: `${model} · ${thinking} · Preview`,
        });
        speakLive("Sign in to connect this workspace to Lexed’s managed intelligence route.");
        setIsThinking(false);
      }, 900);
      return;
    }

    if (activeTool === "code" || lexedCodeActive) {
      if (glbMetadataError) {
        appendMessageToConversation(conversationId, { id: crypto.randomUUID(), role: "assistant", content: `GLB metadata could not be read: ${glbMetadataError}`, meta: "Lexed Code · attachment inspection" });
        setIsThinking(false);
        return;
      }
      setLexedCodeActive(true);
      setActiveTool("code");
      setCodeRequest({ id: crypto.randomUUID(), prompt, model, ...(glbMetadata ? { glbMetadata } : {}) });
      setShowCodeDrawer(true);
      setIsThinking(false);
      return;
    }

    if (activeTool === "agent") {
      await runAgentTurn(prompt, conversationId);
      return;
    }

    const rememberMatch = prompt.match(/^(?:remember|save to memory)\s+(?:that\s+)?(.+)$/i);
    if (rememberMatch) {
      try {
        await saveMemoryMutation.mutateAsync({ content: rememberMatch[1].trim() });
        appendMessage({ id: crypto.randomUUID(), role: "assistant", content: "I’ll remember that for future chats.", meta: "Persistent memory" });
      } catch (error) {
        appendMessage({ id: crypto.randomUUID(), role: "assistant", content: error instanceof Error ? error.message : "I could not save that memory.", meta: "Memory unavailable" });
      } finally {
        setIsThinking(false);
      }
      return;
    }

    if (activeTool === "research") {
      await runResearch(prompt);
      return;
    }

    if (activeTool === "canvas") {
      await generateCanvas(prompt);
      return;
    }

    const imageIntent = /\b(generate|create|make|render|design)\b[\s\S]{0,80}\b(image|photo|picture|illustration|artwork|visual)\b/i.test(prompt) || /\b(image|photo|picture)\b[\s\S]{0,40}\b(of|showing|depicting)\b/i.test(prompt);
    const videoIntent = /\b(generate|create|make|render)\b[\s\S]{0,80}\b(video|clip|animation|motion)\b/i.test(prompt);
    const mediaTool = activeTool === "image" || activeTool === "video" ? activeTool : imageIntent ? "image" : videoIntent ? "video" : null;
    if (mediaTool) {
      setActiveTool(mediaTool);
      await runMedia(prompt, mediaTool);
      return;
    }

    const assistantId = crypto.randomUUID();
    appendMessageToConversation(conversationId, { id: assistantId, role: "assistant", content: "", meta: `${model} · ${thinking}`, continuable: false });
    try {
      const result = await streamChatTurn(conversationId, assistantId, {
        prompt,
        history: activeConversation.messages.slice(-12).map(message => ({ role: message.role, content: message.content })),
      });
      if (activeConversationIdRef.current === conversationId) {
        speakLive(result.text);
        void snapshotQuery.refetch();
      }
    } catch (error) {
      updateConversationMessage(conversationId, assistantId, message => ({ ...message, meta: "Turn paused" }));
      appendMessageToConversation(conversationId, { id: crypto.randomUUID(), role: "assistant", content: error instanceof Error ? error.message : "Lexed could not complete that turn. Try again.", meta: "Turn paused" });
    } finally {
      setIsThinking(false);
      setStreamStatus("");
    }
  };

  const runMedia = async (prompt: string, kind: "image" | "video") => {
    setMediaUrl(null);
    setMediaError("");
    setMediaStartedAt(Date.now());
    setMediaElapsed(0);
    setMediaProgress(12);
    try {
      const response = await fetch("/api/media/generate", {
        method: "POST",
        credentials: "include",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ prompt, kind }),
      });
      const result = await response.json().catch(() => null) as { url?: string; message?: string } | null;
      if (!response.ok) throw new Error(result?.message || `${kind === "image" ? "Image" : "Video"} generation failed.`);
      if (!result?.url) throw new Error("The media service returned no playable asset.");
      setMediaUrl(result.url);
      setMediaProgress(100);
      appendMessage({ id: crypto.randomUUID(), role: "assistant", content: `${kind === "image" ? "Image" : "Video"} generation completed.`, meta: `Create ${kind}` });
      snapshotQuery.refetch();
    } catch (error) {
      setMediaError(error instanceof Error ? error.message : "Media generation failed. Try again.");
    } finally {
      setMediaStartedAt(null);
      setIsThinking(false);
    }
  };

  const generateCanvas = async (instruction = canvasPrompt) => {
    const request = instruction.trim();
    if (!request || canvasGenerating) return;
    const conversationId = activeConversationId;
    const messageId = crypto.randomUUID();
    setCanvasGenerating(true);
    appendMessageToConversation(conversationId, { id: messageId, role: "assistant", content: "", meta: "Canvas artifact", context: "canvas", continuable: false });
    try {
      await streamChatTurn(conversationId, messageId, {
        prompt: `Create or modify a self-contained HTML Canvas artifact in response to this instruction: ${request}. Return only complete HTML with inline CSS and JavaScript, no Markdown fences or explanation. Make it polished, interactive, and runnable directly inside an iframe.`,
        history: activeConversation.messages.slice(-12).map(message => ({ role: message.role, content: message.content })),
        canvas: true,
      });
      setCanvasPrompt("");
      if (activeConversationIdRef.current === conversationId) {
        setActiveTool("canvas");
        void snapshotQuery.refetch();
      }
    } catch (error) {
      setCanvasPrompt(request);
      updateConversationMessage(conversationId, messageId, message => ({ ...message, meta: "Canvas generation paused" }));
      appendMessageToConversation(conversationId, { id: crypto.randomUUID(), role: "assistant", content: error instanceof Error ? error.message : "Canvas generation failed. Try again.", meta: "Turn paused" });
    } finally {
      setCanvasGenerating(false);
      setIsThinking(false);
      setStreamStatus("");
    }
  };

  const runResearch = async (prompt: string) => {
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
        headers: { "content-type": "application/json", accept: "text/event-stream" },
        body: JSON.stringify({ prompt, model, thinking }),
      });
      if (!response.ok) {
        const body = await response.json().catch(() => null) as { message?: string } | null;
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
            setStreamStatus(String(event.text || "Research is still in progress..."));
          } else if (event.type === "stage") {
            setResearchStages(items => [...items.filter(item => item.stage !== event.stage), { stage: Number(event.stage), label: String(event.label), status: event.status as ResearchStage["status"] }].sort((a, b) => a.stage - b.stage));
          } else if (event.type === "query") {
            setResearchQueries(items => items.includes(String(event.query)) ? items : [...items, String(event.query)]);
          } else if (event.type === "source" && event.status === "complete") {
            const source = event.source as ResearchSource;
            if (source.citation) setResearchSources(items => [...items.filter(item => item.url !== source.url), source].sort((a, b) => a.citation - b.citation));
          } else if (event.type === "verification") {
            setResearchVerification(String(event.detail));
          } else if (event.type === "error") {
            throw new Error(String(event.message));
          } else if (event.type === "result") {
            const sources = (event.sources as ResearchSource[]) || [];
            setResearchSources(sources);
            appendMessage({ id: crypto.randomUUID(), role: "assistant", content: String(event.report), meta: `Deep Research · ${thinking} · ${sources.length} verified source${sources.length === 1 ? "" : "s"}` });
            snapshotQuery.refetch();
          }
        }
        if (done) break;
      }
    } catch (error) {
      setResearchError(error instanceof Error ? error.message : "Deep Research could not complete.");
    } finally {
      setIsThinking(false);
      setStreamStatus("");
    }
  };

  const onFile = (file?: File) => {
    if (!file) return;
    setAttachment(file.name);
    setGlbMetadata(undefined);
    setGlbMetadataError("");
    if (/\.glb$/i.test(file.name)) {
      setActiveTool("code");
      setLexedCodeActive(true);
      void inspectGlbMetadata(file).then(setGlbMetadata).catch(error => setGlbMetadataError(error instanceof Error ? error.message : "GLB metadata inspection failed."));
    } else {
      setActiveTool("upload");
    }
    setPlusOpen(false);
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
          <div className="wordmark"><img src={LEXED_EMBLEM_URL} alt="Lexed" /> <span>Lexed</span></div>
        </div>

        <div className="header-actions">
          <button
            className={`token-pill ${owner ? "owner-token" : ""}`}
            onClick={() => !user && startLogin()}
            title={
              user ? "Current token balance" : "Sign in to connect your balance"
            }
          >
            {owner ? <InfinityIcon size={16} /> : <Zap size={14} />}
            <span>{authLoading ? "Loading…" : balanceLabel}</span>
          </button>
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
                <span className="avatar-initial">{displayName.slice(0, 1).toUpperCase()}</span>
              </button>
              <AnimatePresence>
                {profileOpen && <motion.div className="profile-menu glass-panel" initial={{ opacity: 0, y: -5 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -5 }}>
                  <div className="profile-identity"><span className="profile-user-mark">{displayName.slice(0, 1).toUpperCase()}</span><span><strong>{user.name || "Lexed user"}</strong><small>{user.email}</small></span></div>
                  <div className="profile-memory"><div className="profile-memory-heading"><strong>Persistent memory</strong><small>{memoriesQuery.data?.length ?? 0} saved</small></div><div className="memory-add"><input value={memoryDraft} onChange={event => setMemoryDraft(event.target.value)} placeholder="Save a preference…" onKeyDown={event => { if (event.key === "Enter" && memoryDraft.trim()) { event.preventDefault(); saveMemoryMutation.mutate({ content: memoryDraft.trim() }); setMemoryDraft(""); } }} /><button onClick={() => { if (memoryDraft.trim()) { saveMemoryMutation.mutate({ content: memoryDraft.trim() }); setMemoryDraft(""); } }} disabled={!memoryDraft.trim()}>+</button></div>{(memoriesQuery.data ?? []).slice(-4).map(memory => <div className="memory-row" key={memory.id}><span>{memory.content}</span><button onClick={() => deleteMemoryMutation.mutate({ id: memory.id })} aria-label="Delete memory"><Trash2 size={12} /></button></div>)}</div>
                  <button className="profile-logout" onClick={() => logoutMutation.mutateAsync().then(() => { setProfileOpen(false); window.location.reload(); })} disabled={logoutMutation.isPending}><LogOut size={14} /> {logoutMutation.isPending ? "Logging out…" : "Log out"}</button>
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
              <div className="sidebar-code-nav">
                <button className={`sidebar-link ${utilityPanel === "connections" ? "active" : ""}`} onClick={() => setUtilityPanel("connections")}><Link2 size={15} />Connections</button>
                <button className={`sidebar-link ${utilityPanel === "plugins" ? "active" : ""}`} onClick={() => setUtilityPanel("plugins")}><Puzzle size={15} />Plugins</button>
                <button className={`sidebar-link ${utilityPanel === "settings" ? "active" : ""}`} onClick={() => setUtilityPanel("settings")}><Settings2 size={15} />Settings</button>
                <button className={`sidebar-link sidebar-code-link ${lexedCodeActive ? "active" : ""}`} onClick={() => { setLexedCodeActive(value => !value); setActiveTool(current => current === "code" ? null : "code"); setUtilityPanel(null); }} aria-pressed={lexedCodeActive}><Code2 size={15} /><span>Lexed Code</span></button>
              </div>
              <div className="sidebar-section">
                <div className="section-label">
                  <span>Chats</span>
                  <MoreHorizontal size={14} />
                </div>
                {conversations.map(conversation => (
                  <div className="thread-row" key={conversation.id}>
                    {renamingConversationId === conversation.id ? (
                      <form className="thread-rename-form" onSubmit={event => { event.preventDefault(); saveConversationRename(conversation.id); }}>
                        <input aria-label={`Rename ${conversation.title}`} autoFocus maxLength={80} value={conversationTitleDraft} onChange={event => setConversationTitleDraft(event.target.value)} onKeyDown={event => { if (event.key === "Escape") { event.preventDefault(); setRenamingConversationId(null); } }} />
                        <button type="submit" aria-label="Save chat name" title="Save"><Check size={13} /></button>
                        <button type="button" aria-label="Cancel rename" title="Cancel" onClick={() => setRenamingConversationId(null)}><X size={13} /></button>
                      </form>
                    ) : (
                      <>
                        <button
                          className={`thread-item ${conversation.id === activeConversationId ? "active" : ""}`}
                          onClick={() => { setActiveConversationId(conversation.id); setChatMenuId(null); }}
                          title={conversation.title}
                        >
                          <MessageSquare size={15} />
                          <span className="thread-title">{conversation.title}</span>
                          <small>{conversation.time}</small>
                        </button>
                        <div className="thread-actions">
                          <button className="thread-options-trigger" aria-label={`Options for ${conversation.title}`} aria-haspopup="menu" aria-expanded={chatMenuId === conversation.id} aria-controls={`chat-menu-${conversation.id}`} onClick={() => setChatMenuId(current => current === conversation.id ? null : conversation.id)}>
                            <MoreHorizontal size={16} />
                          </button>
                          {chatMenuId === conversation.id && (
                            <div className="thread-action-menu" id={`chat-menu-${conversation.id}`} role="menu">
                              <button role="menuitem" onClick={() => { setConversationTitleDraft(conversation.title); setRenamingConversationId(conversation.id); setChatMenuId(null); }}>Rename</button>
                              <button className="danger" role="menuitem" onClick={() => deleteConversation(conversation)}>Delete chat</button>
                            </div>
                          )}
                        </div>
                      </>
                    )}
                  </div>
                ))}
              </div>
              <div className="sidebar-bottom">
                <button className="sidebar-link">
                  <LifeBuoy size={15} />
                  Help & shortcuts
                </button>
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
            </div>
            <div className="stage-tools">
              <button className="toolbar-button">
                <PanelLeft size={14} /> Focus
              </button>
              <button className="toolbar-button">
                <Command size={14} />{" "}
                <span className="hide-mobile">Command</span>
                <kbd>⌘ /</kbd>
              </button>
            </div>
          </div>

          <div className="conversation-canvas">
            <div className="welcome-block">
              <div className="eyebrow">
                <span className="eyebrow-line" />{" "}
                {user
                  ? `Good to see you, ${displayName}`
                  : "A clearer way to think"}{" "}
                <span className="eyebrow-line" />
              </div>
              <h1>
                {lexedCodeActive ? (
                  <>Lexed <em>Code</em></>
                ) : (
                  <>Hello, <em>{user ? displayName : "there"}</em><span className="headline-dot">.</span></>
                )}
              </h1>
              <p>Make the hard part legible.</p>
              {!user && (
                <button className="connect-note" onClick={() => startLogin()}>
                  <LockKeyhole size={13} /> Sign in to unlock your persistent
                  workspace <ArrowUp size={13} className="arrow-up" />
                </button>
              )}
            </div>

            <section className="message-stack">
              {activeConversation.messages.map(message => (
                <motion.article
                  key={message.id}
                  initial={{ opacity: 0, y: 8 }}
                  animate={{ opacity: 1, y: 0 }}
                  className={`message-row ${message.role}`}
                >
                  <div className="message-content">
                    <div
                      className={`message-body ${message.id === justSpokeId ? "just-spoke" : ""}`}
                    >
                      {message.role === "assistant" ? (
                        message.context === "canvas" ? <span>Canvas artifact generated or updated in the editor.</span> : <Streamdown>{message.content}</Streamdown>
                      ) : (
                        message.content
                      )}
                    </div>
                    {message.agentMode && Boolean(message.agentSteps?.length) && (
                      <div className="agent-activity" aria-label="Agent Mode activity" aria-live="polite">
                        {message.agentSteps?.map(step => (
                          <div className={`agent-activity-step ${step.status}`} key={step.step}>
                            <span className="agent-step-number">{String(step.step).padStart(2, "0")}</span>
                            <span className="agent-step-indicator">{step.status === "complete" ? <Check size={12} /> : step.status === "error" ? <X size={12} /> : <i />}</span>
                            <span>{step.text}</span>
                          </div>
                        ))}
                      </div>
                    )}
                    {message.agentMode && Boolean(message.agentEvidence?.length) && (
                      <section className="agent-context-visual" aria-label="What Lexed sees">
                        <header><span>Lexed’s field of view</span><small>{message.agentEvidence?.length} sources</small></header>
                        <div className="agent-context-grid">
                          {message.agentEvidence?.slice(-4).map(item => {
                            const href = safeAgentSourceUrl(item.url);
                            return <article className="agent-context-card" key={`${item.step}-${item.url}`}>
                              <small><span>STEP {String(item.step).padStart(2, "0")}</span><span>{item.domain}</span></small>
                              <strong>{item.title}</strong>
                              <p>{item.summary || "Lexed opened this source; no preview text was returned."}</p>
                              {href && <a href={href} target="_blank" rel="noreferrer"><Link2 size={11} /> Open source</a>}
                            </article>;
                          })}
                        </div>
                      </section>
                    )}
                    {message.role === "assistant" && message.continuable && <button className="continue-generation" onClick={() => void handleContinue(activeConversation.id, message)} disabled={isThinking}><Sparkles size={14} /> Continue Generating</button>}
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
                      <div className="thinking-indicator" aria-label="Lexed is thinking">
                        <span className="thinking-dot" />
                        {streamStatus && <span className="stream-status">{streamStatus}</span>}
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
                      <textarea className="canvas-code-input" value={canvasCode} onChange={event => setCanvasCode(event.target.value)} spellCheck={false} aria-label="Editable Canvas HTML" />
                    </div>
                    <div className="canvas-preview-pane"><div className="canvas-code-label"><span>Preview</span><span>updates as you edit</span></div><iframe title="Lexed Canvas live preview" srcDoc={canvasCode} sandbox="allow-scripts" /></div>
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
                  {researchSources.length > 0 && <div className="research-sources"><button className="research-sources-toggle" onClick={() => setShowResearchSources(value => !value)} aria-expanded={showResearchSources}><span><Globe2 size={13} /> {researchSources.length} websites searched</span><ChevronDown size={14} className={showResearchSources ? "rotate" : ""} /></button>{showResearchSources && <motion.div initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: "auto" }} className="source-card-row">{researchSources.map(source => <a className="source-card" href={source.url} target="_blank" rel="noreferrer" key={source.url}><img src={source.favicon} alt="" /><span className="source-citation">[{source.citation}]</span><span className="source-card-copy"><strong>{source.title}</strong><small>{source.domain}</small></span></a>)}</motion.div>}</div>}
                </motion.section>
              )}
              {activeTool === "image" && (
                <motion.section
                  initial={{ opacity: 0, y: 10 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: 10 }}
                  className="inline-workspace media-workspace glass-panel"
                >
                  <div className="workspace-heading">
                    <div>
                      <span className="workspace-kicker">
                        <ImageIcon size={13} /> Create Image
                      </span>
                      <h3>Visual mode is armed</h3>
                    </div>
                    <button
                      className="glass-icon small"
                      onClick={() => setActiveTool(null)}
                    >
                      <X size={15} />
                    </button>
                  </div>
                  <div className="media-placeholder">
                    {isThinking && activeTool === "image" && <div className="media-progress"><div className="media-progress-top"><span>Generating image</span><time>{Math.floor(mediaElapsed / 60)}:{String(mediaElapsed % 60).padStart(2, "0")}</time></div><div className="media-progress-track"><span style={{ width: `${mediaProgress}%` }} /></div></div>}
                    {mediaUrl && activeTool === "image" ? <img className="generated-media" src={mediaUrl} alt="Generated by Lexed" /> : <>
                      <div className="placeholder-orb"><WandSparkles size={24} /></div>
                      <p>{mediaError || "Describe an image in the composer, then press send."}</p>
                      <span>{mediaError ? "Retry with a shorter prompt" : "Managed image generation"}</span>
                    </>}
                  </div>
                </motion.section>
              )}
              {activeTool === "video" && (
                <motion.section
                  initial={{ opacity: 0, y: 10 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: 10 }}
                  className="inline-workspace media-workspace glass-panel"
                >
                  <div className="workspace-heading">
                    <div>
                      <span className="workspace-kicker">
                        <Video size={13} /> Create Video
                      </span>
                      <h3>Motion mode is armed</h3>
                    </div>
                    <button
                      className="glass-icon small"
                      onClick={() => setActiveTool(null)}
                    >
                      <X size={15} />
                    </button>
                  </div>
                  <div className="media-placeholder">
                    {isThinking && activeTool === "video" && <div className="media-progress"><div className="media-progress-top"><span>Generating video</span><time>{Math.floor(mediaElapsed / 60)}:{String(mediaElapsed % 60).padStart(2, "0")}</time></div><div className="media-progress-track"><span style={{ width: `${mediaProgress}%` }} /></div></div>}
                    {mediaUrl && activeTool === "video" ? <video className="generated-media" src={mediaUrl} controls playsInline /> : <>
                      <div className="placeholder-orb coral"><Play size={22} /></div>
                      <p>{mediaError || "Describe a five-second motion concept in the composer, then press send."}</p>
                      <span>{mediaError ? "Check the media provider configuration" : "Managed video generation"}</span>
                    </>}
                  </div>
                </motion.section>
              )}
            </AnimatePresence>

            <div className="composer-dock">
              <AnimatePresence>
                {attachment && (
                  <motion.div
                    initial={{ opacity: 0, y: 8 }}
                    animate={{ opacity: 1, y: 0 }}
                    className="attachment-chip"
                  >
                    <FileText size={14} />
                    <span>{attachment}</span>
                    <button
                      onClick={() => {
                        setAttachment(null);
                        setActiveTool(null);
                        setGlbMetadata(undefined);
                        setGlbMetadataError("");
                        setLexedCodeActive(false);
                      }}
                    >
                      <X size={13} />
                    </button>
                  </motion.div>
                )}
              </AnimatePresence>
              {glbMetadataError && <p className="glb-inspection-error" role="status">{glbMetadataError}</p>}
              {activeTool && activeTool !== "upload" && (
                <div className="active-mode-pill">
                  <span className={`mode-dot ${activeTool}`} />{" "}
                  {activeTool === "code" ? "Lexed Code" : TOOLS.find(tool => tool.id === activeTool)?.label}
                  <button
                    onClick={() => {
                      setActiveTool(null);
                      setLexedCodeActive(false);
                    }}
                  >
                    <X size={12} />
                  </button>
                </div>
              )}
              <div className="composer glass-panel">
                <div className="composer-selectors">
                  <div className="composer-selector">
                    <button className="selector-button" onClick={() => { setModelOpen(value => !value); setThinkingOpen(false); }} aria-expanded={modelOpen}>
                      <span>Lexed</span><strong>{model}</strong><ChevronDown size={13} className={modelOpen ? "rotate" : ""} />
                    </button>
                    <AnimatePresence>
                      {modelOpen && <motion.div initial={{ opacity: 0, y: 5 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: 5 }} className="dropdown glass-panel model-menu">
                        <div className="dropdown-heading"><span>Model</span><span className="tiny-label">select route</span></div>
                        {MODELS.map(item => <button key={item.name} className={`model-option ${item.name === model ? "selected" : ""}`} onClick={() => setModel(item.name)}><span className="option-copy"><strong>{item.name}</strong><small>{item.note}</small></span>{item.name === model && <Check size={14} aria-label="Active model" />}</button>)}
                        <div className="selector-glass-divider" />
                        <button className="thinking-menu-trigger" onClick={() => setThinkingOpen(value => !value)} aria-expanded={thinkingOpen}>
                          <span><strong>Thinking</strong><small>{thinking} · {selectedThinking.cost}</small></span><ChevronDown size={13} className={thinkingOpen ? "rotate" : ""} />
                        </button>
                        <AnimatePresence>
                          {thinkingOpen && <motion.div initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: "auto" }} exit={{ opacity: 0, height: 0 }} className="thinking-options">
                            {THINKING.map(item => <button key={item.id} className={`thinking-option ${item.id === thinking ? "selected" : ""}`} onClick={() => { setThinking(item.id); setThinkingOpen(false); }}><span><strong>{item.id} {item.cost}</strong><small>{item.detail}</small></span>{item.id === thinking && <Check size={14} aria-label="Active thinking level" />}</button>)}
                          </motion.div>}
                        </AnimatePresence>
                      </motion.div>}
                    </AnimatePresence>
                  </div>
                </div>
                <button
                  className={`plus-button ${plusOpen ? "active" : ""}`}
                  onClick={() => setPlusOpen(value => !value)}
                  aria-label="Open tools"
                >
                  <Plus size={19} />
                </button>
                  <textarea
                  value={composer}
                  onChange={event => {
                    const value = event.target.value;
                    if (value.startsWith("/code ")) {
                      setLexedCodeActive(true);
                      setActiveTool("code");
                      setComposer(value.slice(6));
                    } else setComposer(value);
                  }}
                  onKeyDown={event => {
                    if (event.key === "Enter" && !event.shiftKey) {
                      event.preventDefault();
                      void handleSend();
                    }
                  }}
                  placeholder={lexedCodeActive ? "Describe the app, game, or codebase to build…" : "Ask Lexed anything…"}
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
                      {liveChat && <label className="live-voice-select"><span>Voice</span><select value={liveVoice} onChange={event => setLiveVoice(event.target.value)}>{LIVE_VOICES.map(voice => <option value={voice.name} key={voice.id}>{voice.name} · {voice.tone}</option>)}</select></label>}
                      {liveChat && <span className="live-listening">{liveListening ? "Listening" : "Connecting…"}</span>}
                    </div>
                    {liveError && <div className="live-chat-error">{liveError}</div>}
                    <button
                      className={`send-button ${isThinking ? "stop" : ""}`}
                      onClick={() => {
                        if (isThinking) {
                          if (agentAbortRef.current) agentAbortRef.current.abort();
                          else setIsThinking(false);
                        } else void handleSend();
                      }}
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
                    {TOOLS.map(tool => {
                      const Icon = tool.icon;
                      return (
                        <button
                          key={tool.id}
                          className={`tool-option ${activeTool === tool.id ? "selected" : ""}`}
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
                            <strong>{tool.label}</strong>
                            <small>{tool.description}</small>
                          </span>
                          {activeTool === tool.id ? (
                            <Check size={15} />
                          ) : (
                            <ChevronDown size={14} className="tool-arrow" />
                          )}
                        </button>
                      );
                    })}
                    <input
                      ref={fileInput}
                      type="file"
                      hidden
                      accept=".pdf,.doc,.docx,.txt,.csv,.js,.ts,.tsx,.html,.css,.png,.jpg,.jpeg,.glb,model/gltf-binary"
                      onChange={event => onFile(event.target.files?.[0])}
                    />
                  </motion.div>
                )}
              </AnimatePresence>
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
          </div>
        </main>
      </div>

      <AnimatePresence>
        {liveChat && (
          <motion.div className="live-mode-overlay" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
            <div className="live-mode-topbar"><span className="workspace-kicker"><span className="live-chat-dot active" /> Live chat</span><button className="glass-icon small" onClick={stopLiveChat} aria-label="Leave Live chat"><X size={16} /></button></div>
            <div className="live-mode-stage">
              <div className="live-orb-wrap" aria-label={liveListening ? "Listening for your voice" : "Connecting to microphone"}><div className="live-orb-halo halo-one" /><div className="live-orb-halo halo-two" /><div className="live-orb" /></div>
              <h2>{liveListening ? "Listening" : "Connecting…"}</h2>
              <p>Speak naturally. Lexed will respond out loud.</p>
              {liveError && <div className="live-mode-error">{liveError}</div>}
              <div className="live-mode-transcript">{activeConversation.messages.slice(-4).map(message => <div className={`live-transcript-line ${message.role}`} key={message.id}><span>{message.role === "user" ? "You" : "Lexed"}</span><p>{message.content}</p></div>)}</div>
            </div>
            <div className="live-mode-controls"><label><span>Voice</span><select value={liveVoice} onChange={event => setLiveVoice(event.target.value)}>{LIVE_VOICES.map(voice => <option value={voice.name} key={voice.id}>{voice.name} · {voice.tone}</option>)}</select></label><button className="live-leave-button" onClick={stopLiveChat}><span className="live-chat-dot active" /> Leave Live chat</button></div>
          </motion.div>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {utilityPanel && (
          <motion.div className="utility-backdrop" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={() => setUtilityPanel(null)}>
            <motion.aside className="utility-drawer" initial={{ x: 420 }} animate={{ x: 0 }} exit={{ x: 420 }} onClick={event => event.stopPropagation()}>
              <div className="drawer-header">
                <div><span className="workspace-kicker"><Settings2 size={13} /> Lexed workspace</span><h3>{utilityPanel === "settings" ? "Settings" : utilityPanel === "plugins" ? "Plugins" : "Connections"}</h3></div>
                <button className="glass-icon small" onClick={() => setUtilityPanel(null)} aria-label="Close panel"><X size={15} /></button>
              </div>
              {utilityPanel === "settings" && <div className="utility-content">
                <div className="utility-section"><h4>Chat defaults</h4><label className="utility-field"><span>Default model</span><select value={model} onChange={event => setModel(event.target.value as ModelName)}>{MODELS.map(item => <option key={item.name} value={item.name}>{item.name}</option>)}</select></label><label className="utility-field"><span>Thinking mode</span><select value={thinking} onChange={event => setThinking(event.target.value as ThinkingName)}>{THINKING.map(item => <option key={item.id} value={item.id}>{item.id} · {item.cost}</option>)}</select></label></div>
                <div className="utility-section"><h4>Provider readiness</h4>{(providerStatusQuery.data ?? []).map(provider => <div className="provider-status-row" key={provider.name}><span><strong>{provider.name}</strong><small>{provider.aliases}</small></span><span className={`route-status ${provider.status === "active" ? "active" : ""}`}><i />{provider.status}</span></div>)}<p className="utility-note">Provider credentials are read by the server only. Configure them with runtime environment secrets; they are never returned to this page.</p></div>
              </div>}
              {utilityPanel === "plugins" && <div className="utility-content">
                <p className="utility-note">Browse Composio toolkits and open their secure account authorization flow. Connection approval happens on Composio's hosted page.</p>
                {!user && <div className="mcp-empty">Sign in to browse plugins and connect an account.</div>}
                <input className="utility-search" value={pluginSearch} onChange={event => setPluginSearch(event.target.value)} placeholder="Search plugins…" />
                {toolkitQuery.isLoading && <div className="mcp-empty">Loading plugin catalog…</div>}
                {toolkitQuery.error && <div className="mcp-error">{composioErrorMessage(toolkitQuery.error)}</div>}
                {(toolkitQuery.data ?? []).map(toolkit => <div className="plugin-card" key={toolkit.slug}>{toolkit.logo ? <img src={toolkit.logo} alt="" /> : <Puzzle size={16} />}<span><strong>{toolkit.name}</strong><small>{toolkit.toolCount} tools · {toolkit.description || toolkit.app}</small></span><button className="tiny-action" disabled={composioConnectMutation.isPending} onClick={() => { composioConnectMutation.mutate({ toolkitSlug: toolkit.slug }, { onSuccess: result => window.location.assign(result.redirectUrl) }); }}>{toolkit.requiresAuth ? "Connect" : "Open"}</button></div>)}
                {composioConnectMutation.error && <div className="mcp-error">{composioErrorMessage(composioConnectMutation.error)}</div>}
              </div>}
              {utilityPanel === "connections" && <div className="utility-content">
                <div className="utility-section"><div className="connection-heading"><h4>Your connected accounts</h4><button className="tiny-action" onClick={() => setUtilityPanel("plugins")}>Browse plugins</button></div>
                  {composioAccountsQuery.isLoading && <div className="mcp-empty">Loading connections…</div>}
                  {composioAccountsQuery.error && <div className="mcp-error">{composioErrorMessage(composioAccountsQuery.error)}</div>}
                  {(composioAccountsQuery.data ?? []).map(account => <div className="provider-status-row" key={account.id}><span><strong>{account.alias || account.toolkit}</strong><small>{account.toolkit} · {account.id.slice(0, 10)}</small></span><span className={`route-status ${account.status === "ACTIVE" ? "active" : ""}`}><i />{account.status}</span></div>)}
                  {!composioAccountsQuery.isLoading && !composioAccountsQuery.error && (composioAccountsQuery.data ?? []).length === 0 && <div className="mcp-empty">No connected accounts yet. Choose a plugin to connect one.</div>}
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
                  <div className="provider-action-row"><strong>Google AI Studio</strong><button className="tiny-action" disabled={googleProviderTestMutation.isPending} onClick={() => { setProviderAdminMessage(""); googleProviderTestMutation.mutate(); }}>{googleProviderTestMutation.isPending ? "Testing…" : "Test Live Call"}</button></div>
                  <div className="provider-action-row"><strong>Groq</strong><span><button className="tiny-action" disabled={groqModelSyncMutation.isPending} onClick={() => { setProviderAdminMessage(""); groqModelSyncMutation.mutate(); }}>{groqModelSyncMutation.isPending ? "Syncing…" : "Sync Models"}</button><button className="tiny-action" disabled={groqProviderTestMutation.isPending} onClick={() => { setProviderAdminMessage(""); groqProviderTestMutation.mutate(); }}>{groqProviderTestMutation.isPending ? "Testing…" : "Test Live Call"}</button></span></div>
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
                {(mcpListQuery.data ?? []).map(server => (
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
                {!mcpListQuery.isLoading && (mcpListQuery.data ?? []).length === 0 && <div className="mcp-empty">No MCP servers saved in the Admin Vault.</div>}
              </div>
              <div className="admin-section">
                <div className="section-label"><span>GitHub repository grounding</span><span className="tiny-label">read-only</span></div>
                <p className="utility-note">Lexed Code can read explicitly referenced repositories and files. The token is encrypted at rest, never returned to the browser, and only used for code-generation requests.</p>
                <form className="vault-form" onSubmit={event => { event.preventDefault(); setGithubVaultMessage(""); githubTokenSaveMutation.mutate({ token: githubTokenDraft }); }}>
                  <input type="password" autoComplete="new-password" value={githubTokenDraft} onChange={event => setGithubTokenDraft(event.target.value)} placeholder={githubVaultQuery.data?.configured ? "Token saved · enter to replace" : "GitHub fine-grained token (read-only)"} maxLength={512} />
                  <button className="toolbar-button full" type="submit" disabled={!githubTokenDraft.trim() || githubTokenSaveMutation.isPending}>{githubTokenSaveMutation.isPending ? "Encrypting…" : "Save read-only token"}</button>
                  {githubVaultQuery.data?.configured && <button className="tiny-action danger" type="button" onClick={() => githubTokenClearMutation.mutate()} disabled={githubTokenClearMutation.isPending}>{githubTokenClearMutation.isPending ? "Removing…" : "Remove saved token"}</button>}
                  {githubVaultMessage && <p className="provider-admin-message" role="status">{githubVaultMessage}</p>}
                  <small className="vault-note-inline">Use a GitHub token limited to repository Contents: Read-only. Private repo context is available only to the owner account that saved it.</small>
                </form>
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

      <LexedCodeWorkspace open={showCodeDrawer} request={codeRequest} onClose={() => setShowCodeDrawer(false)} />
    </div>
  );
}
