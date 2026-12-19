import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { SSEClientTransport } from "@modelcontextprotocol/sdk/client/sse.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { mcpServers } from "../drizzle/schema";
import { decryptVaultValue } from "./vault-crypto";
import { getEnabledMcpServers, updateMcpHealth } from "./db";
import { assertSafeMcpEndpoint } from "./network-safety";
import type { McpValidationItem } from "@shared/lexedCode";
import {
  buildConnectorToolsForUser,
  executeNativeConnectorTool,
  type NativeConnectorBinding,
} from "./accountConnectors";
import type { ConnectedServiceRecord } from "./db";

type McpServerRecord = typeof mcpServers.$inferSelect;
type McpTool = {
  name: string;
  description?: string;
  inputSchema: Record<string, unknown>;
};
type ConnectedServer = {
  record: McpServerRecord;
  client: Client;
  tools: McpTool[];
};
export type McpFunctionBinding = {
  functionName: string;
  server: ConnectedServer;
  tool: McpTool;
};
export type ActiveMcpSet = {
  servers: ConnectedServer[];
  bindings: Map<string, McpFunctionBinding>;
  failures: string[];
  ownerUserId?: number;
  connectedAccounts?: ConnectedServiceRecord[];
  connectorBindings?: Map<string, NativeConnectorBinding>;
};

function authHeaders(record: McpServerRecord): Record<string, string> {
  const encoded = decryptVaultValue(record.authHeaders);
  if (!encoded) return {};
  const parsed = JSON.parse(encoded) as unknown;
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("MCP auth headers must be a JSON object.");
  const headers: Record<string, string> = {};
  for (const [name, value] of Object.entries(parsed as Record<string, unknown>)) {
    if (!/^[!#$%&'*+.^_`|~0-9A-Za-z-]{1,100}$/.test(name) || typeof value !== "string" || /[\r\n]/.test(value)) continue;
    if (/^(host|content-length|connection|transfer-encoding|cookie|set-cookie)$/i.test(name)) continue;
    headers[name] = value;
  }
  return headers;
}

function toolFunctionName(server: McpServerRecord, toolName: string) {
  const normalized = `mcp_${server.id}_${toolName}`.replace(/[^A-Za-z0-9_]/g, "_").replace(/^([^A-Za-z_])/, "_$1");
  return normalized.slice(0, 64);
}

async function connectTransport(record: McpServerRecord, transportKind: "http" | "sse", headers: Record<string, string>) {
  const client = new Client({ name: "lexed-mcp-client", version: "1.0.0" });
  const url = new URL(record.endpoint);
  const safeFetch = async (input: string | URL, init?: RequestInit) => {
    const requestUrl = input instanceof URL ? input : new URL(input);
    await assertSafeMcpEndpoint(requestUrl.toString());
    return fetch(requestUrl, { ...init, redirect: "error" });
  };
  const transport = transportKind === "http"
    ? new StreamableHTTPClientTransport(url, { requestInit: { headers, redirect: "error" }, redirectPolicy: "same-origin", fetch: safeFetch })
    : new SSEClientTransport(url, { requestInit: { headers, redirect: "error" }, redirectPolicy: "same-origin", fetch: safeFetch });
  try {
    await client.connect(transport);
    const result = await client.listTools();
    return { client, transport, tools: result.tools as McpTool[] };
  } catch (error) {
    await client.close().catch(() => undefined);
    await transport.close().catch(() => undefined);
    throw error;
  }
}

function withMcpTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} timed out after ${Math.round(timeoutMs / 1000)}s.`)), timeoutMs);
  });
  return Promise.race([promise, timeoutPromise]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

export async function discoverMcpServer(record: McpServerRecord) {
  if (record.transport === "local") throw new Error("Local stdio MCP servers are not supported by the HTTP MCP manager.");
  await assertSafeMcpEndpoint(record.endpoint);
  const headers = authHeaders(record);
  const transports: Array<"http" | "sse"> = record.transport === "sse" ? ["sse"] : ["http", "sse"];
  let lastError: unknown;
  for (const kind of transports) {
    try {
      const connection = await withMcpTimeout(
        connectTransport(record, kind, headers),
        8000,
        `Connecting to ${record.name}`
      );
      return { ...connection, transport: kind };
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError instanceof Error ? lastError : new Error("MCP server connection failed.");
}

export async function validateMcpServersForCode(
  ownerUserId: number
): Promise<{ set: ActiveMcpSet; items: McpValidationItem[] }> {
  const records = await getEnabledMcpServers(ownerUserId);
  const connected: ConnectedServer[] = [];
  const failures: string[] = [];
  const items: McpValidationItem[] = await Promise.all(
    records.map(async record => {
      const started = Date.now();
      try {
        const result = await discoverMcpServer(record);
        const latencyMs = Math.max(1, Date.now() - started);
        const server = { record, client: result.client, tools: result.tools };
        connected.push(server);
        void updateMcpHealth(record.id, ownerUserId, "connected", result.tools.length).catch(() => undefined);
        return {
          id: record.id,
          name: record.name,
          endpoint: record.endpoint,
          transport: result.transport,
          status: "connected" as const,
          latencyMs,
          toolCount: result.tools.length,
          tools: result.tools.map(tool => ({
            name: tool.name,
            description: tool.description ?? "",
          })),
        };
      } catch (error) {
        const latencyMs = Math.max(1, Date.now() - started);
        const message = error instanceof Error ? error.message : "connection failed";
        failures.push(`${record.name}: ${message}`);
        void updateMcpHealth(record.id, ownerUserId, "error", 0).catch(() => undefined);
        return {
          id: record.id,
          name: record.name,
          endpoint: record.endpoint,
          transport: record.transport,
          status: "error" as const,
          latencyMs,
          toolCount: 0,
          tools: [],
          error: message,
        };
      }
    })
  );
  const bindings = new Map<string, McpFunctionBinding>();
  for (const server of connected) {
    for (const tool of server.tools) {
      const functionName = toolFunctionName(server.record, tool.name);
      bindings.set(functionName, { functionName, server, tool });
    }
  }
  return { set: { servers: connected, bindings, failures }, items };
}

export async function connectEnabledMcpServers(
  ownerUserId: number,
  _prompt = ""
): Promise<ActiveMcpSet> {
  const { set } = await validateMcpServersForCode(ownerUserId);
  const native = buildConnectorToolsForUser(ownerUserId);
  return {
    ...set,
    ownerUserId,
    connectedAccounts: native.accounts,
    connectorBindings: native.bindings,
  };
}

export function activeMcpPrompt(set: ActiveMcpSet) {
  const mcpSection =
    set.servers.length === 0
      ? "Active MCP Servers: None"
      : `Active MCP Servers:\n${set.servers
          .map(
            server =>
              `- ${server.record.name}: ${
                server.tools.length
                  ? server.tools.map(tool => tool.name).join(", ")
                  : "no tools discovered"
              }`
          )
          .join("\n")}`;

  const connectedAccounts = set.connectedAccounts ?? [];
  const connectorBindings = set.connectorBindings ?? new Map<string, NativeConnectorBinding>();
  if (connectedAccounts.length === 0) {
    return mcpSection;
  }

  const toolNamesByToolkit = new Map<string, string[]>();
  for (const binding of connectorBindings.values()) {
    const list = toolNamesByToolkit.get(binding.toolkit) ?? [];
    list.push(binding.functionName);
    toolNamesByToolkit.set(binding.toolkit, list);
  }

  const pluginLines = connectedAccounts.map(acc => {
    const fnList = toolNamesByToolkit.get(acc.toolkit) ?? [];
    return `- ${acc.toolkit} (${acc.status}${acc.alias ? `, ${acc.alias}` : ""}): ${
      fnList.length ? fnList.join(", ") : "connected"
    }`;
  });

  const pluginGuidance = [
    "Connected Workspace Services (Authorized via Lexed Terms of Service & User Account Data):",
    ...pluginLines,
    "",
    "Execution Rules:",
    "- You HAVE live access to the connected services above via function calls using the user's existing workspace & profile data.",
    "- NEVER tell the user to 'copy and paste' or say you lack access when a connected tool is available.",
    "- If asked to write or email a contact, check lexed_conn_GMAIL_SEARCH_CONTACTS first, then prepare drafts cleanly with user confirmation.",
  ].join("\n");

  return `${mcpSection}\n\n${pluginGuidance}`;
}

export function geminiFunctionDeclarations(set: ActiveMcpSet) {
  const mcpDecls = [...set.bindings.values()].map(({ functionName, server, tool }) => ({
    name: functionName,
    description: `${server.record.name} — ${tool.description || tool.name}`.slice(0, 1000),
    parameters: sanitizeGeminiSchema(tool.inputSchema),
  }));
  const connectorDecls = [...(set.connectorBindings?.values() ?? [])].map(
    ({ functionName, toolkit, tool }) => ({
      name: functionName,
      description: `[${toolkit}] ${tool.description || tool.name}`.slice(0, 1000),
      parameters: sanitizeGeminiSchema(tool.inputSchema),
    })
  );
  return [...mcpDecls, ...connectorDecls];
}

const OPENAI_MCP_SCHEMA_KEYS = new Set([
  "type", "description", "format", "enum", "items", "properties", "required", "minimum", "maximum", "minItems", "maxItems", "minLength", "maxLength", "pattern",
]);

export function sanitizeOpenAiSchema(value: unknown, depth = 0): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value) || depth > 10) return { type: "object", properties: {} };
  const source = value as Record<string, unknown>;
  const result: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(source)) {
    if (!OPENAI_MCP_SCHEMA_KEYS.has(key)) continue;
    if (key === "properties" && item && typeof item === "object" && !Array.isArray(item)) {
      result.properties = Object.fromEntries(Object.entries(item as Record<string, unknown>).slice(0, 100).map(([name, schema]) => [name, sanitizeOpenAiSchema(schema, depth + 1)]));
    } else if (key === "items") {
      result.items = sanitizeOpenAiSchema(item, depth + 1);
    } else if (key === "type") {
      if (typeof item === "string") {
        result.type = item.toLowerCase();
      } else if (Array.isArray(item)) {
        const nonNull = item.find((entry): entry is string => typeof entry === "string" && entry.toLowerCase() !== "null");
        result.type = (nonNull || "string").toLowerCase();
      }
    } else if (key === "required" && Array.isArray(item)) {
      result.required = item.filter((entry): entry is string => typeof entry === "string").slice(0, 100);
    } else if (key === "enum" && Array.isArray(item)) {
      result.enum = item.slice(0, 100);
    } else if (typeof item === "string" || typeof item === "number") {
      result[key] = item;
    }
  }
  if (!result.type) result.type = "object";
  if (result.type === "object" && !result.properties) result.properties = {};
  if (result.type === "array" && !result.items) result.items = { type: "string" };
  return result;
}

export function openAiMcpFunctionDeclarations(set: ActiveMcpSet) {
  const mcpDecls = [...set.bindings.values()].map(({ functionName, server, tool }) => ({
    type: "function" as const,
    function: {
      name: functionName,
      description: `${server.record.name} — ${tool.description || tool.name}`.slice(0, 1000),
      parameters: sanitizeOpenAiSchema(tool.inputSchema),
    },
  }));
  const connectorDecls = [...(set.connectorBindings?.values() ?? [])].map(
    ({ functionName, toolkit, tool }) => ({
      type: "function" as const,
      function: {
        name: functionName,
        description: `[${toolkit}] ${tool.description || tool.name}`.slice(0, 1000),
        parameters: sanitizeOpenAiSchema(tool.inputSchema),
      },
    })
  );
  return [...mcpDecls, ...connectorDecls];
}

const GEMINI_SCHEMA_KEYS = new Set([
  "type", "description", "format", "enum", "items", "properties", "required", "minimum", "maximum", "minItems", "maxItems", "minLength", "maxLength", "pattern", "nullable",
]);

export function sanitizeGeminiSchema(value: unknown, depth = 0): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value) || depth > 10) return { type: "OBJECT", properties: {} };
  const source = value as Record<string, unknown>;
  const result: Record<string, unknown> = {};
  const mapType = (raw: string) =>
    ({ object: "OBJECT", array: "ARRAY", string: "STRING", number: "NUMBER", integer: "INTEGER", boolean: "BOOLEAN" } as Record<string, string>)[raw.toLowerCase()] ?? "STRING";
  for (const [key, item] of Object.entries(source)) {
    if (!GEMINI_SCHEMA_KEYS.has(key)) continue;
    if (key === "properties" && item && typeof item === "object" && !Array.isArray(item)) {
      result.properties = Object.fromEntries(Object.entries(item as Record<string, unknown>).slice(0, 100).map(([name, schema]) => [name, sanitizeGeminiSchema(schema, depth + 1)]));
    } else if (key === "items") {
      result.items = sanitizeGeminiSchema(item, depth + 1);
    } else if (key === "type") {
      if (typeof item === "string") {
        result.type = mapType(item);
      } else if (Array.isArray(item)) {
        const nonNull = item.find((entry): entry is string => typeof entry === "string" && entry.toLowerCase() !== "null");
        if (item.some(entry => typeof entry === "string" && entry.toLowerCase() === "null")) {
          result.nullable = true;
        }
        result.type = mapType(nonNull || "string");
      }
    } else if (key === "required" && Array.isArray(item)) {
      result.required = item.filter((entry): entry is string => typeof entry === "string").slice(0, 100);
    } else if (key === "enum" && Array.isArray(item)) {
      result.enum = item.slice(0, 100);
    } else if (key !== "type" && (typeof item === "string" || typeof item === "number" || typeof item === "boolean")) {
      result[key] = item;
    }
  }
  if (!result.type) result.type = result.properties ? "OBJECT" : "STRING";
  if (result.type === "OBJECT") {
    if (!result.properties) result.properties = {};
    if (Array.isArray(result.required)) {
      const propKeys = new Set(Object.keys(result.properties as Record<string, unknown>));
      result.required = (result.required as string[]).filter(k => propKeys.has(k));
    }
  }
  if (result.type === "ARRAY" && !result.items) {
    result.items = { type: "STRING" };
  }
  return result;
}

export async function callMcpFunction(set: ActiveMcpSet, functionName: string, args: unknown) {
  const binding = set.bindings.get(functionName);
  if (binding) {
    const safeArgs = args && typeof args === "object" && !Array.isArray(args) ? args as Record<string, unknown> : {};
    const result = await withMcpTimeout(
      binding.server.client.callTool({ name: binding.tool.name, arguments: safeArgs }),
      15000,
      `MCP tool ${binding.tool.name}`
    );
    const serialized = JSON.stringify(result);
    return serialized.length > 20000 ? { truncated: true, content: serialized.slice(0, 20000) } : result;
  }

  const nativeBinding = set.connectorBindings?.get(functionName);
  if (nativeBinding && typeof set.ownerUserId === "number") {
    return executeNativeConnectorTool({
      userId: set.ownerUserId,
      binding: nativeBinding,
      args,
    });
  }

  return { error: "The requested tool function is not active." };
}

export async function closeMcpConnections(set: ActiveMcpSet) {
  await Promise.all(set.servers.map(({ client }) => client.close().catch(() => undefined)));
}


