export type LexedCodeEngine = "hydrogen" | "groq" | "flash_lite";

export type LexedCodeTaskStatus = "pending" | "running" | "done" | "error";

export type LexedCodeTask = {
  id: string;
  title: string;
  targetFile: string;
  engine?: LexedCodeEngine;
  dependsOn: string[];
  status: LexedCodeTaskStatus;
  worker?: string;
  summary?: string;
};

export type LexedCodeFile = {
  path: string;
  content: string;
  language: string;
  worker?: string;
};

export type IdeConsoleEntry = {
  id: string;
  level: "log" | "info" | "warn" | "error";
  message: string;
  timestamp: string;
};

export type GlbManifest = {
  fileName: string;
  byteLength: number;
  gltfVersion: number;
  assetGenerator?: string;
  meshes: string[];
  nodes: string[];
  bones: string[];
  animations: string[];
  boundingBox: {
    min: [number, number, number];
    max: [number, number, number];
    size: [number, number, number];
  } | null;
};

export type McpValidationItem = {
  id: number;
  name: string;
  endpoint: string;
  transport: string;
  status: "connected" | "error";
  latencyMs: number;
  toolCount: number;
  tools: Array<{ name: string; description?: string }>;
  error?: string;
};

export type McpToolRunItem = {
  serverName: string;
  toolName: string;
  status: "ok" | "error";
  summary: string;
};

export type LexedCodeCommandItem = {
  id: string;
  command: string;
  kind: "mcp" | "audit" | "build" | "tool" | "test";
  status: "running" | "success" | "error";
  detail?: string;
  durationMs?: number;
};

export type LexedCodeTestCase = {
  name: string;
  status: "passed" | "failed";
  detail?: string;
};

export type LexedCodeSwarmEvent =
  | { type: "phase"; phase: 0 | 1 | 2; label: string; detail?: string }
  | { type: "grounding"; source: "glb" | "github" | "tavily" | "visuals" | "mcp"; summary: string }
  | { type: "mcp_status"; servers: McpValidationItem[]; summary: string }
  | { type: "mcp_result"; runs: McpToolRunItem[]; summary: string }
  | { type: "command_update"; command: LexedCodeCommandItem }
  | {
      type: "contract";
      projectTitle: string;
      developmentPlan?: string;
      subagentCount?: number;
      scopeLabel?: string;
      estimatedHours?: number;
      taskBoard: LexedCodeTask[];
      interfaceContract: string;
    }
  | { type: "task_update"; task: LexedCodeTask; worker: string }
  | { type: "file_ready"; file: LexedCodeFile; worker: string }
  | {
      type: "tests";
      status: "running" | "passed" | "patched" | "failed";
      passed: number;
      failed: number;
      total: number;
      message: string;
      cases: LexedCodeTestCase[];
      patchedFiles: string[];
    }
  | {
      type: "complete";
      projectTitle: string;
      files: LexedCodeFile[];
      taskBoard: LexedCodeTask[];
      summary: string;
      tokenCost: number;
      refunded?: boolean;
      durationMs?: number;
      mcpOnly?: boolean;
    }
  | { type: "error"; message: string; refunded: boolean };

