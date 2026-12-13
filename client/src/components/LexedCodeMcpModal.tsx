import { AnimatePresence, motion } from "framer-motion";
import {
  Check,
  Gamepad2,
  Globe2,
  Link2,
  Loader2,
  Play,
  Plus,
  RefreshCw,
  Trash2,
  TriangleAlert,
  X,
} from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { trpc } from "@/lib/trpc";

export function LexedCodeMcpModal({
  open,
  onClose,
  onRunMcpPrompt,
  isRunning,
}: {
  open: boolean;
  onClose: () => void;
  onRunMcpPrompt: (prompt: string) => void;
  isRunning?: boolean;
}) {
  const mcpQuery = trpc.lexed.mcp.list.useQuery(undefined, { enabled: open });
  const [showAddForm, setShowAddForm] = useState(false);
  const [name, setName] = useState("Local Studio MCP");
  const [endpoint, setEndpoint] = useState("http://localhost:58741/mcp");
  const [transport, setTransport] = useState<"http" | "sse">("http");
  const [authHeaders, setAuthHeaders] = useState("");
  const [errorText, setErrorText] = useState("");
  const [promptDraft, setPromptDraft] = useState(
    "Connect to enabled MCP servers, validate connectivity, list available tools, and inspect the workspace hierarchy."
  );
  const [toolsByServer, setToolsByServer] = useState<
    Record<number, { latencyMs: number; tools: Array<{ name: string; description: string }> }>
  >({});
  const [validatingId, setValidatingId] = useState<number | null>(null);

  const addMutation = trpc.lexed.mcp.add.useMutation({
    onSuccess: async result => {
      setErrorText("");
      setShowAddForm(false);
      await mcpQuery.refetch();
      toast.success("MCP server added to Lexed Code. Validating connection…");
      setValidatingId(result.id);
      refreshMutation.mutate({ id: result.id });
    },
    onError: err => setErrorText(err.message),
  });

  const toggleMutation = trpc.lexed.mcp.toggle.useMutation({
    onSuccess: () => void mcpQuery.refetch(),
  });

  const removeMutation = trpc.lexed.mcp.remove.useMutation({
    onSuccess: () => void mcpQuery.refetch(),
  });

  const refreshMutation = trpc.lexed.mcp.refresh.useMutation({
    onSuccess: (res, vars) => {
      setValidatingId(null);
      setErrorText("");
      setToolsByServer(prev => ({
        ...prev,
        [vars.id]: { latencyMs: 1, tools: res.tools },
      }));
      void mcpQuery.refetch();
      toast.success(`${res.server} validated (${res.tools.length} tool${res.tools.length === 1 ? "" : "s"}).`);
    },
    onError: err => {
      setValidatingId(null);
      setErrorText(err.message);
      void mcpQuery.refetch();
    },
  });

  const servers = mcpQuery.data?.servers ?? [];
  const activityDisabled = Boolean(mcpQuery.data?.activityDisabled);

  const applyPreset = (preset: "roblox" | "custom") => {
    setErrorText("");
    setShowAddForm(true);
    if (preset === "roblox") {
      setName("Local Studio MCP");
      setEndpoint("http://localhost:58741/mcp");
      setTransport("http");
      setAuthHeaders("");
    } else {
      setName("");
      setEndpoint("");
      setTransport("http");
      setAuthHeaders("");
    }
  };

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          className="ide-backdrop"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          onClick={onClose}
        >
          <motion.section
            className="lexed-mcp-modal glass-panel"
            aria-label="Lexed Code MCP Bridge"
            initial={{ opacity: 0, y: 16, scale: 0.985 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 16, scale: 0.985 }}
            onClick={event => event.stopPropagation()}
          >
            <header className="lexed-mcp-modal-head">
              <div>
                <span className="workspace-kicker">
                  <Link2 size={12} /> Exclusive to Lexed Code
                </span>
                <h3>Lexed Code MCP Bridge</h3>
              </div>
              <button
                type="button"
                className="glass-icon small"
                onClick={onClose}
                aria-label="Close MCP modal"
              >
                <X size={15} />
              </button>
            </header>

            <p className="lexed-mcp-intro">
              Lexed Code connects exclusively to your enabled MCP servers, validates live transport &amp; tool schemas, executes commands, and prompts back structured results.
            </p>

            {activityDisabled && (
              <div className="lexed-warning-note">
                Apps Activity is turned off in Settings, so MCP tool execution is paused until re-enabled.
              </div>
            )}

            <div className="lexed-mcp-presets">
              <button
                type="button"
                className="tiny-action"
                onClick={() => applyPreset("roblox")}
              >
                <Gamepad2 size={13} /> Add Local Studio MCP
              </button>
              <button
                type="button"
                className="tiny-action"
                onClick={() => applyPreset("custom")}
              >
                <Plus size={13} /> Add Custom HTTP / SSE MCP
              </button>
            </div>

            {showAddForm && (
              <form
                className="vault-form lexed-mcp-form"
                onSubmit={event => {
                  event.preventDefault();
                  setErrorText("");
                  addMutation.mutate({
                    name: name.trim(),
                    endpoint: endpoint.trim(),
                    transport,
                    authHeaders,
                    enabled: true,
                  });
                }}
              >
                <input
                  value={name}
                  onChange={e => setName(e.target.value)}
                  placeholder="Server name (e.g., Local Studio MCP)"
                  maxLength={120}
                  required
                />
                <input
                  value={endpoint}
                  onChange={e => setEndpoint(e.target.value)}
                  placeholder="http://localhost:58741/mcp or https://tunnel.example/mcp"
                  type="url"
                  maxLength={512}
                  required
                />
                <small className="lexed-mcp-hint">
                  Running a local studio server? Use your plugin endpoint (e.g. <code>http://localhost:58741/mcp</code>) on localhost, or bridge with an HTTPS tunnel when using a hosted Lexed URL.
                </small>
                <select
                  value={transport}
                  onChange={e => setTransport(e.target.value as "http" | "sse")}
                  aria-label="MCP transport"
                >
                  <option value="http">Streamable HTTP (with SSE fallback)</option>
                  <option value="sse">SSE Transport</option>
                </select>
                <textarea
                  value={authHeaders}
                  onChange={e => setAuthHeaders(e.target.value)}
                  placeholder='Optional auth headers JSON, e.g. {"Authorization":"Bearer ..."}'
                  rows={2}
                />
                <div className="lexed-inline-actions">
                  <button
                    type="submit"
                    className="lexed-white-cta"
                    disabled={addMutation.isPending}
                  >
                    {addMutation.isPending ? "Saving…" : "Save & Validate Connection"}
                  </button>
                  <button
                    type="button"
                    className="tiny-action"
                    onClick={() => setShowAddForm(false)}
                  >
                    Cancel
                  </button>
                </div>
              </form>
            )}

            {errorText && (
              <div className="lexed-swarm-error" role="alert">
                <TriangleAlert size={13} />
                <span>{errorText}</span>
              </div>
            )}

            <div className="lexed-mcp-server-list">
              {mcpQuery.isLoading ? (
                <div className="lexed-empty-line">Loading configured MCP servers…</div>
              ) : servers.length === 0 ? (
                <div className="lexed-empty-line">
                  No MCP servers configured yet. Click &ldquo;Add Local Studio MCP&rdquo; or &ldquo;Add Custom HTTP / SSE MCP&rdquo; above.
                </div>
              ) : (
                servers.map(server => {
                  const cached = toolsByServer[server.id];
                  const isValidating = validatingId === server.id && refreshMutation.isPending;
                  return (
                    <div key={server.id} className="lexed-mcp-card">
                      <div className="lexed-mcp-card-top">
                        <div className="lexed-mcp-card-info">
                          <div className="lexed-item-title-row">
                            <Globe2 size={13} />
                            <strong>{server.name}</strong>
                            <span
                              className={`mcp-badge ${
                                server.status === "connected"
                                  ? "connected"
                                  : server.status === "error"
                                    ? "error"
                                    : "standby"
                              }`}
                            >
                              {server.status === "connected" && <Check size={10} />}
                              {server.status}
                            </span>
                            <small className="tabular-nums">
                              {server.transport.toUpperCase()} · {server.toolCount} tools
                            </small>
                          </div>
                          <small className="lexed-mono-sub">{server.endpoint}</small>
                        </div>

                        <div className="lexed-item-controls">
                          <button
                            type="button"
                            role="switch"
                            aria-checked={server.enabled}
                            aria-label={`Toggle ${server.name}`}
                            className={`lexed-switch compact ${server.enabled ? "on" : ""}`}
                            onClick={() =>
                              toggleMutation.mutate({ id: server.id, enabled: !server.enabled })
                            }
                          >
                            <span className="lexed-switch-thumb" />
                          </button>
                          <button
                            type="button"
                            className="tiny-action"
                            onClick={() => {
                              setErrorText("");
                              setValidatingId(server.id);
                              refreshMutation.mutate({ id: server.id });
                            }}
                            disabled={refreshMutation.isPending}
                          >
                            {isValidating ? (
                              <Loader2 size={12} className="spin" />
                            ) : (
                              <RefreshCw size={12} />
                            )}
                            Validate
                          </button>
                          <button
                            type="button"
                            className="lexed-icon-btn danger"
                            aria-label={`Remove ${server.name}`}
                            onClick={() => removeMutation.mutate({ id: server.id })}
                          >
                            <Trash2 size={13} />
                          </button>
                        </div>
                      </div>

                      {cached && cached.tools.length > 0 && (
                        <div className="lexed-subtool-list">
                          {cached.tools.slice(0, 8).map(tool => (
                            <div key={tool.name} className="lexed-subtool-row">
                              <strong>{tool.name}</strong>
                              <span>{tool.description || "Validated MCP tool"}</span>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>

            <div className="lexed-mcp-prompt-box">
              <label htmlFor="lexed-mcp-prompt-input">
                Prompt &amp; execute across validated MCP servers in Lexed Code
              </label>
              <textarea
                id="lexed-mcp-prompt-input"
                value={promptDraft}
                onChange={e => setPromptDraft(e.target.value)}
                rows={2}
                placeholder="e.g. Inspect local workspace hierarchy, validate connectivity, or generate a script…"
              />
              <div className="lexed-mcp-modal-actions">
                <button
                  type="button"
                  className="lexed-white-cta"
                  disabled={Boolean(isRunning) || !promptDraft.trim() || activityDisabled}
                  onClick={() => {
                    onClose();
                    onRunMcpPrompt(promptDraft.trim());
                  }}
                >
                  <Play size={12} />
                  Connect, Validate &amp; Prompt Results
                </button>
              </div>
            </div>
          </motion.section>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
