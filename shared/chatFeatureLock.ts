export type ChatFeature =
  | "chat"
  | "image"
  | "video"
  | "canvas"
  | "research"
  | "agent"
  | "code"
  | "live";

export const FEATURE_LABELS: Record<ChatFeature, string> = {
  chat: "Chat",
  image: "Create Image",
  video: "Lexed Reel",
  canvas: "Create Canvas",
  research: "Deep Research",
  agent: "Agent Mode",
  code: "Lexed Code",
  live: "Live chat",
};

export type FeatureSwitchResult =
  | { allowed: true; currentFeature: ChatFeature | null; targetFeature: ChatFeature }
  | {
      allowed: false;
      currentFeature: ChatFeature;
      targetFeature: ChatFeature;
      reason: string;
    };

export type ConversationFeatureHint = {
  lockedFeature?: ChatFeature | null;
  messages: Array<{
    role?: string;
    agentMode?: boolean;
    context?: string;
    meta?: string;
    swarm?: unknown;
  }>;
};

export function isChatFeature(value: unknown): value is ChatFeature {
  return (
    typeof value === "string" &&
    Object.prototype.hasOwnProperty.call(FEATURE_LABELS, value)
  );
}

export function getFeatureLabel(feature: ChatFeature): string {
  return FEATURE_LABELS[feature];
}

export function inferConversationFeature(
  conversation: ConversationFeatureHint | null | undefined
): ChatFeature | null {
  if (!conversation) return null;
  if (isChatFeature(conversation.lockedFeature)) {
    return conversation.lockedFeature === "live"
      ? "chat"
      : conversation.lockedFeature;
  }
  if (!conversation.messages || conversation.messages.length === 0) {
    return null;
  }

  for (let i = conversation.messages.length - 1; i >= 0; i -= 1) {
    const msg = conversation.messages[i];
    if (msg.swarm || msg.meta?.startsWith("Lexed Code")) return "code";
    if (msg.agentMode || msg.meta?.startsWith("Agent Mode")) return "agent";
    if (msg.context === "canvas" || msg.meta === "Canvas artifact") return "canvas";
    if (msg.meta?.startsWith("Deep Research")) return "research";
    if (msg.meta === "Lexed Reel" || msg.meta === "Create video" || msg.meta?.startsWith("Lexed Reel")) return "video";
    if (msg.meta === "Create image") return "image";
  }

  return "chat";
}

export function checkFeatureSwitch(
  lockedFeature: ChatFeature | null,
  targetFeature: ChatFeature
): FeatureSwitchResult {
  // Live chat and normal chat do not restrict switching to any feature in the thread.
  if (
    !lockedFeature ||
    lockedFeature === "chat" ||
    lockedFeature === "live" ||
    lockedFeature === targetFeature ||
    targetFeature === "live" ||
    targetFeature === "chat"
  ) {
    return {
      allowed: true,
      currentFeature: lockedFeature,
      targetFeature,
    };
  }

  const currentLabel = getFeatureLabel(lockedFeature);
  const targetLabel = getFeatureLabel(targetFeature);
  return {
    allowed: false,
    currentFeature: lockedFeature,
    targetFeature,
    reason: `This chat is already using ${currentLabel}. Multiple features cannot be used in the same chat — a new chat will be made for ${targetLabel}.`,
  };
}

export function detectImageIntent(prompt: string): boolean {
  return (
    /\b(generate|create|make|render|design)\b[\s\S]{0,80}\b(image|photo|picture|illustration|artwork|visual)\b/i.test(
      prompt
    ) ||
    /\b(image|photo|picture)\b[\s\S]{0,40}\b(of|showing|depicting)\b/i.test(prompt)
  );
}

export function detectVideoIntent(prompt: string): boolean {
  return /\b(generate|create|make|render)\b[\s\S]{0,80}\b(video|clip|animation|motion)\b/i.test(
    prompt
  );
}

export function resolveFeatureForTool(toolId: string | null): ChatFeature | null {
  switch (toolId) {
    case "image":
    case "video":
    case "canvas":
    case "research":
    case "agent":
    case "code":
      return toolId;
    default:
      return null;
  }
}

export function resolveOutgoingFeature(params: {
  rawPrompt: string;
  activeTool: string | null;
  agentMode: boolean;
  liveChat: boolean;
  lockedFeature: ChatFeature | null;
}): {
  targetFeature: ChatFeature;
  prompt: string;
  viaCommand: "agent" | "code" | null;
  viaAutoIntent: "image" | "video" | null;
} {
  const agentCommand = /^\/agent(?:\s+|$)/i.test(params.rawPrompt);
  const codeCommand = /^\/code(?:\s+|$)/i.test(params.rawPrompt);
  const prompt = (
    agentCommand
      ? params.rawPrompt.replace(/^\/agent(?:\s+|$)/i, "")
      : codeCommand
        ? params.rawPrompt.replace(/^\/code(?:\s+|$)/i, "")
        : params.rawPrompt
  ).trim();

  if (codeCommand) {
    return { targetFeature: "code", prompt, viaCommand: "code", viaAutoIntent: null };
  }
  if (agentCommand) {
    return { targetFeature: "agent", prompt, viaCommand: "agent", viaAutoIntent: null };
  }
  if (params.agentMode) {
    return { targetFeature: "agent", prompt, viaCommand: null, viaAutoIntent: null };
  }

  const toolFeature = resolveFeatureForTool(params.activeTool);
  if (toolFeature) {
    return { targetFeature: toolFeature, prompt, viaCommand: null, viaAutoIntent: null };
  }

  if (params.liveChat) {
    return { targetFeature: "chat", prompt, viaCommand: null, viaAutoIntent: null };
  }

  // Allow natural-language image/video intent when unlocked or in chat/media threads,
  // while protecting code/research/agent/canvas threads from hijacking.
  const canAutoRouteMedia =
    !params.lockedFeature ||
    params.lockedFeature === "chat" ||
    params.lockedFeature === "live" ||
    params.lockedFeature === "image" ||
    params.lockedFeature === "video" ||
    params.lockedFeature === "research";

  if (canAutoRouteMedia) {
    if (detectVideoIntent(prompt)) {
      return { targetFeature: "video", prompt, viaCommand: null, viaAutoIntent: "video" };
    }
    if (detectImageIntent(prompt)) {
      return { targetFeature: "image", prompt, viaCommand: null, viaAutoIntent: "image" };
    }
  }

  return { targetFeature: "chat", prompt, viaCommand: null, viaAutoIntent: null };
}
