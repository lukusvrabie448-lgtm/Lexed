import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { SSEClientTransport } from "@modelcontextprotocol/sdk/client/sse.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { mcpServers } from "../drizzle/schema";
import { decryptVaultValue } from "./vault-crypto";
import { getEnabledMcpServers, updateMcpHealth } from "./db";
import { assertSafeMcpEndpoint } from "./network-safety";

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

export async function discoverMcpServer(record: McpServerRecord) {
  if (record.transport === "local") throw new Error("Local stdio MCP servers are not supported by the HTTP MCP manager.");
  await assertSafeMcpEndpoint(record.endpoint);
  const headers = authHeaders(record);
  const transports: Array<"http" | "sse"> = record.transport === "sse" ? ["sse"] : ["http", "sse"];
  let lastError: unknown;
  for (const kind of transports) {
    try {
      const connection = await connectTransport(record, kind, headers);
      return { ...connection, transport: kind };
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError instanceof Error ? lastError : new Error("MCP server connection failed.");
}

export async function connectEnabledMcpServers(ownerUserId: number): Promise<ActiveMcpSet> {
  const records = await getEnabledMcpServers(ownerUserId);
  const connected: ConnectedServer[] = [];
  const failures: string[] = [];
  await Promise.all(records.map(async record => {
    try {
      const result = await discoverMcpServer(record);
      const server = { record, client: result.client, tools: result.tools };
      connected.push(server);
      void updateMcpHealth(record.id, ownerUserId, "connected", result.tools.length).catch(() => undefined);
    } catch (error) {
      failures.push(`${record.name}: ${error instanceof Error ? error.message : "connection failed"}`);
      void updateMcpHealth(record.id, ownerUserId, "error", 0).catch(() => undefined);
    }
  }));
  const bindings = new Map<string, McpFunctionBinding>();
  for (const server of connected) {
    for (const tool of server.tools) {
      const functionName = toolFunctionName(server.record, tool.name);
      bindings.set(functionName, { functionName, server, tool });
    }
  }
  return { servers: connected, bindings, failures };
}

export function activeMcpPrompt(set: ActiveMcpSet) {
  if (set.servers.length === 0) return "Active MCP Servers: None";
  return `Active MCP Servers:\n${set.servers.map(server => `- ${server.record.name}: ${server.tools.length ? server.tools.map(tool => tool.name).join(", ") : "no tools discovered"}`).join("\n")}`;
}

export function geminiFunctionDeclarations(set: ActiveMcpSet) {
  return [...set.bindings.values()].map(({ functionName, server, tool }) => ({
    name: functionName,
    description: `${server.record.name} — ${tool.description || tool.name}`.slice(0, 1000),
    parameters: sanitizeGeminiSchema(tool.inputSchema),
  }));
}

const GEMINI_SCHEMA_KEYS = new Set([
  "type", "description", "format", "enum", "items", "properties", "required", "minimum", "maximum", "minItems", "maxItems", "minLength", "maxLength", "pattern", "nullable",
]);

export function sanitizeGeminiSchema(value: unknown, depth = 0): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value) || depth > 10) return { type: "OBJECT", properties: {} };
  const source = value as Record<string, unknown>;
  const result: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(source)) {
    if (!GEMINI_SCHEMA_KEYS.has(key)) continue;
    if (key === "properties" && item && typeof item === "object" && !Array.isArray(item)) {
      result.properties = Object.fromEntries(Object.entries(item as Record<string, unknown>).slice(0, 100).map(([name, schema]) => [name, sanitizeGeminiSchema(schema, depth + 1)]));
    } else if (key === "items") {
      result.items = sanitizeGeminiSchema(item, depth + 1);
    } else if (key === "type" && typeof item === "string") {
      result.type = ({ object: "OBJECT", array: "ARRAY", string: "STRING", number: "NUMBER", integer: "INTEGER", boolean: "BOOLEAN" } as Record<string, string>)[item.toLowerCase()] ?? "OBJECT";
    } else if (key === "required" && Array.isArray(item)) {
      result.required = item.filter((entry): entry is string => typeof entry === "string").slice(0, 100);
    } else if (key === "enum" && Array.isArray(item)) {
      result.enum = item.slice(0, 100);
    } else if (key !== "type" && (typeof item === "string" || typeof item === "number" || typeof item === "boolean")) {
      result[key] = item;
    }
  }
  if (!result.type) result.type = "OBJECT";
  if (result.type === "OBJECT" && !result.properties) result.properties = {};
  return result;
}

export async function callMcpFunction(set: ActiveMcpSet, functionName: string, args: unknown) {
  const binding = set.bindings.get(functionName);
  if (!binding) return { error: "The requested MCP function is not active." };
  const safeArgs = args && typeof args === "object" && !Array.isArray(args) ? args as Record<string, unknown> : {};
  const result = await binding.server.client.callTool({ name: binding.tool.name, arguments: safeArgs });
  const serialized = JSON.stringify(result);
  return serialized.length > 20000 ? { truncated: true, content: serialized.slice(0, 20000) } : result;
}

export async function closeMcpConnections(set: ActiveMcpSet) {
  await Promise.all(set.servers.map(({ client }) => client.close().catch(() => undefined)));
}
