export type ThinkingTopicOptions = {
  tool?: string | null;
  agentMode?: boolean;
  liveChat?: boolean;
};

export function deriveThinkingTopic(
  prompt: string,
  options?: ThinkingTopicOptions
): string {
  const cleaned = prompt
    .replace(/https?:\/\/\S+/gi, "")
    .replace(/[`*_#>\[\]()]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  if (!cleaned) {
    if (options?.tool === "code") return "Lexed Code workspace";
    if (options?.tool === "research") return "Deep Research synthesis";
    if (options?.tool === "canvas") return "Canvas deliverable";
    if (options?.tool === "image") return "Image studio";
    if (options?.tool === "video") return "Lexed Reel storyboard";
    if (options?.agentMode) return "live web exploration";
    if (options?.liveChat) return "live voice conversation";
    return "your request";
  }

  const withoutLead = cleaned
    .replace(
      /^(?:please|can you|could you|would you|help me|i want you to|i need you to|let'?s|make sure to|try to)\s+/i,
      ""
    )
    .replace(
      /^(?:build|create|make|generate|write|design|research|explain|connect|validate|fix|update|add|show)\s+(?:me\s+)?(?:a|an|the|some)?\s*/i,
      ""
    )
    .trim();

  const candidate = withoutLead.length >= 4 ? withoutLead : cleaned;
  const words = candidate.split(/\s+/).filter(Boolean).slice(0, 7);
  let topic = words.join(" ").replace(/[.,;:!?]+$/g, "");
  if (topic.length > 44) {
    topic = `${topic.slice(0, 41).trimEnd()}…`;
  }
  return topic || "your request";
}

export function formatThinkingPhaseLabel(
  rawStatus: string | undefined,
  topic: string,
  phaseIndex = 0
): string {
  const status = (rawStatus ?? "").trim();
  const rawTopic = topic.trim() || "your request";
  const safeTopic = rawTopic.replace(/[….]+$/, "") || "your request";

  const isGenericThinking =
    !status ||
    /^thinking(?:…|\.{0,3})$/i.test(status) ||
    /^contemplating(?:…|\.{0,3})$/i.test(status) ||
    /^reasoning(?:…|\.{0,3})$/i.test(status) ||
    /^processing(?:…|\.{0,3})$/i.test(status) ||
    /^thinking about your request(?:…|\.{0,3})$/i.test(status);

  if (!isGenericThinking) {
    return status;
  }

  const phrases = [
    `Thinking about ${safeTopic}…`,
    `Analyzing ${safeTopic}…`,
    `Reasoning through ${safeTopic}…`,
    `Putting together ${safeTopic}…`,
  ];
  return phrases[Math.abs(phaseIndex) % phrases.length];
}

export function buildThinkingExplanation(params: {
  topic?: string;
  thinking?: string;
  meta?: string;
  agentMode?: boolean;
  steps?: string[];
  active?: boolean;
}): string {
  const safeTopic = (params.topic || "your request").replace(/[….]+$/, "").trim() || "your request";
  const metaText = (params.meta || "").trim();
  const isCode = /Lexed Code/i.test(metaText);
  const isResearch = /Deep Research/i.test(metaText);
  const isCanvas = /Canvas/i.test(metaText);
  const depth = (params.thinking || "").trim();

  if (isCode) {
    return `Lexed decomposed "${safeTopic}" into an architecture plan, validated enabled MCP servers, dispatched parallel code subagents against shared interfaces, and ran static & integration checks.`;
  }
  if (isResearch) {
    return `Lexed broke down "${safeTopic}" into focused search queries, inspected live web sources, cross-checked claims across references, and synthesized a cited answer.`;
  }
  if (isCanvas) {
    return `Lexed planned the layout, visual hierarchy, and interactive controls for "${safeTopic}", then built and verified the live preview artifact.`;
  }
  if (params.agentMode) {
    return `Lexed evaluated "${safeTopic}" step by step using live agent tools, inspecting observations before composing the final result.`;
  }

  const stepCount = params.steps?.length ?? 0;
  const depthPhrase = depth ? `${depth.toLowerCase()}-depth ` : "";
  if (params.active) {
    return `Lexed is framing "${safeTopic}" using ${depthPhrase}reasoning, aligning with your personalization and saved context before verifying the answer${stepCount > 1 ? ` across ${stepCount} active steps` : ""}.`;
  }
  return `Lexed framed "${safeTopic}" using ${depthPhrase}reasoning, checked alignment with your personalization preferences and active context, and structured a direct, verified response.`;
}

export function summarizeCommandCounts<T extends { status: "running" | "success" | "error" }>(
  commands: readonly T[] = []
): { total: number; ran: number; running: number; errors: number } {
  let ran = 0;
  let running = 0;
  let errors = 0;
  for (const cmd of commands) {
    if (cmd.status === "running") {
      running += 1;
    } else if (cmd.status === "error") {
      ran += 1;
      errors += 1;
    } else {
      ran += 1;
    }
  }
  return { total: commands.length, ran, running, errors };
}

export function formatTaskDuration(ms: number): string {
  const safeMs = Number.isFinite(ms) && ms > 0 ? ms : 0;
  const totalSeconds = Math.max(0, Math.floor(safeMs / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  if (hours > 0) {
    return `${hours}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
  }
  return `${minutes}:${String(seconds).padStart(2, "0")}`;
}

export function stripMarkdownForSpeech(markdown: string): string {
  return markdown
    .replace(/```[\s\S]*?```/g, " Code snippet omitted. ")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/!\[[^\]]*\]\([^)]+\)/g, "")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/^\s*[-*+]\s+/gm, "")
    .replace(/^\s*\d+\.\s+/gm, "")
    .replace(/[*_~>|]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}
